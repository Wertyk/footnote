#!/bin/zsh
# Ежедневный прогон агента на Mac оператора. Его запускает launchd, см. scripts/install-agent-daily.sh.
# Порядок: новые отчёты SEC в FactRegistry (propose, затем confirm вторым ключом), снимки фактов, тик агента.
# Ключи берутся из .env в корне репозитория и не печатаются. Журнал, снимки и логи лежат в .agent/ (вне git).
set -u
setopt pipefail

RUNNER=${0:A:h:h}
ROOT=${$(git -C "$RUNNER" rev-parse --path-format=absolute --git-common-dir):h}
STATE=$ROOT/.agent
STARTED=$(date -u +%Y-%m-%dT%H%M%SZ)
LOG=$STATE/logs/$STARTED.log
mkdir -p "$STATE/logs" "$STATE/filings"
cd "$RUNNER" || exit 1

notify() {
  osascript -e "display notification \"$1\" with title \"Footnote agent\"" >/dev/null 2>&1 || true
}

abort() {
  print -r -- "$1" >> "$LOG"
  print -r -- "{\"startedAt\":\"$STARTED\",\"failed\":1,\"error\":\"$1\",\"log\":\"$LOG\"}" > "$STATE/last-run.json"
  notify "Daily run failed: $1"
  exit 1
}

[[ -f $ROOT/.env ]] || abort "no .env in the repository root"

# Один прогон за раз: второй запуск (вручную или launchd после сна) ждать не будет.
LOCK=$STATE/daily.lock
if ! mkdir "$LOCK" 2>/dev/null; then
  holder=$(<"$LOCK/pid" 2>/dev/null)
  if [[ -n $holder ]] && kill -0 "$holder" 2>/dev/null; then
    print -r -- "Another daily run (pid $holder) is in progress" >> "$LOG"
    exit 0
  fi
  rm -rf "$LOCK"
  mkdir "$LOCK" || abort "cannot take $LOCK"
fi
print -r -- $$ > "$LOCK/pid"
trap 'rm -rf "$LOCK"' EXIT

# Адреса берутся из того же кода, что и сайт, чтобы не разъехаться с packages/contracts-abi.
addresses=(${(z)$(node --input-type=module -e 'import { BASE_SEPOLIA as b } from "./packages/contracts-abi/src/addresses.ts"; console.log(b.factRegistry, b.footnoteVault)' 2>>"$LOG")})
(( ${#addresses} == 2 )) || abort "cannot read contract addresses"
export FACT_REGISTRY_ADDRESS=${addresses[1]}
export FOOTNOTE_VAULT_ADDRESS=${addresses[2]}
export OLLAMA_MODEL=deepseek-v4.1-flash
journal=$STATE/decisions.jsonl

failed=0
step() {
  local name=$1
  shift
  print -r -- "== $(date -u +%FT%TZ) $name" >> "$LOG"
  node --env-file="$ROOT/.env" apps/cli/src/index.ts "$@" >> "$LOG" 2>&1
  local code=$?
  print -r -- "== exit $code" >> "$LOG"
  (( code == 0 )) || failed=1
}

archives_before=$(ls "$STATE/filings" | grep -c -- '-v[0-9]*\.json$')
decisions_before=$( [[ -f $journal ]] && wc -l < "$journal" || print 0 )

step propose propose all
step confirm confirm all
step snapshot snapshot all "$STATE/filings"
step tick agent tick --journal "$journal"

archives_after=$(ls "$STATE/filings" | grep -c -- '-v[0-9]*\.json$')
decisions_after=$( [[ -f $journal ]] && wc -l < "$journal" || print 0 )
published=$(grep -c '"txs":\["0x' "$LOG")
# CLI возвращает 0 и при отказе по одной компании: такие строки тоже считаются сбоем прогона.
grep -qE '"ok":false|"error":|ANALYST_UNAVAILABLE|UNCONFIRMED|PRICE_MISMATCH' "$LOG" && failed=1
traded=$(grep -cE '"action":"(OPENED|BROKEN)"' "$LOG")
new_filings=$(( archives_after - archives_before ))
new_decisions=$(( decisions_after - decisions_before ))

print -r -- "{\"startedAt\":\"$STARTED\",\"runner\":\"$(git rev-parse --short HEAD)\",\"failed\":$failed,\"registryTxLines\":$published,\"trades\":$traded,\"newSnapshots\":$new_filings,\"newDecisions\":$new_decisions,\"log\":\"$LOG\"}" > "$STATE/last-run.json"

if (( failed )); then
  notify "Daily run finished with errors. Log: .agent/logs/$STARTED.log"
elif (( traded || new_filings || new_decisions )); then
  notify "Agent: $traded trades, $new_filings new filings, $new_decisions new decisions. Run scripts/publish-agent-data.sh"
fi
exit $failed
