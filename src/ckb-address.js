// CKB2021 full address (bech32m) encoding and testnet on-chain balance helper.

import { hexToBytes } from "./crypto.js";

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const BECH32M_CONST = 0x2bc830a3;

function polymod(values) {
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((top >> i) & 1) chk ^= GEN[i];
    }
  }
  return chk;
}

function hrpExpand(hrp) {
  const ret = [];
  for (let i = 0; i < hrp.length; i++) ret.push(hrp.charCodeAt(i) >> 5);
  ret.push(0);
  for (let i = 0; i < hrp.length; i++) ret.push(hrp.charCodeAt(i) & 31);
  return ret;
}

function convertBits(data, from, to, pad = true) {
  let acc = 0;
  let bits = 0;
  const ret = [];
  const maxv = (1 << to) - 1;
  for (const val of data) {
    acc = (acc << from) | val;
    bits += from;
    while (bits >= to) {
      bits -= to;
      ret.push((acc >> bits) & maxv);
    }
  }
  if (pad && bits > 0) ret.push((acc << (to - bits)) & maxv);
  return ret;
}

export function encodeCkbAddress(lockScript, network = "testnet") {
  if (!lockScript?.code_hash || !lockScript?.args) {
    throw new Error("Invalid CKB lock script");
  }
  const hrp = network === "mainnet" ? "ckb" : "ckt";
  const hashTypeByte =
    lockScript.hash_type === "data"
      ? 0x00
      : lockScript.hash_type === "type"
        ? 0x01
        : lockScript.hash_type === "data1"
          ? 0x02
          : 0x04;
  const codeHash = hexToBytes(lockScript.code_hash);
  const args = hexToBytes(lockScript.args);
  const payload = new Uint8Array(1 + codeHash.length + 1 + args.length);
  payload[0] = 0x00; // full address payload header
  payload.set(codeHash, 1);
  payload[1 + codeHash.length] = hashTypeByte;
  payload.set(args, 2 + codeHash.length);

  const data = convertBits(payload, 8, 5, true);
  const values = hrpExpand(hrp).concat(data).concat([0, 0, 0, 0, 0, 0]);
  const mod = polymod(values) ^ BECH32M_CONST;
  const checksum = [];
  for (let i = 0; i < 6; i++) checksum.push((mod >> (5 * (5 - i))) & 31);
  return hrp + "1" + data.concat(checksum).map((d) => CHARSET[d]).join("");
}

export async function fetchOnChainCkbBalance(
  lockScript,
  rpcUrl = "https://testnet.ckbapp.dev/",
) {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: 1,
      jsonrpc: "2.0",
      method: "get_cells_capacity",
      params: [{ script: lockScript, script_type: "lock" }],
    }),
  });
  if (!res.ok) throw new Error(`CKB RPC HTTP ${res.status}`);
  const body = await res.json();
  if (body.error) throw new Error(body.error.message || "CKB RPC error");
  const shannons = BigInt(body.result?.capacity || "0x0");
  return Number(shannons) / 1e8;
}
