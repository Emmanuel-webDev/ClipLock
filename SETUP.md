# Setup guide

ClipLock runs on Nervos Fiber testnet. Pin version 0.10.1 everywhere (`@nervosnetwork/fiber-js@0.10.1` in the browser and `fnn v0.10.1` if you run desktop nodes). Version 0.9 does not return `payment_preimage` from `get_payment`, and decryption depends on that field.

## 1. Run ClipLock locally (browser wallets)

Requires Node.js 20 LTS or newer.

```powershell
git clone https://github.com/Emmanuel-webDev/ClipLock.git
cd ClipLock
npm install
npm run build
node scripts/serve.mjs
```

Open `http://localhost:8000`. The server sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, which `fiber-js` WASM requires.

To test two users on one computer, open two separate browser profiles (for example, normal Chrome for Creator at `/creator` and a second Chrome profile for Brand at `/brand`).

1. In each profile, create a password (at least 8 characters) to generate encrypted local keys and start the browser Fiber node.
2. Copy each profile's `ckt1...` testnet address and claim 10,000 testnet CKB for each at `https://faucet.nervos.org`. Wait about 30 seconds and click Refresh.
3. Each user needs roughly 562 testnet CKB on-chain (500 CKB channel auto-accepted by `bottle.fiber.channel`, plus change cell and fees). Click "Open channel to bottle" in each profile and wait about a minute for `ChannelReady`.
4. Keep both tabs open through lock, settle, and unlock. A closed browser tab takes that node offline.

## 2. Optional: run two local FNN v0.10.1 desktop nodes

You only need local FNN daemons if you want to use the Advanced RPC option or run the custodial `/sandbox` route locally.

1. Download `fnn_v0.10.1-x86_64-windows.tar.gz` from `https://github.com/nervosnetwork/fiber/releases/tag/v0.10.1`. Verify with `.\fnn.exe --version` (must print `Fiber v0.10.1`).
2. Create `creator/` and `brand/` folders (both are listed in `.gitignore`). Copy `fnn.exe`, `fnn-cli.exe`, and `config/testnet/config.yml` into each.
3. Set `announce_listening_addr: false` in both configs. In `brand/config.yml`, change P2P port `8228` to `8238` and RPC `127.0.0.1:8227` to `127.0.0.1:8237`.
4. Place a throwaway 64-character hex testnet private key (no `0x` prefix) in `creator/ckb/key` and a different one in `brand/ckb/key`. Never commit key files or reuse them on mainnet.
5. Start each node in its own terminal with `FIBER_SECRET_KEY_PASSWORD` set:

```powershell
# Terminal 1 — creator
cd creator
$env:FIBER_SECRET_KEY_PASSWORD = "local-creator-password"
.\fnn.exe -c config.yml -d .

# Terminal 2 — brand
cd brand
$env:FIBER_SECRET_KEY_PASSWORD = "local-brand-password"
.\fnn.exe -c config.yml -d .
```

6. Fund both addresses at `https://faucet.nervos.org`. Connect brand to creator and open a 600 CKB channel:

```powershell
.\creator\fnn-cli.exe --url http://127.0.0.1:8227 info
.\brand\fnn-cli.exe --url http://127.0.0.1:8237 peer connect_peer --address "/ip4/127.0.0.1/tcp/8228"
.\brand\fnn-cli.exe --url http://127.0.0.1:8237 channel open_channel --pubkey <creator_pubkey> --funding-amount 60000000000 --public false
```

Wait until `channel list_channels` reports `ChannelReady`. Then start `node scripts/serve.mjs` and open `http://localhost:8000/sandbox` (or connect under Advanced RPC in `/creator` and `/brand`).

## 3. Hosting notes

If you host ClipLock publicly, bind with `HOST=0.0.0.0 PORT=8000 node scripts/serve.mjs` behind HTTPS. On a public host, `/rpc/creator` and `/rpc/brand` disable themselves automatically so raw FNN RPC is never exposed. Only `/relay/*` (non-custodial) and `/api/*` (rate-limited, 50 CKB cap for `/sandbox`) remain active.

## Troubleshooting

- Wallet not funded: claim testnet CKB at `https://faucet.nervos.org` and wait ~30 seconds.
- Channel rejected by `bottle`: fund at least 500 CKB (keep ~562 CKB on-chain for change cell and fees).
- Node cannot reach `testnet.ckbapp.dev`: run `node scripts/rpc-relay.mjs` and set `ckb.rpc_url: "http://127.0.0.1:8114/"` in your FNN `config.yml`.
- Preimage missing after settlement: check both nodes are on v0.10.1 (`fnn --version`).
