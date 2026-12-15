// Browser-embedded Fiber Network node wrapper around @nervosnetwork/fiber-js@0.10.1.
//
// Browser/WASM nodes cannot accept inbound connections. Instead, both creator
// and brand connect outbound over WSS to the public testnet relay `bottle`,
// set announce_listening_addr: false, and each opens their own channel (>= 500
// CKB auto-accept threshold) to `bottle`. Payments route through `bottle`,
// falling back to `bottle` as a trampoline hop if gossip routing fails.

import { Fiber } from "@nervosnetwork/fiber-js";
import { parseDocument } from "yaml";
import { ckbToHexShannons, DEFAULT_EXPIRY_SECONDS } from "./fiber.js";

export const TESTNET_CKB_RPC = "https://testnet.ckbapp.dev/";

export const BOTTLE_WSS_ADDR =
  "/dns4/bottle.fiber.channel/tcp/443/wss/p2p/QmXen3eUHhywmutEzydCsW4hXBoeVmdET2FJvMX69XJ1Eo";
export const BOTTLE_PUBKEY =
  "02b6d4e3ab86a2ca2fad6fae0ecb2e1e559e0b911939872a90abdda6d20302be71";

export const TESTNET_WSS_BOOTNODES = [
  BOTTLE_WSS_ADDR,
  "/dns4/thrall.fiber.channel/tcp/443/wss/p2p/Qmes1EBD4yNo9Ywkfe6eRw9tG1nVNGLDmMud1xJMsoYFKy",
  "/dns4/onyxia.fiber.channel/tcp/443/wss/p2p/QmdyQWjPtbK4NWWsvy8s69NGJaQULwgeQDT5ZpNDrTNaeV",
];

// Public testnet relays auto-accept channels funded with at least 500 CKB.
// Users need ~562 CKB on-chain (500 CKB channel + ~61 CKB change cell + fees).
export const CHANNEL_RESERVE_CKB = 100;
export const AUTO_ACCEPT_CHANNEL_CKB = 500;
export const RECOMMENDED_WALLET_CKB = 562;

export function recommendedFundingCkb(dealPriceCkb) {
  const price = Math.max(1, Number(dealPriceCkb) || 10);
  return Math.max(AUTO_ACCEPT_CHANNEL_CKB, Math.ceil(price + CHANNEL_RESERVE_CKB + 20));
}

export function usableAfterReserveCkb(fundingCkb) {
  return Math.max(0, Number(fundingCkb) - CHANNEL_RESERVE_CKB);
}

export function friendlyChannelState(state) {
  const s = String(state || "").toLowerCase();
  if (s.includes("channelready") || s.includes("channel_ready")) {
    return "Payment channel active — ready for deals.";
  }
  if (s.includes("awaitingtxsignatures")) {
    return "Step 2 of 3: Signing and submitting to the network…";
  }
  if (s.includes("awaitingchannelready")) {
    return "Step 3 of 3: Waiting for network confirmation (about 1 minute)…";
  }
  if (s.includes("collaborating") || s.includes("negotiating")) {
    return "Step 1 of 3: Setting up your payment channel…";
  }
  return "Setting up your payment channel (about 1 minute)…";
}

export function summarizeChannels(channels = []) {
  let usableLocalCkb = 0;
  let remoteCkb = 0;
  let offeredTlcCkb = 0;
  let receivedTlcCkb = 0;
  let readyCount = 0;
  let pendingCount = 0;
  for (const ch of channels) {
    const state = ch?.state?.state_name ?? ch?.state ?? "";
    const local = Number(BigInt(ch?.local_balance || "0x0")) / 1e8;
    const remote = Number(BigInt(ch?.remote_balance || "0x0")) / 1e8;
    const offered = Number(BigInt(ch?.offered_tlc_balance || "0x0")) / 1e8;
    const received = Number(BigInt(ch?.received_tlc_balance || "0x0")) / 1e8;
    offeredTlcCkb += offered;
    receivedTlcCkb += received;
    if (state === "ChannelReady" || state === "CHANNEL_READY") {
      readyCount += 1;
      usableLocalCkb += local;
      remoteCkb += remote;
    } else if (!String(state).toLowerCase().includes("closed")) {
      pendingCount += 1;
    }
  }
  return { usableLocalCkb, remoteCkb, offeredTlcCkb, receivedTlcCkb, readyCount, pendingCount };
}

function with0x(hex) {
  return "0x" + String(hex).trim().replace(/^0x/i, "").toLowerCase();
}

export class BrowserFiberNode {
  constructor({ ckbRpcUrl = TESTNET_CKB_RPC, databasePrefix = "/cliplock-wasm" } = {}) {
    this.ckbRpcUrl = ckbRpcUrl;
    this.databasePrefix = databasePrefix;
    this.fiber = null;
    this.started = false;
  }

