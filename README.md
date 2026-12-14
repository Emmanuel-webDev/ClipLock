# ClipLock

Pay for the clip, get the clip.

ClipLock is a pay-for-delivery tool for commissioned UGC video, built on
the Nervos Fiber Network for the “Show Me the Use Case” hackathon
(December 2026). Testnet only.

## The problem

A brand commissions a creator to shoot a clip. Two trust problems show up
before any work happens:

- The creator does not want to shoot and send raw work before payment is
  guaranteed. Outside the US and Europe, getting paid by a foreign brand
  is often slow, expensive, or blocked — Stripe and PayPal do not serve
  many creators, and a $50 payout can lose a real share to fees and
  conversion.
- The brand does not want to pay upfront for a clip it has not seen.

## How it works

ClipLock uses a Fiber **hold invoice** as a pre-work commitment:

1. **Brief accepted.** The creator agrees a price and creates a hold
   invoice. Behind it is a random 32-byte secret (the preimage). The
   invoice commits only to `SHA-256(preimage)`.
2. **Funds locked.** The brand pays the hold invoice. The money locks in
   Fiber and the invoice shows `Received`. The creator can see the funds
   are committed before shooting, but cannot claim them yet. The brand
   cannot quietly take them back.
3. **Clip delivered.** The creator uploads the raw clip. It is encrypted
   in the browser with AES-GCM, using a key derived from the preimage.
   The brand sees a watermarked preview and receives a deal package with
   the encrypted clip — never the key.
4. **Settle.** The creator settles the invoice by revealing the preimage.
   That claims the payment and reveals the decryption key in the same
   action.
5. **Unlock.** The brand's Fiber node returns the exact preimage in
   `get_payment` after settlement. ClipLock verifies it against the
   invoice payment hash, decrypts the clip, and the brand downloads the
   raw file.

If the deal falls through before settlement, the creator can cancel the
invoice and the held funds return to the brand.

The mechanic was proven on Fiber testnet with two FNN v0.10.1 nodes
before this app was finished: channel opened, hold invoice paid and held
(`Open → Received`), settled (`→ Paid`), payer recovered the exact
preimage from `get_payment`, and the payload decrypted with it. Cancel
was verified too. Version matters: FNN v0.9 did not expose the preimage
in `get_payment`; v0.10.1 does. Everything here pins **0.10.1**.

## What is real, what is simulated

Real, in Fiber testnet and hosted demo modes:

- Hold invoice creation with `payment_hash = SHA-256(preimage)`,
  `hash_algorithm: sha256`, currency `Fibt`
- Payment locking (`Received`), settlement, cancel/refund
- Preimage reveal through the brand node's `get_payment`
- In-browser AES-GCM encryption tied to that preimage, key verification
  before decryption, watermarked poster frame burned in with canvas

Simulated or simplified, stated plainly:

- **Hosted demo mode** runs both Fiber nodes server-side with pre-funded
  testnet accounts so judges need no wallet. Those demo accounts are
  custodial. In production each creator and brand runs their own node
  (browser WASM node or hosted LSP) and ClipLock never holds keys or
  funds. The restricted `/api/*` endpoints cap demo amounts, refuse
  unknown deals, and rate-limit requests per IP.
- An offline developer-only mock mode exists strictly behind `?dev=1`
  for UI checks without nodes. It is hidden from the normal UI, never
  the default, and moves no value.
- The demo page puts creator and brand panels side by side and
  compresses the shoot into an upload. Deal package export/import is the
  two-device path: the package carries ciphertext, invoice, and preview,
  and the app refuses any package containing a preimage.
- The playable preview on the creator's own screen is the original file
  with a watermark overlay. The poster frame sent to the brand has the
  watermark burned in. A production version would render a low-resolution
  watermarked preview server-side.
- Prices are testnet CKB. Production pricing needs a stablecoin (UDT)
  channel so creators can quote in dollars.
- No accounts, marketplace, discovery, or dispute system. This is the
  payment-and-delivery core.

## Known limitations

- If a creator neither settles nor cancels, the brand's funds can stay
  locked for hours. The hold is bounded by invoice and TLC expiry, which
  is hours-scale, not minutes. Cancel plus creator reputation are the
  mitigations today; do not expect an instant auto-refund on timeout.
- Payment guarantees key release, not content quality. The brand still
  trusts that the watermarked preview represents the raw file.
- Each side of a Fiber channel locks a 100 CKB reserve, and a fresh
  channel's usable balance is the funded amount minus that reserve.
  Fine for clip-sized payments; inbound liquidity for creators is a real
  production problem to solve.

## Prior work, acknowledged

fiber.world has a tutorial, “Unlock Encrypted Data with a Fiber
Payment,” using the same key-as-preimage primitive with a regular invoice
for generic data. ClipLock is different in the part that matters for
commissioned work: a hold invoice locks the brand's funds at brief
acceptance, before the creator shoots or releases anything, with a
visible held state and a cancel/refund path, applied to UGC delivery
with watermarked preview. No tutorial code was copied. Generic escrow
demos and P2P trading tools on Fiber solve different problems; ClipLock
has no arbiter and no platform custody of the key — the key is the
settlement preimage.

## Run it

No build step. See [SETUP.md](SETUP.md) for the full walkthrough:
local run, two FNN v0.10.1 testnet nodes, faucet, channel, GitHub Pages,
and hosting the judge demo.

Quick version:

```powershell
.\run.ps1        # Windows
./run.sh         # Linux/macOS
# open http://localhost:8000
```

For real testnet payments, either run in **Fiber testnet** mode against
your own two FNN v0.10.1 nodes (`http://localhost:8000/rpc/creator` and
`http://localhost:8000/rpc/brand` when using the local server, which
proxies RPC to avoid browser CORS limits), or select **Hosted demo**
against a server running `scripts/serve.mjs` with two funded nodes
behind it. For offline UI checks without nodes, open
`http://localhost:8000/?dev=1` to reveal the developer-only mock mode.

## Tests

```bash
node test/crypto.test.mjs    # encryption, key verification, tamper failure
node test/deal.test.mjs      # deal package round-trip, no-preimage rule, amounts
node test/demo-api.test.mjs  # hosted demo API against fake FNN nodes
```

## Layout

```
index.html          the app (creator + brand panels)
styles.css
src/crypto.js       preimage, payment hash, AES-GCM encrypt/decrypt
src/deal.js         deal package build/parse/validate
src/fiber.js        FNN JSON-RPC client, demo API client, mock
src/app.js          UI flow
scripts/serve.mjs   static server + restricted demo API + local RPC proxy
scripts/rpc-relay.mjs  CKB RPC relay fallback for hosts that cannot reach
                       the bundled testnet endpoint
docs/demo-script.md    2–3 minute demo video script
docs/submission.md     CKBoost write-up draft
SETUP.md               step-by-step setup for a Windows PC
```

## Roadmap

- Deal links and notifications so creator and brand never share a screen
- Server-side watermarked low-resolution preview rendering
- Stablecoin (RUSD/UDT) pricing and creator inbound-liquidity help
- Browser WASM nodes (`@nervosnetwork/fiber-js@0.10.1`) and hosted LSP
  for non-custodial mobile use
- Creator profiles and reputation to price the lockup/griefing risk
