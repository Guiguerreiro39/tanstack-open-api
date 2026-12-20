#!/usr/bin/env bash
set -euo pipefail

API_DIR="${API_DIR:-../hono-open-api}"
OPENAPI_OUT="${OPENAPI_OUT:-./openapi.json}"

if [ ! -d "$API_DIR" ] || [ ! -f "$API_DIR/package.json" ]; then
  echo "❌ [sync:api:dump] API_DIR '$API_DIR' does not exist or is missing package.json." >&2
  echo "💡 Set API_DIR=/path/to/hono-open-api pnpm sync:api:dump (default: ../hono-open-api)." >&2
  exit 1
fi

if ! node -e '
  const fs = require("node:fs");
  const pkg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  if (!pkg.scripts || typeof pkg.scripts["openapi:dump"] !== "string") {
    process.exit(1);
  }
' "$API_DIR/package.json"; then
  echo "❌ [sync:api:dump] Script 'openapi:dump' is not defined in '$API_DIR/package.json'." >&2
  echo "💡 Ensure your hono-open-api checkout supports port-free Contract Dump (openapi:dump), or use 'pnpm sync:api' against a running server." >&2
  exit 1
fi

out_dir="$(dirname "$OPENAPI_OUT")"
tmp_file="$(mktemp "${out_dir}/.openapi-dump.XXXXXX")"
trap 'rm -f "$tmp_file"' EXIT

if ! pnpm --dir "$API_DIR" --silent run openapi:dump > "$tmp_file"; then
  echo "❌ [sync:api:dump] 'pnpm --dir \"$API_DIR\" openapi:dump' failed. Existing '$OPENAPI_OUT' was not modified." >&2
  exit 1
fi

if [ ! -s "$tmp_file" ]; then
  echo "❌ [sync:api:dump] 'openapi:dump' produced empty output. Existing '$OPENAPI_OUT' was not modified." >&2
  exit 1
fi

if ! node -e 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))' "$tmp_file" >/dev/null 2>&1; then
  echo "❌ [sync:api:dump] 'openapi:dump' did not emit valid JSON. Existing '$OPENAPI_OUT' was not modified." >&2
  exit 1
fi

mv "$tmp_file" "$OPENAPI_OUT"
pnpm generate:api
