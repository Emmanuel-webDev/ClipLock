// Browser-embedded Fiber Network node wrapper around @nervosnetwork/fiber-js@0.10.1.
//
// Runs a real non-custodial Fiber WASM node inside the user's browser using
// Web Workers + IndexedDB. Connects outbound over WSS to public Fiber testnet
// routing peers so browser users need no local daemon or server-side custody.

import { Fiber } from "@nervosnetwork/fiber-js";
import { parseDocument } from "yaml";
import { ckbToHexShannons, DEFAULT_EXPIRY_SECONDS } from "./fiber.js";

export const TESTNET_CKB_RPC = "https://testnet.ckbapp.dev/";
export const TESTNET_WSS_BOOTNODES = [
  "/dns4/thrall.fiber.channel/tcp/443/wss/p2p/Qmes1EBD4yNo9Ywkfe6eRw9tG1nVNGLDmMud1xJMsoYFKy",
  "/dns4/onyxia.fiber.channel/tcp/443/wss/p2p/QmdyQWjPtbK4NWWsvy8s69NGJaQULwgeQDT5ZpNDrTNaeV",
];
export const PUBLIC_WSS_ROUTER_PUBKEY =
  "024714ca19abea4ddc0f3863ffdfb2e2cee76af87c477de4bc67c74a83f8140042";

export const CHANNEL_RESERVE_CKB = 100;

export function recommendedFundingCkb(dealPriceCkb) {
  const price = Math.max(1, Number(dealPriceCkb) || 10);
  return Math.max(200, Math.ceil(price + CHANNEL_RESERVE_CKB + 20));
}

export function usableAfterReserveCkb(fundingCkb) {
  return Math.max(0, Number(fundingCkb) - CHANNEL_RESERVE_CKB);
}

export function summarizeChannels(channels = []) {
  let usableLocalCkb = 0;
  let offeredTlcCkb = 0;
  let receivedTlcCkb = 0;
  let readyCount = 0;
  let pendingCount = 0;
  for (const ch of channels) {
    const state = ch?.state?.state_name ?? ch?.state ?? "";
    const local = Number(BigInt(ch?.local_balance || "0x0")) / 1e8;
    const offered = Number(BigInt(ch?.offered_tlc_balance || "0x0")) / 1e8;
    const received = Number(BigInt(ch?.received_tlc_balance || "0x0")) / 1e8;
    offeredTlcCkb += offered;
    receivedTlcCkb += received;
    if (state === "ChannelReady" || state === "CHANNEL_READY") {
      readyCount += 1;
      usableLocalCkb += local;
    } else if (!String(state).toLowerCase().includes("closed")) {
      pendingCount += 1;
    }
  }
  return { usableLocalCkb, offeredTlcCkb, receivedTlcCkb, readyCount, pendingCount };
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
    doc.setIn(["fiber", "announce_listening_addr"], false);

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

  async openChannel({ pubkey, fundingAmountCkb, isPublic = false }) {
    this._requireStarted();
    return this.fiber.openChannel({
      pubkey,
      funding_amount: ckbToHexShannons(fundingAmountCkb),
      public: isPublic,
    });
  }

  // Hold invoice: payment_hash only, preimage stays strictly in the creator's browser.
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

  async payInvoice(invoiceAddress) {
    this._requireStarted();
    return this.fiber.sendPayment({ invoice: invoiceAddress });
  }

  async getPayment(paymentHashHex) {
    this._requireStarted();
    return this.fiber.getPayment({ payment_hash: with0x(paymentHashHex) });
  }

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
