# CKBoost submission draft

Edit every section into your own words before submitting. Do not paste this verbatim.

## Project name and summary

ClipLock — pay-for-delivery for commissioned UGC video on Nervos Fiber Network (testnet). A brand locks payment in a Fiber hold invoice before the creator delivers the raw clip. The creator encrypts the file in the browser, settles the invoice to claim payment, and settlement reveals the decryption key to the brand.

## Problem and users

[YOUR NOTE: Write 3 to 4 sentences here from your own experience as a creator dealing with cross-border brand payouts and delivery trust.]

Draft reference:
- Creators outside the US and Europe often lose margin or access on card and PayPal rails, and sending raw clips before payment invites non-payment.
- Brands do not want to wire money upfront for footage they have not seen.
- Target users are UGC creators and small brands or agencies buying short-form clips across borders.

## How it uses Fiber Network

ClipLock uses Fiber hold invoices (HTLC conditional payments) on v0.10.1:

- Each user runs a non-custodial Fiber WASM node in the browser (`@nervosnetwork/fiber-js@0.10.1`), with keys encrypted locally under a password.
- Because browser nodes cannot accept inbound connections, both sides connect outbound over WSS to the public testnet relay `bottle.fiber.channel` and open their own 500+ CKB channel.
- The creator generates a random 32-byte preimage locally and creates a hold invoice with `payment_hash = SHA-256(preimage)` and `hash_algorithm: sha256`.
- The brand opens the creator's `/deal/<id>` link and pays the hold invoice (using `bottle` as a trampoline hop if gossip routing fails). Funds lock (`Received`).
- The creator encrypts the raw clip in the browser with AES-GCM under a key derived from the preimage and uploads only ciphertext and a watermarked poster frame to a thin deal relay. The relay rejects any payload containing a preimage or key field.
- The creator calls `settle_invoice`, claiming payment (`Paid`) and revealing the preimage.
- The brand's node returns the exact `payment_preimage` via `get_payment`. The app checks its hash, decrypts the clip, and downloads the raw file.
- Before settlement, `cancel_invoice` refunds the held funds to the brand.

## What is real and what is testnet-only

Real: non-custodial browser wallets and encrypted backups, hold invoice creation, payment locking (`Received`), settlement (`Paid`), cancel and refund, preimage reveal via `get_payment`, in-browser AES-GCM encryption, and the thin non-custodial deal relay.

Testnet-only and sandbox: runs on Fiber testnet (`Fibt`), not mainnet. A separate `/sandbox` route runs two custodial pre-funded testnet FNN v0.10.1 nodes on the server (50 CKB cap, rate-limited) so judges can test in two minutes without funding wallets.

Known limits: funds can stay locked for hours if a creator neither settles nor cancels; payment guarantees key release, not video quality; both browser tabs must stay open during lock, settle, and unlock; opening a 500 CKB channel to a public relay requires about 562 testnet CKB on-chain plus Fiber's 100 CKB per-side reserve; stablecoin pricing is still roadmap.

## Prior work

fiber.world's "Unlock Encrypted Data with a Fiber Payment" tutorial uses the same key-as-preimage primitive with a regular invoice for generic data. ClipLock uses a hold invoice so funds lock at brief acceptance before work is delivered, with a visible held state and cancel path for UGC video. No tutorial code was copied.

## Roadmap

- Server-side watermarked low-resolution video preview rendering
- Stablecoin (RUSD/UDT) channels and automated creator inbound liquidity (LSP)
- Creator profiles and reputation to price hold-invoice lockup risk

## Links to fill in before submitting

- GitHub repo: https://github.com/Emmanuel-webDev/ClipLock
- Hosted demo: [YOUR NOTE: add link if deployed, or note local run instructions]
- Demo video (2 to 3 min): [YOUR NOTE: paste video link]