  async start({ fiberKey, ckbKey }) {
    if (!globalThis.crossOriginIsolated) {
      throw new Error(
        "Browser Fiber node requires cross-origin isolation (COOP/COEP headers). Serve ClipLock via 'npm run dev' or 'node scripts/serve.mjs'.",
      );
    }
    const fiber = new Fiber();
    const rawConfig = fiber.getDefaultConfig("testnet", this.ckbRpcUrl);
    const doc = parseDocument(rawConfig, { schema: "failsafe" });
    doc.setIn(["fiber", "listening_addr"], "/ip4/127.0.0.1/tcp/8228");
    doc.setIn(["fiber", "bootnode_addrs"], TESTNET_WSS_BOOTNODES);
    // yaml's failsafe schema only tags strings/seqs/maps, so pass "false" as a string.
    doc.setIn(["fiber", "announce_listening_addr"], "false");

    await fiber.start(
      doc.toString({ lineWidth: 0 }),
      fiberKey,
      ckbKey,
      undefined,
      "info",
      this.databasePrefix,
    );
    this.fiber = fiber;
    this.started = true;
    // Proactively ensure connection to bottle WSS relay.
    await this.fiber.connectPeer({ address: BOTTLE_WSS_ADDR, save: true }).catch(() => {});
    return this.nodeInfo();
  }

  _requireStarted() {
    if (!this.fiber || !this.started) {
      throw new Error("Unlock your local Fiber wallet first.");
    }
  }

  async stop() {
    if (this.fiber && this.started) {
      this.started = false;
      await this.fiber.stop();
      this.fiber = null;
    }
  }

  async nodeInfo() {
    this._requireStarted();
    return this.fiber.nodeInfo();
  }

  async listPeers() {
    this._requireStarted();
    return this.fiber.listPeers();
  }

  async connectPeer(address) {
    this._requireStarted();
    return this.fiber.connectPeer({ address, save: true });
  }

  async listChannels({ pubkey, includeClosed = false } = {}) {
    this._requireStarted();
    return this.fiber.listChannels({
      ...(pubkey ? { pubkey } : {}),
      include_closed: includeClosed,
    });
  }

  async openChannel({ pubkey = BOTTLE_PUBKEY, fundingAmountCkb = AUTO_ACCEPT_CHANNEL_CKB, isPublic = false } = {}) {
    this._requireStarted();
    return this.fiber.openChannel({
      pubkey,
      funding_amount: ckbToHexShannons(fundingAmountCkb),
      public: isPublic,
    });
  }

  // Hold invoice: payment_hash only, sha256, trampoline-compatible (v0.10.1 default features).
  // Verified against @nervosnetwork/fiber-js@0.10.1: invokeCommand("new_invoice", [params]).
  async createHoldInvoice({
    amountCkb,
    paymentHashHex,
    description,
    expirySeconds = DEFAULT_EXPIRY_SECONDS,
  }) {
    this._requireStarted();
    const result = await this.fiber.invokeCommand("new_invoice", [
      {
        amount: ckbToHexShannons(amountCkb),
        currency: "Fibt",
        payment_hash: with0x(paymentHashHex),
        hash_algorithm: "sha256",
        expiry: "0x" + expirySeconds.toString(16),
        description: description?.slice(0, 639),
      },
    ]);
    const address = result?.invoice_address;
    if (!address) throw new Error("new_invoice returned no invoice_address");
    return address;
  }

  async getInvoice(paymentHashHex) {
    this._requireStarted();
    return this.fiber.getInvoice({ payment_hash: with0x(paymentHashHex) });
  }

  // Try standard gossip routing first; if routing fails, automatically retry
  // with `bottle` as a trampoline hop (`trampoline_hops: [BOTTLE_PUBKEY]`).
  async payInvoice(invoiceAddress) {
    this._requireStarted();
    try {
      const res = await this.fiber.sendPayment({ invoice: invoiceAddress });
      if (res?.status !== "Failed") return { ...res, routing: "gossip" };
      throw new Error(res.failed_error || "gossip route failed");
    } catch (firstErr) {
      const msg = String(firstErr?.message ?? firstErr).toLowerCase();
      const isRoutingErr =
        msg.includes("path") ||
        msg.includes("route") ||
        msg.includes("not found") ||
        msg.includes("failed") ||
        msg.includes("graph");
      if (!isRoutingErr) throw firstErr;
      const res = await this.fiber.sendPayment({
        invoice: invoiceAddress,
        trampoline_hops: [BOTTLE_PUBKEY],
      });
      return { ...res, routing: "trampoline:bottle" };
    }
  }

  async getPayment(paymentHashHex) {
    this._requireStarted();
    return this.fiber.getPayment({ payment_hash: with0x(paymentHashHex) });
  }

  // Verified against @nervosnetwork/fiber-js@0.10.1 dist/index.js:
  // Fiber wrapper has no settleInvoice method, but WASM exports k.settle_invoice(E)
  // invoked via invokeCommand("settle_invoice", [{ payment_hash, payment_preimage }]).
  async settleInvoice(paymentHashHex, preimageHex) {
    this._requireStarted();
    return this.fiber.invokeCommand("settle_invoice", [
      {
        payment_hash: with0x(paymentHashHex),
        payment_preimage: with0x(preimageHex),
      },
    ]);
  }

  async cancelInvoice(paymentHashHex) {
    this._requireStarted();
    return this.fiber.cancelInvoice({ payment_hash: with0x(paymentHashHex) });
  }

  async tryRecoverPreimage(paymentHashHex) {
    try {
      const payment = await this.getPayment(paymentHashHex);
      const candidate =
        payment?.payment_preimage ?? payment?.preimage ?? payment?.fulfill?.payment_preimage;
      if (typeof candidate === "string" && /^0x[0-9a-f]{64}$/i.test(candidate)) {
        return candidate.replace(/^0x/i, "").toLowerCase();
      }
    } catch {
      // Best-effort read.
    }
    return null;
  }
}
