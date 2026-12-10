#!/bin/zsh
# Ставит ежедневный прогон агента в launchd текущего пользователя (по умолчанию 19:30 по часам Mac).
# Код прогона живёт в отдельном worktree .worktrees/agent-runner на origin/main: повторный запуск обновляет его.
# Снять: launchctl bootout gui/$(id -u)/com.footnote.agent-daily; rm ~/Library/LaunchAgents/com.footnote.agent-daily.plist
set -eu

ROOT=${$(git -C "${0:A:h}" rev-parse --path-format=absolute --git-common-dir):h}
RUNNER=$ROOT/.worktrees/agent-runner
STATE=$ROOT/.agent
LABEL=com.footnote.agent-daily
PLIST=$HOME/Library/LaunchAgents/$LABEL.plist
HOUR=${AGENT_HOUR:-19}
MINUTE=${AGENT_MINUTE:-30}

NODE_DIR=${$(command -v node):h}
[[ -f $ROOT/.env ]] || { print -u2 "No .env in $ROOT"; exit 1 }
# Пути идут в XML plist без экранирования.
[[ "$ROOT$NODE_DIR$HOME" != *[\&\<\>]* ]] || { print -u2 "Paths with & < > are not supported"; exit 1 }
[[ ! -d $STATE/daily.lock ]] || { print -u2 "A daily run is in progress ($STATE/daily.lock), try later"; exit 1 }
git -C "$ROOT" fetch -q origin main

# Задача снимается до смены кода, чтобы прогон не застал смесь версий. При сбое установки код откатывается.
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
if [[ -d $RUNNER ]]; then
  previous=$(git -C "$RUNNER" rev-parse HEAD)
  git -C "$RUNNER" checkout -q --detach origin/main
  if ! (cd "$RUNNER" && pnpm install --offline --frozen-lockfile --silent); then
    git -C "$RUNNER" checkout -q --detach "$previous"
    [[ -f $PLIST ]] && launchctl bootstrap "gui/$(id -u)" "$PLIST"
    print -u2 "pnpm install failed; runner stays at ${previous[1,7]}"
    exit 1
  fi
else
  git -C "$ROOT" worktree add -q --detach "$RUNNER" origin/main
  (cd "$RUNNER" && pnpm install --offline --frozen-lockfile --silent)
fi
mkdir -p "$STATE/logs" "$STATE/filings" "${PLIST:h}"
[[ -f $STATE/decisions.jsonl ]] || cp "$RUNNER/docs/agent/decisions.jsonl" "$STATE/decisions.jsonl"
# Уже опубликованные снимки: первый прогон не должен считать их новыми.
for file in "$RUNNER"/apps/web/public/filings/*.json(N); do
  [[ -f $STATE/filings/${file:t} ]] || cp "$file" "$STATE/filings/"
done

next=$(mktemp "${PLIST:h}/.$LABEL.XXXXXX")
cat > "$next" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/zsh</string><string>$RUNNER/scripts/agent-daily.sh</string></array>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>$HOUR</integer><key>Minute</key><integer>$MINUTE</integer></dict>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$NODE_DIR:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>StandardOutPath</key><string>$STATE/logs/launchd.log</string>
  <key>StandardErrorPath</key><string>$STATE/logs/launchd.log</string>
</dict>
</plist>
EOF
plutil -lint -s "$next" || { rm -f "$next"; exit 1 }
mv "$next" "$PLIST"
launchctl bootstrap "gui/$(id -u)" "$PLIST"
print "Installed $LABEL: daily at $HOUR:$(printf %02d $MINUTE) local time, runner $(git -C "$RUNNER" rev-parse --short HEAD)."
print "Run now: launchctl kickstart gui/$(id -u)/$LABEL"
