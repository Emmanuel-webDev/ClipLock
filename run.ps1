# ClipLock local launcher (Windows PowerShell)
# Usage:  .\run.ps1
# Then open http://localhost:8000 in your browser.
# In the UI, for Fiber testnet mode set:
#   Creator node RPC: http://localhost:8000/rpc/creator
#   Brand node RPC:   http://localhost:8000/rpc/brand

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (Get-Command node -ErrorAction SilentlyContinue) {
    Write-Host "Starting ClipLock with Node (includes the Fiber RPC proxy)..."
    node scripts/serve.mjs
} elseif (Get-Command python -ErrorAction SilentlyContinue) {
    Write-Host "Node not found. Starting a plain Python server (demo mode works;"
    Write-Host "Fiber mode may hit browser CORS limits without the proxy)."
    python -m http.server 8000
} else {
    Write-Host "Install Node.js from https://nodejs.org (LTS) and run this again."
}
