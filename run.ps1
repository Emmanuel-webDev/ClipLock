# ClipLock local launcher (Windows PowerShell)
# Usage:  .\run.ps1
# Then open http://localhost:8000 in your browser.

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host "Install Node.js LTS from https://nodejs.org and run this again."
    exit 1
}

if (-not (Test-Path "node_modules")) {
    Write-Host "Installing dependencies..."
    npm install
}

if (-not (Test-Path "dist\index.html")) {
    Write-Host "Building ClipLock (Vite + @nervosnetwork/fiber-js@0.10.1)..."
    npm run build
}

Write-Host "Starting ClipLock server (with COOP/COEP headers and deal relay)..."
node scripts/serve.mjs
