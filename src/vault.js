// Non-custodial local key vault for ClipLock browser Fiber nodes.
//
// Keys are generated locally via Web Crypto, encrypted with PBKDF2-SHA256
// + AES-GCM-256 under the user's password, and stored only on this device
// (or in an encrypted backup file the user exports). Plaintext keys never
// leave the browser, never touch the relay server, and are never logged.

import { bytesToBase64, base64ToBytes, bytesToHex, hexToBytes } from "./crypto.js";

const subtle = globalThis.crypto.subtle;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const VAULT_FORMAT = "cliplock-wallet-vault";
export const VAULT_VERSION = 1;
export const PBKDF2_ITERATIONS = 210_000;
export const MIN_PASSWORD_LENGTH = 8;

async function deriveVaultKey(password, salt, iterations = PBKDF2_ITERATIONS) {
  const baseKey = await subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export function generateWalletKeys() {
  return {
    fiberKey: globalThis.crypto.getRandomValues(new Uint8Array(32)),
    ckbKey: globalThis.crypto.getRandomValues(new Uint8Array(32)),
  };
}

export async function encryptVault(keys, password, { iterations = PBKDF2_ITERATIONS } = {}) {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  if (!(keys?.fiberKey instanceof Uint8Array) || keys.fiberKey.length !== 32) {
    throw new Error("Invalid Fiber key length (expected 32 bytes).");
  }
  if (!(keys?.ckbKey instanceof Uint8Array) || keys.ckbKey.length !== 32) {
    throw new Error("Invalid CKB key length (expected 32 bytes).");
  }

  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const aesKey = await deriveVaultKey(password, salt, iterations);

  const payload = encoder.encode(
    JSON.stringify({
      fiberKeyHex: bytesToHex(keys.fiberKey),
      ckbKeyHex: bytesToHex(keys.ckbKey),
    }),
  );
  const ciphertext = new Uint8Array(
    await subtle.encrypt({ name: "AES-GCM", iv }, aesKey, payload),
  );

  return {
    format: VAULT_FORMAT,
    version: VAULT_VERSION,
    createdAt: new Date().toISOString(),
    kdf: {
      name: "PBKDF2",
      hash: "SHA-256",
      iterations,
      salt: bytesToBase64(salt),
    },
    cipher: {
      name: "AES-GCM-256",
      iv: bytesToBase64(iv),
      ciphertext: bytesToBase64(ciphertext),
    },
  };
}

export async function createVault(password, options) {
  const keys = generateWalletKeys();
  const vault = await encryptVault(keys, password, options);
  return { vault, keys };
}

export function validateVaultStructure(vault) {
  if (!vault || typeof vault !== "object") {
    throw new Error("Backup file is not a valid ClipLock wallet vault.");
  }
  if (vault.format !== VAULT_FORMAT || vault.version !== VAULT_VERSION) {
    throw new Error("Unsupported wallet vault format or version.");
  }
  if (!vault.kdf?.salt || !vault.cipher?.iv || !vault.cipher?.ciphertext) {
    throw new Error("Wallet vault is missing encrypted key material.");
  }
  const raw = JSON.stringify(vault).toLowerCase();
  if (raw.includes("fiberkeyhex") || raw.includes("ckbkeyhex")) {
    throw new Error("Refusing unencrypted wallet file.");
  }
  return vault;
}

export async function unlockVault(vault, password) {
  validateVaultStructure(vault);
  if (typeof password !== "string" || !password) {
    throw new Error("Enter your wallet password to unlock.");
  }
  const salt = base64ToBytes(vault.kdf.salt);
  const iv = base64ToBytes(vault.cipher.iv);
  const ciphertext = base64ToBytes(vault.cipher.ciphertext);
  const iterations = Number(vault.kdf.iterations) || PBKDF2_ITERATIONS;

  const aesKey = await deriveVaultKey(password, salt, iterations);
  let plaintext;
  try {
    plaintext = await subtle.decrypt({ name: "AES-GCM", iv }, aesKey, ciphertext);
  } catch {
    throw new Error("Wrong password — could not unlock your local wallet.");
  }

  const parsed = JSON.parse(decoder.decode(plaintext));
  const fiberKey = hexToBytes(parsed.fiberKeyHex);
  const ckbKey = hexToBytes(parsed.ckbKeyHex);
  if (fiberKey.length !== 32 || ckbKey.length !== 32) {
    throw new Error("Decrypted wallet keys are corrupted.");
  }
  return { fiberKey, ckbKey };
}

export function serializeVaultBackup(vault) {
  validateVaultStructure(vault);
  return JSON.stringify(
    {
      ...vault,
      exportedAt: new Date().toISOString(),
    },
    null,
    2,
  );
}

export function parseVaultBackup(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Backup file is not valid JSON.");
  }
  return validateVaultStructure(parsed);
}
