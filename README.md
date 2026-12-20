<div align="center">

# QuietCart

**Confidential group bulk buying on BSC testnet, powered by Zama FHE.**

### Buy together. Reveal nothing.

**Encrypted quantities · encrypted budgets · 3 public tiers · 1 public bit · 0 orders revealed**

![QuietCart demo](qa/desktop-hero.png)

</div>

---

## What this is

QuietCart lets small shops buy together at wholesale prices without showing their hand to each other. Every member of a buying round submits an **encrypted quantity** and an **encrypted maximum budget**. The contract totals the round, works out which public price tier was reached, prices every member and checks every budget — all on ciphertext. Only one bit is ever decrypted publicly: whether the round succeeded. Settlement is net: each deposit covers that member's encrypted share and the surplus refunds; if the round fails, every deposit refunds in full.

The demo round is five shops buying 5 kg rice sacks from one supplier. Tiers are public — $4.80 per sack at 200+ sacks, $4.20 at 500+, $3.60 at 1,000+ — because the tier table is the supplier's offer. What stays private is each shop's quantity (its demand), its budget cap (its margin), and what it pays. The supplier learns only the aggregate quantity to fulfil, and only after a successful round.

> **Demo mode is simulated, and labelled as such on the page.** Encryption handles, tier computation and settlement in the frontend run in your browser; no wallet is required, no funds move, and there is no fake transaction hash. The wallet button is a placeholder that only requests an account and a switch to BSC testnet (chain 97); this frontend build is not wired to a deployed QuietCart contract and cannot send a transaction.

## How it works

1. **Join encrypted.** A member submits quantity, maximum budget and deposit as FHEVM encrypted inputs (`externalEuint64` with validity proofs), stored as `euint64` handles usable by the contract and decryptable only by that member.
2. **Compute blind.** On close, the contract runs `totalQty = FHE.add(...)` across members, tests thresholds with `FHE.ge` against 200 / 500 / 1,000, picks the tier price with `FHE.select`, prices each member with `FHE.mul(qty, price)`, and checks `FHE.le(pay, budget)` for everyone, combined with `FHE.and`. No division, no price oracle, no plaintext anywhere.
3. **Reveal one bit.** Only `success = tierReached AND allWithinBudget` is publicly decrypted, via a KMS-proof finalize call. On success, the supplier is granted decryption of the aggregate quantity for fulfilment; each member can decrypt only their own payable and refund. Individual quantities and budgets are never granted to anyone.
4. **Settle net.** Deposits in cUSDCMock, the confidential ERC-7984 token at `0xbD875FBC6048461f703691793049Da082CeF9e78` on BSC testnet (chain 97), cover each encrypted share; the difference refunds. Failure — tier missed, or any member's share above their cap — refunds every deposit in full. All-or-nothing, pull-based, no partial fills.

## What it's for

Group purchasing already exists wherever small retailers, farmers or workshops pool orders to reach wholesale tiers. The reason it stays informal — a chat group and a trusted organiser — is that the members are usually competitors. A public order book would tell every rival how much stock you move and how much margin you can give up. QuietCart removes the trusted organiser and the leak at the same time: the group gets the tier price, the supplier gets one aggregate order, and nobody's books open.

The same shape fits any threshold group buy where participants compete: restaurant ingredient pools, pharmacy purchasing groups, maker-space material orders, co-op fuel or feed buys.

## Run it

The frontend is static HTML, CSS and JavaScript with no build step and no dependencies.

```bash
cd frontend
python3 -m http.server 8788
# open http://localhost:8788
```

Opening `frontend/index.html` directly in a browser also works.

**Judge flow, three clicks.** Everything is prefilled (180 sacks, 800 cUSDC maximum budget, four other shops already in). Click **Join & encrypt my order**, then **Close round & compute tier**, then **Settle net**. The round lands in Tier 2 at $4.20 per sack: you pay 756 cUSDC of your 800 cUSDC deposit and 44 cUSDC refunds, while the other members stay encrypted throughout. To see the failure path, lower the maximum budget below 756 before joining — the round then fails all-or-nothing and the full deposit refunds.

## Honest limits

Membership is public: addresses, join timing and round participation are visible onchain. QuietCart hides amounts, not presence. The public tier also leaks a range — observers learn the aggregate fell in a band — and the supplier learns the exact aggregate after a successful round, because fulfilment requires it. In a small group, side knowledge can narrow down a rival's order, and nothing here resists colluding members comparing notes offchain.

Scope is deliberately small: one supplier, one round, up to ten members (the close loop prices every member under FHE, so gas caps group size), public tier table, `uint32` amounts. There is no shipping, dispute handling, partial fill or credit. Public decryption of the success bit is asynchronous through the gateway, so a production interface must handle waiting states that this simulation compresses into a click. Settlement uses the cUSDCMock testnet token only; the design is unaudited and must not hold live funds.

Finally, the frontend in this repository is a clearly labelled simulation of the contract design above, not a live client: handles are stand-ins, computation is local, and the wallet connection is a chain-97 placeholder that sends nothing.

---

<div align="center">

**The group gets the wholesale price. Nobody gets your numbers.**

Built with LLM assistance, as the track welcomes.

</div>
