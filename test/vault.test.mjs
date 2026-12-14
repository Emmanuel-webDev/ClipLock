import assert from "node:assert/strict";
import {
  createVault,
  unlockVault,
  serializeVaultBackup,
  parseVaultBackup,
} from "../src/vault.js";
import { encodeCkbAddress } from "../src/ckb-address.js";
import { bytesToHex } from "../src/crypto.js";

// Use lower iterations only in unit test for speed while exercising the exact PBKDF2+AES-GCM path.
const { vault, keys } = await createVault("strong-pass-123", { iterations: 10_000 });
assert.equal(vault.format, "cliplock-wallet-vault");
assert.equal(keys.fiberKey.length, 32);
assert.equal(keys.ckbKey.length, 32);

// Serialized backup must not contain plaintext keys.
const backupText = serializeVaultBackup(vault);
assert.ok(!backupText.includes(bytesToHex(keys.fiberKey)), "fiberKey leaked into backup");
assert.ok(!backupText.includes(bytesToHex(keys.ckbKey)), "ckbKey leaked into backup");

// Restore backup with correct password.
const parsed = parseVaultBackup(backupText);
const restored = await unlockVault(parsed, "strong-pass-123");
assert.deepEqual(restored.fiberKey, keys.fiberKey);
assert.deepEqual(restored.ckbKey, keys.ckbKey);

// Wrong password must fail cleanly with a friendly message.
await assert.rejects(() => unlockVault(parsed, "wrong-password"), /Wrong password/i);

// Short password rejected.
await assert.rejects(() => createVault("short"), /at least 8 characters/i);

// Corrupt / invalid backup rejected.
assert.throws(() => parseVaultBackup("not json"), /not valid JSON/i);
assert.throws(() => parseVaultBackup(JSON.stringify({ format: "other" })), /Unsupported/i);

// CKB testnet address encoding matches known testnet address.
const addr = encodeCkbAddress({
  code_hash: "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8",
  hash_type: "type",
  args: "0x630fd14fd545640541a66eb0a4ee43400c5963dc",
});
assert.equal(
  addr,
  "ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqtrplg5l429vsz5rfnwkzjwus6qp3vk8hq6fftft",
);

console.log("vault.test.mjs: all assertions passed");
