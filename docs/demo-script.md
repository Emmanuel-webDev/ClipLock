# ClipLock demo video script (2–3 minutes)

Record with **two separate browser profiles** (Profile A = Creator, Profile B = Brand)
to show the real non-custodial two-user product — not a side-by-side mockup.

Before recording:
- Run `.\run.ps1` (or `node scripts/serve.mjs`) so `http://localhost:8000` is live with COOP/COEP headers.
- Have two browser profiles ready side-by-side on screen (or switch cleanly between them):
  - **Profile A (Creator):** unlocked wallet, funded on testnet, ready on `/creator`.
  - **Profile B (Brand):** unlocked wallet, funded on testnet with a `ChannelReady` channel (or open it live if you want to show the channel setup card).
- Have one real short UGC `.mp4` clip ready (5–15 seconds, under 50 MB).
- Price the clip at **10 CKB** so channel balances move by a clean round number.

## 0:00–0:25 — The problem & role choice

Screen: `http://localhost:8000` landing page ("I'm a Creator" / "I'm a Brand").

Say: "I make UGC for brands. The hardest part isn't shooting the clip — it's
getting paid without either side trusting the other. If I send the raw clip
first, the brand can ghost me. If the brand pays upfront, they're paying for
work they haven't seen. ClipLock fixes that with a non-custodial Nervos Fiber
hold invoice — each user runs their own Fiber wallet right in the browser."

## 0:25–0:55 — Creator creates a shareable deal link (Profile A)

Screen: Profile A clicks **Open Creator Workspace** (`/creator`). Show the local
wallet bar (CKB testnet address, on-chain balance, channel balance, encrypted
backup button). Enter brief + **10 CKB**, click **Create Hold Invoice & Shareable
Deal Link**. Copy the `/deal/<id>` link.

Say: "As the creator, my keys are generated and encrypted locally in my browser
— they never touch the server. When I create a deal, ClipLock generates a random
32-byte secret locally and commits only its SHA-256 hash to a Fiber hold invoice.
I get a deal link to send the brand."

## 0:55–1:25 — Brand opens deal link & locks funds (Profile B)

Screen: Switch to Profile B (Brand). Paste the `/deal/<id>` link. Brand sees
only the Brand workspace: brief, 10 CKB price, creator pubkey, and channel
balance. Click **Lock 10 CKB in Hold Invoice**. Switch back to Profile A and
show the status automatically update to **Funds locked in Fiber (Received)**.

Say: "The brand opens the link on their own browser, reviews the brief, and
locks 10 testnet CKB in the hold invoice. On my creator screen, the deal flips
to Received — I can see the funds are locked before I upload anything, and if
the deal falls through, cancelling refunds the brand."

## 1:25–2:05 — Encrypted delivery, atomic settle & unlock

Screen: Profile A uploads the raw `.mp4` clip. It encrypts in-browser and
uploads only ciphertext + a watermarked poster. Switch briefly to Profile B to
show the watermarked preview. Back on Profile A, click **Settle Invoice & Get
Paid (10 CKB)**. Status flips to **Paid** and creator channel balance goes up
by 10 CKB. Switch to Profile B and click **Verify Key, Decrypt & Download Raw
Clip**. Open the downloaded file and play a few seconds with no watermark.

Say: "The raw clip is encrypted in my browser under a key derived from the hold
invoice secret — the relay server never sees the key or the raw video. When I
settle, Fiber pays me 10 CKB and reveals the exact preimage to the brand's own
Fiber node in the same action. The brand verifies the hash, decrypts, and
downloads the clean raw clip."

## 2:05–2:35 — Honest limits & close

Screen: Briefly show the wallet balances before/after (brand -10 CKB, creator
+10 CKB) and mention `/sandbox` for judges.

Say: "This is live on Nervos Fiber testnet using v0.10.1. Two honest limits: if
a creator neither settles nor cancels, funds can stay locked for hours until
expiry; and pricing is testnet CKB today until UDT stablecoin channels replace
it. Judges who want to test in two minutes without funding wallets can also use
the clearly labelled custodial `/sandbox` route. That is ClipLock."
