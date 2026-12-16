// Exercises scripts/serve.mjs demo API against fake FNN nodes.
// Run: node test/demo-api.test.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

function fakeFnn(role, state) {
  return createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    const params = body.params?.[0] ?? {};
    let result;
    switch (body.method) {
      case "node_info":
        result = { pubkey: `02${role}`, version: "0.10.1" };
        break;
      case "new_invoice":
        assert.equal(params.currency, "Fibt");
        assert.equal(params.hash_algorithm, "sha256");
        state.status = "Open";
        state.hash = params.payment_hash;
        result = { invoice_address: "fibt1fakeinvoice" };
        break;
      case "send_payment":
        state.status = "Received";
        result = { status: "Created", payment_hash: state.hash };
        break;
      case "get_invoice":
        result = { status: state.status };
        break;
      case "settle_invoice":
        state.status = "Paid";
        state.preimage = params.payment_preimage;
        result = {};
        break;
      case "get_payment":
        result = { status: "Success", payment_preimage: state.preimage };
        break;
      case "cancel_invoice":
        state.status = "Cancelled";
        result = {};
        break;
      default:
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { message: "unknown" } }));
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
  });
}

const state = {};
const creator = fakeFnn("aa", state);
const brand = fakeFnn("bb", state);
await Promise.all([
  new Promise((r) => creator.listen(0, "127.0.0.1", r)),
  new Promise((r) => brand.listen(0, "127.0.0.1", r)),
]);

const port = 18317;
const server = spawn(process.execPath, ["scripts/serve.mjs"], {
  cwd: fileURLToPath(new URL("..", import.meta.url)),
  env: {
    ...process.env,
    PORT: String(port),
    HOST: "0.0.0.0",
    SANDBOX_ENABLED: "1",
    CREATOR_RPC: `http://127.0.0.1:${creator.address().port}`,
    BRAND_RPC: `http://127.0.0.1:${brand.address().port}`,
  },
  stdio: "ignore",
});

const base = `http://127.0.0.1:${port}`;
async function api(path, options = {}) {
  const res = await fetch(base + path, {
    headers: { "content-type": "application/json" },
    ...options,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

try {
  // Wait for the server.
  for (let i = 0; ; i++) {
    try {
      const health = await api("/api/health");
      if (health.body?.ok) break;
    } catch { /* retry */ }
    if (i > 50) throw new Error("server did not start");
    await new Promise((r) => setTimeout(r, 100));
  }

  const hash = "ab".repeat(32);
  const preimage = "cd".repeat(32);

  // /healthz returns 200 with relay + sandbox state and is excluded from rate limits.
  const hz = await api("/healthz");
  assert.equal(hz.status, 200);
  assert.equal(hz.body.ok, true);
  assert.equal(hz.body.relay, "up");
  assert.equal(hz.body.sandbox, "ready");

  // Amount cap is enforced.
  let r = await api("/api/invoice", {
    method: "POST",
    body: JSON.stringify({ amountCkb: 5000, paymentHashHex: hash }),
  });
  assert.equal(r.status, 400);

  r = await api("/api/invoice", {
    method: "POST",
    body: JSON.stringify({ amountCkb: 10, paymentHashHex: hash, description: "test" }),
  });
  assert.equal(r.body.invoiceAddress, "fibt1fakeinvoice");

  // Unknown deals are refused.
  r = await api("/api/pay", {
    method: "POST",
    body: JSON.stringify({ paymentHashHex: "ef".repeat(32) }),
  });
  assert.equal(r.status, 400);

  r = await api("/api/pay", { method: "POST", body: JSON.stringify({ paymentHashHex: hash }) });
  assert.equal(r.status, 200);
  r = await api(`/api/invoice/${hash}`);
  assert.equal(r.body.status, "Received");

  r = await api("/api/settle", {
    method: "POST",
    body: JSON.stringify({ paymentHashHex: hash, preimageHex: preimage }),
  });
  assert.equal(r.status, 200);
  r = await api(`/api/payment/${hash}`);
  assert.equal(r.body.paymentPreimage, "0x" + preimage);

  // Raw RPC proxy must be off on a public bind.
  const raw = await fetch(base + "/rpc/creator", { method: "POST", body: "{}" });
  assert.equal(raw.status, 403);

  // Invoice creation rate limit is enforced (default 10/min per IP).
  let got429 = false;
  for (let i = 0; i < 12; i++) {
    const h = i.toString(16).padStart(64, "0");
    const res = await api("/api/invoice", {
      method: "POST",
      body: JSON.stringify({ amountCkb: 1, paymentHashHex: h, description: "rl" }),
    });
    if (res.status === 429) {
      got429 = true;
      break;
    }
  }
  assert.equal(got429, true, "expected 429 from invoice rate limit");

  console.log("demo-api.test.mjs: all assertions passed");
} finally {
  server.kill();
  creator.close();
  brand.close();
}
