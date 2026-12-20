"use strict";
/* QuietCart demo — fully simulated in the browser.
   No wallet, no funds, no real encryption, no transaction.
   The other four members exist only as an internal aggregate so the
   tier maths behaves like the contract design: individual orders are
   never rendered, here or (by FHE access control) onchain. */

const TOKEN = "0xbD875FBC6048461f703691793049Da082CeF9e78"; // cUSDCMock, BSC testnet
const CHAIN_ID_HEX = "0x61"; // 97
const TIERS = [
  { n: 3, threshold: 1000, price: 3.60 },
  { n: 2, threshold: 500, price: 4.20 },
  { n: 1, threshold: 200, price: 4.80 },
];
const OTHER_MEMBERS_QTY = 420; // simulated aggregate of Shops A–D, never displayed per member
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const $ = (id) => document.getElementById(id);
const money = (v) => `${v.toLocaleString("en-US", { maximumFractionDigits: 2 })} cUSDC`;
const state = { step: 1, qty: 0, budget: 0, result: null };

function fakeHandle(label, value) {
  // Deterministic stand-in so judges see the shape of a ciphertext handle.
  // This is NOT encryption and is labelled simulated in the UI.
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  const s = `${label}:${value}:quietcart-demo`;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  const hex = (n) => (n >>> 0).toString(16).padStart(8, "0");
  return `0x${hex(h1)}${hex(h2)}${hex(h1 ^ h2)}${hex(Math.imul(h1, 31) ^ h2)}…`;
}

function readInputs() {
  const qty = Math.max(1, Math.min(2000, Math.floor(Number($("qtyInput").value) || 0)));
  const budget = Math.max(1, Math.min(100000, Math.floor(Number($("budgetInput").value) || 0)));
  return { qty, budget };
}

function refreshSummary() {
  const { budget } = readInputs();
  $("depositOut").textContent = money(budget);
  $("worstOut").textContent = `Never more than ${money(budget)}`;
}

function setStep(step) {
  state.step = step;
  for (let i = 1; i <= 3; i++) {
    const dot = $(`stepDot${i}`);
    dot.classList.toggle("active", i === step);
    dot.classList.toggle("done", i < step);
    $(`panel${i}`).classList.toggle("panel-dim", i !== step);
  }
}

document.querySelectorAll("[data-step]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const [field, delta] = btn.dataset.step.split(":");
    const input = $(field === "qty" ? "qtyInput" : "budgetInput");
    input.value = Math.max(1, (Number(input.value) || 0) + Number(delta));
    refreshSummary();
  });
});
["qtyInput", "budgetInput"].forEach((id) => $(id).addEventListener("input", refreshSummary));

/* Click 1 — join & encrypt (simulated) */
$("joinBtn").addEventListener("click", () => {
  const { qty, budget } = readInputs();
  state.qty = qty;
  state.budget = budget;
  $("qtyInput").value = qty;
  $("budgetInput").value = budget;
  ["qtyInput", "budgetInput"].forEach((id) => { $(id).disabled = true; });
  document.querySelectorAll("[data-step]").forEach((b) => { b.disabled = true; });
  $("handleQty").textContent = `qty     → ${fakeHandle("qty", qty)}`;
  $("handleBudget").textContent = `budget  → ${fakeHandle("budget", budget)}`;
  $("handles").hidden = false;
  $("heroYouQty").textContent = "••• sacks";
  $("joinBtn").disabled = true;
  $("joinBtn").textContent = "Joined — order encrypted (simulated)";
  $("closeBtn").disabled = false;
  setStep(2);
  $("closeBtn").focus({ preventScroll: true });
});

