# ClipLock

Pay for the clip, get the clip.

ClipLock is a non-custodial pay-for-delivery web app for commissioned UGC
video on the **Nervos Fiber Network** (testnet). A brand locks payment in a
Fiber hold invoice before the creator shoots. The creator delivers the raw
clip encrypted in the browser, settles the invoice to claim payment, and
settlement itself reveals the decryption key to the brand's Fiber node.

> **Testnet only.** All balances and payments use Nervos CKB testnet
> (`Fibt`). Testnet CKB has no real-world value.

## How creators and brands use ClipLock

ClipLock separates the Creator and Brand experiences across devices. There
are no side-by-side demo panels in the product.

1. **Non-custodial browser wallet & `bottle` WSS relay.** On `/creator` or
   `/brand`, each user runs their own Fiber node directly in the browser via
   `@nervosnetwork/fiber-js@0.10.1` (WebAssembly + IndexedDB). Because
   browser WASM nodes cannot accept inbound connections, both creator and
   brand connect outbound over WSS to the public testnet relay **`bottle`**
   (`/dns4/bottle.fiber.channel/tcp/443/wss/p2p/QmXen3eUHhywmutEzydCsW4hXBoeVmdET2FJvMX69XJ1Eo`,
   `announce_listening_addr: false`), and each opens their own channel to
   `bottle`. Public relays auto-accept channels funded with at least **500
   CKB**, so each side needs roughly **562 testnet CKB** on-chain (500 CKB
   channel + ~61 CKB change cell + fees; one Pudge faucet claim provides
   10,000 testnet CKB). Keys are generated locally, encrypted with the
   user's password (`PBKDF2-SHA256` + `AES-GCM-256`), and stored only on
   that device, with encrypted `.cliplock-wallet.json` backup export and
   restore. Power users can also connect their own local/remote FNN v0.10.1
   node by RPC under **Advanced**.
2. **Creator creates a deal link (`/creator`).** The creator enters the
   brief, price (testnet CKB), and deadline. ClipLock generates a random
   32-byte preimage locally, computes `payment_hash = SHA-256(preimage)`,
   creates a Fiber hold invoice on the creator's own node, and posts only
   the public deal metadata and invoice to the thin deal relay to produce a
   shareable link (`/deal/<id>`).
3. **Brand opens the link and locks funds (`/deal/<id>`).** The brand
   reviews the brief and price, opens their own 500+ CKB channel to
   `bottle` if needed (the UI accounts for Fiber's 100 CKB per-side channel
   reserve and ~562 CKB on-chain requirement), and pays the hold invoice
   (automatically falling back to `bottle` as a trampoline hop if gossip
   routing fails). Funds lock in Fiber (`Received`) — the creator sees
   payment guaranteed before uploading, and the brand cannot silently claw
   it back. Both browser tabs must stay open through lock, settle, and
   unlock; a live presence banner warns immediately if either side goes
   offline.
4. **Encrypted delivery.** Once `Received` is confirmed on the creator's
   node, the creator selects the raw clip. It is encrypted in-browser with
   AES-GCM using a key derived from the preimage (`SHA-256(preimage ||
   "cliplock-file-key-v1")`). Only the ciphertext and a canvas-burned
   watermarked poster frame are uploaded to the relay. The relay rejects
   any payload containing a preimage or private key field.
5. **Atomic settle and unlock.** The creator clicks **Settle Invoice & Get
   Paid**, revealing the preimage to Fiber (`Paid`). The brand's own Fiber
   node receives the exact `payment_preimage` via `get_payment` (pinned to
   FNN / `fiber-js` **v0.10.1**; v0.9 did not expose it). ClipLock verifies
   `SHA-256(preimage) === payment_hash`, decrypts the raw clip in-browser,
   and downloads the unwatermarked file.
6. **Cancel / refund.** If the deal falls through before settlement, the
   creator cancels the hold invoice (`cancel_invoice`) and the held funds
   return to the brand.

## What is non-custodial vs. what is a sandbox

- **Production product (`/`, `/creator`, `/brand`, `/deal/:id`):** Fully
  non-custodial. Keys, preimages, and plaintext clips stay on the user's
  device. The deal relay (`/relay/*`) stores only deal metadata, invoice
  address, payment hash, status events, watermarked poster, and ciphertext.
- **Judges' Sandbox (`/sandbox`):** A separate, clearly labelled route
  backed by two pre-funded **custodial** testnet FNN v0.10.1 nodes on the
  server (`/api/*`, amount-capped at 50 CKB, unknown deals refused,
  per-IP rate-limited, raw RPC never exposed publicly). It exists solely so
  hackathon judges can test a real Fiber testnet hold invoice in two
  minutes without funding two wallets.
