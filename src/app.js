// ClipLock production SPA: separate Creator, Brand, and Judges' Sandbox views.

import {
  generatePreimage,
  paymentHash,
  encryptFile,
  decryptFile,
  verifyPreimage,
  bytesToHex,
  hexToBytes,
  bytesToBase64,
  base64ToBytes,
} from "./crypto.js";
import {
  DemoApi,
  MockFiber,
  validateAmountCkb,
  waitForInvoiceState,
  invoiceStatus,
  formatFiberError,
} from "./fiber.js";
import {
  CHANNEL_RESERVE_CKB,
  BOTTLE_WSS_ADDR,
  BOTTLE_PUBKEY,
  AUTO_ACCEPT_CHANNEL_CKB,
  RECOMMENDED_WALLET_CKB,
  recommendedFundingCkb,
  usableAfterReserveCkb,
} from "./browser-fiber.js";
import { RelayClient } from "./relay-client.js";
import { WalletController } from "./wallet-ui.js";

const appEl = document.getElementById("app");
const relay = new RelayClient();
const wallet = new WalletController();
const MAX_CLIP_BYTES = 50 * 1024 * 1024;
const CREATOR_DEALS_KEY = "cliplock-creator-secrets-v2";

let cleanupCurrentView = null;

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function downloadBlob(filename, blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5_000);
}

function loadCreatorSecrets() {
  try {
    return JSON.parse(localStorage.getItem(CREATOR_DEALS_KEY) || "{}");
  } catch {
    return {};
  }
}

function saveCreatorSecret(dealId, secretObj) {
  const all = loadCreatorSecrets();
  all[dealId] = secretObj;
  localStorage.setItem(CREATOR_DEALS_KEY, JSON.stringify(all));
}

function captureWatermarkedPoster(file) {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    const url = URL.createObjectURL(file);
    const done = (value) => {
      URL.revokeObjectURL(url);
      resolve(value);
    };
    video.addEventListener("error", () => done(null));
    video.addEventListener("loadeddata", () => {
      video.currentTime = Math.min(0.5, (video.duration || 1) / 2);
    });
    video.addEventListener("seeked", () => {
      try {
        const scale = Math.min(1, 640 / (video.videoWidth || 640));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round((video.videoWidth || 640) * scale);
        canvas.height = Math.round((video.videoHeight || 360) * scale);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        ctx.save();
        ctx.translate(canvas.width / 2, canvas.height / 2);
        ctx.rotate(-0.21);
        ctx.font = `800 ${Math.max(20, canvas.width / 14)}px system-ui, sans-serif`;
        ctx.textAlign = "center";
        ctx.fillStyle = "rgba(255,255,255,0.65)";
        ctx.shadowColor = "rgba(0,0,0,0.85)";
        ctx.shadowBlur = 8;
        ctx.fillText("PREVIEW — ClipLock", 0, 0);
        ctx.restore();
        done(canvas.toDataURL("image/jpeg", 0.72));
      } catch {
        done(null);
      }
    });
    video.src = url;
  });
}

function renderTimelineHtml(status) {
  const order = ["created", "funded", "delivered", "settled", "unlocked"];
  const labels = {
    created: "1. Brief accepted — hold invoice created",
    funded: "2. Funds locked in Fiber (Received)",
    delivered: "3. Encrypted raw clip & watermarked preview delivered",
    settled: "4. Creator settled — paid & decryption key revealed",
    unlocked: "5. Brand verified key, decrypted & downloaded raw clip",
  };
  if (status === "cancelled" || status === "expired") {
    return `
      <ul class="timeline">
        <li class="cancelled">Deal ${esc(status)} — any held funds returned to the brand.</li>
      </ul>
    `;
  }
  const idx = order.indexOf(status);
  return `
    <ul class="timeline">
      ${order
        .map((st, i) => {
          const cls = i < idx || status === "unlocked" ? "done" : i === idx ? "active" : "";
          return `<li class="${cls}">${labels[st]}</li>`;
        })
        .join("")}
    </ul>
  `;
}

function renderPresenceBanner(deal, myRole) {
  const otherRole = myRole === "creator" ? "brand" : "creator";
  const otherOnline = myRole === "creator" ? deal.presence?.brandOnline : deal.presence?.creatorOnline;
  const otherLabel = otherRole === "creator" ? "Creator" : "Brand";
  const terminal = deal.status === "unlocked" || deal.status === "cancelled" || deal.status === "expired";
  if (terminal) return "";
  if (!otherOnline) {
    return `<div class="banner warn"><strong>${otherLabel} browser node appears offline.</strong> Both pages must stay open through lock, settle, and unlock — a closed browser node cannot route or settle Fiber payments. Keep this tab open and ask the ${otherRole} to open their ClipLock tab.</div>`;
  }
  return `<div class="banner ok"><strong>${otherLabel} node is online.</strong> Keep both browser tabs open through lock, settle, and unlock.</div>`;
}

export function navigate(path) {
  if (window.location.pathname + window.location.search !== path) {
    history.pushState({}, "", path);
  }
  renderRoute();
}

