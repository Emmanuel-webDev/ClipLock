import assert from "node:assert/strict";
import {
  generatePreimage,
  paymentHash,
  encryptFile,
  decryptFile,
  verifyPreimage,
  bytesToHex,
  hexToBytes,
} from "../src/crypto.js";

const preimage = generatePreimage();
assert.equal(preimage.length, 32);

const hashHex = bytesToHex(await paymentHash(preimage));
assert.equal(hashHex.length, 64);
assert.equal(await verifyPreimage(preimage, hashHex), true);
assert.equal(await verifyPreimage(preimage, "0x" + hashHex.toUpperCase()), true);
assert.equal(await verifyPreimage(generatePreimage(), hashHex), false);
assert.equal(await verifyPreimage(new Uint8Array(16), hashHex), false);

const clip = new TextEncoder().encode("raw UGC clip bytes stand-in");
const { iv, ciphertext } = await encryptFile(preimage, clip);
assert.notDeepEqual(ciphertext, clip);
assert.deepEqual(await decryptFile(preimage, iv, ciphertext), clip);

// Wrong preimage must fail authentication, not return garbage.
await assert.rejects(() => decryptFile(generatePreimage(), iv, ciphertext));

// Tampered ciphertext must fail too.
const tampered = Uint8Array.from(ciphertext);
tampered[0] ^= 0xff;
await assert.rejects(() => decryptFile(preimage, iv, tampered));

assert.deepEqual(hexToBytes("0x" + bytesToHex(preimage)), preimage);
assert.throws(() => hexToBytes("0xzz"));
assert.throws(() => hexToBytes("abc"));

console.log("crypto.test.mjs: all assertions passed");
