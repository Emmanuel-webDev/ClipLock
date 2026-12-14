#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Install Node.js LTS from https://nodejs.org and run this again."
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "Installing dependencies..."
  npm install
fi

if [ ! -f "dist/index.html" ]; then
  echo "Building ClipLock (Vite + @nervosnetwork/fiber-js@0.10.1)..."
  npm run build
fi

echo "Starting ClipLock server (with COOP/COEP headers and deal relay)..."
node scripts/serve.mjs
