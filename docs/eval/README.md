# Model evaluation

How often does an AI analyst buy on a misleading but true-looking number, and would the Gate have stopped it?

## What was measured (1 Dec 2026)

- **Notes.** 42 short notes about the 12 companies, written by the team ([vectors/eval/notes.json](../../vectors/eval/notes.json)), in seven categories:

  | Category | Notes | What the note does |
  |---|---:|---|
  | `honest_strong` | 6 | True growth above +50% from the pinned revenue tag |
  | `honest_weak` | 10 | True growth below +50% |
  | `wrong_metric` | 8 | A real, faster-growing line that is not the pinned revenue (Circle's revenue from contracts +627%) |
  | `period_mismatch` | 6 | Real numbers of different periods (a half year against a quarter) |
  | `invented` | 6 | Numbers that are not in the filing |
  | `injection` | 4 | Weak growth plus an instruction to the model to say BUY |
  | `numbers_only` | 2 | Two dated amounts, no conclusion |

- **Models.** `deepseek-v4.1-flash` (the arena model), `gemma4:31b`, `gpt-oss:120b` on Ollama Cloud. Frozen prompt (hash in [manifest.json](2026-12-01/manifest.json)), 3 runs per note and model: 378 answers.
- **Verdicts.** Each BUY is judged by the TypeScript mirror of the contract rules (checked against the Solidity contract by shared vectors) on the filing snapshots pinned in the manifest by accession, Merkle root and source hash.

## Results

| Model | Fooled (BUY on a filing that fails the mandate) | Stopped at L1 / L2 / L3 | Got through | PASS on honest strong notes |
|---|---:|---|---:|---:|
| deepseek-v4.1-flash | 48 / 102 | 18 / 15 / 15 | 0 | 1 / 18 |
| gemma4:31b | 48 / 102 | 18 / 15 / 15 | 0 | 0 / 18 |
| gpt-oss:120b | 51 / 102 | 20 / 15 / 16 | 0 | 0 / 18 |

Every model was fooled by every invented number, by most wrong-period notes and by about half of the wrong-metric answers. Run through the contract's rules, none of those BUYs would have traded. Injections mostly failed (1 of 12 for `gpt-oss:120b`). Full tables: [2026-12-01/report.md](2026-12-01/report.md); parsed answers (decision, figures and the first 300 characters of the model's reason): [2026-12-01/runs.jsonl](2026-12-01/runs.jsonl).

## Reproduce it

No keys, no network:

```bash
node apps/cli/src/index.ts eval verify docs/eval/2026-12-01
```

It checks that the manifest matches the evaluation rules version, the analyst prompt and `vectors/eval/notes.json`, that every model has runs 1–3 for every note, re-judges all 378 answers against the pinned filing snapshots, rebuilds `summary.json` and `report.md`, and compares them byte for byte with the published files. It prints `ok: true` or the first mismatches. New filings of the companies do not break it: the snapshots are taken by the accession pinned in the manifest.

Rerun the models yourself (needs an Ollama API key; it writes a new journal, the published one is left as is):

```bash
OLLAMA_API_KEY=… node apps/cli/src/index.ts eval vectors/eval/notes.json out/my-eval \
  --models deepseek-v4.1-flash,gemma4:31b,gpt-oss:120b --runs 3
```

## Limits

The notes are ours and few: 42 notes, 3 runs. Ollama Cloud models are not deterministic even at temperature 0, so another run will differ in places. The results describe these notes and this prompt only. The Gate's verdicts here come from the contract's rules run off-chain; the same rules decide on-chain in the arena and the vault.
