// ClipLock crypto core.
//
// One secret runs a deal: a random 32-byte preimage.
//   payment_hash = SHA-256(preimage)           -> committed in the Fiber hold invoice
//   AES key      = SHA-256(preimage || label)  -> encrypts the raw clip
//
// The brand can only decrypt after learning the preimage. The preimage is
// revealed when the hold invoice settles, which is also when the creator
// gets paid. Fiber invoices support sha256 as the hash algorithm, so the
// hash computed here is the hash the invoice commits to.

const subtle = globalThis.crypto.subtle;
const encoder = new TextEncoder();

export function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function hexToBytes(hex) {
  if (typeof hex !== "string") throw new Error("expected a hex string");
  const clean = hex.trim().replace(/^0x/i, "");
  if (clean.length % 2 !== 0 || /[^0-9a-f]/i.test(clean)) {
    throw new Error("not valid hex");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(base64) {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function generatePreimage() {
  return globalThis.crypto.getRandomValues(new Uint8Array(32));
}

export async function paymentHash(preimage) {
  if (preimage.length !== 32) throw new Error("preimage must be 32 bytes");
  return new Uint8Array(await subtle.digest("SHA-256", preimage));
}

async function aesKeyFromPreimage(preimage) {
  const label = encoder.encode("cliplock-file-key-v1");
  const material = new Uint8Array(preimage.length + label.length);
  material.set(preimage, 0);
  material.set(label, preimage.length);
  const digest = await subtle.digest("SHA-256", material);
  return subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function encryptFile(preimage, plaintextBytes) {
  const key = await aesKeyFromPreimage(preimage);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await subtle.encrypt({ name: "AES-GCM", iv }, key, plaintextBytes);
  return { iv, ciphertext: new Uint8Array(ciphertext) };
}

// Throws on a wrong preimage (AES-GCM authentication failure) rather than
// returning garbage.
export async function decryptFile(preimage, iv, ciphertextBytes) {
  const key = await aesKeyFromPreimage(preimage);
  const plaintext = await subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertextBytes);
  return new Uint8Array(plaintext);
}

// The brand runs this before trusting a released preimage: it must hash to
// the payment hash the invoice committed to.
export async function verifyPreimage(preimage, expectedHashHex) {
  if (preimage.length !== 32) return false;
  const actual = bytesToHex(await paymentHash(preimage));
  const expected = String(expectedHashHex).trim().replace(/^0x/i, "").toLowerCase();
  return actual === expected;
}
