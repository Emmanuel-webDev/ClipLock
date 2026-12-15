// Fiber Network adapter: JSON-RPC to FNN nodes.
//
// Two nodes take part in a deal:
//   creator node - creates the hold invoice, settles it with the preimage
//   brand node   - pays the hold invoice; funds lock until settlement
//
// Hold invoice flow (fiber.world hold-invoice docs):
//   new_invoice with payment_hash only (no payment_preimage) = hold invoice
//   send_payment from the brand node -> invoice state "Received" (held)
//   settle_invoice with payment_preimage on the creator node -> "Paid"
//   cancel_invoice -> held funds return to the brand
//
// Amounts on the RPC wire are 0x-prefixed hex integers in shannons
// (1 CKB = 100_000_000 shannons). Testnet currency is "Fibt".
// Invoice expiry is in seconds, also hex-encoded.

export const SHANNONS_PER_CKB = 100_000_000n;
export const DEFAULT_EXPIRY_SECONDS = 86_400; // 24 hours

export function validateAmountCkb(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("price must be a positive number of CKB");
  }
  if (amount > 10_000) {
    throw new Error("price looks too large for a testnet demo (max 10,000 CKB)");
  }
  // Reject amounts finer than one shannon.
  if (Math.abs(amount * 1e8 - Math.round(amount * 1e8)) > 1e-6) {
    throw new Error("price has more than 8 decimal places (below 1 shannon)");
  }
  return amount;
}

export function ckbToHexShannons(ckb) {
  const shannons = BigInt(Math.round(validateAmountCkb(ckb) * 1e8));
  return "0x" + shannons.toString(16);
}

function with0x(hex) {
  return "0x" + String(hex).trim().replace(/^0x/i, "").toLowerCase();
}

export function formatFiberError(err) {
  const msg = String(err?.message ?? err ?? "Something went wrong.");
  const lower = msg.toLowerCase();
  if (lower.includes("wrong password")) {
    return "Wrong password. Check your wallet password and try again.";
  }
  if (lower.includes("not enough capacity") || lower.includes("insufficient capacity") || lower.includes("no live cells") || lower.includes("wallet not funded")) {
    return "Your wallet needs more testnet CKB. Claim free testnet CKB from the faucet, wait 30 seconds, and click Refresh.";
  }
  if (lower.includes("cannot reach") || lower.includes("no answer") || lower.includes("econnrefused") || lower.includes("failed to fetch")) {
    return "Could not reach the payment network. Check your internet connection and try again.";
  }
  if (lower.includes("peer") && (lower.includes("unreachable") || lower.includes("not found") || lower.includes("dial") || lower.includes("connect"))) {
    return "The other person's browser appears offline. Make sure both tabs are open and try again.";
  }
  if (lower.includes("not ready") || lower.includes("collaborating") || lower.includes("awaiting")) {
    return "Your payment channel is still activating. Wait about a minute, click Refresh, and try again.";
  }
  if (lower.includes("insufficient") || lower.includes("no path") || lower.includes("route") || lower.includes("balance") || lower.includes("liquidity")) {
    return "Not enough available balance for this payment. Make sure your payment channel is active and has enough CKB ready for deals.";
  }
  if (lower.includes("expired") || lower.includes("invoiceexpired")) {
    return "This deal link has expired. Ask the creator to send a fresh deal link.";
  }
  if (lower.includes("preimage") || lower.includes("hash mismatch") || lower.includes("does not match")) {
    return "The unlock key did not match this deal. Do not pay again — ask the creator to check the deal.";
  }
  if (lower.includes("invoicestillopen")) {
    return "Payment has not locked yet. Wait until the deal shows Funds locked before releasing the clip.";
  }
  if (lower.includes("rate limit") || lower.includes("too many")) {
    return "Too many requests in a short time. Wait a minute and try again.";
  }
  if (lower.includes("upload too large")) {
    return "That video file is too large (max 50 MB). Trim or compress it and try again.";
  }
  return msg;
}

export class FnnRpc {
  constructor(endpoint, { timeoutMs = 15_000 } = {}) {
    if (!endpoint) throw new Error("RPC endpoint is empty");
    this.endpoint = endpoint.replace(/\/$/, "");
    this.timeoutMs = timeoutMs;
    this.id = 0;
  }

