// ClipLock production server:
//   - Static app (dist/ when built via Vite, otherwise project root) with
//     COOP/COEP cross-origin isolation headers required by @nervosnetwork/fiber-js
//   - Thin non-custodial deal relay (/relay/*) — never receives preimage or keys
//   - Restricted judges' sandbox API (/api/*) — custodial testnet accounts for /sandbox only
//   - Local dev RPC proxy (/rpc/creator, /rpc/brand) — localhost only, disabled on public binds

import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createDealRelay } from "./relay.mjs";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const distDir = join(projectRoot, "dist");
const staticRoot =
  process.env.SERVE_ROOT || (existsSync(join(distDir, "index.html")) ? distDir : projectRoot);

const port = Number(process.env.PORT || 8000);
const host = process.env.HOST || (process.env.RENDER ? "0.0.0.0" : "127.0.0.1");
const creatorRpc = process.env.CREATOR_RPC || "http://127.0.0.1:8227";
const brandRpc = process.env.BRAND_RPC || "http://127.0.0.1:8237";
const sandboxEnabled =
  process.env.SANDBOX_ENABLED === "1" ||
  (process.env.SANDBOX_ENABLED !== "0" && (host === "127.0.0.1" || host === "localhost"));
const rawProxyEnabled =
  process.env.ALLOW_RAW_RPC_PROXY === "1" ||
  ((host === "127.0.0.1" || host === "localhost") && process.env.ALLOW_RAW_RPC_PROXY !== "0");
const MAX_DEMO_CKB = Number(process.env.MAX_DEMO_CKB || 50);
const MAX_DEALS = Number(process.env.MAX_DEALS || 200);
const RATE_LIMIT_PER_MIN = Number(process.env.RATE_LIMIT_PER_MIN || 60);
const INVOICE_LIMIT_PER_MIN = Number(process.env.INVOICE_LIMIT_PER_MIN || 10);

const ISOLATION_HEADERS = {
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-embedder-policy": "require-corp",
};

const handleRelay = createDealRelay({
  persistFile: process.env.RELAY_DATA_FILE || join(projectRoot, "relay-data.json"),
});

const deals = new Map(); // sandbox /api/* deals: paymentHashHex -> { invoiceAddress, amountCkb, createdAt }
const rateBuckets = new Map(); // key -> { count, resetAt }

function clientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.trim()) return fwd.split(",")[0].trim();
  return req.socket?.remoteAddress || "unknown";
}

function checkRateLimit(bucketKey, limit, windowMs = 60_000) {
  const now = Date.now();
  let bucket = rateBuckets.get(bucketKey);
  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(bucketKey, bucket);
  }
  bucket.count += 1;
  return bucket.count <= limit;
}

let rpcId = 0;
async function fnn(endpoint, method, params, { timeoutMs = 15_000 } = {}) {
  let response;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++rpcId,
        method,
        ...(params === undefined ? {} : { params: [params] }),
      }),
      signal: controller.signal,
    });
  } catch (err) {
    throw new Error(
      `${method}: cannot reach Fiber node at ${endpoint} (${err.cause?.message ?? err.message}). Is FNN v0.10.1 running?`,
    );
  } finally {
    clearTimeout(timer);
  }
  const body = await response.json().catch(() => null);
  if (!body) throw new Error(`${method}: node returned a non-JSON response`);
  if (body.error) throw new Error(`${method}: ${body.error.message ?? JSON.stringify(body.error)}`);
  return body.result;
}

async function getSandboxState() {
  if (!sandboxEnabled) return "disabled";
  try {
    await Promise.all([
      fnn(creatorRpc, "node_info", undefined, { timeoutMs: 1_500 }),
      fnn(brandRpc, "node_info", undefined, { timeoutMs: 1_500 }),
    ]);
    return "ready";
  } catch {
    return "warming";
  }
}

function sendJson(res, status, value) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 65_536) throw new Error("request body too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function cleanHash(value) {
  const hash = String(value ?? "").trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("invalid payment hash");
  return hash;
}