function updateNavActive() {
  const path = window.location.pathname;
  for (const a of document.querySelectorAll(".topnav a")) {
    const href = a.getAttribute("href");
    const active =
      (href === "/creator" && path.startsWith("/creator")) ||
      (href === "/brand" && (path === "/brand" || path.startsWith("/deal/"))) ||
      (href === "/sandbox" && path === "/sandbox");
    a.classList.toggle("active", active);
  }
}

// ---------------------------------------------------------------------------
// 1. LANDING VIEW (/)
// ---------------------------------------------------------------------------
function renderLanding() {
  appEl.innerHTML = `
    <section class="hero">
      <h1>Pay for the clip, get the clip.</h1>
      <p>
        Non-custodial pay-for-delivery for commissioned UGC video on the Nervos Fiber Network.
        The brand locks payment in a hold invoice before the creator shoots. Settlement claims
        payment and reveals the clip's decryption key in one atomic step.
      </p>
    </section>

    <section class="role-grid">
      <div class="role-card">
        <div>
          <h2>I'm a Creator</h2>
          <p>
            Run your own Fiber node in this browser, set your brief and price, share a deal link
            with the brand, see funds locked before uploading, and settle to get paid.
          </p>
        </div>
        <a class="btn" href="/creator" data-nav>Open Creator Workspace →</a>
      </div>

      <div class="role-card">
        <div>
          <h2>I'm a Brand</h2>
          <p>
            Open a creator's deal link, fund a Fiber channel from your own wallet, lock payment
            in the hold invoice, inspect the preview, and decrypt the raw clip on settlement.
          </p>
        </div>
        <a class="btn secondary" href="/brand" data-nav>Open Brand Workspace →</a>
      </div>
    </section>

    <section class="panel">
      <h3>How it works (non-custodial)</h3>
      <ol class="hint" style="padding-left:1.3rem; color:var(--text);">
        <li><strong>Brief accepted:</strong> Creator generates a random 32-byte secret locally and creates a Fiber hold invoice committing only to <code>SHA-256(secret)</code>.</li>
        <li><strong>Funds locked:</strong> Brand opens the deal link and pays the hold invoice. Funds lock in Fiber (<code>Received</code>) — creator sees payment guaranteed before delivering.</li>
        <li><strong>Encrypted delivery:</strong> Creator encrypts the raw clip in-browser with AES-GCM under a key derived from the secret and uploads only ciphertext + watermarked preview.</li>
        <li><strong>Atomic settle &amp; unlock:</strong> Creator settles to claim payment. The brand's own Fiber node receives the exact preimage via <code>get_payment</code>, verifies its hash, and decrypts the raw clip.</li>
      </ol>
      <p class="hint">
        Evaluating for the hackathon without setting up two wallets? Try the
        <a href="/sandbox" data-nav>Judges' Sandbox (/sandbox)</a> (custodial pre-funded testnet accounts on the server, clearly separated from the real product).
      </p>
    </section>
  `;
}

