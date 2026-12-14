// CKB RPC relay fallback.
//
// Some hosts cannot reach the bundled testnet CKB RPC endpoint from the
// fnn process (fnn's HTTP client ignores HTTPS_PROXY, and some networks
// resolve the default endpoint to unreachable addresses). When that
// happens, run this relay locally and point config.yml at it:
//
//   node scripts/rpc-relay.mjs
//   # in both nodes' config.yml:
//   #   ckb:
//   #     rpc_url: "http://127.0.0.1:8114/"
//
// It forwards JSON-RPC to a public testnet endpoint. Override with
// CKB_RPC_UPSTREAM / RELAY_PORT. Testnet only; never relay mainnet keys
// or funds through a third-party endpoint you do not trust.

import { createServer } from "node:http";

const port = Number(process.env.RELAY_PORT || 8114);
const upstream = process.env.CKB_RPC_UPSTREAM || "https://testnet.ckb.dev/";

const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  try {
    const response = await fetch(upstream, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: Buffer.concat(chunks),
    });
    res.writeHead(response.status, { "content-type": "application/json" });
    res.end(await response.text());
  } catch (err) {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32000, message: `relay cannot reach ${upstream}: ${err.message}` },
      }),
    );
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`CKB RPC relay: http://127.0.0.1:${port}/ -> ${upstream}`);
});