  async call(method, params) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res;
    try {
      res = await fetch(this.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: ++this.id,
          method,
          ...(params === undefined ? {} : { params: [params] }),
        }),
        signal: controller.signal,
      });
    } catch (err) {
      if (err.name === "AbortError") {
        throw new Error(
          `${method}: no answer from ${this.endpoint} within ${this.timeoutMs / 1000}s. Is the node running?`,
        );
      }
      throw new Error(
        `${method}: cannot reach ${this.endpoint} (${err.message}). ` +
          "Check the node is running and the endpoint is right. If the page is " +
          "hosted (e.g. GitHub Pages), the browser may also block calls to " +
          "127.0.0.1 — run the site locally with scripts/serve.mjs instead.",
      );
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) throw new Error(`${method}: HTTP ${res.status} from ${this.endpoint}`);
    const body = await res.json().catch(() => null);
    if (!body) throw new Error(`${method}: node returned a non-JSON response`);
    if (body.error) {
      throw new Error(`${method}: ${body.error.message ?? JSON.stringify(body.error)}`);
    }
    return body.result;
  }

  nodeInfo() {
    return this.call("node_info");
  }

  listPeers() {
    return this.call("list_peers");
  }

  connectPeer(address) {
    return this.call("connect_peer", { address, save: true });
  }

  listChannels({ pubkey, includeClosed = false } = {}) {
    return this.call("list_channels", {
      ...(pubkey ? { pubkey } : {}),
      include_closed: includeClosed,
    });
  }

  openChannel({ pubkey, fundingAmountCkb, isPublic = false }) {
    return this.call("open_channel", {
      pubkey,
      funding_amount: ckbToHexShannons(fundingAmountCkb),
      public: isPublic,
    });
  }

  // Hold invoice: hash only, the preimage never goes to the node here.
  async createHoldInvoice({ amountCkb, paymentHashHex, description, expirySeconds = DEFAULT_EXPIRY_SECONDS }) {
    const result = await this.call("new_invoice", {
      amount: ckbToHexShannons(amountCkb),
      currency: "Fibt",
      payment_hash: with0x(paymentHashHex),
      hash_algorithm: "sha256",
      expiry: "0x" + expirySeconds.toString(16),
      description: description?.slice(0, 639),
    });
    const address = result?.invoice_address;
    if (!address) throw new Error("new_invoice returned no invoice_address");
    return address;
  }

  getInvoice(paymentHashHex) {
    return this.call("get_invoice", { payment_hash: with0x(paymentHashHex) });
  }

  payInvoice(invoiceAddress) {
    return this.call("send_payment", { invoice: invoiceAddress });
  }

  getPayment(paymentHashHex) {
    return this.call("get_payment", { payment_hash: with0x(paymentHashHex) });
  }

  settleInvoice(paymentHashHex, preimageHex) {
    return this.call("settle_invoice", {
      payment_hash: with0x(paymentHashHex),
      payment_preimage: with0x(preimageHex),
    });
  }

  cancelInvoice(paymentHashHex) {
    return this.call("cancel_invoice", { payment_hash: with0x(paymentHashHex) });
  }

  // Primary unlock path: after settlement, the payer's node returns the
  // exact preimage in get_payment (proven on FNN v0.10.1 testnet; v0.9
  // did not expose it, which is why 0.10.1 is pinned everywhere). Return
  // null when absent so the UI can fall back to manual key entry.
  async tryRecoverPreimage(paymentHashHex) {
    try {
      const payment = await this.getPayment(paymentHashHex);
      const candidate =
        payment?.payment_preimage ?? payment?.preimage ?? payment?.fulfill?.payment_preimage;
      if (typeof candidate === "string" && /^0x[0-9a-f]{64}$/i.test(candidate)) {
        return candidate.replace(/^0x/i, "").toLowerCase();
      }
    } catch {
      // Recovery is best-effort; the fallback path handles the rest.
    }
    return null;
  }
}

export function invoiceStatus(invoice) {
  return invoice?.status ?? invoice?.invoice?.status ?? null;
}

