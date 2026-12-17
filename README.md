# ClipLock

Pay for the clip, get the clip.

ClipLock is a pay-for-delivery web app for commissioned UGC video on the Nervos Fiber Network (testnet). Brands lock payment in a Fiber hold invoice before a creator delivers raw footage. Creators encrypt the file in the browser, settle the invoice to claim payment, and settlement reveals the decryption key to the brand.

Live demo (testnet): https://cliplock.onrender.com (demo video: https://youtu.be/qBu0BYC7Jf8) — hosted on Render's free tier, so it may take up to a minute to wake after idle time, relay deal history resets on restart, and the custodial `/sandbox` nodes are disabled on the free tier (use Creator and Brand browser wallets directly, or run `/sandbox` locally).

I built ClipLock from my own experience as a creator in Africa working with international brands, where standard payment gateways rarely serve creators well. I have had deals agreed with brands over chat, with nothing protecting either side once the work started — you begin shooting, and two days in the brand goes quiet before anything is paid. ClipLock puts clear rules in place for both sides: creators see payment locked before they deliver, and brands get the decryption key for the raw file at the same moment the creator gets paid.

## Proof it works

| Run | What happened | Result |
| --- | --- | --- |
| Live site, two browser profiles via `bottle` | 10 CKB deal (`6aca0cdd0791`): lock, preview, approve, settle, decrypt, download | Creator 400 -> 410 CKB, brand 400 -> 389.95 CKB (0.05 routing fee) |
| Local, two browser profiles via `bottle` | Same 10 CKB flow (`ed202ad7c795`), gossip routing failed, trampoline fallback worked | Creator 400 -> 410 CKB, brand 400 -> 389.95 CKB |
| Cancel path | 5 CKB hold invoice (`0cc01ec41a1d`) cancelled before settlement | Brand refunded in full, balances unchanged |

- Payment hash (live run): `0x9cbc24888492b8e739cb27a0fb2ed3412441f4b975c826c25852560ec0718a67`
- All runs on Fiber testnet (`Fibt`), FNN / `fiber-js` v0.10.1, each side on its own browser wallet. Nothing mocked in these runs.

## How the hold invoice flow works

Creator and brand use separate views on their own devices.

1. Each user runs a Fiber v0.10.1 node in their browser (`@nervosnetwork/fiber-js@0.10.1`). Keys are generated locally, encrypted with a password (`PBKDF2-SHA256` and `AES-GCM-256`), and kept on that device. Both sides connect outbound over WSS to the public testnet relay `bottle` and open their own channel of at least 500 CKB.
2. On `/creator`, the creator enters a brief, price, and deadline. The browser generates a random 32-byte preimage, computes `payment_hash = SHA-256(preimage)`, creates a hold invoice on the creator's node, and posts only the metadata and invoice to the deal relay to get a `/deal/<id>` link.
3. On `/deal/<id>`, the brand checks the brief and pays the hold invoice (using `bottle` as a trampoline hop if gossip routing fails). Funds lock in Fiber and the invoice moves to `Received`. The creator can see payment is locked before uploading anything.
4. The creator selects the raw clip. It is encrypted in the browser with AES-GCM under a key derived from the preimage (`SHA-256(preimage || "cliplock-file-key-v1")`). Only ciphertext and a watermarked poster frame go to the relay. The relay rejects any payload with a preimage or key field.
5. The creator settles the hold invoice (`settle_invoice`). Fiber moves the invoice to `Paid` and returns the exact preimage to the brand's node in `get_payment`. The brand's browser verifies `SHA-256(preimage) === payment_hash`, decrypts the file, and downloads the raw clip.

If a deal is called off before settlement, the creator cancels the invoice (`cancel_invoice`) and held funds return to the brand.

## Screenshots (live Fiber testnet v0.10.1)

Landing page with role choice:

![ClipLock landing page](docs/screenshots/landing.png)

Creator sees funds locked (`Received`) before uploading the raw clip:

![Creator view with 10 CKB locked in Fiber](docs/screenshots/creator-funds-locked.png)

Brand plays the watermarked preview and approves it before settlement:

![Brand view showing playable watermarked preview](docs/screenshots/brand-watermarked-preview.png)

After settlement, the brand's node receives the preimage, verifies its hash, and unlocks the clean raw clip:

