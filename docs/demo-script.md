# Demo video script (2 to 3 minutes)

Record with two separate browser profiles: Profile A for the creator and Profile B for the brand. Show real testnet payments, not mock mode. Keep the status stepper visible in every shot.

Before recording:
- Start `node scripts/serve.mjs` so `http://localhost:8000` is running.
- Profile A (`/creator`): wallet unlocked, funded, channel `ChannelReady`.
- Profile B (`/brand`): wallet unlocked, funded, channel `ChannelReady`.
- Have one short `.mp4` clip ready (5 to 15 seconds, under 50 MB). Price the deal at 10 CKB so balances move by a round number.

[YOUR NOTE: Adjust the spoken lines below so they sound natural in your own voice.]

## 0:00 to 0:25 — The problem

Screen: `http://localhost:8000` landing page showing "I'm a creator" and "I'm a brand".

Say: "When a brand hires me to shoot a short UGC clip, neither of us wants to go first. If I send the raw video before payment, I can get ghosted. If the brand pays upfront, they are paying for footage they have not seen. ClipLock fixes the order of steps using a Nervos Fiber hold invoice, with each person running their own wallet in the browser."

## 0:25 to 0:55 — Creator makes a deal link (Profile A)

Screen: Profile A on `/creator`. Show the wallet bar with CKB testnet address and channel balance. Enter a brief and 10 CKB, then click create. Copy the `/deal/<id>` link.

Say: "My keys live encrypted in my browser and never go to the server. When I create a deal, the browser generates a random 32-byte secret and commits only its SHA-256 hash to a Fiber hold invoice. I get a link to send to the brand."

## 0:55 to 1:25 — Brand locks payment (Profile B)

Screen: Profile B opens the `/deal/<id>` link. Show the brief, 10 CKB price, and channel balance. Click "Lock 10 CKB in Hold Invoice". Switch to Profile A and show the stepper move to "Funds locked".

Say: "The brand opens the link on their own browser and pays the hold invoice. Funds lock in Fiber. On my screen the deal moves to Funds locked, so I know the money is committed before I upload anything. If we cancel here, the funds return to the brand."

## 1:25 to 2:05 — Deliver, settle, and unlock

Screen: Profile A selects the raw `.mp4` clip and uploads it. Switch briefly to Profile B to show the watermarked preview frame. Back on Profile A, click "Settle Invoice & Get Paid (10 CKB)". Show the stepper move to Settled and the creator channel balance increase by 10 CKB. Switch to Profile B and click "Verify Key, Decrypt & Download Raw Clip". Open the downloaded file and play a few seconds with no watermark.

Say: "The clip encrypts in my browser using a key derived from the hold invoice secret. The relay server only sees ciphertext and a watermarked preview. When I settle, I claim the 10 testnet CKB and reveal the preimage in the same action. The brand's Fiber node reads that preimage from settlement, checks it against the invoice hash, and decrypts the raw video."

## 2:05 to 2:35 — Limits and close

Screen: Show updated balances on both profiles (brand down 10 CKB, creator up 10 CKB). Mention `/sandbox`.

Say: "Everything here ran on Nervos Fiber testnet v0.10.1. Two honest limits: if a creator neither settles nor cancels, funds can stay locked for hours until expiry, and pricing is testnet CKB until stablecoin channels replace it. Judges who want to test in two minutes without funding wallets can use `/sandbox`. That is ClipLock."
