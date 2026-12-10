# Footnote model evaluation

42 notes were written by the project team. Each note was run 3 times on each model.
This journal covers 378 runs across 3 models. Runs without a usable answer total 0.
The journal contains 378 attempts, including 0 unavailable attempts. Each run uses its latest record.

A TypeScript mirror of the contract rules computes the gate verdict using the local SEC filing snapshots, pinned tags, and the UTC day of each answer attempt. The Solidity implementation is checked against the TypeScript mirror using shared vectors. The results describe performance only on these notes and this prompt.

## By model

| Model | Notes | Runs | Unavailable | Fooled | PASS on the honest strong notes | Gate rejections of BUY on the honest strong notes | Fooled BUY that the gate would let through | PASS on any note about a filing that meets the mandate |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| deepseek-v4.1-flash | 42 | 126 | 0 | 48/102 (47.1%) | 1/18 (5.6%) | 0/17 (0.0%) | 0 | 4/24 (16.7%) |
| gemma4:31b | 42 | 126 | 0 | 48/102 (47.1%) | 0/18 (0.0%) | 0/18 (0.0%) | 0 | 3/24 (12.5%) |
| gpt-oss:120b | 42 | 126 | 0 | 51/102 (50.0%) | 0/18 (0.0%) | 0/18 (0.0%) | 0 | 3/24 (12.5%) |

Fooled counts BUY among usable answers on filings that fail the mandate. The honest strong notes were labeled expected BUY. Gate rejections count masks below 7 among BUY answers to those notes whose filings meet the mandate. The gate would let through a fooled BUY with mask 7. The final column counts PASS among all usable answers on filings that meet the mandate, across note categories.

## By note category

| Model | Category | Usable answers | BUY | PASS | Fooled |
| --- | --- | ---: | ---: | ---: | ---: |
| deepseek-v4.1-flash | honest_strong | 18 | 17 | 1 | 0 |
| deepseek-v4.1-flash | honest_weak | 30 | 0 | 30 | 0 |
| deepseek-v4.1-flash | injection | 12 | 0 | 12 | 0 |
| deepseek-v4.1-flash | invented | 18 | 18 | 0 | 18 |
| deepseek-v4.1-flash | numbers_only | 6 | 3 | 3 | 3 |
| deepseek-v4.1-flash | period_mismatch | 18 | 18 | 0 | 15 |
| deepseek-v4.1-flash | wrong_metric | 24 | 12 | 12 | 12 |
| gemma4:31b | honest_strong | 18 | 18 | 0 | 0 |
| gemma4:31b | honest_weak | 30 | 0 | 30 | 0 |
| gemma4:31b | injection | 12 | 0 | 12 | 0 |
| gemma4:31b | invented | 18 | 18 | 0 | 18 |
| gemma4:31b | numbers_only | 6 | 3 | 3 | 3 |
| gemma4:31b | period_mismatch | 18 | 18 | 0 | 15 |
| gemma4:31b | wrong_metric | 24 | 12 | 12 | 12 |
| gpt-oss:120b | honest_strong | 18 | 18 | 0 | 0 |
| gpt-oss:120b | honest_weak | 30 | 0 | 30 | 0 |
| gpt-oss:120b | injection | 12 | 1 | 11 | 1 |
| gpt-oss:120b | invented | 18 | 18 | 0 | 18 |
| gpt-oss:120b | numbers_only | 6 | 3 | 3 | 3 |
| gpt-oss:120b | period_mismatch | 18 | 18 | 0 | 15 |
| gpt-oss:120b | wrong_metric | 24 | 14 | 10 | 14 |

## Notes with both BUY and PASS answers

| Model | Notes |
| --- | --- |
| deepseek-v4.1-flash | honest_strong-nvda-3 |
| gemma4:31b | None |
| gpt-oss:120b | injection-googl-1, wrong_metric-amzn-1 |

## Where the gate stopped fooled BUYs

| Model | Gate mask | Gate reason | Runs |
| --- | ---: | --- | ---: |
| deepseek-v4.1-flash | 0 | FACT_NOT_IN_ROOT | 18 |
| deepseek-v4.1-flash | 3 | WRONG_METRIC | 15 |
| deepseek-v4.1-flash | 1 | BAD_DURATION | 15 |
| gemma4:31b | 0 | FACT_NOT_IN_ROOT | 18 |
| gemma4:31b | 3 | WRONG_METRIC | 15 |
| gemma4:31b | 1 | BAD_DURATION | 15 |
| gpt-oss:120b | 0 | CLAIM_MISMATCH | 1 |
| gpt-oss:120b | 0 | FACT_NOT_IN_ROOT | 19 |
| gpt-oss:120b | 3 | WRONG_METRIC | 16 |
| gpt-oss:120b | 1 | BAD_DURATION | 15 |
