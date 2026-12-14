#!/usr/bin/env bash
# ClipLock local launcher (Linux/macOS)
# Usage:  ./run.sh   then open http://localhost:8000
# In the UI, for Fiber testnet mode set:
#   Creator node RPC: http://localhost:8000/rpc/creator
#   Brand node RPC:   http://localhost:8000/rpc/brand
set -euo pipefail
cd "$(dirname "$0")"

if command -v node >/dev/null 2>&1; then
  echo "Starting ClipLock with Node (includes the Fiber RPC proxy)..."
  exec node scripts/serve.mjs
elif command -v python3 >/dev/null 2>&1; then
  echo "Node not found. Plain Python server (demo mode works; Fiber mode"
  echo "may hit browser CORS limits without the proxy)."
  exec python3 -m http.server 8000
else
  echo "Install Node.js (LTS) from https://nodejs.org and run this again."
  exit 1
fi
