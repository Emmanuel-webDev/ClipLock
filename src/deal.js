// Deal package: the file the creator sends the brand.
//
// It carries everything the brand needs to pay and, later, decrypt:
// ciphertext, IV, payment hash, invoice address, and metadata.
// It must NEVER contain the preimage. That stays with the creator until
// settlement reveals it. parseDealPackage rejects any package that
// smuggles a preimage field in.

import { bytesToBase64, base64ToBytes } from "./crypto.js";

export const DEAL_FORMAT = "cliplock-deal";
export const DEAL_VERSION = 1;

export function buildDealPackage({
  fileName,
  mimeType,
  brief,
  priceCkb,
  paymentHashHex,
  invoiceAddress,
  iv,
  ciphertext,
  posterDataUrl = null,
  createdAt = new Date().toISOString(),
}) {
  return {
    format: DEAL_FORMAT,
    version: DEAL_VERSION,
    createdAt,
    file: { name: fileName, mimeType: mimeType || "video/mp4" },
    brief,
    priceCkb: String(priceCkb),
    network: "fiber-testnet",
    paymentHash: "0x" + paymentHashHex.replace(/^0x/i, "").toLowerCase(),
    invoiceAddress,
    encryption: {
      algorithm: "AES-GCM-256",
      keyDerivation: "SHA-256(preimage || 'cliplock-file-key-v1')",
      iv: bytesToBase64(iv),
      ciphertext: bytesToBase64(ciphertext),
    },
    posterDataUrl,
  };
}

export function serializeDealPackage(pkg) {
  return JSON.stringify(pkg, null, 2);
}

export function parseDealPackage(text) {
  let pkg;
  try {
    pkg = JSON.parse(text);
  } catch {
    throw new Error("deal package is not valid JSON");
  }
  if (pkg.format !== DEAL_FORMAT) {
    throw new Error("not a ClipLock deal package");
  }
  if (pkg.version !== DEAL_VERSION) {
    throw new Error(`unsupported deal package version: ${pkg.version}`);
  }
  // A package carrying the secret defeats the whole design. Refuse it.
  const raw = JSON.stringify(pkg).toLowerCase();
  if (raw.includes('"preimage"') || raw.includes('"payment_preimage"')) {
    throw new Error("deal package contains a preimage field — refusing it");
  }
  const hash = String(pkg.paymentHash ?? "").replace(/^0x/i, "");
  if (!/^[0-9a-f]{64}$/i.test(hash)) {
    throw new Error("deal package has an invalid payment hash");
  }
  if (!pkg.invoiceAddress || typeof pkg.invoiceAddress !== "string") {
    throw new Error("deal package is missing the invoice address");
  }
  if (!pkg.encryption?.iv || !pkg.encryption?.ciphertext) {
    throw new Error("deal package is missing the encrypted clip");
  }
  const price = Number(pkg.priceCkb);
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error("deal package has an invalid price");
  }
  return {
    ...pkg,
    paymentHashHex: hash.toLowerCase(),
    iv: base64ToBytes(pkg.encryption.iv),
    ciphertext: base64ToBytes(pkg.encryption.ciphertext),
  };
}
