# Журнал агента

Сеть Base Sepolia, деньги бумажные, токены `fp<тикер>` тестовые. Реальные акции не покупались.

`decisions.jsonl`: по строке на решение модели. Для решений, открывших позицию, хеши `modelId`, `promptId` и `transcript` (keccak256 от UTF-8) записаны в позиции хранилища, и текст сверяется с сетью; страница /agent показывает решение из сырого ответа `transcript`. У решений PASS позиции нет, их можно сверить только с отчётом. Ручной тик запускайте с тем же журналом: `agent tick --journal .agent/decisions.jsonl`, иначе его решения не попадут в публикуемый журнал.

## Живой портфель, 01.12.2026 UTC

Хранилище [0x6d34…4581](https://base-sepolia.blockscout.com/address/0x6d34AE5ADef133faD82C61C0493BC12AfE474581), зеркало цен [0x80b5…8037](https://base-sepolia.blockscout.com/address/0x80b538c13157072015ADcB3407cCEbB099b28037).

| Позиция | Отчёт | Рост выручки | Цена входа | Сделка |
|---|---|---|---|---|
| 1, fpNVDA | `0001045810-26-000075` | +105,85% | 155,60 | [0x95d2…38f5](https://base-sepolia.blockscout.com/tx/0x95d20133a90f6efaef88ee9f21660535fd4f8183a7fed3e0bc47a4ea60c038f5) |
| 2, fpSNDK | `0001628280-26-068601` | +377,94% | 722,80 | [0x6cd3…8a89](https://base-sepolia.blockscout.com/tx/0x6cd33f179ca9f0868fa20a3d2a2eed6b4557d075e11d876b731d208018bc8a89) |

Размер каждой покупки: 10 000 бумажных долларов из 100 000. Цена копируется из фида Chainlink в Base mainnet и проверяется командой `agent verify-price`.

02.12.2026 в хранилище внесены остальные 10 компаний. Модель оценила их отчёты: 10 решений PASS, все верны (рост выручки от −35% до +26% при пороге 50%). Страница портфеля: https://play.nofootnote.workers.dev/agent.

10.12.2026 UTC: новый 10-Q NVIDIA `0001045810-26-000101` (квартал по 25.10.2026, подан 09.12 после NT 10-Q от 04.12).
Записан в FactRegistry ([0x416e…e027](https://base-sepolia.blockscout.com/tx/0x416e42cd5bab57731e2966f700357e4735570b51ab5ee64c17fff545bb7ce027))
и подтверждён вторым ключом ([0x61f5…2762](https://base-sepolia.blockscout.com/tx/0x61f5a433801611f92ce8fa48688bbcc00d3b1a0498811faf217317ebadb82762)).
Позиция открыта, поэтому модель не спрашивали: тик проверил отчёт на нарушение тезиса и оставил позицию (`HELD`,
`THESIS_HOLDS`). Выручка 115 844 млн против 57 006 млн, +103,21%; операционная прибыль 77 520 млн против 36 010 млн.

## Ежедневный запуск

Агент работает раз в день на Mac оператора через launchd (`com.footnote.agent-daily`, 19:30 MSK = 16:30 UTC, рынок США открыт). Пропущенный из-за сна запуск launchd выполняет после пробуждения.

1. `propose all`, затем `confirm all` вторым ключом: новые отчёты SEC попадают в FactRegistry.
2. `snapshot all`: снимки фактов для сайта.
3. `agent tick`: решение модели по новому отчёту, покупка или выход по доказательству.

- Установка и обновление кода прогона: `scripts/install-agent-daily.sh` (код в `.worktrees/agent-runner` на `origin/main`).
- Журнал, снимки и логи: `.agent/` в корне репозитория, вне git. Итог последнего прогона: `.agent/last-run.json`.
- При сделке, новом отчёте или ошибке приходит уведомление macOS. Перенос журнала и снимков на сайт: `scripts/publish-agent-data.sh`, затем коммит и деплой.
- Запустить сейчас: `launchctl kickstart gui/$(id -u)/com.footnote.agent-daily`. Снять: `launchctl bootout gui/$(id -u)/com.footnote.agent-daily`.

## Replay AMD, 01.12.2026 UTC

Архивный прогон на отдельных реестре, gate и хранилище. Отчёты и цифры настоящие, из SEC. Порядок событий наш, цена фиксированная (100), модель не участвовала.

| Шаг | Отчёт | Рост выручки | Транзакция |
|---|---|---|---|
| Открытие | `0000002488-26-000123` | +50,11% | [0x3d01…b6ac](https://base-sepolia.blockscout.com/tx/0x3d01daeee4891e93856417dde6626739fc29fb75fbb10366ca002f711c64b6ac) |
| Выход `BELOW_THRESHOLD` | `0000002488-26-000191` | +44,67% | [0x6aac…1d8d](https://base-sepolia.blockscout.com/tx/0x6aacd34686e91cd506677ca5ce7eebcb6cb1f7d2537cc38d801004367cf61d8d) |

Хранилище replay [0x94D6…4403](https://base-sepolia.blockscout.com/address/0x94D65894B11d98bDDdaBE7fD8d00018ceEEa4403): `isReplay() = true`.
