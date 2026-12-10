#!/bin/sh
# Выкладка https://play.nofootnote.workers.dev. С ключом --with-secrets заодно передаёт Cloudflare три секрета из .env:
# ключ аналитика, ключ Ollama и адрес RPC. Значения не печатаются, временный файл удаляется сразу.
set -eu
cd "$(dirname "$0")/.."
pnpm --filter @footnote/web build
cd apps/worker
if [ "${1:-}" = "--with-secrets" ]; then
  tmp=$(mktemp)
  trap 'rm -f "$tmp"' EXIT INT TERM
  node --env-file=../../.env -e '
    const names = ["ANALYST_PRIVATE_KEY", "OLLAMA_API_KEY", "BASE_SEPOLIA_RPC_URL"];
    const missing = names.filter((name) => !process.env[name]?.trim());
    if (missing.length) { console.error("Нет в .env: " + missing.join(", ")); process.exit(1); }
    const secrets = Object.fromEntries(names.map((name) => [name, process.env[name].trim()]));
    require("node:fs").writeFileSync(process.argv[1], JSON.stringify(secrets), { mode: 0o600 });
  ' "$tmp"
  node_modules/.bin/wrangler deploy --env-file /dev/null --secrets-file "$tmp"
else
  node_modules/.bin/wrangler deploy --env-file /dev/null
fi