async function handleApi(req, res, url) {
  const ip = clientIp(req);
  if (!checkRateLimit(`api:${ip}`, RATE_LIMIT_PER_MIN)) {
    return sendJson(res, 429, { error: "rate limit exceeded — wait a minute and try again" });
  }
  try {
    if (url.pathname === "/api/health" && req.method === "GET") {
      const [creator, brand] = await Promise.all([
        fnn(creatorRpc, "node_info"),
        fnn(brandRpc, "node_info"),
      ]);
      return sendJson(res, 200, {
        ok: true,
        creator: { pubkey: creator?.pubkey, version: creator?.version },
        brand: { pubkey: brand?.pubkey, version: brand?.version },
      });
    }

    if (url.pathname === "/api/invoice" && req.method === "POST") {
      if (!checkRateLimit(`invoice:${ip}`, INVOICE_LIMIT_PER_MIN)) {
        return sendJson(res, 429, { error: "too many invoices created — wait a minute and try again" });
      }
      const body = await readJsonBody(req);
      const amountCkb = Number(body.amountCkb);
      if (!Number.isFinite(amountCkb) || amountCkb <= 0 || amountCkb > MAX_DEMO_CKB) {
        throw new Error(`sandbox amount must be between 0 and ${MAX_DEMO_CKB} CKB`);
      }
      const paymentHashHex = cleanHash(body.paymentHashHex);
      if (deals.size >= MAX_DEALS) throw new Error("sandbox deal limit reached, restart the server");
      const result = await fnn(creatorRpc, "new_invoice", {
        amount: "0x" + BigInt(Math.round(amountCkb * 1e8)).toString(16),
        currency: "Fibt",
        payment_hash: "0x" + paymentHashHex,
        hash_algorithm: "sha256",
        expiry: "0x15180",
        description: String(body.description ?? "ClipLock sandbox").slice(0, 639),
      });
      deals.set(paymentHashHex, {
        invoiceAddress: result.invoice_address,
        amountCkb,
        createdAt: Date.now(),
      });
      return sendJson(res, 200, { invoiceAddress: result.invoice_address });
    }

    const invoiceMatch = url.pathname.match(/^\/api\/invoice\/([0-9a-fx]+)$/i);
    if (invoiceMatch && req.method === "GET") {
      const paymentHashHex = cleanHash(invoiceMatch[1]);
      if (!deals.has(paymentHashHex)) throw new Error("unknown sandbox deal");
      const invoice = await fnn(creatorRpc, "get_invoice", {
        payment_hash: "0x" + paymentHashHex,
      });
      return sendJson(res, 200, { status: invoice?.status ?? null });
    }

    const paymentMatch = url.pathname.match(/^\/api\/payment\/([0-9a-fx]+)$/i);
    if (paymentMatch && req.method === "GET") {
      const paymentHashHex = cleanHash(paymentMatch[1]);
      if (!deals.has(paymentHashHex)) throw new Error("unknown sandbox deal");
      const payment = await fnn(brandRpc, "get_payment", {
        payment_hash: "0x" + paymentHashHex,
      });
      return sendJson(res, 200, {
        status: payment?.status ?? null,
        paymentPreimage: payment?.payment_preimage ?? null,
      });
    }

    if (url.pathname === "/api/pay" && req.method === "POST") {
      const body = await readJsonBody(req);
      const paymentHashHex = cleanHash(body.paymentHashHex);
      const deal = deals.get(paymentHashHex);
      if (!deal) throw new Error("unknown sandbox deal");
      const result = await fnn(brandRpc, "send_payment", { invoice: deal.invoiceAddress });
      return sendJson(res, 200, { status: result?.status ?? null });
    }

    if (url.pathname === "/api/settle" && req.method === "POST") {
      const body = await readJsonBody(req);
      const paymentHashHex = cleanHash(body.paymentHashHex);
      const preimageHex = cleanHash(body.preimageHex);
      if (!deals.has(paymentHashHex)) throw new Error("unknown sandbox deal");
      await fnn(creatorRpc, "settle_invoice", {
        payment_hash: "0x" + paymentHashHex,
        payment_preimage: "0x" + preimageHex,
      });
      return sendJson(res, 200, { ok: true });
    }

    if (url.pathname === "/api/cancel" && req.method === "POST") {
      const body = await readJsonBody(req);
      const paymentHashHex = cleanHash(body.paymentHashHex);
      if (!deals.has(paymentHashHex)) throw new Error("unknown sandbox deal");
      await fnn(creatorRpc, "cancel_invoice", { payment_hash: "0x" + paymentHashHex });
      return sendJson(res, 200, { ok: true });
    }

    return sendJson(res, 404, { error: "unknown sandbox API route" });
  } catch (err) {
    return sendJson(res, 400, { error: err.message });
  }
}

async function rawProxy(req, res, upstream) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  try {
    const response = await fetch(upstream, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: Buffer.concat(chunks),
    });
    res.writeHead(response.status, { "content-type": "application/json" });
    res.end(await response.text());
  } catch (err) {
    sendJson(res, 502, {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32000,
        message: `ClipLock proxy cannot reach the Fiber node at ${upstream} (${err.cause?.message ?? err.message}). Is FNN running?`,
      },
    });
  }
}

const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".md": "text/markdown; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
};

const SPA_ROUTES = [/^\/$/, /^\/creator(\/[^/]+)?$/, /^\/brand$/, /^\/deal\/[^/]+$/, /^\/sandbox$/];

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/healthz" && req.method === "GET") {
    const sandbox = await getSandboxState();
    return sendJson(res, 200, { ok: true, relay: "up", sandbox });
  }
  if (url.pathname.startsWith("/relay/")) return handleRelay(req, res, url);
  if (url.pathname.startsWith("/api/")) return handleApi(req, res, url);
  if (url.pathname === "/rpc/creator" || url.pathname === "/rpc/brand") {
    if (!rawProxyEnabled) {
      return sendJson(res, 403, {
        error: "raw RPC proxy is disabled on public hosts",
      });
    }
    return rawProxy(req, res, url.pathname === "/rpc/creator" ? creatorRpc : brandRpc);
  }

  const isSpaRoute = SPA_ROUTES.some((re) => re.test(url.pathname));
  const pathname = isSpaRoute ? "/index.html" : url.pathname;
  const filePath = normalize(join(staticRoot, pathname));
  if (!filePath.startsWith(staticRoot)) {
    res.writeHead(403).end("forbidden");
    return;
  }
  try {
    const body = await readFile(filePath);
    res.writeHead(200, {
      "content-type": types[extname(filePath)] || "application/octet-stream",
      "cache-control": "no-store",
      ...ISOLATION_HEADERS,
    });
    res.end(body);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" }).end("not found");
  }
});

server.listen(port, host, () => {
  console.log(`ClipLock running at http://${host}:${port} (root: ${staticRoot})`);
  console.log(`  deal relay (non-custodial): /relay/deals`);
  console.log(`  judges' sandbox API (/sandbox): /api/* -> creator ${creatorRpc}, brand ${brandRpc}`);
  console.log(
    rawProxyEnabled
      ? `  raw RPC proxy (local dev only): /rpc/creator, /rpc/brand`
      : `  raw RPC proxy: disabled (public host)`,
  );
  console.log("  COOP/COEP cross-origin isolation headers: enabled");
  console.log("Press Ctrl+C to stop.");
});
