# ClipLock setup — Windows PC

Everything here is testnet. Testnet CKB has no real-world value. Pin
**FNN v0.10.1** everywhere: v0.9 does not return the preimage in
`get_payment`, and ClipLock's unlock depends on that. Do not mix versions
between the two nodes.

Order that works: run the site in demo mode first (2 minutes), then set
up the two Fiber nodes, then run the real flow.

## 1. Run the site locally

You need Node.js LTS from https://nodejs.org (check with `node --version`
in PowerShell).

```powershell
cd path\to\cliplock
.\run.ps1
```

Open http://localhost:8000. Pick **Demo mode**, choose any short clip,
and walk both panels: encrypt → pay → settle → unlock. If that works,
the app is fine and only the nodes remain.

If PowerShell blocks the script, run the server directly:

```powershell
node scripts/serve.mjs
```

## 2. Install Fiber (FNN v0.10.1)

Official docs: https://www.fiber.world/docs/quick-start/run-a-node/rust
and the two-node walkthrough this setup follows:
https://www.fiber.world/docs/quick-start/basic-transfer

The Windows installer does a guided setup in one pass. In PowerShell:

```powershell
$env:INSTALL_REF = "v0.10.1"
$env:FNN_VERSION = "0.10.1"
$env:NETWORK = "testnet"
$env:INSTALL_DIR = "$HOME\.fiber"
irm https://raw.githubusercontent.com/nervosnetwork/fiber/v0.10.1/tools/install/install.ps1 | iex
```

That gives you one node (the creator) in `$HOME\.fiber` with `fnn.exe`,
`fnn-cli.exe`, `config.yml`, and `start-node.ps1`. Save the wallet
password and the `FIBER_SECRET_KEY_PASSWORD` — every restart needs the
same one, and a lost password means a lost key file.

ClipLock needs a second node (the brand) with different ports. The
manual route from the Basic Transfer guide is easier to control for two
nodes, so if the installer fights you, do this instead:

1. Download the Windows x86-64 portable archive from the v0.10.1 release:
   https://github.com/nervosnetwork/fiber/releases/tag/v0.10.1
   (file like `fnn_v0.10.1-x86_64-windows-portable.zip` — check the exact
   name on the release page). It contains `fnn.exe`, `fnn-cli.exe`, and
   `config\testnet\config.yml`. Verify versions: `.\fnn.exe --version`
   should say Fiber v0.10.1.
2. Create two folders, `creator` and `brand`. Copy `fnn.exe` and
   `fnn-cli.exe` into both, and `config\testnet\config.yml` into both as
   `config.yml`.
3. Edit `brand\config.yml` ports: P2P `8228` → `8238`, RPC
   `127.0.0.1:8227` → `127.0.0.1:8237`. Leave creator as 8228/8227.
   Also set `announce_listening_addr: false` in both for a local setup.
4. Each node needs its own CKB key at `ckb\key`: one raw 64-character
   hex private key, no `0x` prefix. The guided installer creates one for
   the first node. For manual setup, the docs use `ckb-cli account new`
   then `ckb-cli account export --lock-arg <lock_arg>
   --extended-privkey-path .\ckb\exported-key`, take the first line,
   strip any `0x`, save as `ckb\key`, delete the exported file. Use
   throwaway testnet accounts only. Never reuse a testnet key on mainnet,
   and never commit `ckb\key` to git (the repo `.gitignore` covers it).

Test host connectivity early: the nodes must reach a CKB testnet RPC
endpoint (the bundled config points at one). If node logs show it cannot
resolve or reach the CKB RPC — this happens on some networks, and fnn
ignores proxy environment variables — run the relay in this repo and
point both configs at it:

```powershell
node scripts/rpc-relay.mjs
# in creator\config.yml and brand\config.yml:
#   ckb:
#     rpc_url: "http://127.0.0.1:8114/"
```

## 3. Fund both nodes from the faucet

Get each node's testnet address. With ckb-cli:
`ckb-cli util key-info --privkey-path .\ckb\key` shows the address
(starts with `ckt1`). Fund both at https://faucet.nervos.org — it gives
10,000 testnet CKB per claim, no account needed. The brand node needs
the most: it funds the channel.

## 4. Start both nodes and open the channel

Two PowerShell windows:

```powershell
# Window 1 — creator
cd path\to\creator
$env:FIBER_SECRET_KEY_PASSWORD = "choose-a-password"
$env:RUST_LOG = "info"
.\fnn.exe -c config.yml -d .
```

```powershell
# Window 2 — brand (different password is fine)
cd path\to\brand
$env:FIBER_SECRET_KEY_PASSWORD = "choose-another-password"
$env:RUST_LOG = "info"
.\fnn.exe -c config.yml -d .
```

The key file encrypts on first start; use the same password on every
restart. Stop a node with Ctrl+C. Never run two fnn processes against
the same folder.

Connect brand → creator and open the channel. The brand funds it,
because the brand is the payer and needs outbound liquidity:

