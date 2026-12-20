import { network } from "hardhat";

// QuietCart deployment to BSC testnet (chain 97) against the real
// cUSDCMock ERC-7984 token. This script is NOT run as part of the build;
// it requires PRIVATE_KEY (and optionally SUPPLIER_ADDRESS / prices /
// ROUND_DURATION_SECONDS) in the environment at deploy time.
const CUSDC_MOCK_BSC_TESTNET = "0xbD875FBC6048461f703691793049Da082CeF9e78";

async function main() {
  const { ethers } = await network.connect();
  const net = await ethers.provider.getNetwork();
  if (net.chainId !== 97n) {
    throw new Error(`Refusing to deploy: expected BSC testnet chainId 97, got ${net.chainId}`);
  }
  const [deployer] = await ethers.getSigners();
  if (!deployer) {
    throw new Error("No deployer account: set PRIVATE_KEY in the environment (never commit it).");
  }

  const supplier = process.env.SUPPLIER_ADDRESS ?? deployer.address;
  // Unit prices in cUSDC base units (6 decimals): 4.80 / 4.20 / 3.60 per unit.
  const price1 = BigInt(process.env.PRICE1 ?? "4800000");
  const price2 = BigInt(process.env.PRICE2 ?? "4200000");
  const price3 = BigInt(process.env.PRICE3 ?? "3600000");
  const duration = Number(process.env.ROUND_DURATION_SECONDS ?? "604800"); // 7 days
  const deadline = Math.floor(Date.now() / 1000) + duration;

  const quietCart = await ethers.deployContract("QuietCart", [
    CUSDC_MOCK_BSC_TESTNET,
    supplier,
    price1,
    price2,
    price3,
    deadline,
  ]);
  await quietCart.waitForDeployment();

  console.log("QuietCart deployed:", await quietCart.getAddress());
  console.log("  chainId:  97 (BSC testnet)");
  console.log("  token:    ", CUSDC_MOCK_BSC_TESTNET, "(cUSDCMock ERC-7984)");
  console.log("  supplier: ", supplier);
  console.log("  prices:   ", price1.toString(), price2.toString(), price3.toString());
  console.log("  deadline: ", deadline);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
