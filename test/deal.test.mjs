import assert from "node:assert/strict";
import {
  generatePreimage,
  paymentHash,
  encryptFile,
  decryptFile,
  verifyPreimage,
  bytesToHex,
} from "../src/crypto.js";
import { buildDealPackage, serializeDealPackage, parseDealPackage } from "../src/deal.js";
import { MockFiber, validateAmountCkb, ckbToHexShannons, formatFiberError } from "../src/fiber.js";

// Full round-trip: creator encrypts, package crosses to the brand,
// brand pays (mock), creator settles, brand decrypts from the package.
const preimage = generatePreimage();
const paymentHashHex = bytesToHex(await paymentHash(preimage));
const clip = new TextEncoder().encode("the raw clip the brand is buying");
const { iv, ciphertext } = await encryptFile(preimage, clip);

const fiber = new MockFiber();
const invoiceAddress = await fiber.createHoldInvoice({
  amountCkb: 10,
  paymentHashHex,
  description: "ClipLock test",
});

const pkg = buildDealPackage({
  fileName: "skincare-raw.mp4",
  mimeType: "video/mp4",
  brief: "UGC raw clip — skincare routine, 30s",
  priceCkb: 10,
  paymentHashHex,
  invoiceAddress,
  iv,
  ciphertext,
  posterDataUrl: "data:image/jpeg;base64,AAAA",
});

const serialized = serializeDealPackage(pkg);
// The secret must not be in the package in any obvious encoding.
assert.ok(!serialized.includes(bytesToHex(preimage)), "preimage leaked into package");
assert.ok(!serialized.toLowerCase().includes('"preimage"'));

const received = parseDealPackage(serialized);
assert.equal(received.paymentHashHex, paymentHashHex);
assert.equal(received.invoiceAddress, invoiceAddress);
assert.deepEqual(received.ciphertext, ciphertext);
assert.deepEqual(received.iv, iv);

// Settling before payment must fail.
await assert.rejects(() => fiber.settleInvoice(paymentHashHex, bytesToHex(preimage)));

await fiber.payInvoice(received.invoiceAddress);
assert.equal((await fiber.getInvoice(paymentHashHex)).status, "Received");

await fiber.settleInvoice(paymentHashHex, bytesToHex(preimage));
assert.equal((await fiber.getInvoice(paymentHashHex)).status, "Paid");

// Brand verifies the released key, then decrypts from the package alone.
assert.equal(await verifyPreimage(preimage, received.paymentHashHex), true);
const recovered = await decryptFile(preimage, received.iv, received.ciphertext);
assert.deepEqual(recovered, clip);

// Cancel path returns the deal to a refunded state.
const hash2 = bytesToHex(await paymentHash(generatePreimage()));
const invoice2 = await fiber.createHoldInvoice({ amountCkb: 5, paymentHashHex: hash2 });
await fiber.payInvoice(invoice2);
await fiber.cancelInvoice(hash2);
assert.equal((await fiber.getInvoice(hash2)).status, "Cancelled");

// Package validation.
assert.throws(() => parseDealPackage("not json"));
assert.throws(() => parseDealPackage(JSON.stringify({ format: "other" })));
const smuggled = { ...pkg, preimage: bytesToHex(preimage) };
assert.throws(() => parseDealPackage(JSON.stringify(smuggled)), /preimage/);
const badHash = { ...pkg, paymentHash: "0x1234" };
assert.throws(() => parseDealPackage(JSON.stringify(badHash)), /payment hash/);

// Amount validation and shannon encoding.
assert.equal(validateAmountCkb("10"), 10);
assert.throws(() => validateAmountCkb(0));
assert.throws(() => validateAmountCkb(-5));
assert.throws(() => validateAmountCkb("abc"));
assert.throws(() => validateAmountCkb(0.000000001));
assert.equal(ckbToHexShannons(500), "0xba43b7400"); // matches Fiber docs example
assert.equal(ckbToHexShannons(100), "0x2540be400");
assert.equal(ckbToHexShannons(1), "0x5f5e100");

// Friendly error formatting.
assert.match(formatFiberError(new Error("cannot reach http://localhost:8227")), /payment network/i);
assert.match(formatFiberError(new Error("insufficient balance")), /available balance/i);
assert.match(formatFiberError(new Error("invoice ended in state Expired")), /expired/i);
assert.match(formatFiberError(new Error("key does not match")), /unlock key did not match/i);

console.log("deal.test.mjs: all assertions passed");
