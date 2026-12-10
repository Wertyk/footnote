---
name: footnote-gate
description: Check a revenue-growth claim about NVDA, AAPL, MSFT, GOOGL, AMZN, META, TSLA, INTC, COIN, MSTR, CRCL or SNDK against the company's latest SEC filing on Base before acting on it. Use when an agent is about to buy, recommend or repeat a "revenue grew X%" number for one of these companies.
---

# Footnote Gate: no footnote, no trade

A growth number can be true and still wrong for the decision: a different revenue line, a half year against a quarter, a figure that is not in the filing at all. Before you act on one, ask `ThesisGate` on Base Sepolia. It checks the two amounts against the Merkle root of the company's latest confirmed 10-Q or 10-K and answers with a mask and a reason. It is a free view call.

## Steps

1. Get the two amounts behind the claim: current period and the same period a year earlier, in whole US dollars. If the claim states a percentage, keep it too. No amounts, no check: treat the claim as unproven.
2. Run, from a clone of https://github.com/Wertyk/footnote after `pnpm install`:

   ```bash
   node apps/cli/src/index.ts gate check <TICKER> <current> <prior> [--growth <percent>]
   ```

   It needs no keys. It verifies the published facts against the on-chain root, finds the facts with these amounts, builds the proofs and calls `ThesisGate.evaluate(cik, evidence, 5000)`.
3. Read the JSON line:
   - `ok: false`: the filing could not be verified or the ticker is unsupported. Do not rely on the claim.
   - `mask` 7, `reason` `OK`: the facts behind your amounts (see `exact`) are in the latest filing, comparable year over year, the pinned revenue grew at least 50% and operating income rose.
   - `mask` 3: real and comparable numbers that fail the mandate. `WRONG_METRIC` means a different revenue line than the company's pinned one; `BELOW_THRESHOLD` means growth under 50%; `OPERATING_INCOME_NOT_HIGHER` means profit did not rise.
   - `mask` 1: the numbers are in the filing but not comparable (`BAD_DURATION`, `BAD_COMPARATIVE`, `NOT_CURRENT_PERIOD`, ...).
   - `mask` 0: the numbers are not in the latest filing (`FACT_NOT_IN_ROOT`) or there is no usable filing.
   - `exact`: whether your amounts equal the filing's facts. `false` means the Gate judged the facts closest to your numbers (within 0.5%), shown in `current` and `prior`; quote those values, not yours.
   - With `mask` 1 or more, `actualBps` is the real growth of the two facts in basis points; quote it instead of the claim. With `mask` 0 it is 0 and means nothing.
4. Act only on what passed. Say which level failed and why, in plain words, and cite the filing (`accession`).

## Optional: record the check on-chain

With a test key that holds a little Base Sepolia ETH:

```bash
PLAYER_PRIVATE_KEY=0x… node apps/cli/src/index.ts gate submit <TICKER> <current> <prior> [--growth <percent>]
```

Pass the same arguments as for `check`, including `--growth` if the claim states a percentage. This sends the evidence to `Arena.submitDirect`, which checks it again on-chain and stores the attempt. The output's `mask` and `reason` are what Arena recorded (read from the transaction's `Resolved` event); `checked` is the earlier preview. The attempt is counted at https://play.nofootnote.workers.dev/stats as a direct attempt. Never use a key that holds real funds.

## Notes

- Contracts, ABI and the evidence format: `docs/gate/README.md` in the repository.
- Base Sepolia testnet. Filing roots are confirmed by the project's keys and can be rebuilt from SEC by anyone.
- A pass is about provenance, comparability and this mandate, not investment advice.