// ---------------------------------------------------------------------------
// 2. CREATOR VIEW (/creator and /creator/:dealId)
// ---------------------------------------------------------------------------
function renderCreator(dealId = null) {
  appEl.innerHTML = `
    <div class="row" style="justify-content:space-between; margin-bottom:0.75rem;">
      <h1 style="margin:0; font-size:1.6rem;">Creator Workspace</h1>
      ${dealId ? `<a class="btn secondary small" href="/creator" data-nav>+ New Deal</a>` : ""}
    </div>
    <div id="wallet-slot"></div>
    <div id="creator-body"></div>
  `;

  const unsubWallet = wallet.renderInto(document.getElementById("wallet-slot"), {
    roleHint: "creator",
  });
  const bodyEl = document.getElementById("creator-body");
  let stopDealWatch = null;

  const drawBody = async () => {
    if (stopDealWatch) {
      stopDealWatch();
      stopDealWatch = null;
    }

    if (!wallet.node) {
      bodyEl.innerHTML = `<div class="panel"><p class="hint">Unlock or create your local Fiber wallet above to create deals or manage deliveries.</p></div>`;
      return;
    }

    if (!dealId) {
      const savedDeals = Object.entries(loadCreatorSecrets()).reverse().slice(0, 5);
      bodyEl.innerHTML = `
        <div class="panel">
          <h2>Create a New Commission Deal</h2>
          <p class="hint">
            This creates a real Fiber hold invoice on your own node and generates a shareable link
            for the brand. Your decryption secret stays strictly in this browser.
          </p>
          <div id="c-err"></div>
          <label>
            Brief / deliverable description
            <input id="c-brief" value="UGC raw clip — skincare routine, 30s vertical" maxlength="300" />
          </label>
          <div class="grid-2">
            <label>
              Price (testnet CKB)
              <input id="c-price" type="number" value="10" min="0.01" max="10000" step="0.01" />
            </label>
            <label>
              Delivery deadline (optional)
              <input id="c-deadline" type="date" value="2026-12-18" />
            </label>
          </div>
          <button id="c-create" class="full">Create Hold Invoice &amp; Shareable Deal Link</button>
        </div>
        ${
          savedDeals.length
            ? `<div class="panel">
                <h3>Your Recent Deals (stored locally in this browser)</h3>
                <ul class="timeline">
                  ${savedDeals
                    .map(
                      ([id, s]) =>
                        `<li><a href="/creator/${esc(id)}" data-nav>Deal ${esc(id)}</a> — ${esc(s.brief || "UGC clip")} (${esc(s.priceCkb)} CKB)</li>`,
                    )
                    .join("")}
                </ul>
              </div>`
            : ""
        }
      `;

      const createBtn = bodyEl.querySelector("#c-create");
      createBtn.addEventListener("click", async () => {
        const errBox = bodyEl.querySelector("#c-err");
        errBox.innerHTML = "";
        createBtn.disabled = true;
        createBtn.textContent = "Creating hold invoice…";
        try {
          const brief = bodyEl.querySelector("#c-brief").value.trim();
          if (!brief) throw new Error("Enter a brief description.");
          const priceCkb = validateAmountCkb(bodyEl.querySelector("#c-price").value);
          const deadline = bodyEl.querySelector("#c-deadline").value || null;

          const preimage = generatePreimage();
          const preimageHex = bytesToHex(preimage);
          const paymentHashHex = bytesToHex(await paymentHash(preimage));

          const invoiceAddress = await wallet.node.createHoldInvoice({
            amountCkb: priceCkb,
            paymentHashHex,
            description: `ClipLock: ${brief}`,
          });

          const info = await wallet.node.nodeInfo();
          const created = await relay.createDeal({
            brief,
            priceCkb,
            deadline,
            creatorPubkey: info.pubkey,
            creatorPeerAddr: wallet.peerAddr,
            paymentHashHex,
            invoiceAddress,
          });

          saveCreatorSecret(created.id, {
            preimageHex,
            creatorToken: created.creatorToken,
            paymentHashHex,
            brief,
            priceCkb,
          });
          navigate(`/creator/${created.id}`);
        } catch (err) {
          errBox.innerHTML = `<div class="banner bad">${esc(formatFiberError(err))}</div>`;
          createBtn.disabled = false;
          createBtn.textContent = "Create Hold Invoice & Shareable Deal Link";
        }
      });
      return;
    }

    // Active creator deal view (/creator/:dealId)
    const secret = loadCreatorSecrets()[dealId];
    let deal;
    try {
      deal = (await relay.getDeal(dealId)).deal;
    } catch (err) {
      bodyEl.innerHTML = `<div class="banner bad">${esc(err.message)}</div>`;
      return;
    }

    const shareUrl = `${window.location.origin}/deal/${deal.id}`;

    const renderDealPanel = (d) => {
      const canDeliver = d.status === "funded" || d.status === "delivered";
      const canSettle = d.status === "delivered" && Boolean(secret?.preimageHex);
      const canCancel = (d.status === "created" || d.status === "funded" || d.status === "delivered") && Boolean(secret?.creatorToken);

      bodyEl.innerHTML = `
        ${renderPresenceBanner(d, "creator")}
        <div class="panel">
          <h2>Deal #${esc(d.id)} — ${esc(d.priceCkb)} CKB</h2>
          <p class="hint">Share this link with the brand. They open it on their own device and see only the Brand view.</p>
          <div class="row">
            <input readonly value="${esc(shareUrl)}" id="c-share-url" />
            <button type="button" class="small" id="c-copy-link">Copy Deal Link</button>
          </div>

          ${renderTimelineHtml(d.status)}

          <dl class="facts">
            <dt>Brief</dt><dd>${esc(d.brief)}</dd>
            ${d.deadline ? `<dt>Deadline</dt><dd>${esc(d.deadline)}</dd>` : ""}
            <dt>Payment Hash</dt><dd>${esc(d.paymentHash)}</dd>
            <dt>Hold Invoice</dt><dd>${esc(d.invoiceAddress)}</dd>
          </dl>
          <div id="c-deal-msg"></div>
        </div>

        ${
          !secret
            ? `<div class="banner warn">This deal's local decryption secret was not found in this browser. Open it from the browser where you created the deal to deliver or settle.</div>`
            : ""
        }

        <div class="panel">
          <h3>Deliver Raw Clip (Encrypted In-Browser)</h3>
          <p class="hint">
            ${
              canDeliver
                ? "The brand's payment is locked in Fiber (Received). Select your raw video clip below — it is encrypted with AES-GCM before leaving your browser."
                : "Waiting for the brand to lock funds in the hold invoice before you upload your raw clip."
            }
          </p>
          <label>
            Raw video file (up to 50 MB)
            <input type="file" id="c-clip-file" accept="video/*" ${canDeliver && secret ? "" : "disabled"} />
          </label>
          <button id="c-upload-btn" class="full" disabled>Encrypt &amp; Upload Clip to Deal</button>
        </div>

        <div class="panel">
          <h3>Settle or Cancel</h3>
          <p class="hint">
            Settling reveals the preimage on Fiber, claiming your ${esc(d.priceCkb)} CKB and letting the brand's node unlock the raw clip in the same action.
          </p>
          <div class="row">
            <button id="c-settle" ${canSettle ? "" : "disabled"}>Settle Invoice &amp; Get Paid (${esc(d.priceCkb)} CKB)</button>
            <button id="c-cancel" class="danger" ${canCancel ? "" : "disabled"}>Cancel Invoice (Refund Brand)</button>
          </div>
        </div>
      `;

      const msgEl = bodyEl.querySelector("#c-deal-msg");
      const showMsg = (text, kind = "ok") => {
        msgEl.innerHTML = `<div class="banner ${kind}">${esc(text)}</div>`;
      };

      bodyEl.querySelector("#c-copy-link")?.addEventListener("click", async () => {
        await navigator.clipboard.writeText(shareUrl);
        showMsg("Deal link copied to clipboard.");
      });

      const fileInput = bodyEl.querySelector("#c-clip-file");
      const uploadBtn = bodyEl.querySelector("#c-upload-btn");
      let selectedFile = null;
      fileInput?.addEventListener("change", (ev) => {
        selectedFile = ev.target.files?.[0] ?? null;
        if (selectedFile && selectedFile.size > MAX_CLIP_BYTES) {
          showMsg("Clip exceeds the 50 MB limit. Trim or compress it first.", "bad");
          selectedFile = null;
        }
        uploadBtn.disabled = !selectedFile;
      });

      uploadBtn?.addEventListener("click", async () => {
        if (!selectedFile || !secret) return;
        uploadBtn.disabled = true;
        uploadBtn.textContent = "Encrypting in browser & uploading…";
        try {
          const bytes = new Uint8Array(await selectedFile.arrayBuffer());
          const preimageBytes = hexToBytes(secret.preimageHex);
          const { iv, ciphertext } = await encryptFile(preimageBytes, bytes);
          const posterDataUrl = await captureWatermarkedPoster(selectedFile);

          const res = await relay.deliverClip(d.id, secret.creatorToken, {
            fileName: selectedFile.name,
            mimeType: selectedFile.type || "video/mp4",
            iv: bytesToBase64(iv),
            ciphertext: bytesToBase64(ciphertext),
            posterDataUrl,
          });
          deal = res.deal;
          renderDealPanel(deal);
        } catch (err) {
          showMsg(formatFiberError(err), "bad");
          uploadBtn.disabled = false;
          uploadBtn.textContent = "Encrypt & Upload Clip to Deal";
        }
      });

      bodyEl.querySelector("#c-settle")?.addEventListener("click", async () => {
        const btn = bodyEl.querySelector("#c-settle");
        btn.disabled = true;
        btn.textContent = "Settling on Fiber…";
        try {
          await wallet.node.settleInvoice(d.paymentHashHex, secret.preimageHex);
          await waitForInvoiceState(wallet.node, d.paymentHashHex, ["Paid"], { timeoutMs: 60_000 });
          const res = await relay.updateStatus(d.id, "settled", {
            note: "Creator settled hold invoice on Fiber (Paid)",
            creatorToken: secret.creatorToken,
          });
          deal = res.deal;
          await wallet.refreshStatus();
          renderDealPanel(deal);
        } catch (err) {
          showMsg(formatFiberError(err), "bad");
          btn.disabled = false;
          btn.textContent = `Settle Invoice & Get Paid (${d.priceCkb} CKB)`;
        }
      });

      bodyEl.querySelector("#c-cancel")?.addEventListener("click", async () => {
        const btn = bodyEl.querySelector("#c-cancel");
        btn.disabled = true;
        try {
          await wallet.node.cancelInvoice(d.paymentHashHex);
          const res = await relay.updateStatus(d.id, "cancelled", {
            note: "Creator cancelled hold invoice — held funds refunded",
            creatorToken: secret.creatorToken,
          });
          deal = res.deal;
          await wallet.refreshStatus();
          renderDealPanel(deal);
        } catch (err) {
          showMsg(formatFiberError(err), "bad");
          btn.disabled = false;
        }
      });
    };

    renderDealPanel(deal);

    // Live updates: SSE from relay + heartbeat + polling creator's own Fiber node
    relay.heartbeat(dealId, "creator").catch(() => {});
    const hbTimer = setInterval(() => {
      if (wallet.node) relay.heartbeat(dealId, "creator").catch(() => {});
    }, 10_000);

    const unsubSse = relay.subscribe(dealId, (updated) => {
      if (
        updated.status !== deal.status ||
        updated.hasClip !== deal.hasClip ||
        updated.presence?.brandOnline !== deal.presence?.brandOnline
      ) {
        deal = updated;
        renderDealPanel(deal);
      }
    });

    const pollTimer = setInterval(async () => {
      if (!wallet.node || deal.status === "unlocked" || deal.status === "cancelled" || deal.status === "expired") {
        return;
      }
      try {
        const inv = await wallet.node.getInvoice(deal.paymentHashHex);
        const st = invoiceStatus(inv);
        if (st === "Received" && deal.status === "created") {
          const res = await relay.updateStatus(deal.id, "funded", {
            note: "Creator node confirmed hold invoice Received",
          });
          deal = res.deal;
          await wallet.refreshStatus();
          renderDealPanel(deal);
        } else if (st === "Expired" && deal.status === "created") {
          const res = await relay.updateStatus(deal.id, "expired", { note: "Invoice expired" });
          deal = res.deal;
          renderDealPanel(deal);
        }
      } catch {
        // Ignore transient poll errors.
      }
    }, 3_000);

    stopDealWatch = () => {
      unsubSse();
      clearInterval(pollTimer);
      clearInterval(hbTimer);
    };
  };

  drawBody();
  const unsubWalletBody = wallet.onChange(() => drawBody());
  cleanupCurrentView = () => {
    unsubWallet();
    unsubWalletBody();
    if (stopDealWatch) stopDealWatch();
  };
}

// ---------------------------------------------------------------------------
// 3. BRAND VIEW (/brand and /deal/:dealId)
// ---------------------------------------------------------------------------
function renderBrand(dealId = null) {
  appEl.innerHTML = `
    <div class="row" style="justify-content:space-between; margin-bottom:0.75rem;">
      <h1 style="margin:0; font-size:1.6rem;">Brand Workspace</h1>
      ${dealId ? `<a class="btn secondary small" href="/brand" data-nav>Open Another Deal</a>` : ""}
    </div>
    <div id="wallet-slot"></div>
    <div id="brand-body"></div>
  `;

  const unsubWallet = wallet.renderInto(document.getElementById("wallet-slot"), {
    roleHint: "brand",
  });
  const bodyEl = document.getElementById("brand-body");
  let stopDealWatch = null;

  const drawBody = async () => {
    if (stopDealWatch) {
      stopDealWatch();
      stopDealWatch = null;
    }

    if (!dealId) {
      bodyEl.innerHTML = `
        <div class="panel">
          <h2>Open a Creator's Deal Link</h2>
          <p class="hint">Paste the full deal URL or the deal ID the creator sent you.</p>
          <div class="row">
            <input id="b-deal-input" placeholder="https://…/deal/a1b2c3d4e5f6 or a1b2c3d4e5f6" />
            <button id="b-open-deal">Open Deal</button>
          </div>
        </div>
      `;
      bodyEl.querySelector("#b-open-deal").addEventListener("click", () => {
        const raw = bodyEl.querySelector("#b-deal-input").value.trim();
        const match = raw.match(/([0-9a-f]{6,32})\/?$/i);
        if (match) navigate(`/deal/${match[1]}`);
      });
      return;
    }

    let deal;
    try {
      deal = (await relay.getDeal(dealId)).deal;
    } catch (err) {
      bodyEl.innerHTML = `<div class="banner bad">${esc(err.message)}</div>`;
      return;
    }

    const renderDealPanel = (d) => {
      const hasEnoughLiquidity =
        wallet.node && wallet.channelSummary.usableLocalCkb >= Number(d.priceCkb);
      const recFund = recommendedFundingCkb(d.priceCkb);
      const canPay = wallet.node && d.status === "created" && hasEnoughLiquidity;
      const canUnlock = wallet.node && (d.status === "settled" || d.status === "unlocked");

      const useDirectPeer = wallet.mode === "rpc" && Boolean(d.creatorPeerAddr);
      const defaultPeerAddr = useDirectPeer ? d.creatorPeerAddr : BOTTLE_WSS_ADDR;
      const defaultTargetPubkey = useDirectPeer ? d.creatorPubkey : BOTTLE_PUBKEY;

      bodyEl.innerHTML = `
        ${renderPresenceBanner(d, "brand")}
        <div class="panel">
          <h2>Commission Deal #${esc(d.id)} — ${esc(d.priceCkb)} CKB</h2>
          ${renderTimelineHtml(d.status)}
          <dl class="facts">
            <dt>Brief</dt><dd>${esc(d.brief)}</dd>
            ${d.deadline ? `<dt>Deadline</dt><dd>${esc(d.deadline)}</dd>` : ""}
            <dt>Creator Node Pubkey</dt><dd>${esc(d.creatorPubkey)}</dd>
            <dt>Payment Hash</dt><dd>${esc(d.paymentHash)}</dd>
            <dt>Hold Invoice</dt><dd>${esc(d.invoiceAddress)}</dd>
          </dl>
          <div id="b-msg"></div>
        </div>

        ${
          wallet.node && d.status === "created" && !hasEnoughLiquidity
            ? `<div class="panel">
                <h3>Open &amp; Fund Your Channel to <code>bottle</code></h3>
                <p class="hint">
                  Browser nodes connect outbound over WSS to the public testnet relay <code>bottle.fiber.channel</code>
                  (auto-accepts channels of at least <strong>${AUTO_ACCEPT_CHANNEL_CKB} CKB</strong>; keep roughly
                  <strong>${RECOMMENDED_WALLET_CKB} CKB</strong> on-chain for channel + change cell + fees).
                  Fiber reserves <strong>${CHANNEL_RESERVE_CKB} CKB</strong> per side, so funding
                  <strong>${recFund} CKB</strong> gives you <strong>${usableAfterReserveCkb(recFund)} CKB</strong> usable.
                </p>
                <div class="grid-2">
                  <label>
                    Channel funding amount (CKB, min ${AUTO_ACCEPT_CHANNEL_CKB})
                    <input id="b-fund-amt" type="number" value="${recFund}" min="${AUTO_ACCEPT_CHANNEL_CKB}" step="10" />
                  </label>
                  <label>
                    Relay peer (WSS)
                    <input id="b-target-peer" value="${esc(defaultPeerAddr)}" spellcheck="false" />
                  </label>
                </div>
                <button id="b-open-channel" class="full">Connect &amp; Open Channel to bottle (~1 min confirmation)</button>
                <div id="b-ch-status" class="hint"></div>
              </div>`
            : ""
        }

        <div class="panel">
          <h3>Lock Payment &amp; Review Preview</h3>
          ${
            d.posterDataUrl
              ? `<img class="poster-img" src="${esc(d.posterDataUrl)}" alt="Watermarked preview frame from creator" />`
              : `<p class="hint">No preview yet. After you lock payment, the creator uploads the encrypted clip and a watermarked preview frame appears here.</p>`
          }
          <div class="row">
            <button id="b-pay" ${canPay ? "" : "disabled"}>Lock ${esc(d.priceCkb)} CKB in Hold Invoice</button>
            <button id="b-unlock" class="secondary" ${canUnlock ? "" : "disabled"}>Verify Key, Decrypt &amp; Download Raw Clip</button>
          </div>
          <p class="hint">
            ${
              !wallet.node
                ? "Unlock your local Fiber wallet above to pay or decrypt."
                : d.status === "created" && !hasEnoughLiquidity
                  ? "Open a Fiber channel above first so you have enough usable balance."
                  : d.status === "funded"
                    ? "Funds are locked in Fiber (Received). Waiting for creator to upload the encrypted clip."
                    : d.status === "delivered"
                      ? "Encrypted clip delivered! Waiting for creator to settle the hold invoice and reveal the decryption key."
                      : d.status === "settled"
                        ? "Creator settled! Click Unlock to read the preimage from your Fiber node, verify it, and download the raw clip."
                        : ""
            }
          </p>
        </div>
      `;

      const msgEl = bodyEl.querySelector("#b-msg");
      const showMsg = (text, kind = "ok") => {
        msgEl.innerHTML = `<div class="banner ${kind}">${esc(text)}</div>`;
      };

      bodyEl.querySelector("#b-open-channel")?.addEventListener("click", async () => {
        const btn = bodyEl.querySelector("#b-open-channel");
        const chStatus = bodyEl.querySelector("#b-ch-status");
        const fundingAmountCkb = Number(bodyEl.querySelector("#b-fund-amt").value);
        const peerAddr = bodyEl.querySelector("#b-target-peer").value.trim();
        const targetPubkey = defaultTargetPubkey;

        btn.disabled = true;
        chStatus.textContent = "Connecting outbound over WSS to peer…";
        try {
          if (!useDirectPeer && fundingAmountCkb < AUTO_ACCEPT_CHANNEL_CKB) {
            throw new Error(`Public relay bottle requires at least ${AUTO_ACCEPT_CHANNEL_CKB} CKB to auto-accept.`);
          }
          if (wallet.onChainCkb !== null && wallet.onChainCkb < fundingAmountCkb + 62) {
            throw new Error(`Wallet not funded: need roughly ${fundingAmountCkb + 62} CKB on-chain (${fundingAmountCkb} CKB channel + change cell + fees).`);
          }
          await wallet.node.connectPeer(peerAddr);
          chStatus.textContent = "Opening channel (collaborating funding tx)…";
          await wallet.node.openChannel({
            pubkey: targetPubkey,
            fundingAmountCkb,
            isPublic: false,
          });
          chStatus.textContent = "Channel funding broadcast — waiting for on-chain confirmation (~1 minute)…";

          const deadline = Date.now() + 240_000;
          while (Date.now() < deadline) {
            const list = await wallet.node.listChannels({ includeClosed: false });
            const ch = list?.channels?.find((c) => c.pubkey === targetPubkey) ?? list?.channels?.[0];
            const st = ch?.state?.state_name ?? ch?.state ?? "pending";
            chStatus.textContent = `Channel state: ${st}…`;
            if (st === "ChannelReady" || st === "CHANNEL_READY") {
              await wallet.refreshStatus();
              showMsg("Channel is ChannelReady! You can now lock payment in the hold invoice.");
              renderDealPanel(deal);
              return;
            }
            await new Promise((r) => setTimeout(r, 4_000));
          }
          throw new Error("Channel not ready yet — click Refresh in a moment.");
        } catch (err) {
          showMsg(formatFiberError(err), "bad");
          btn.disabled = false;
        }
      });

      bodyEl.querySelector("#b-pay")?.addEventListener("click", async () => {
        const btn = bodyEl.querySelector("#b-pay");
        if (deal.presence && !deal.presence.creatorOnline) {
          showMsg(
            "Creator's browser node appears offline — ask them to open their ClipLock tab first, otherwise the payment cannot reach them.",
            "bad",
          );
          return;
        }
        btn.disabled = true;
        btn.textContent = "Locking funds in Fiber (routing via bottle if needed)…";
        try {
          const payRes = await wallet.node.payInvoice(d.invoiceAddress);
          const routeNote =
            payRes?.routing === "trampoline:bottle"
              ? "Brand paid hold invoice via bottle trampoline hop — funds locked"
              : "Brand paid hold invoice — funds locked in Fiber";
          const res = await relay.updateStatus(d.id, "funded", { note: routeNote });
          deal = res.deal;
          await wallet.refreshStatus();
          renderDealPanel(deal);
        } catch (err) {
          showMsg(formatFiberError(err), "bad");
          btn.disabled = false;
          btn.textContent = `Lock ${d.priceCkb} CKB in Hold Invoice`;
        }
      });

      bodyEl.querySelector("#b-unlock")?.addEventListener("click", async () => {
        const btn = bodyEl.querySelector("#b-unlock");
        btn.disabled = true;
        btn.textContent = "Reading preimage & decrypting…";
        try {
          let preimageHex = null;
          for (let i = 0; i < 10; i++) {
            preimageHex = await wallet.node.tryRecoverPreimage(d.paymentHashHex);
            if (preimageHex) break;
            await new Promise((r) => setTimeout(r, 1500));
          }
          if (!preimageHex) {
            throw new Error(
              "Your Fiber node has not received the settlement preimage yet. Wait a few seconds and click Unlock again.",
            );
          }
          const preimageBytes = hexToBytes(preimageHex);
          const valid = await verifyPreimage(preimageBytes, d.paymentHashHex);
          if (!valid) throw new Error("Wrong preimage — hash mismatch.");

          const { clip } = await relay.getClip(d.id);
          const plaintext = await decryptFile(
            preimageBytes,
            base64ToBytes(clip.iv),
            base64ToBytes(clip.ciphertext),
          );
          downloadBlob(
            clip.fileName || "cliplock-raw-clip.mp4",
            new Blob([plaintext], { type: clip.mimeType || "video/mp4" }),
          );

          if (d.status !== "unlocked") {
            const res = await relay.updateStatus(d.id, "unlocked", {
              note: "Brand verified preimage and decrypted raw clip",
            });
            deal = res.deal;
          }
          await wallet.refreshStatus();
          renderDealPanel(deal);
          showMsg("Preimage verified against payment hash! Raw clip decrypted and downloaded.");
        } catch (err) {
          showMsg(formatFiberError(err), "bad");
          btn.disabled = false;
          btn.textContent = "Verify Key, Decrypt & Download Raw Clip";
        }
      });
    };

    renderDealPanel(deal);

    if (wallet.node) relay.heartbeat(dealId, "brand").catch(() => {});
    const hbTimer = setInterval(() => {
      if (wallet.node) relay.heartbeat(dealId, "brand").catch(() => {});
    }, 10_000);

    const unsubSse = relay.subscribe(dealId, (updated) => {
      if (
        updated.status !== deal.status ||
        updated.hasClip !== deal.hasClip ||
        updated.presence?.creatorOnline !== deal.presence?.creatorOnline
      ) {
        deal = updated;
        renderDealPanel(deal);
      }
    });
    stopDealWatch = () => {
      unsubSse();
      clearInterval(hbTimer);
    };
  };

  drawBody();
  const unsubWalletBody = wallet.onChange(() => drawBody());
  cleanupCurrentView = () => {
    unsubWallet();
    unsubWalletBody();
    if (stopDealWatch) stopDealWatch();
  };
}

// ---------------------------------------------------------------------------
// 4. JUDGES' SANDBOX (/sandbox) — custodial testnet accounts for 2-min eval
// ---------------------------------------------------------------------------
function renderSandbox() {
  const devMock = new URLSearchParams(window.location.search).get("dev") === "1";
  appEl.innerHTML = `
    <div class="banner warn">
      <strong>Judges' Sandbox (/sandbox)</strong> — This route uses pre-funded <strong>custodial testnet accounts</strong>
      running on the server's two FNN v0.10.1 nodes so judges can test a real Fiber testnet hold invoice in 2 minutes
      without setting up wallets. For the real non-custodial two-device product, use
      <a href="/creator" data-nav>Creator</a> and <a href="/brand" data-nav>Brand</a>.
      ${devMock ? "<br/><strong>DEV ONLY (?dev=1):</strong> Simulated mock mode active — no Fiber payment happens." : ""}
    </div>

    <div class="grid-2">
      <section class="panel">
        <h2>Sandbox Creator</h2>
        <label>Raw clip (up to 50 MB) <input id="sb-file" type="file" accept="video/*" /></label>
        <label>Price (testnet CKB, max 50) <input id="sb-price" type="number" value="10" min="0.01" max="50" step="0.01" /></label>
        <label>Brief <input id="sb-brief" value="UGC raw clip — skincare routine, 30s" /></label>
        <button id="sb-create" class="full" disabled>Encrypt Clip &amp; Create Hold Invoice</button>
        <button id="sb-settle" class="full" disabled>Settle Invoice &amp; Reveal Key</button>
        <button id="sb-cancel" class="full danger" disabled>Cancel Invoice (Refund)</button>
      </section>

      <section class="panel">
        <h2>Sandbox Brand</h2>
        <img id="sb-poster" class="poster-img" hidden alt="Watermarked preview" />
        <p id="sb-empty" class="hint">Create a deal on the left to see the watermarked preview.</p>
        <button id="sb-pay" class="full" disabled>Pay Hold Invoice (Funds Lock)</button>
        <button id="sb-unlock" class="full secondary" disabled>Verify Preimage, Decrypt &amp; Download</button>
      </section>
    </div>

    <section class="panel">
      <h3>Sandbox Log</h3>
      <pre id="sb-log" class="log"></pre>
    </section>
  `;

  const api = devMock ? new MockFiber() : new DemoApi();
  const logEl = document.getElementById("sb-log");
  const log = (m) => {
    logEl.textContent += `[${new Date().toLocaleTimeString()}] ${m}\n`;
    logEl.scrollTop = logEl.scrollHeight;
  };

  const st = { file: null, preimage: null, hashHex: null, iv: null, ciphertext: null, invoice: null };

  document.getElementById("sb-file").addEventListener("change", async (e) => {
    st.file = e.target.files?.[0] ?? null;
    document.getElementById("sb-create").disabled = !st.file;
    if (st.file) {
      const poster = await captureWatermarkedPoster(st.file);
      if (poster) {
        const img = document.getElementById("sb-poster");
        img.src = poster;
        img.hidden = false;
        document.getElementById("sb-empty").hidden = true;
      }
      log(`Clip selected: ${st.file.name} (${(st.file.size / 1e6).toFixed(2)} MB)`);
    }
  });

  document.getElementById("sb-create").addEventListener("click", async () => {
    try {
      const price = validateAmountCkb(document.getElementById("sb-price").value);
      const bytes = new Uint8Array(await st.file.arrayBuffer());
      st.preimage = generatePreimage();
      st.hashHex = bytesToHex(await paymentHash(st.preimage));
      const enc = await encryptFile(st.preimage, bytes);
      st.iv = enc.iv;
      st.ciphertext = enc.ciphertext;
      st.invoice = await api.createHoldInvoice({
        amountCkb: price,
        paymentHashHex: st.hashHex,
        description: document.getElementById("sb-brief").value,
      });
      log(`Hold invoice created (${devMock ? "DEV MOCK" : "real testnet"}): ${st.invoice}`);
      log(`Payment hash: 0x${st.hashHex}`);
      document.getElementById("sb-pay").disabled = false;
      document.getElementById("sb-cancel").disabled = false;
    } catch (err) {
      log(`Error: ${formatFiberError(err)}`);
    }
  });

  document.getElementById("sb-pay").addEventListener("click", async () => {
    try {
      document.getElementById("sb-pay").disabled = true;
      await api.payInvoice(st.invoice, st.hashHex);
      log("Brand paid — waiting for Received (funds held)…");
      await waitForInvoiceState(api, st.hashHex, ["Received", "Paid"], {
        onTick: (s) => log(`Invoice state: ${s}`),
      });
      log("Funds locked in Fiber (Received). Creator can now settle or cancel.");
      document.getElementById("sb-settle").disabled = false;
    } catch (err) {
      log(`Error: ${formatFiberError(err)}`);
      document.getElementById("sb-pay").disabled = false;
    }
  });

  document.getElementById("sb-settle").addEventListener("click", async () => {
    try {
      document.getElementById("sb-settle").disabled = true;
      await api.settleInvoice(st.hashHex, bytesToHex(st.preimage));
      await waitForInvoiceState(api, st.hashHex, ["Paid"], {
        onTick: (s) => log(`Invoice state: ${s}`),
      });
      log("Settled (Paid) — creator paid, preimage revealed!");
      document.getElementById("sb-unlock").disabled = false;
      document.getElementById("sb-cancel").disabled = true;
    } catch (err) {
      log(`Error: ${formatFiberError(err)}`);
      document.getElementById("sb-settle").disabled = false;
    }
  });

  document.getElementById("sb-cancel").addEventListener("click", async () => {
    try {
      await api.cancelInvoice(st.hashHex);
      log("Invoice cancelled — held funds returned to brand.");
      document.getElementById("sb-settle").disabled = true;
      document.getElementById("sb-cancel").disabled = true;
    } catch (err) {
      log(`Error: ${formatFiberError(err)}`);
    }
  });

  document.getElementById("sb-unlock").addEventListener("click", async () => {
    try {
      const recovered = (await api.tryRecoverPreimage(st.hashHex)) ?? (devMock ? bytesToHex(st.preimage) : null);
      if (!recovered) throw new Error("Brand node has not returned the preimage yet — try again in a second.");
      const preimageBytes = hexToBytes(recovered);
      if (!(await verifyPreimage(preimageBytes, st.hashHex))) throw new Error("Wrong preimage — hash mismatch.");
      const plaintext = await decryptFile(preimageBytes, st.iv, st.ciphertext);
      downloadBlob(st.file.name, new Blob([plaintext], { type: st.file.type || "video/mp4" }));
      log("Preimage verified against payment hash! Raw clip decrypted and downloaded.");
    } catch (err) {
      log(`Error: ${formatFiberError(err)}`);
    }
  });

  log(devMock ? "Sandbox ready (DEV MOCK mode)." : "Sandbox ready — connected to server's custodial FNN v0.10.1 testnet nodes.");
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
function renderRoute() {
  if (cleanupCurrentView) {
    cleanupCurrentView();
    cleanupCurrentView = null;
  }
  updateNavActive();
  const path = window.location.pathname;
  if (path === "/" || path === "/index.html") return renderLanding();
  if (path === "/creator") return renderCreator(null);
  const cm = path.match(/^\/creator\/([^/]+)$/);
  if (cm) return renderCreator(cm[1]);
  if (path === "/brand") return renderBrand(null);
  const dm = path.match(/^\/deal\/([^/]+)$/);
  if (dm) return renderBrand(dm[1]);
  if (path === "/sandbox") return renderSandbox();
  renderLanding();
}

document.addEventListener("click", (e) => {
  const link = e.target.closest("a[data-nav]");
  if (!link) return;
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  navigate(link.getAttribute("href"));
});

window.addEventListener("popstate", renderRoute);
renderRoute();