- **Developer mock (`?dev=1` on `/sandbox`):** Hidden from normal UI,
  explicitly labelled as a simulation that moves no value.

## Known limitations (stated plainly)

- **Lockup if a creator ghosts:** If a creator neither settles nor cancels
  a held invoice, the brand's funds remain locked until invoice/TLC expiry
  (hours, not minutes). Cancel plus future creator reputation are the
  mitigations; do not expect an instant auto-refund on timeout.
- **Preview trust:** Payment guarantees release of the decryption key, not
  that the raw clip matches the brief's subjective quality. Today the brand
  sees a burned-in watermarked poster frame; server-side low-resolution
  watermarked video rendering is on the roadmap.
- **Browser P2P, stay-online requirement & inbound liquidity:** Browser
  WASM nodes cannot listen on raw TCP/WSS sockets directly, so both sides
  connect outbound over WSS to `bottle.fiber.channel` and open their own
  500+ CKB channels (~562 CKB on-chain each). A closed browser tab means
  that node is offline, so both tabs must remain open through lock,
  settle, and unlock (the UI displays live online/offline presence instead
  of hanging). Opening a channel also locks a 100 CKB reserve per side,
  and automated creator inbound liquidity (LSP) is a production roadmap
  item.
- **Testnet CKB pricing:** Prices are in testnet CKB. Production UGC
  commissions need stablecoin (UDT/RUSD) channels so creators quote in USD.

## Quick start (fresh clone)

Requires **Node.js 20+ LTS**.

```bash
git clone https://github.com/Emmanuel-webDev/ClipLock.git
cd ClipLock
npm install
npm run build
node scripts/serve.mjs
# Open http://localhost:8000
```

On Windows PowerShell you can also run `.\run.ps1` (or `./run.sh` on
Linux/macOS), which installs dependencies, builds `dist/`, and starts the
server with the `Cross-Origin-Opener-Policy` and
`Cross-Origin-Embedder-Policy` headers required by `@nervosnetwork/fiber-js`.

For live Vite development with hot reload:

```bash
node scripts/serve.mjs   # terminal 1: deal relay on :8000
npm run dev              # terminal 2: Vite dev server on :5173 (proxies /relay, /api, /rpc)
```

For setting up two local FNN v0.10.1 desktop nodes (for the Advanced RPC
option or `/sandbox`), see [SETUP.md](SETUP.md).

## Tests

```bash
npm test
```

Runs all 5 suites:
- `test/crypto.test.mjs` — preimage/hash, AES-GCM encrypt/decrypt, tamper & wrong-key rejection
- `test/vault.test.mjs` — PBKDF2+AES-GCM local key vault, encrypted backup/restore, CKB2021 testnet address encoding
- `test/deal.test.mjs` — deal package format, no-preimage guard, shannon encoding, friendly error messages
- `test/relay.test.mjs` — thin non-custodial relay API, preimage rejection, creator-token auth, status transitions, upload size cap, rate limiting
- `test/demo-api.test.mjs` — restricted `/sandbox` API (amount cap, unknown-deal refusal, raw RPC blocked on public bind, rate limit)

## Architecture

```
index.html              SPA shell (Landing, Creator, Brand, Judges' Sandbox)
styles.css              UI styles
vite.config.js          Vite build + COOP/COEP headers for fiber-js WASM
src/app.js              Role-separated views & deal lifecycle
src/wallet-ui.js        Non-custodial local wallet UI + Advanced RPC option
src/browser-fiber.js    @nervosnetwork/fiber-js@0.10.1 browser WASM wrapper
src/vault.js            Password-encrypted local key vault & backup/restore
src/ckb-address.js      CKB2021 testnet address encoder & on-chain balance RPC
src/crypto.js           Preimage, SHA-256 payment hash, AES-GCM encrypt/decrypt
src/fiber.js            FNN v0.10.1 RPC client, Sandbox API client, error formatting
src/relay-client.js     Thin deal relay HTTP + SSE client
scripts/relay.mjs       Non-custodial deal relay (no preimage, no keys)
scripts/serve.mjs       Static server (COOP/COEP) + /relay/* + /api/* (/sandbox)
docs/demo-script.md     2–3 minute two-profile demo video script
docs/submission.md      CKBoost submission draft
SETUP.md                FNN v0.10.1 node setup guide
```

## Roadmap (out of scope for hackathon)

- Server-side watermarked low-resolution video preview transcoding
- Stablecoin (RUSD/UDT) channels and automated creator inbound liquidity (LSP)
- Creator profiles, discovery, and reputation to price hold-invoice lockup risk
- Mobile app and push notifications
