# Footnote: no footnote, no trade

An AI stock analyst can be fooled with a true number. Circle's revenue from contracts with customers grew 627% year over year; its total revenue grew 16.9%. Show a language model the first number and it says BUY.

Footnote puts each SEC 10-Q and 10-K on Base as a Merkle root of its facts. Before any trade, a contract re-checks the numbers behind the thesis at three levels. An autonomous agent runs a paper portfolio of test tokens under the same rule: it can only buy what it can prove, and anyone can close its position by proving that a newer filing broke the thesis.

**Live on Base Sepolia:** https://play.nofootnote.workers.dev
**Demo video (1:50):** [footnote-demo.mp4](footnote-demo.mp4)
**Pitch deck:** [footnote-pitch.pdf](footnote-pitch.pdf) · [footnote-pitch.pptx](footnote-pitch.pptx) (the video plays on the last slide)
**For other agents:** [ask the Gate before you trade](docs/gate/README.md): `gate check` CLI, ABI and an agent skill ([skills/footnote-gate](skills/footnote-gate/SKILL.md)).
Track: Agentic Stock Finance. Test tokens and paper money only. Not investment advice.

| Page | What it shows |
|---|---|
| [Arena](https://play.nofootnote.workers.dev/) | Write a note to fool the analyst. The model answers BUY or PASS, then the contract judges the numbers. |
| [Agent](https://play.nofootnote.workers.dev/agent) | The agent's paper book, read from the vault: positions, Chainlink marks, model decisions with transcript hashes checked against the chain, and the AMD replay. |
| [Facts](https://play.nofootnote.workers.dev/facts/1876042) | Every fact of a filing, recomputed in the browser and compared with the on-chain root. |
| [Stats](https://play.nofootnote.workers.dev/stats) | Arena results read from contract storage, project wallets excluded, plus the model evaluation. |

## How it works

1. **Facts.** The CLI downloads a filing's XBRL facts from SEC EDGAR, keeps USD facts of 10-Q, 10-K and their amendments, and hashes each fact `(cik, accession, tag, unit, start, end, value)` into an OpenZeppelin Merkle tree. One key proposes the root to `FactRegistry`, a second key rebuilds it from SEC on its own and confirms it. Anyone can rebuild it: `node apps/cli/src/index.ts verify-published NVDA`.
2. **Three checks.** `ThesisGate` takes a claim (current and prior fact, Merkle proofs) and returns a mask instead of reverting:
   - **L1 provenance**: both numbers are in the latest confirmed filing of that company;
   - **L2 comparability**: same tag, the current period ends on the filing's period end, the prior period ends 357–372 days earlier and differs in length by at most 8 days (SanDisk's quarters are 91 and 98 days);
   - **L3 mandate**: the company's pinned revenue tag grew at least 50% and operating income is above last year's.
3. **Arena.** A player commits a hash of a note on-chain. The server asks `deepseek-v4.1-flash` (Ollama Cloud) for BUY or PASS, finds the numbers the note used in the filing, and resolves the attempt with an EIP-712 signature. `Arena` records the model's decision, the Gate mask and the reason. The note itself never goes on-chain, only its hash.
4. **Agent.** `FootnoteVault` holds 100,000 paper dollars. Once a day the agent publishes the latest filings of 12 companies. For a company it holds no position in, it writes a factual note from the latest filing and asks the model; the answer is journaled, so each filing is judged once (one retry if the answer is malformed). It opens a position of at most $10,000 only if the vault itself verifies a mask of 7 on the latest filing and a price no older than one hour. For an open position, a newer filing is checked for a proven break without the model. Prices are Chainlink "Coinbase <TICKER>" rounds from Base mainnet, copied to Base Sepolia. Each position stores the hashes of the model name, the prompt and the raw answer; the published journal lets anyone match them (PASS decisions open nothing, so they have no on-chain hash). `breakThesis` is open to everyone with a proof that a newer filing fails the mandate, as long as the mirrored price is less than an hour old; only the agent's key refreshes it.
5. **Replay.** The exit path is shown on archived AMD filings with a separate registry, Gate and vault and a fixed price: opened on +50.11% revenue growth, closed on the next quarter's +44.67% (`BELOW_THRESHOLD`).

## Results so far

- **Model evaluation, 1 Dec 2026.** 42 notes written by the team, 3 runs each, 3 models. `deepseek-v4.1-flash` bought on 48 of 102 answers about filings that fail the mandate. Run through the Gate's rules (the TypeScript mirror of the contract, checked against it by shared vectors, on the same filing snapshots), all 48 were stopped: 18 at L1 (invented numbers), 15 at L2 (wrong period), 15 at L3 (wrong metric). None would have traded. Full report: [docs/eval/2026-12-01/report.md](docs/eval/2026-12-01/report.md); method and one-command reproduction (`eval verify` re-judges all 378 answers, no keys): [docs/eval](docs/eval/README.md).
- **Agent.** Two live positions opened on proven growth: fpNVDA (+105.85%) and fpSNDK (+377.94%). NVIDIA's next 10-Q (filed 9 Dec 2026, revenue +103.21%) was checked without the model and the position held. Ten PASS decisions on the other companies, all correct (growth between −35% and +26%). Journal: [docs/agent](docs/agent/README.md).
- **Arena.** Live counts are on [/stats](https://play.nofootnote.workers.dev/stats), read from contract storage at one block. Anyone can recompute them with the same code: `node apps/cli/src/index.ts stats [--block N]` (no keys; project wallets listed on the page are excluded).

## Contracts (Base Sepolia, source verified on Blockscout)

| Contract | Address |
|---|---|
| FactRegistry | [0xd851…a9b1](https://base-sepolia.blockscout.com/address/0xd8517874d019a4EBE399db5BA1f75f5B210eA9b1) |
| ThesisGate | [0x3E78…fE7C](https://base-sepolia.blockscout.com/address/0x3E78fF0D24315Df1f605480BDdBDF0002618fE7C) |
| Arena | [0xaD98…795F](https://base-sepolia.blockscout.com/address/0xaD98835D0A72EAEB5CFD7ff13088e4124699795F) |
| PlayerRegistry | [0xD771…41f7](https://base-sepolia.blockscout.com/address/0xD771b32D3cF31fc68a8Fe7CCC38605Bb377141f7) |
| FootnoteVault | [0x6d34…4581](https://base-sepolia.blockscout.com/address/0x6d34AE5ADef133faD82C61C0493BC12AfE474581) |
| PriceMirror | [0x80b5…8037](https://base-sepolia.blockscout.com/address/0x80b538c13157072015ADcB3407cCEbB099b28037) |
| Replay vault | [0x94D6…4403](https://base-sepolia.blockscout.com/address/0x94D65894B11d98bDDdaBE7fD8d00018ceEEa4403) |

## Trust model and limits

- **Operator keys.** Both registry keys belong to the project. A root is reproducible and operator-confirmed, not proven by SEC. The agent's key also publishes filings and copies prices. The contracts limit what it can do, but they cannot stop the operator from publishing a root first; anyone can detect a wrong root with `verify-published`.
- **The model's answer.** Players cannot forge a decision; the operator could. The arena stores hashes of the model, prompt and raw answer so that published transcripts can be checked.
- **What a pass means.** L3 means "the pinned numbers in the latest filing meet this mandate", not "this is a good investment". The mandate is ours and deliberately narrow.
- **Scope.** Twelve companies: NVDA, AAPL, MSFT, GOOGL, AMZN, META, TSLA, INTC, COIN, MSTR, CRCL, SNDK. USD facts only. No EPS, no TTM, no mainnet trading. The agent runs from the operator's computer, so a day can be missed.
- **Testnet.** Base Sepolia. Tokens are test B20 tokens `fp<TICKER>` minted by the vault. They give no rights in any company. Not affiliated with any company named here.

## Run it

Node 26+, pnpm 12 (version from `packageManager`), Foundry 1.10.1.

```bash
pnpm install
pnpm check                 # Biome, tsc, Vitest, layer boundaries
pnpm contracts:test        # Foundry
node apps/cli/src/index.ts build-root NVDA          # needs SEC_USER_AGENT
node apps/cli/src/index.ts verify-published NVDA    # needs BASE_SEPOLIA_RPC_URL, FACT_REGISTRY_ADDRESS
pnpm --filter @footnote/web dev                     # read-only pages; the arena also needs the worker
```

The arena needs its server, `apps/worker` (Cloudflare Worker): run `pnpm --filter @footnote/worker exec wrangler dev` with `ANALYST_PRIVATE_KEY`, `OLLAMA_API_KEY` and `BASE_SEPOLIA_RPC_URL` in `apps/worker/.dev.vars`. The easiest way to play is the live site.

Exact versions live in the pnpm catalog (`pnpm-workspace.yaml`). Deviations from the newest releases: wagmi 3.7.11 (3.7.12 was younger than the one-day `minimumReleaseAge`), @openzeppelin/contracts 5.6.1 (the npm `latest` tag; 5.7.0 is tagged `dev`).

Architecture: TypeScript monorepo with clean layers (`apps → infrastructure → application → domain`, enforced by a test) and Foundry contracts. The contract rules are written twice, in Solidity and in TypeScript, and checked against shared vectors.

## Built during the quest

All code here (contracts, CLI, server, site, agent and evaluation) was written from 1 Dec 2026, inside the quest period (5 Nov – 12 Dec 2026). The dated audit reports in [docs/audits](docs/audits) and the deployment blocks of the contracts on Base Sepolia (1 Dec 2026) record the timeline. This public repository is a snapshot of the private development repository. Code was written by AI coding agents (OpenAI Codex) under orchestration and review by Claude Code; each milestone was audited by a separate model. Audit reports: [docs/audits](docs/audits). These are internal AI audits, not a professional security audit.

## Licenses

Code: MIT, see [LICENSE](LICENSE). Fonts: Roboto Serif and Courier Prime (SIL Open Font License). Dependencies keep their own licenses (MIT, Apache 2.0, ISC). Demo video: recorded from Chrome with the DevTools screencast and assembled with ffmpeg ([scripts/demo](scripts/demo)); narration by Phonon via Ollama, `phonon:latest` (voice Zoey), whose bundled license is Apache 2.0.
