import { expect } from "chai";
import { network } from "hardhat";

const { ethers, fhevm } = await network.connect();

// Unit prices in cUSDC base units (6 decimals): 2.00 / 1.60 / 1.20.
const PRICE1 = 2_000_000n;
const PRICE2 = 1_600_000n;
const PRICE3 = 1_200_000n;
const M = 1_000_000n; // 1 cUSDC

async function deploy() {
  const [organizer, supplier, alice, bob, outsider] = await ethers.getSigners();
  const token = await ethers.deployContract("MockCUSDC");
  const deadline = Math.floor(Date.now() / 1000) + 3600;
  const cart = await ethers.deployContract("QuietCart", [
    await token.getAddress(),
    supplier.address,
    PRICE1,
    PRICE2,
    PRICE3,
    deadline,
  ]);
  return { organizer, supplier, alice, bob, outsider, token, cart };
}

type Ctx = Awaited<ReturnType<typeof deploy>>;

async function fund(ctx: Ctx, who: any, amount: bigint) {
  await (await ctx.token.mint(who.address, amount)).wait();
}

async function join(ctx: Ctx, who: any, qty: bigint, budget: bigint, deposit: bigint) {
  const cartAddress = await ctx.cart.getAddress();
  // ERC-7984 operator authorization replaces ERC-20 approve.
  await (await ctx.token.connect(who).setOperator(cartAddress, 9_999_999_999)).wait();
  const { encryptedValues, inputProof } = await fhevm.client.encryptValues({
    values: [
      { type: "euint64", value: qty },
      { type: "euint64", value: budget },
      { type: "euint64", value: deposit },
    ],
    contractAddress: cartAddress,
    userAddress: who.address,
  });
  await (
    await ctx.cart
      .connect(who)
      .join(encryptedValues[0], encryptedValues[1], encryptedValues[2], inputProof)
  ).wait();
}

async function closeAndFinalize(ctx: Ctx) {
  await (await ctx.cart.closeRound()).wait();
  const handle = await ctx.cart.successHandle();
  const { clearValue, checkSignaturesArgs } =
    await fhevm.helpers.decryptPublicBoolWithSignatures({ ebool: handle });
  await (
    await ctx.cart.finalize(
      checkSignaturesArgs.handlesList,
      checkSignaturesArgs.abiEncodedCleartexts,
      checkSignaturesArgs.decryptionProof,
    )
  ).wait();
  return clearValue;
}

async function balanceOf(ctx: Ctx, who: any): Promise<bigint> {
  return fhevm.helpers.decryptUint64({
    euint64: await ctx.token.confidentialBalanceOf(who.address),
    contractAddress: await ctx.token.getAddress(),
    userAddress: who.address,
  });
}

async function memberField(ctx: Ctx, who: any, index: number): Promise<bigint> {
  const m = await ctx.cart.getMember(who.address);
  return fhevm.helpers.decryptUint64({
    euint64: m[index],
    contractAddress: await ctx.cart.getAddress(),
    userAddress: who.address,
  });
}

async function expectDecryptRejected(p: Promise<unknown>) {
  let rejected = false;
  try {
    await p;
  } catch {
    rejected = true;
  }
  expect(rejected, "decryption should be ACL-rejected").to.equal(true);
}