```powershell
# Creator pubkey
cd path\to\creator
.\fnn-cli.exe --url http://127.0.0.1:8227 info

# Connect and open (600 CKB = 60000000000 shannons; 100 CKB per side is
# locked as channel reserve, leaving the brand ~500 CKB usable)
cd path\to\brand
.\fnn-cli.exe --url http://127.0.0.1:8237 peer connect_peer --address "/ip4/127.0.0.1/tcp/8228"
.\fnn-cli.exe --url http://127.0.0.1:8237 channel open_channel --pubkey <creator_pubkey> --funding-amount 60000000000 --public false
```

Wait until the channel is ready (about a minute):

```powershell
.\fnn-cli.exe --url http://127.0.0.1:8237 channel list_channels
```

Look for `ChannelReady`. Note: `--currency` is case-sensitive in
fnn-cli (`Fibt`, not `fibt`), amounts in fnn-cli are decimal shannons,
and amounts in raw RPC are hex shannons.

## 5. Run the real flow

Start the site (`.\run.ps1`), open http://localhost:8000, choose
**Fiber testnet** mode, and set the endpoints to the local proxy paths
(this avoids browser CORS limits):

- Creator node RPC: `http://localhost:8000/rpc/creator`
- Brand node RPC: `http://localhost:8000/rpc/brand`

Click **Check** on both. Then: pick a clip, price it at 10 CKB, create
the deal, pay as the brand (invoice goes `Open → Received`, funds
locked), settle as the creator (`→ Paid`), and unlock as the brand. The
key should be read back from the brand node's `get_payment`
automatically. Settlement is async — balances and invoice status can lag
a few seconds; the page polls, so give it a moment.

Two-device check: download the deal package as the creator, open the
page in a second browser/profile, import the package as the brand, and
pay from there. The package must never contain the key — the app rejects
packages that do.

## 6. GitHub repo and GitHub Pages

Create the repo yourself so the history is yours, with steady commits
as you verify each piece:

```powershell
cd path\to\cliplock
git init
git add index.html styles.css README.md SETUP.md
git commit -m "ClipLock: app shell and docs"
git add src test scripts run.ps1 run.sh docs .gitignore
git commit -m "ClipLock: crypto core, deal packages, Fiber adapter, demo API"
git branch -M main
git remote add origin https://github.com/<your-username>/cliplock.git
git push -u origin main
```

Create the empty `cliplock` repo on GitHub first (no README), then push.
Before pushing, run `git status` and confirm no `ckb\key`, node folders,
or deal packages are staged.

GitHub Pages: repo Settings → Pages → deploy from branch `main`, root
folder. The hosted page runs demo mode for anyone. It cannot call your
PC's nodes, and browsers may block a public page calling `127.0.0.1` —
that is expected. For judges to run real testnet payments, host the
demo server (next section) and link that instead, with Pages as the
static mirror.

## 7. Host the judge demo (optional, recommended)

Judges should not need a wallet or nodes. `scripts/serve.mjs` already
contains a restricted demo API: it holds the two funded testnet nodes
server-side and exposes only the ClipLock flow (invoice creation capped
at 50 CKB, pay, status, settle, cancel, preimage read). Raw FNN RPC is
never exposed; the raw proxy turns itself off when the server binds a
public host.

You need a host with a persistent disk for the two node folders
(channel state lives there): a small VPS, Fly.io with a volume, or
Render with a disk. Free tiers without persistence lose channel state on
restart — settle the host early and test it before submission day.

On the host:

```bash
# two FNN v0.10.1 nodes as in sections 2–4, channel ChannelReady
HOST=0.0.0.0 PORT=8000 node scripts/serve.mjs
```

Put it behind HTTPS (the platform usually does this). In the UI, judges
pick **Hosted demo** mode. The page and README disclose that demo
accounts are custodial testnet accounts. Top up the brand node from the
faucet if its usable balance runs low after many demo runs.

## Troubleshooting

- **Check button cannot reach the node**: node not running, wrong port,
  or you used the direct `127.0.0.1:8227` endpoint from a hosted page.
  Locally, use the `localhost:8000/rpc/...` proxy paths.
- **Invoice stuck at Open after paying**: channel not `ChannelReady`, or
  brand has no outbound liquidity toward the creator. Check
  `list_channels` on both nodes.
- **Settle fails with InvoiceStillOpen**: the payment has not reached
  the creator node yet. Wait for `Received`, then settle.
- **Unlock key mismatch**: wrong preimage pasted, or nodes are not
  v0.10.1. Check `fnn --version` on both.
- **Node cannot reach CKB RPC**: use `scripts/rpc-relay.mjs` as in
  section 2 and point `ckb.rpc_url` at `http://127.0.0.1:8114/`.
- **fnn-cli returns 503**: a proxy is intercepting loopback. Set
  `NO_PROXY=127.0.0.1,localhost` in that terminal.