![Brand view after unlock and raw clip download](docs/screenshots/brand-unlocked.png)

## How to run it

Requires Node.js 20 LTS or newer. Tested from a fresh clone:

```bash
git clone https://github.com/Emmanuel-webDev/ClipLock.git
cd ClipLock
npm install
npm run build
node scripts/serve.mjs
```

Open `http://localhost:8000`. On Windows PowerShell you can run `.\run.ps1` (or `./run.sh` on Linux/macOS), which runs install, build, and `scripts/serve.mjs` with the `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy` headers required by `fiber-js`.

Run all tests:

```bash
npm test
```

For local FNN v0.10.1 desktop nodes (used by the Advanced RPC option or `/sandbox`), see [SETUP.md](SETUP.md).

## What is real and what is testnet-only

Real in Creator (`/creator`) and Brand (`/brand`, `/deal/:id`) views:
- Local key generation, password encryption, and encrypted `.cliplock-wallet.json` backup and restore
- In-browser Fiber v0.10.1 WASM node connected outbound over WSS to `bottle.fiber.channel`
- Hold invoice creation (`hash_algorithm: sha256`, currency `Fibt`), payment locking (`Received`), settlement (`Paid`), cancel and refund, and `get_payment` preimage reveal
- In-browser AES-GCM encryption, preimage hash check before decryption, playable in-browser watermarked WebM preview (up to 6s) plus poster frame, and brand preview approval step
- Thin deal relay (`/relay/*`) with preimage rejection, upload size cap, status transitions, live SSE updates, and rate limiting

Testnet-only or sandbox:
- Everything runs on Nervos Fiber testnet (`Fibt`). Testnet CKB has no real-world value.
- `/sandbox` is a separate route backed by two custodial pre-funded testnet FNN v0.10.1 nodes (`/api/*`, 50 CKB cap, rate-limited). On the hosted Render free tier (`https://cliplock.onrender.com`), `/sandbox` is disabled because two FNN daemons do not fit reliably in 0.1 CPU / 512 MB RAM with an ephemeral disk. Use the non-custodial `/creator` and `/brand` browser wallets on the hosted link, or run `/sandbox` locally by following [SETUP.md](SETUP.md).
- An offline mock mode exists only behind `/sandbox?dev=1` and moves no value.

## Known limitations

- Creator channel collateral and stay-online requirement: both sides fund a Fiber channel today. The brand locks the payment, which is the product, but the creator also funds a channel of at least 500 testnet CKB (about 562 CKB on-chain with change cell and fees, and 100 CKB held as channel reserve per side) to have receiving capacity through `bottle`. A creator should not need capital locked up to get paid. Both sides also need to stay online to settle, because browser nodes cannot receive while the tab is closed. With timezone differences between creators and brands, that is real friction.
- Lockup if a creator disappears: if a creator neither settles nor cancels a held invoice, brand funds stay locked until invoice and TLC expiry (hours, not minutes). Cancel and future creator reputation address this; timeouts are not instant.
- Preview trust: payment guarantees the decryption key, not that the raw clip matches the brief's quality. Today the brand reviews a short in-browser watermarked WebM preview and poster frame. Server-side low-resolution watermarked video previews are on the roadmap.
- Pricing currency: prices are testnet CKB. Production UGC needs stablecoin (RUSD/UDT) channels.

## What's next

1. LSP inbound liquidity, so a liquidity provider opens the channel toward the creator and the creator receives with no collateral. Fiber supports LSPs; there was no shared public LSP for this hackathon, so this build funds channels directly.
2. Approval notifications and an agreed settle window per deal, so neither side has to watch the tab. Hold invoice expiry is hours-scale, which leaves room for timezone gaps.
3. Optional always-on creator node on a small server for creators who want settlement any time, with keys still theirs. A delegated settler service is possible but adds trust, so it stays out of the default flow.
4. Stablecoin (RUSD/UDT) channels and server-side watermarked video transcoding.

## Prior work

fiber.world has a tutorial called "Unlock Encrypted Data with a Fiber Payment" that uses the same key-as-preimage primitive with a regular invoice for generic data. ClipLock differs in the part commissioned work requires: a hold invoice locks the brand's funds at brief acceptance before the creator delivers anything, with a visible held state and a cancel path, applied to UGC delivery. No tutorial code was copied.