describe("QuietCart", function () {
  it("tier 2 success: pay = qty * tier price, remainder refunded, supplier sees only aggregate", async function () {
    const ctx = await deploy();
    await fund(ctx, ctx.alice, 1000n * M);
    await fund(ctx, ctx.bob, 1000n * M);
    await join(ctx, ctx.alice, 300n, 600n * M, 600n * M);
    await join(ctx, ctx.bob, 250n, 500n * M, 500n * M);

    const success = await closeAndFinalize(ctx); // total 550 -> tier 2 @ 1.60
    expect(success).to.equal(true);
    expect(await ctx.cart.success()).to.equal(true);

    // Members decrypt their own payable/refund; nobody else's.
    expect(await memberField(ctx, ctx.alice, 3)).to.equal(480n * M); // 300 * 1.60
    expect(await memberField(ctx, ctx.alice, 4)).to.equal(120n * M);
    expect(await memberField(ctx, ctx.bob, 3)).to.equal(400n * M); // 250 * 1.60

    // Supplier decrypts the aggregate quantity only.
    const total = await fhevm.helpers.decryptUint64({
      euint64: await ctx.cart.totalQtyHandle(),
      contractAddress: await ctx.cart.getAddress(),
      userAddress: ctx.supplier.address,
    });
    expect(total).to.equal(550n);

    await (await ctx.cart.connect(ctx.alice).settle()).wait();
    await (await ctx.cart.connect(ctx.bob).settle()).wait();
    expect(await balanceOf(ctx, ctx.supplier)).to.equal(880n * M);
    expect(await balanceOf(ctx, ctx.alice)).to.equal(520n * M); // 1000 - 600 + 120
    expect(await balanceOf(ctx, ctx.bob)).to.equal(600n * M); // 1000 - 500 + 100
  });

  it("below threshold (199 units): success=false, full refunds, supplier gets nothing", async function () {
    const ctx = await deploy();
    await fund(ctx, ctx.alice, 1000n * M);
    await fund(ctx, ctx.bob, 1000n * M);
    await join(ctx, ctx.alice, 100n, 500n * M, 500n * M);
    await join(ctx, ctx.bob, 99n, 500n * M, 500n * M);

    expect(await closeAndFinalize(ctx)).to.equal(false);
    await (await ctx.cart.connect(ctx.alice).settle()).wait();
    await (await ctx.cart.connect(ctx.bob).settle()).wait();
    expect(await balanceOf(ctx, ctx.alice)).to.equal(1000n * M);
    expect(await balanceOf(ctx, ctx.bob)).to.equal(1000n * M);
  });

  it("tier boundaries 200 / 499 / 500 / 999 / 1000 select the right price", async function () {
    const cases: Array<[bigint, bigint]> = [
      [200n, PRICE1],
      [499n, PRICE1],
      [500n, PRICE2],
      [999n, PRICE2],
      [1000n, PRICE3],
    ];
    for (const [qty, price] of cases) {
      const ctx = await deploy();
      await fund(ctx, ctx.alice, 5000n * M);
      await join(ctx, ctx.alice, qty, 5000n * M, 5000n * M);
      expect(await closeAndFinalize(ctx), `qty ${qty}`).to.equal(true);
      expect(await memberField(ctx, ctx.alice, 3), `qty ${qty}`).to.equal(qty * price);
    }
  });

  it("one budget too low fails the whole round (all-or-nothing, no partial order)", async function () {
    const ctx = await deploy();
    await fund(ctx, ctx.alice, 1000n * M);
    await fund(ctx, ctx.bob, 1000n * M);
    // Total 300 -> tier 1 @ 2.00. Alice owes 400 but caps her budget at 399.
    await join(ctx, ctx.alice, 200n, 399n * M, 500n * M);
    await join(ctx, ctx.bob, 100n, 500n * M, 500n * M);

    expect(await closeAndFinalize(ctx)).to.equal(false);
    await (await ctx.cart.connect(ctx.alice).settle()).wait();
    await (await ctx.cart.connect(ctx.bob).settle()).wait();
    expect(await balanceOf(ctx, ctx.alice)).to.equal(1000n * M);
    expect(await balanceOf(ctx, ctx.bob)).to.equal(1000n * M);
  });

  it("deposit shortfall credits the actual transferred amount, not the requested one", async function () {
    const ctx = await deploy();
    await fund(ctx, ctx.alice, 100n * M); // balance 100, requests deposit 500
    await join(ctx, ctx.alice, 300n, 900n * M, 500n * M);

    // ERC-7984 transfers are all-or-nothing: requesting 500 against a 100
    // balance silently moves 0, so the escrowed deposit must read 0, never
    // the requested 500.
    expect(await memberField(ctx, ctx.alice, 2)).to.equal(0n);
    expect(await balanceOf(ctx, ctx.alice)).to.equal(100n * M);

    // Payable would be 300 * 2.00 = 600 > 0 escrowed, so the round fails
    // and settlement refunds exactly the actual escrowed amount: nothing.
    expect(await closeAndFinalize(ctx)).to.equal(false);
    await (await ctx.cart.connect(ctx.alice).settle()).wait();
    expect(await balanceOf(ctx, ctx.alice)).to.equal(100n * M);
  });

  it("out-of-bounds quantity is clamped to zero and cannot grief the round", async function () {
    const ctx = await deploy();
    await fund(ctx, ctx.alice, 1000n * M);
    await fund(ctx, ctx.bob, 1000n * M);
    await join(ctx, ctx.alice, 0n, 0n, 100n * M);
    await join(ctx, ctx.bob, 200n, 500n * M, 500n * M);

    expect(await closeAndFinalize(ctx)).to.equal(true);
    expect(await memberField(ctx, ctx.alice, 0)).to.equal(0n);
    await (await ctx.cart.connect(ctx.alice).settle()).wait();
    expect(await balanceOf(ctx, ctx.alice)).to.equal(1000n * M); // full refund
  });

  it("ACL: supplier and outsiders cannot decrypt member qty/budget; aggregate locked before success", async function () {
    const ctx = await deploy();
    await fund(ctx, ctx.alice, 1000n * M);
    await join(ctx, ctx.alice, 300n, 600n * M, 600n * M);

    const m = await ctx.cart.getMember(ctx.alice.address);
    const cartAddress = await ctx.cart.getAddress();
    // Owner can read her own values.
    expect(
      await fhevm.helpers.decryptUint64({
        euint64: m[0],
        contractAddress: cartAddress,
        userAddress: ctx.alice.address,
      }),
    ).to.equal(300n);
    // Supplier and outsider cannot read qty or budget.
    for (const who of [ctx.supplier, ctx.outsider, ctx.bob]) {
      await expectDecryptRejected(
        fhevm.helpers.decryptUint64({
          euint64: m[0],
          contractAddress: cartAddress,
          userAddress: who.address,
        }),
      );
      await expectDecryptRejected(
        fhevm.helpers.decryptUint64({
          euint64: m[1],
          contractAddress: cartAddress,
          userAddress: who.address,
        }),
      );
    }
    // Aggregate is not supplier-readable before a successful finalize.
    await expectDecryptRejected(
      fhevm.helpers.decryptUint64({
        euint64: await ctx.cart.totalQtyHandle(),
        contractAddress: cartAddress,
        userAddress: ctx.supplier.address,
      }),
    );
  });

  it("guards: double join, early settle, double settle, forged finalize, non-organizer close", async function () {
    const ctx = await deploy();
    await fund(ctx, ctx.alice, 1000n * M);
    await join(ctx, ctx.alice, 300n, 600n * M, 600n * M);

    await expect(join(ctx, ctx.alice, 1n, M, M)).to.be.rejectedWith(/AlreadyJoined/);
    await expect(ctx.cart.connect(ctx.alice).settle()).to.be.revertedWithCustomError(
      ctx.cart,
      "WrongState",
    );
    await expect(ctx.cart.connect(ctx.outsider).closeRound()).to.be.revertedWithCustomError(
      ctx.cart,
      "NotOrganizerOrDeadline",
    );

    await (await ctx.cart.closeRound()).wait();
    const { clearValue, checkSignaturesArgs } =
      await fhevm.helpers.decryptPublicBoolWithSignatures({
        ebool: await ctx.cart.successHandle(),
      });
    expect(clearValue).to.equal(true);
    // Forged cleartext (flip the bit, keep the proof) must not verify.
    const forged = ethers.AbiCoder.defaultAbiCoder().encode(["bool"], [false]);
    await expect(
      ctx.cart.finalize(
        checkSignaturesArgs.handlesList,
        forged,
        checkSignaturesArgs.decryptionProof,
      ),
    ).to.be.rejected;
    await (
      await ctx.cart.finalize(
        checkSignaturesArgs.handlesList,
        checkSignaturesArgs.abiEncodedCleartexts,
        checkSignaturesArgs.decryptionProof,
      )
    ).wait();

    await (await ctx.cart.connect(ctx.alice).settle()).wait();
    await expect(ctx.cart.connect(ctx.alice).settle()).to.be.revertedWithCustomError(
      ctx.cart,
      "AlreadySettled",
    );
    await expect(ctx.cart.connect(ctx.outsider).settle()).to.be.revertedWithCustomError(
      ctx.cart,
      "NotMember",
    );
  });
});