export async function waitForInvoiceState(
  rpc,
  paymentHashHex,
  wanted,
  { timeoutMs = 180_000, intervalMs = 2_500, onTick } = {},
) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  for (;;) {
    const invoice = await rpc.getInvoice(paymentHashHex);
    const status = invoiceStatus(invoice);
    if (status !== last) {
      last = status;
      onTick?.(status, invoice);
    }
    if (wanted.includes(status)) return invoice;
    if (status === "Cancelled" || status === "Expired") {
      throw new Error(`invoice ended in state ${status} — no payment was settled`);
    }
    if (Date.now() > deadline) {
      throw new Error(
        `timed out after ${Math.round(timeoutMs / 1000)}s waiting for ${wanted.join(" or ")} ` +
          `(last state: ${status ?? "unknown"}). Check the channel is ChannelReady ` +
          "and the brand node has outbound liquidity toward the creator.",
      );
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

// Client for the restricted demo API in scripts/serve.mjs (hosted-judge
// path). The server holds two pre-funded testnet nodes and only exposes
// the ClipLock flow; raw FNN RPC stays on its localhost. Demo accounts
// are custodial testnet accounts — disclosed in the UI and README.
export class DemoApi {
  constructor(base = "") {
    this.base = base.replace(/\/$/, "");
  }

  async request(path, options = {}) {
    const res = await fetch(this.base + path, {
      headers: { "content-type": "application/json" },
      ...options,
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.error ?? `demo API HTTP ${res.status}`);
    return body;
  }

  nodeInfo() {
    return this.request("/api/health");
  }

  async createHoldInvoice({ amountCkb, paymentHashHex, description }) {
    validateAmountCkb(amountCkb);
    const body = await this.request("/api/invoice", {
      method: "POST",
      body: JSON.stringify({ amountCkb: Number(amountCkb), paymentHashHex, description }),
    });
    return body.invoiceAddress;
  }

  getInvoice(paymentHashHex) {
    return this.request(`/api/invoice/${paymentHashHex}`);
  }

  payInvoice(_invoiceAddress, paymentHashHex) {
    return this.request("/api/pay", {
      method: "POST",
      body: JSON.stringify({ paymentHashHex }),
    });
  }

  async getPayment(paymentHashHex) {
    const body = await this.request(`/api/payment/${paymentHashHex}`);
    return { status: body.status, payment_preimage: body.paymentPreimage };
  }

  async tryRecoverPreimage(paymentHashHex) {
    try {
      const payment = await this.getPayment(paymentHashHex);
      const candidate = payment?.payment_preimage;
      if (typeof candidate === "string" && /^0x[0-9a-f]{64}$/i.test(candidate)) {
        return candidate.replace(/^0x/i, "").toLowerCase();
      }
    } catch {
      // Fall back to manual entry.
    }
    return null;
  }

  settleInvoice(paymentHashHex, preimageHex) {
    return this.request("/api/settle", {
      method: "POST",
      body: JSON.stringify({ paymentHashHex, preimageHex }),
    });
  }

  cancelInvoice(paymentHashHex) {
    return this.request("/api/cancel", {
      method: "POST",
      body: JSON.stringify({ paymentHashHex }),
    });
  }
}

// Offline stand-in so the UI flow can be tried without nodes. Labelled in
// the UI as demo mode. It moves no value and must never be presented as a
// real Fiber payment.
export class MockFiber {
  constructor() {
    this.invoices = new Map();
  }

  async nodeInfo() {
    return { pubkey: "mock-node", version: "demo", mock: true };
  }

  async createHoldInvoice({ amountCkb, paymentHashHex, description }) {
    validateAmountCkb(amountCkb);
    const address = `fibt-mock-${paymentHashHex.slice(0, 24)}`;
    this.invoices.set(paymentHashHex.toLowerCase(), {
      status: "Open",
      amountCkb,
      description,
      address,
    });
    return address;
  }

  async getInvoice(paymentHashHex) {
    const inv = this.invoices.get(paymentHashHex.toLowerCase());
    if (!inv) throw new Error("mock invoice not found — create the deal first");
    return { status: inv.status };
  }

  async payInvoice(invoiceAddress) {
    for (const inv of this.invoices.values()) {
      if (inv.address === invoiceAddress) inv.status = "Received";
    }
    return { status: "Created" };
  }

  async getPayment() {
    return { status: "Success" };
  }

  async tryRecoverPreimage() {
    return null; // demo mode uses the creator-release path, like real FNN today
  }

  async settleInvoice(paymentHashHex) {
    const inv = this.invoices.get(paymentHashHex.toLowerCase());
    if (!inv) throw new Error("mock invoice not found");
    if (inv.status === "Open") {
      throw new Error("InvoiceStillOpen: the brand has not paid yet");
    }
    inv.status = "Paid";
    return {};
  }

  async cancelInvoice(paymentHashHex) {
    const inv = this.invoices.get(paymentHashHex.toLowerCase());
    if (inv) inv.status = "Cancelled";
    return {};
  }
}
