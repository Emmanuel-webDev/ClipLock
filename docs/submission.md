# CKBoost submission draft — ClipLock

Paste-ready text for the CKBoost quests. Edit it into your own words
before submitting; the hackathon warns that unedited AI text scores
badly, and you should be able to defend every line.

## Project name and short description

ClipLock — pay-for-delivery for commissioned UGC video. A brand locks
payment in a Fiber hold invoice before the creator shoots. The creator
delivers an encrypted raw clip, settles the invoice to claim payment,
and settlement itself reveals the decryption key to the brand.

## Problem and target users

UGC creators outside the US and Europe struggle to get paid by foreign
brands. Stripe and PayPal do not serve many of them, transfers are slow
and expensive, and sending raw work before payment risks the brand using
it without paying. Brands have the mirror problem: paying upfront for a
clip they have not seen.

Target users: UGC creators in Africa and other regions poorly served by
card and PayPal rails, and the small brands and agencies hiring them
across borders for short-form video. I am in the first group myself,
which is where the idea came from.

## How it uses Fiber Network

ClipLock uses Fiber hold invoices (HTLC conditional payments) as a
pre-work commitment, which is the part of Fiber this product actually
needs:

- The creator generates a random 32-byte preimage and creates a hold
  invoice with `payment_hash = SHA-256(preimage)` and
  `hash_algorithm: sha256`. Only the hash goes to the node.
- The brand pays. Funds lock and the invoice shows `Received`. The
  creator sees payment committed before shooting or releasing the raw
  file, but cannot claim it yet.
- The raw clip is encrypted in the browser with AES-GCM under a key
  derived from the preimage. The brand gets a watermarked preview and a
  deal package with the ciphertext — never the key.
- The creator settles with `settle_invoice`, revealing the preimage.
  That claims the payment and reveals the decryption key in one action.
- The brand's node returns the exact preimage in `get_payment` after
  settlement (FNN v0.10.1). The app verifies it against the payment
  hash, decrypts, and the brand downloads the raw clip.
- If the deal falls through, `cancel_invoice` returns the held funds.

This was proven on Fiber testnet with two FNN v0.10.1 nodes before the
app was finished: direct channel, hold invoice held then settled, payer
recovered the exact preimage, payload decrypted, cancel verified.

Fiber fits because the amounts are small, the two sides are in different
countries, and the payment needs a conditional state — locked but not
claimable — that card rails and plain transfers do not offer. Off-chain
channels make a $30–$300 clip payment cheap enough to be worth doing
per clip instead of batching monthly.

## What is real and what is simulated

Real: hold invoice creation, payment locking, settlement, cancel/refund,
preimage reveal through the brand node, in-browser encryption tied to
the preimage, deal package export/import for two devices.

Simulated or simplified: demo mode simulates payments in-page and is
labelled. The hosted demo runs both Fiber nodes server-side with
pre-funded testnet accounts so judges need no wallet; those demo
accounts are custodial, and production users would run their own nodes.
The demo page shows creator and brand side by side and compresses the
shoot into an upload. Prices are testnet CKB, not dollars. There are no
accounts, marketplace, or dispute system yet.

Known limits: if a creator neither settles nor cancels, brand funds can
stay locked for hours until expiry. Payment guarantees key release, not
clip quality; the watermarked preview and creator reputation cover that.

## Prior work

fiber.world's “Unlock Encrypted Data with a Fiber Payment” tutorial uses
the same key-as-preimage primitive with a regular invoice for generic
data. ClipLock differs where commissioned work needs it: the hold
invoice locks funds at brief acceptance, before the creator works or
releases anything, with a visible held state and a refund path, applied
to UGC delivery. No tutorial code was copied.

## Market and go-to-market

Brands already buy UGC per clip, and creators already chase payment per
clip. The wedge is cross-border creator payments where existing rails
fail or eat the margin. First users: creators selling to foreign brands
through DMs and marketplaces, onboarded with a deal link instead of an
invoice and a prayer. Revenue later: a small percentage per settled
deal, charged on the brand side, once stablecoin pricing replaces
testnet CKB. The hard production problems are creator inbound liquidity
and dollar pricing via UDT channels, and both are on the roadmap rather
than hand-waved.

## Roadmap

- Deal links and notifications; server-side watermarked preview renders
- Stablecoin (RUSD/UDT) pricing so creators quote in dollars
- Browser WASM nodes (fiber-js 0.10.1) and hosted LSP for non-custodial
  mobile use
- Creator profiles and reputation to price lockup risk
- Agency accounts: many creators, one brand balance

## Team

Solo builder — Nonso: product, full-stack development, demo.

## Links to fill in before submitting

- Hosted demo: TODO
- GitHub repo: TODO
- Demo video (2–3 min): TODO
