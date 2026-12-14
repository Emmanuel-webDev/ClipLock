// Non-custodial local wallet UI shared by Creator and Brand views.
//
// Default path: runs @nervosnetwork/fiber-js@0.10.1 inside this browser using
// password-encrypted local keys (PBKDF2 + AES-GCM).
// Advanced path: connect your own FNN v0.10.1 node by RPC.

import {
  createVault,
  unlockVault,
  serializeVaultBackup,
  parseVaultBackup,
} from "./vault.js";
import { encodeCkbAddress, fetchOnChainCkbBalance } from "./ckb-address.js";
import { BrowserFiberNode, summarizeChannels, TESTNET_CKB_RPC } from "./browser-fiber.js";
import { FnnRpc, formatFiberError } from "./fiber.js";

const VAULT_STORAGE_KEY = "cliplock-vault-v1";

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function downloadText(filename, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5_000);
}

export class WalletController {
  constructor() {
    this.node = null; // BrowserFiberNode or FnnRpc
    this.mode = null; // "wasm" | "rpc"
    this.info = null;
    this.ckbAddress = null;
    this.peerAddr = null;
    this.onChainCkb = null;
    this.channelSummary = { usableLocalCkb: 0, offeredTlcCkb: 0, receivedTlcCkb: 0, readyCount: 0, pendingCount: 0 };
    this.peersCount = 0;
    this.listeners = new Set();
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) fn(this);
  }

  getStoredVault() {
    try {
      const raw = localStorage.getItem(VAULT_STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  saveVault(vault) {
    localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(vault));
  }

  async refreshStatus() {
    if (!this.node) return;
    try {
      const [info, peersRes, channelsRes] = await Promise.all([
        this.node.nodeInfo(),
        this.node.listPeers().catch(() => ({ peers: [] })),
        this.node.listChannels({ includeClosed: false }).catch(() => ({ channels: [] })),
      ]);
      this.info = info;
      this.peersCount = peersRes?.peers?.length ?? Number(BigInt(info?.peers_count || "0x0"));
      this.channelSummary = summarizeChannels(channelsRes?.channels ?? []);
      if (info?.default_funding_lock_script) {
        this.ckbAddress = encodeCkbAddress(info.default_funding_lock_script, "testnet");
        try {
          this.onChainCkb = await fetchOnChainCkbBalance(
            info.default_funding_lock_script,
            TESTNET_CKB_RPC,
          );
        } catch {
          // Keep previous balance if RPC hiccups.
        }
      }
      this.emit();
    } catch {
      // Leave UI responsive on transient refresh errors.
    }
  }

  async startBrowserNode(keys) {
    if (this.node?.stop) await this.node.stop().catch(() => {});
    const wasmNode = new BrowserFiberNode();
    this.info = await wasmNode.start(keys);
    this.node = wasmNode;
    this.mode = "wasm";
    this.peerAddr = null;
    await this.refreshStatus();
  }

  async connectRpcNode(rpcUrl, peerAddr = null) {
    if (this.node?.stop) await this.node.stop().catch(() => {});
    const rpc = new FnnRpc(rpcUrl);
    this.info = await rpc.nodeInfo();
    this.node = rpc;
    this.mode = "rpc";
    this.peerAddr = peerAddr ? peerAddr.trim() : null;
    await this.refreshStatus();
  }

  renderInto(container, { roleHint = "creator" } = {}) {
    const draw = () => {
      const hasVault = Boolean(this.getStoredVault());

      if (this.node && this.info) {
        const pubkey = this.info.pubkey ?? "unknown";
        const balText =
          this.onChainCkb === null ? "checking…" : `${this.onChainCkb.toFixed(2)} CKB`;
        const isUnfunded = this.onChainCkb !== null && this.onChainCkb < 200;

        container.innerHTML = `
          <div class="panel">
            <div class="row" style="justify-content:space-between;">
              <h3 style="margin:0;">Your Fiber Wallet (${this.mode === "wasm" ? "In-Browser WASM v0.10.1" : "Custom FNN RPC"})</h3>
              <div class="row">
                <button type="button" class="secondary small" id="w-refresh">Refresh</button>
                ${this.mode === "wasm" ? `<button type="button" class="secondary small" id="w-export">Export Encrypted Backup</button>` : ""}
              </div>
            </div>
            <div class="stats">
              <div class="stat">
                <div class="k">On-Chain Balance</div>
                <div class="v">${esc(balText)}</div>
              </div>
              <div class="stat">
                <div class="k">Channel Usable</div>
                <div class="v">${this.channelSummary.usableLocalCkb.toFixed(2)} CKB</div>
              </div>
              <div class="stat">
                <div class="k">Held in TLC</div>
                <div class="v">${(this.channelSummary.offeredTlcCkb + this.channelSummary.receivedTlcCkb).toFixed(2)} CKB</div>
              </div>
              <div class="stat">
                <div class="k">Peers / Channels</div>
                <div class="v">${this.peersCount} peers · ${this.channelSummary.readyCount} ready</div>
              </div>
            </div>
            <dl class="facts">
              <dt>CKB Testnet Address (keys stay on this device)</dt>
              <dd class="row">
                <span class="mono" style="flex:1;">${esc(this.ckbAddress ?? "unavailable")}</span>
                <button type="button" class="secondary small" id="w-copy-addr">Copy</button>
                <a class="btn secondary small" href="https://faucet.nervos.org" target="_blank" rel="noopener">Pudge Faucet ↗</a>
              </dd>
              <dt>Fiber Node Pubkey</dt>
              <dd class="mono">${esc(pubkey)}</dd>
              ${this.peerAddr ? `<dt>Peer Multiaddr</dt><dd class="mono">${esc(this.peerAddr)}</dd>` : ""}
            </dl>
            ${
              isUnfunded
                ? `<div class="banner warn">Wallet has ${this.onChainCkb.toFixed(0)} CKB on-chain. Copy your address above and claim 10,000 testnet CKB from the <a href="https://faucet.nervos.org" target="_blank" rel="noopener">Nervos Pudge Faucet</a>, then click Refresh.</div>`
                : ""
            }
          </div>
        `;

        container.querySelector("#w-refresh")?.addEventListener("click", () => this.refreshStatus());
        container.querySelector("#w-copy-addr")?.addEventListener("click", async () => {
          if (this.ckbAddress) await navigator.clipboard.writeText(this.ckbAddress);
        });
        container.querySelector("#w-export")?.addEventListener("click", () => {
          const v = this.getStoredVault();
          if (v) downloadText(`cliplock-${roleHint}-wallet.cliplock-wallet.json`, serializeVaultBackup(v));
        });
        return;
      }

      const defaultRpc =
        window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1"
          ? `${window.location.origin}/rpc/${roleHint === "brand" ? "brand" : "creator"}`
          : "http://127.0.0.1:8227";
      const defaultPeer = roleHint === "creator" ? "/ip4/127.0.0.1/tcp/8228" : "";

      container.innerHTML = `
        <div class="panel">
          <h3>${hasVault ? "Unlock Your Local Fiber Wallet" : "Create Your Local Fiber Wallet"}</h3>
          <p class="hint">
            ${
              hasVault
                ? "Enter your password to decrypt your locally stored keys and start your in-browser Fiber v0.10.1 node."
                : "Your keys are generated locally in this browser, encrypted with your password, and never leave your device."
            }
          </p>
          <div id="w-error"></div>
          <label>
            Wallet password ${hasVault ? "" : "(minimum 8 characters)"}
            <input type="password" id="w-pass" autocomplete="${hasVault ? "current-password" : "new-password"}" placeholder="Enter password…" />
          </label>
          <div class="row">
            <button type="button" id="w-submit">${hasVault ? "Unlock & Start Fiber Node" : "Generate Keys & Start Fiber Node"}</button>
            <label class="btn secondary small" style="margin:0; cursor:pointer;">
              Restore Encrypted Backup
              <input type="file" id="w-restore" accept=".json" hidden />
            </label>
          </div>

          <details>
            <summary>Advanced: Connect your own FNN v0.10.1 node by RPC</summary>
            <p class="hint">For power users running a local or remote FNN v0.10.1 daemon instead of the browser WASM node.</p>
            <label>
              FNN v0.10.1 RPC URL
              <input id="w-rpc-url" value="${esc(defaultRpc)}" spellcheck="false" />
            </label>
            ${
              roleHint === "creator"
                ? `<label>Your node P2P multiaddr (optional, included in deal link so brands can connect directly)
                    <input id="w-peer-addr" value="${esc(defaultPeer)}" placeholder="/ip4/127.0.0.1/tcp/8228" spellcheck="false" />
                  </label>`
                : ""
            }
            <button type="button" class="secondary small" id="w-rpc-connect">Connect RPC Node</button>
          </details>
        </div>
      `;

      const showErr = (msg) => {
        container.querySelector("#w-error").innerHTML = `<div class="banner bad">${esc(msg)}</div>`;
      };

      const submitBtn = container.querySelector("#w-submit");
      submitBtn.addEventListener("click", async () => {
        const pass = container.querySelector("#w-pass").value;
        submitBtn.disabled = true;
        submitBtn.textContent = "Starting Fiber node…";
        try {
          if (hasVault) {
            const keys = await unlockVault(this.getStoredVault(), pass);
            await this.startBrowserNode(keys);
          } else {
            const { vault, keys } = await createVault(pass);
            this.saveVault(vault);
            await this.startBrowserNode(keys);
          }
        } catch (err) {
          showErr(formatFiberError(err));
          submitBtn.disabled = false;
          submitBtn.textContent = hasVault
            ? "Unlock & Start Fiber Node"
            : "Generate Keys & Start Fiber Node";
        }
      });

      container.querySelector("#w-restore")?.addEventListener("change", async (ev) => {
        const file = ev.target.files?.[0];
        if (!file) return;
        try {
          const vault = parseVaultBackup(await file.text());
          const pass = container.querySelector("#w-pass").value;
          if (!pass) {
            showErr("Enter the backup's password in the field above, then select the backup file again.");
            return;
          }
          const keys = await unlockVault(vault, pass);
          this.saveVault(vault);
          await this.startBrowserNode(keys);
        } catch (err) {
          showErr(formatFiberError(err));
        }
      });

      container.querySelector("#w-rpc-connect")?.addEventListener("click", async () => {
        const url = container.querySelector("#w-rpc-url").value.trim();
        const peerAddr = container.querySelector("#w-peer-addr")?.value.trim() || null;
        try {
          await this.connectRpcNode(url, peerAddr);
        } catch (err) {
          showErr(formatFiberError(err));
        }
      });
    };

    draw();
    return this.onChange(draw);
  }
}
