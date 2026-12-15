// Tests for the thin non-custodial deal relay API (no-preimage guard,
// status transitions, creator-token enforcement, upload size cap, rate limit).
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createDealRelay } from "../scripts/relay.mjs";

const handler = createDealRelay({
  maxUploadBytes: 4096,
  rateLimitPerMin: 50,
  createLimitPerMin: 3,
});

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  return handler(req, res, url);
});

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

async function req(path, options = {}) {
  const res = await fetch(base + path, {
    headers: { "content-type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

try {
  const hash = "11".repeat(32);

  // 1. Reject creating a deal that smuggles a preimage field.
  let r = await req("/relay/deals", {
    method: "POST",
    body: JSON.stringify({
      brief: "UGC clip",
      priceCkb: 10,
      creatorPubkey: "02aa",
      paymentHashHex: hash,
      invoiceAddress: "fibt1test",
      preimage: "22".repeat(32),
    }),
  });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /preimage/i);

  // 2. Create a valid deal.
  r = await req("/relay/deals", {
    method: "POST",
    body: JSON.stringify({
      brief: "Skincare routine 30s",
      priceCkb: 15,
      deadline: "2026-12-18",
      creatorPubkey: "02creatorpubkey",
      creatorPeerAddr: "/ip4/127.0.0.1/tcp/8228",
      paymentHashHex: hash,
      invoiceAddress: "fibt1validinvoice",
    }),
  });
  assert.equal(r.status, 201);
  const { id, creatorToken, deal } = r.body;
  assert.equal(deal.status, "created");
  assert.equal(deal.hasClip, false);

  // 3. Cannot deliver before funds are locked (status=created).
  r = await req(`/relay/deals/${id}/deliver`, {
    method: "POST",
    headers: { "x-creator-token": creatorToken },
    body: JSON.stringify({ iv: "AAAA", ciphertext: "BBBB" }),
  });
  assert.equal(r.status, 400);

  // 4. Cannot settle directly from created.
  r = await req(`/relay/deals/${id}/status`, {
    method: "POST",
    headers: { "x-creator-token": creatorToken },
    body: JSON.stringify({ status: "settled" }),
  });
  assert.equal(r.status, 400);

  // 5. Heartbeat marks brand online; transition created -> funded.
  r = await req(`/relay/deals/${id}/heartbeat`, {
    method: "POST",
    body: JSON.stringify({ role: "brand" }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.deal.presence.brandOnline, true);
  assert.equal(r.body.deal.presence.creatorOnline, true);

  r = await req(`/relay/deals/${id}/status`, {
    method: "POST",
    body: JSON.stringify({ status: "funded", note: "Hold invoice Received" }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.deal.status, "funded");

  // 6. Unauthorized clip delivery is rejected (missing/wrong creator token).
  r = await req(`/relay/deals/${id}/deliver`, {
    method: "POST",
    headers: { "x-creator-token": "wrong" },
    body: JSON.stringify({ iv: "AAAA", ciphertext: "BBBB" }),
  });
  assert.equal(r.status, 403);

  // 7. Deliver payload containing preimage is rejected.
  r = await req(`/relay/deals/${id}/deliver`, {
    method: "POST",
    headers: { "x-creator-token": creatorToken },
    body: JSON.stringify({ iv: "AAAA", ciphertext: "BBBB", payment_preimage: "0x1234" }),
  });
  assert.equal(r.status, 400);

  // 8. Oversized upload is rejected (413).
  r = await req(`/relay/deals/${id}/deliver`, {
    method: "POST",
    headers: { "x-creator-token": creatorToken },
    body: JSON.stringify({ iv: "AAAA", ciphertext: "x".repeat(5000) }),
  });
  assert.equal(r.status, 413);

  // 9. Valid encrypted clip delivery transitions funded -> delivered.
  r = await req(`/relay/deals/${id}/deliver`, {
    method: "POST",
    headers: { "x-creator-token": creatorToken },
    body: JSON.stringify({
      fileName: "skincare.mp4",
      mimeType: "video/mp4",
      iv: "AAAA",
      ciphertext: "BBBB",
      posterDataUrl: "data:image/jpeg;base64,CCCC",
    }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.deal.status, "delivered");
  assert.equal(r.body.deal.hasClip, true);

  // 10. Brand approves watermarked preview and can fetch encrypted clip.
  r = await req(`/relay/deals/${id}/approve`, {
    method: "POST",
    body: JSON.stringify({ approved: true }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.deal.brandApproved, true);

  r = await req(`/relay/deals/${id}/clip`);
  assert.equal(r.status, 200);
  assert.equal(r.body.clip.ciphertext, "BBBB");

  // 11. Settle requires creator token; then unlocked works.
  r = await req(`/relay/deals/${id}/status`, {
    method: "POST",
    body: JSON.stringify({ status: "settled" }),
  });
  assert.equal(r.status, 403);

  r = await req(`/relay/deals/${id}/status`, {
    method: "POST",
    headers: { "x-creator-token": creatorToken },
    body: JSON.stringify({ status: "settled" }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.deal.status, "settled");

  r = await req(`/relay/deals/${id}/status`, {
    method: "POST",
    body: JSON.stringify({ status: "unlocked" }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.deal.status, "unlocked");

  // 12. Terminal state cannot be cancelled.
  r = await req(`/relay/deals/${id}/status`, {
    method: "POST",
    headers: { "x-creator-token": creatorToken },
    body: JSON.stringify({ status: "cancelled" }),
  });
  assert.equal(r.status, 400);

  // 13. Deal creation rate limit (3/min) triggers 429 on 4th creation.
  let got429 = false;
  for (let i = 0; i < 4; i++) {
    r = await req("/relay/deals", {
      method: "POST",
      body: JSON.stringify({
        brief: "rate test " + i,
        priceCkb: 5,
        creatorPubkey: "02aa",
        paymentHashHex: i.toString(16).padStart(64, "a"),
        invoiceAddress: "fibt1rl",
      }),
    });
    if (r.status === 429) {
      got429 = true;
      break;
    }
  }
  assert.equal(got429, true, "expected 429 on relay deal creation rate limit");

  console.log("relay.test.mjs: all assertions passed");
} finally {
  server.close();
}
