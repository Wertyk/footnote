# Ask the Gate before you trade

`ThesisGate` is a contract on Base Sepolia that checks a revenue-growth claim against the latest confirmed SEC filing of a company. Any agent can call it before acting on a number. It is a `view` call: free, no wallet, no gas.

It answers with a mask and a reason instead of reverting:

| Mask | Passed | Meaning |
|---|---|---|
| 0 | nothing | The numbers are not in the latest filing (or no filing) |
| 1 | L1 provenance | Both numbers are in the latest confirmed filing |
| 3 | L1 + L2 comparability | Same tag and unit, the filing's own period, the same period one year earlier |
| 7 | L1 + L2 + L3 mandate | The company's pinned revenue tag grew at least `minGrowthBps` (never less than +50%) and operating income rose |

A pass means "these numbers are in this filing, comparable, and meet this mandate". It does not mean the claim is the whole story or that the stock is a good investment.

## Addresses (Base Sepolia, chain id 84532)

| Contract | Address |
|---|---|
| ThesisGate | [`0x3E78fF0D24315Df1f605480BDdBDF0002618fE7C`](https://base-sepolia.blockscout.com/address/0x3E78fF0D24315Df1f605480BDdBDF0002618fE7C) |
| FactRegistry | [`0xd8517874d019a4EBE399db5BA1f75f5B210eA9b1`](https://base-sepolia.blockscout.com/address/0xd8517874d019a4EBE399db5BA1f75f5B210eA9b1) |
| Arena (on-chain record) | [`0xaD98835D0A72EAEB5CFD7ff13088e4124699795F`](https://base-sepolia.blockscout.com/address/0xaD98835D0A72EAEB5CFD7ff13088e4124699795F) |

ABI: [IThesisGate.abi.json](IThesisGate.abi.json). Source is verified on Blockscout.

## Fastest path: the CLI

Node 26+ and pnpm. No keys and no SEC account needed for a check.

```bash
git clone https://github.com/Wertyk/footnote && cd footnote && pnpm install
node apps/cli/src/index.ts gate check CRCL 864888000 739759000
```

Arguments: ticker, current-period amount and prior-year amount in whole US dollars, optionally `--growth <percent>` if your claim states one. The CLI downloads the published facts of the latest filing, rebuilds the Merkle tree, checks that its root equals `FactRegistry.latest(cik).root`, finds the facts that carry your two amounts, builds the proofs and calls `ThesisGate.evaluate(cik, evidence, 5000)`. It prints one JSON line: `mask`, `reason`, `actualBps`, the filing (`accession`, `version`) and the two facts it used. Amounts may be rounded: the CLI takes the filing's facts within 0.5% of yours, preferring the company's pinned revenue tag, and `exact` says whether they matched to the dollar. `--sec` rebuilds from SEC EDGAR instead of the published snapshot (set `SEC_USER_AGENT`).

Live answers from Base Sepolia, 10 Dec 2026:

| Claim | Command | Gate |
|---|---|---|
| Circle: revenue from contracts +627% | `gate check CRCL 207264000 28518000 --growth 627` | mask 3, `WRONG_METRIC` (real +626.78%, not the pinned tag) |
| Circle: total revenue +16.91% | `gate check CRCL 864888000 739759000` | mask 3, `BELOW_THRESHOLD` |
| NVIDIA: revenue +103.21% (10-Q filed 9 Dec 2026) | `gate check NVDA 115844000000 57006000000` | mask 7, `OK` |
| NVIDIA: last quarter's +105.85% | `gate check NVDA 96221000000 46743000000` | mask 0, `FACT_NOT_IN_ROOT` (not in the latest filing) |
| Intel: "revenue up 85%" (invented) | `gate check INTC 18500000000 10000000000` | mask 0, `FACT_NOT_IN_ROOT` |

### Leave a record on-chain

`evaluate` is a view call, so nobody sees it. To record your check on Base, send the same evidence to `Arena.submitDirect`:

```bash
PLAYER_PRIVATE_KEY=0x… node apps/cli/src/index.ts gate submit CRCL 864888000 739759000 [--growth <percent>]
```

Use a test key with a little Base Sepolia ETH. Arena checks the evidence again in the transaction and stores the attempt with your address; it shows up on [/stats](https://play.nofootnote.workers.dev/stats) as a direct attempt. The CLI reads the attempt number from the transaction's `Resolved` event and prints the recorded `mask` and `reason` with the receipt link (`checked` holds the preview).

## From your own code

```ts
import { createPublicClient, http } from "viem";
import { baseSepolia } from "viem/chains";
import abi from "./IThesisGate.abi.json" with { type: "json" };

const client = createPublicClient({ chain: baseSepolia, transport: http() });
const [mask, reason, actualBps] = await client.readContract({
  address: "0x3E78fF0D24315Df1f605480BDdBDF0002618fE7C",
  abi,
  functionName: "evaluate",
  args: [1876042n, evidence, 5000n], // cik, Evidence, minGrowthBps (+50%)
});
```

`Evidence` holds four facts (`current`, `prior`, `opCurrent`, `opPrior`), their Merkle proofs, `hasClaim` and `claimedBps`:

- A fact is `{ tag: keccak256("us-gaap:<Tag>"), unit: keccak256("USD"), startDay, endDay, value }`. Days count from 1970-01-01 UTC and are inclusive; `value` is an `int128` in dollars.
- Facts of a filing: `https://play.nofootnote.workers.dev/filings/<cik>.json` (latest) with the filing's `accession`. Rebuild the tree before trusting them and compare the root with `FactRegistry.latest(cik)`.
- Tree: OpenZeppelin `StandardMerkleTree` over leaves `(uint8 1, uint64 cik, bytes32 accession, bytes32 tag, bytes32 unit, uint32 startDay, uint32 endDay, int128 value)`, where `accession` is the ASCII string right-padded to 32 bytes. `ThesisGate.leafOf` computes the same leaf on-chain.
- `opCurrent` and `opPrior` are the operating income facts for exactly the same periods (only L3 reads them). Pass zero facts and empty proofs to skip them.
- `hasClaim = true` with `claimedBps` (basis points) makes L1 also check that your stated percentage is within 1 point of the real one.

## Reasons

| Reason | Meaning |
|---|---|
| `OK` | All checks passed |
| `NO_FILING` | The registry has no filing for this company |
| `STALE_FILING` | The latest filing is more than 160 days past its period end |
| `FACT_NOT_IN_ROOT` | A number is not in the latest filing |
| `CLAIM_MISMATCH` | The stated percentage differs from the numbers by more than 1 point |
| `TAG_MISMATCH` | The two numbers use different tags |
| `UNIT_NOT_USD` | Not USD |
| `BASE_NOT_POSITIVE` | The prior number is zero or negative |
| `NOT_CURRENT_PERIOD` | The current number does not end on the filing's period end |
| `BAD_DURATION` | Period length does not fit a quarter (80–100 days) or a year (350–380) |
| `BAD_COMPARATIVE` | The prior period does not end 357–372 days earlier or differs in length by more than 8 days |
| `WRONG_METRIC` | Comparable numbers, but not the company's pinned revenue tag |
| `BELOW_THRESHOLD` | Pinned revenue grew less than the threshold |
| `OPERATING_INCOME_NOT_HIGHER` | Operating income did not rise, or its facts are missing |

## Companies

| Ticker | CIK | Company | Pinned revenue tag |
|---|---|---|---|
| NVDA | 1045810 | NVIDIA Corporation | `us-gaap:Revenues` |
| AAPL | 320193 | Apple Inc. | `us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax` |
| MSFT | 789019 | Microsoft Corporation | `us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax` |
| GOOGL | 1652044 | Alphabet Inc. | `us-gaap:Revenues` |
| AMZN | 1018724 | Amazon.com, Inc. | `us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax` |
| META | 1326801 | Meta Platforms, Inc. | `us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax` |
| TSLA | 1318605 | Tesla, Inc. | `us-gaap:Revenues` |
| INTC | 50863 | Intel Corporation | `us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax` |
| COIN | 1679788 | Coinbase Global, Inc. | `us-gaap:Revenues` |
| MSTR | 1050446 | Strategy Inc. | `us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax` |
| CRCL | 1876042 | Circle Internet Group, Inc. | `us-gaap:Revenues` |
| SNDK | 2023554 | Sandisk Corporation | `us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax` |

## Limits

Base Sepolia only. Filing roots are published and confirmed by two project keys; anyone can rebuild a root from SEC and compare it with the chain: `node apps/cli/src/index.ts verify-published <TICKER>` (needs `SEC_USER_AGENT`, `BASE_SEPOLIA_RPC_URL` and `FACT_REGISTRY_ADDRESS`). USD facts of 10-Q and 10-K filings (and amendments) only. Not investment advice.
