#!/bin/zsh
# Переносит журнал решений и снимки фактов ежедневного прогона из .agent/ в этот checkout:
# docs/agent/decisions.jsonl, apps/web/public/agent-decisions.jsonl, apps/web/public/filings/.
# Опубликованная история только дополняется: журнал обязан начинаться с уже опубликованного, архив снимка не меняется.
# Коммит, push и деплой сайта остаются отдельным шагом.
set -eu

HERE=${0:A:h:h}
ROOT=${$(git -C "$HERE" rev-parse --path-format=absolute --git-common-dir):h}
STATE=$ROOT/.agent
docs=$HERE/docs/agent/decisions.jsonl
site=$HERE/apps/web/public/agent-decisions.jsonl
filings=$HERE/apps/web/public/filings

[[ -f $STATE/decisions.jsonl ]] || { print -u2 "No journal in $STATE"; exit 1 }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# Снимок журнала один раз: тик может дописать строку во время экспорта.
cp "$STATE/decisions.jsonl" "$work/journal"
for published in "$docs" "$site"; do
  [[ -f $published ]] || continue
  size=$(wc -c < "$published")
  if ! head -c "$size" "$work/journal" | cmp -s - "$published"; then
    print -u2 "$STATE/decisions.jsonl does not extend ${published#$HERE/}; nothing copied"
    exit 1
  fi
done

for file in "$STATE"/filings/*-v<->.json(N); do
  target=$filings/${file:t}
  if [[ -f $target ]] && ! cmp -s "$file" "$target"; then
    print -u2 "Archive ${file:t} differs from the published one; nothing copied"
    exit 1
  fi
done

cp "$work/journal" "$work/docs" && mv "$work/docs" "$docs"
cp "$work/journal" "$work/site" && mv "$work/site" "$site"
for file in "$STATE"/filings/*.json(N); do
  cmp -s "$file" "$filings/${file:t}" || { cp "$file" "$work/${file:t}" && mv "$work/${file:t}" "$filings/"; }
done
git -C "$HERE" status --short -- docs/agent apps/web/public