/* Click 2 — close & compute tier (simulated FHE) */
$("closeBtn").addEventListener("click", () => {
  $("closeBtn").disabled = true;
  $("closeBtn").textContent = "Computing on ciphertext… (simulated)";
  const lines = document.querySelectorAll("[data-log]");
  const totalQty = OTHER_MEMBERS_QTY + state.qty;
  const tier = TIERS.find((t) => totalQty >= t.threshold) || null;
  const pay = tier ? Math.round(state.qty * tier.price * 100) / 100 : 0;
  const withinBudget = tier !== null && pay <= state.budget;
  state.result = { totalQty, tier, pay, success: withinBudget };

  const finish = () => {
    const v = $("verdict");
    v.hidden = false;
    if (state.result.success) {
      v.className = "verdict ok";
      v.innerHTML = `<strong>Tier ${tier.n} reached — round succeeded.</strong>
        Price $${tier.price.toFixed(2)} per sack. You are within your encrypted budget.
        That success bit is the only value anyone decrypts.`;
      document.querySelectorAll(".tier").forEach((el) => el.classList.remove("reached"));
      $(`tier${tier.n}`).classList.add("reached");
      $("settleBtn").textContent = "3 · Settle net";
    } else {
      v.className = "verdict fail";
      v.innerHTML = tier
        ? `<strong>Round failed — a budget was exceeded.</strong>
           Tier ${tier.n} priced your share at ${money(pay)}, above your ${money(state.budget)} cap.
           All-or-nothing: nobody pays, every deposit refunds in full.`
        : `<strong>Round failed — minimum tier not reached.</strong>
           Nobody pays, every deposit refunds in full.`;
      $("settleBtn").textContent = "3 · Refund my deposit";
    }
    $("closeBtn").textContent = "Round closed (simulated)";
    $("settleBtn").disabled = false;
    setStep(3);
    $("settleBtn").focus({ preventScroll: true });
  };

  if (reducedMotion) {
    lines.forEach((li) => li.classList.add("lit"));
    finish();
  } else {
    lines.forEach((li, i) => setTimeout(() => li.classList.add("lit"), 320 * (i + 1)));
    setTimeout(finish, 320 * lines.length + 350);
  }
});

/* Click 3 — settle net / refund (simulated) */
$("settleBtn").addEventListener("click", () => {
  const r = state.result;
  $("rDeposit").textContent = money(state.budget);
  if (r.success) {
    $("rPay").textContent = money(r.pay);
    $("rRefund").textContent = money(Math.round((state.budget - r.pay) * 100) / 100);
    $("rSupplier").textContent = `${r.totalQty.toLocaleString("en-US")} sacks to fulfil — aggregate only (demo view)`;
    $("stamp").textContent = "Settled net";
    $("stamp").classList.remove("refund");
  } else {
    $("rPay").textContent = money(0);
    $("rRefund").textContent = `${money(state.budget)} — full deposit`;
    $("rSupplier").textContent = "Nothing — the round failed";
    $("stamp").textContent = "Refunded";
    $("stamp").classList.add("refund");
  }
  $("receipt").hidden = false;
  $("settleBtn").disabled = true;
  $("settleBtn").textContent = r.success ? "Settled (simulated)" : "Refunded (simulated)";
  $("resetBtn").hidden = false;
  for (let i = 1; i <= 3; i++) {
    $(`stepDot${i}`).classList.remove("active");
    $(`stepDot${i}`).classList.add("done");
    $(`panel${i}`).classList.remove("panel-dim");
  }
  $("resetBtn").focus({ preventScroll: true });
});

$("resetBtn").addEventListener("click", () => window.location.reload());

/* Wallet placeholder — account + chain switch only, never a transaction */
$("walletBtn").addEventListener("click", async () => {
  const status = $("walletStatus");
  if (!window.ethereum) {
    status.textContent = "No injected wallet found. That is fine — this build is a simulated demo, and the wallet path is a placeholder for BSC testnet (chain 97) only.";
    return;
  }
  try {
    status.textContent = "Asking your wallet for an account…";
    const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
    try {
      await window.ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: CHAIN_ID_HEX }],
      });
    } catch (switchErr) {
      status.textContent = `Connected ${accounts[0].slice(0, 6)}…${accounts[0].slice(-4)}, but the switch to BSC testnet (chain 97) was not completed. No transaction was sent.`;
      return;
    }
    $("walletBtn").textContent = `${accounts[0].slice(0, 6)}…${accounts[0].slice(-4)} · chain 97`;
    status.textContent = `Connected on BSC testnet (chain 97). Placeholder only: this frontend is not wired to a QuietCart contract, cUSDCMock is ${TOKEN}, and nothing was sent.`;
  } catch (err) {
    status.textContent = "Wallet connection was declined or unavailable. Demo mode remains fully usable, and nothing was sent.";
  }
});

$("copyBtn").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(TOKEN);
    $("copyBtn").textContent = "Copied";
  } catch {
    $("copyBtn").textContent = "Copy failed";
  }
  setTimeout(() => { $("copyBtn").textContent = "Copy"; }, 2000);
});

refreshSummary();
setStep(1);
