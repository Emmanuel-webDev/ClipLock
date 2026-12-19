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
import {
  BrowserFiberNode,
  summarizeChannels,
  TESTNET_CKB_RPC,
  BOTTLE_WSS_ADDR,
  BOTTLE_PUBKEY,
  AUTO_ACCEPT_CHANNEL_CKB,
  RECOMMENDED_WALLET_CKB,
  CHANNEL_RESERVE_CKB,
  usableAfterReserveCkb,
  friendlyChannelState,
} from "./browser-fiber.js";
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
        const isUnfunded = this.onChainCkb !== null && this.onChainCkb < RECOMMENDED_WALLET_CKB;
        const needsBottleChannel = this.mode === "wasm" && this.channelSummary.readyCount === 0;

        const netStatus =
          this.channelSummary.readyCount > 0
            ? "Ready for deals"
            : this.peersCount > 0
              ? "Connected · Activation needed"
              : "Connecting…";

        container.innerHTML = `
          <div class="panel">
            <div class="row" style="justify-content:space-between;">
              <h3 style="margin:0;">Your wallet</h3>
              <div class="row">
                <button type="button" class="secondary small" id="w-refresh">Refresh</button>
                ${this.mode === "wasm" ? `<button type="button" class="secondary small" id="w-export">Save backup</button>` : ""}
              </div>
            </div>
            <div class="stats">
              <div class="stat">
                <div class="k">Wallet balance</div>
                <div class="v">${esc(balText)}</div>
              </div>
              <div class="stat">
                <div class="k">Ready for deals</div>
                <div class="v">${this.channelSummary.usableLocalCkb.toFixed(2)} CKB</div>
              </div>
              <div class="stat">
                <div class="k">Locked in deals</div>
                <div class="v">${(this.channelSummary.offeredTlcCkb + this.channelSummary.receivedTlcCkb).toFixed(2)} CKB</div>
              </div>
              <div class="stat">
                <div class="k">Status</div>
                <div class="v">${esc(netStatus)}</div>
              </div>
            </div>
            <dl class="facts">
              <dt>Your funding address (keys stay on this device)</dt>
              <dd class="row">
                <span class="mono" style="flex:1;">${esc(this.ckbAddress ?? "unavailable")}</span>
                <button type="button" class="secondary small" id="w-copy-addr">Copy</button>
                <a class="btn secondary small" href="https://faucet.nervos.org" target="_blank" rel="noopener">Get free testnet CKB ↗</a>
              </dd>
            </dl>
            <details>
              <summary>Technical details (${this.mode === "wasm" ? "browser node v0.10.1" : "custom RPC"} · ${this.peersCount} peers)</summary>
              <dl class="facts" style="border-top:0; padding-top:0.35rem;">
                <dt>Node pubkey</dt>
                <dd class="mono">${esc(pubkey)}</dd>
                ${this.peerAddr ? `<dt>Peer address</dt><dd class="mono">${esc(this.peerAddr)}</dd>` : ""}
              </dl>
            </details>
            ${
              isUnfunded
                ? `<div class="banner warn" style="margin-top:0.85rem; margin-bottom:0;">Your wallet has ${this.onChainCkb.toFixed(0)} testnet CKB. You need at least ${RECOMMENDED_WALLET_CKB} testnet CKB to activate your payment channel — most of this is channel collateral for receiving capacity, not the deal price, and it is free testnet CKB from the faucet. Copy your address above, claim free testnet CKB from the faucet, wait ~30 seconds, and click Refresh.</div>`
                : ""
            }
            ${
              needsBottleChannel && !isUnfunded
                ? `<div class="panel subtle" style="margin-top:0.85rem; margin-bottom:0;">
                    <h4>Activate your payment channel</h4>
                    <p class="hint" style="margin:0 0 0.65rem;">
                      Move at least ${AUTO_ACCEPT_CHANNEL_CKB} testnet CKB into a payment channel so you can send and receive instant clip payments.
                      Most of this is channel collateral for receiving capacity, not the deal price — and it is free testnet CKB from the faucet (${CHANNEL_RESERVE_CKB} CKB stays as a network deposit, leaving ${usableAfterReserveCkb(AUTO_ACCEPT_CHANNEL_CKB)} CKB ready for deals).
                    </p>
                    <div class="row">
                      <input id="w-bottle-amt" type="number" value="${AUTO_ACCEPT_CHANNEL_CKB}" min="${AUTO_ACCEPT_CHANNEL_CKB}" step="10" style="max-width:140px;" />
                      <button type="button" class="small" id="w-open-bottle">Activate payment channel (~1 min)</button>
                    </div>
                    <div id="w-bottle-status" class="hint" style="margin-bottom:0;"></div>
                  </div>`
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
        container.querySelector("#w-open-bottle")?.addEventListener("click", async () => {
          const btn = container.querySelector("#w-open-bottle");
          const stEl = container.querySelector("#w-bottle-status");
          const amt = Number(container.querySelector("#w-bottle-amt").value);
          btn.disabled = true;
          try {
            if (!Number.isFinite(amt) || amt < AUTO_ACCEPT_CHANNEL_CKB) {
              throw new Error(`Public relay bottle requires at least ${AUTO_ACCEPT_CHANNEL_CKB} CKB to auto-accept.`);
            }
            if (this.onChainCkb !== null && this.onChainCkb < amt + 62) {
              throw new Error(`Wallet not funded: need roughly ${amt + 62} CKB on-chain (${amt} CKB channel + change cell + fees).`);
            }
            stEl.textContent = "Connecting to the payment network…";
            await this.node.connectPeer(BOTTLE_WSS_ADDR);
            stEl.textContent = "Step 1 of 3: Setting up your payment channel…";
            await this.node.openChannel({ pubkey: BOTTLE_PUBKEY, fundingAmountCkb: amt, isPublic: false });
            stEl.textContent = "Step 2 of 3: Signing and submitting to the network…";
            const deadline = Date.now() + 240_000;
            while (Date.now() < deadline) {
              const list = await this.node.listChannels({ includeClosed: false });
              const ch = list?.channels?.find((c) => c.pubkey === BOTTLE_PUBKEY) ?? list?.channels?.[0];
              const state = ch?.state?.state_name ?? ch?.state ?? "pending";
              stEl.textContent = friendlyChannelState(state);
              if (state === "ChannelReady" || state === "CHANNEL_READY") {
                await this.refreshStatus();
                return;
              }
              await new Promise((r) => setTimeout(r, 4_000));
            }
            throw new Error("Channel not ready yet — click Refresh in a moment.");
          } catch (err) {
            stEl.textContent = formatFiberError(err);
            btn.disabled = false;
          }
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
          <h3>${hasVault ? "Unlock your wallet" : "Create your wallet"}</h3>
          <p class="hint">
            ${
              hasVault
                ? "Enter your password to decrypt your local keys and start your browser Fiber v0.10.1 node."
                : "Keys are generated in this browser, encrypted with your password, and never sent to the server."
            }
          </p>
          <div id="w-error"></div>
          <label>
            Wallet password ${hasVault ? "" : "(minimum 8 characters)"}
            <input type="password" id="w-pass" autocomplete="${hasVault ? "current-password" : "new-password"}" placeholder="Enter password" />
          </label>
          <div class="row">
            <button type="button" id="w-submit">${hasVault ? "Unlock wallet" : "Create wallet & start node"}</button>
            <label class="btn secondary small" style="margin:0; cursor:pointer;">
              Restore backup
              <input type="file" id="w-restore" accept=".json" hidden />
            </label>
          </div>

          <details>
            <summary>Advanced: connect your own FNN v0.10.1 node by RPC</summary>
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
