# ClipLock demo video script (2–3 minutes)

Record the real flow, not demo mode. Hosted demo mode or your two local
nodes both count — say which one is on screen. Keep the deal-state
checklist and the log visible; they carry the proof. Price the clip at
10 CKB so balances move by a round number.

Before recording: both nodes running, channel `ChannelReady`, brand
balance noted, one real UGC-style clip ready, browser zoomed so text is
readable, notifications off.

## 0:00–0:25 — The problem

Screen: ClipLock page, tagline visible.

Say: “I make UGC for brands. The awkward part is not shooting the clip,
it is getting paid. If I send the raw file first, the brand can use it
and ghost me. If the brand pays first, they are paying for work they
have not seen. And from Nigeria, even when a brand wants to pay, the
usual rails often do not work. ClipLock fixes the order of operations
with a Fiber hold invoice.”

## 0:25–0:50 — Brief accepted, funds locked

Screen: creator panel. Pick the clip, set 10 CKB, brief filled in.
Click “Encrypt clip & create hold invoice.” Point at the payment hash
and the watermarked preview.

Say: “The creator accepts the brief and creates a hold invoice. The clip
is encrypted in the browser. The decryption key is a secret whose hash
is committed in the invoice — the brand sees a watermarked preview, not
the raw file.”

Click Pay as the brand. Wait for the log: invoice `Received`.

Say: “The brand pays, and the funds lock in Fiber. This is the part a
normal invoice cannot do: the creator can see the money is committed
before releasing anything, but cannot take it yet. If the deal dies
here, cancelling returns the funds.”

## 0:50–1:35 — Deliver, settle, unlock

Screen: deal-state checklist. Click “Settle invoice & release the key.”
Log shows `Paid`. Then click unlock as the brand. Raw clip downloads;
open it and play a few seconds, watermark gone.

Say: “Delivery and payment are the same action. Settling claims the
locked funds and reveals the key. The brand's own Fiber node returns
that key from settlement, ClipLock checks it against the invoice hash,
and the raw clip decrypts. Nobody held the money in the middle, and
nobody had to trust the other side.”

Show balances if you can (channel list or node info): brand down 10,
creator up 10. Give it a few seconds — settlement is async.

## 1:35–2:10 — The two-device story and honest limits

Screen: download the deal package, show it is a JSON file; or show the
import box.

Say: “Creator and brand do not share a screen in real use. The creator
sends a deal package with the encrypted clip and the invoice. It never
contains the key — the app rejects any package that does. Two honest
limits: if a creator neither settles nor cancels, funds can stay locked
for hours until expiry, so reputation matters. And payment guarantees
the key, not that the clip is good. The preview and the creator's track
record cover that.”

## 2:10–2:40 — Close

Screen: README “real vs simulated” section, briefly.

Say: “What you saw is real Fiber testnet: hold invoice, locked funds,
settlement, key reveal. The demo runs both nodes server-side with
testnet accounts so judges need no wallet — that part is disclosed in
the repo. In production, creators and brands run their own nodes, prices
move to a stablecoin, and a creator in Lagos gets paid for a clip the
moment it is delivered. That is ClipLock.”

## Recording checklist

- Say “testnet” out loud at least once. Do not claim mainnet or real money.
- Show the `Received` state before settling. That held state is the product.
- Show the downloaded raw clip playing without the watermark.
- Keep it under 3 minutes. One take with small pauses beats heavy editing.
- Upload unlisted/public as the submission requires, and put the link in
  the CKBoost project submission quest.
