// ClipLock SPA: separate Creator and Brand views (plus local-only /sandbox).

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
  friendlyChannelState,
} from "./browser-fiber.js";
import { RelayClient } from "./relay-client.js";
import { WalletController } from "./wallet-ui.js";

const appEl = document.getElementById("app");
const relay = new RelayClient();
const wallet = new WalletController();
const MAX_CLIP_BYTES = 50 * 1024 * 1024;
const CREATOR_DEALS_KEY = "cliplock-creator-secrets-v2";
const BRAND_DEALS_KEY = "cliplock-brand-deals-v2";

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

function loadBrandDeals() {
  try {
    return JSON.parse(localStorage.getItem(BRAND_DEALS_KEY) || "{}");
  } catch {
    return {};
  }
}

function saveBrandDeal(deal) {
  if (!deal?.id) return;
  const all = loadBrandDeals();
  all[deal.id] = {
    id: deal.id,
    brief: deal.brief,
    priceCkb: deal.priceCkb,
    status: deal.status,
    updatedAt: new Date().toISOString(),
  };
  localStorage.setItem(BRAND_DEALS_KEY, JSON.stringify(all));
}

// Render a short (up to 6s), low-res, watermarked WebM preview video right in
// the browser so the brand can actually play and verify the clip before the
// creator settles. Falls back to null if MediaRecorder is unavailable.
function captureWatermarkedPreviewVideo(file) {
  return new Promise((resolve) => {
    if (typeof MediaRecorder === "undefined") return resolve(null);
    const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp8")
      ? "video/webm;codecs=vp8"
      : MediaRecorder.isTypeSupported("video/webm")
        ? "video/webm"
        : null;
    if (!mimeType) return resolve(null);

    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    const url = URL.createObjectURL(file);
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      resolve(val);
    };

    video.addEventListener("error", () => finish(null));
    video.addEventListener("loadedmetadata", () => {
      try {
        const scale = Math.min(1, 480 / (video.videoWidth || 480));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(160, Math.round((video.videoWidth || 480) * scale));
        canvas.height = Math.max(90, Math.round((video.videoHeight || 270) * scale));
        const ctx = canvas.getContext("2d");
        const stream = canvas.captureStream(15);
        const recorder = new MediaRecorder(stream, {
          mimeType,
          videoBitsPerSecond: 350_000,
        });
        const chunks = [];
        recorder.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) chunks.push(e.data);
        };
        recorder.onstop = () => {
          const blob = new Blob(chunks, { type: "video/webm" });
          if (blob.size === 0 || blob.size > 4_000_000) return finish(null);
          const reader = new FileReader();
          reader.onloadend = () => finish(typeof reader.result === "string" ? reader.result : null);
          reader.onerror = () => finish(null);
          reader.readAsDataURL(blob);
        };

        const drawFrame = () => {
          if (video.paused || video.ended || settled) return;
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          ctx.save();
          ctx.translate(canvas.width / 2, canvas.height / 2);
          ctx.rotate(-0.22);
          ctx.font = `800 ${Math.max(18, canvas.width / 13)}px system-ui, sans-serif`;
          ctx.textAlign = "center";
          ctx.fillStyle = "rgba(255,255,255,0.68)";
          ctx.shadowColor = "rgba(0,0,0,0.85)";
          ctx.shadowBlur = 8;
          ctx.fillText("PREVIEW — ClipLock", 0, 0);
          ctx.restore();
          requestAnimationFrame(drawFrame);
        };

        const previewMs = Math.min(6000, Math.max(1500, Math.round((video.duration || 4) * 1000)));
        recorder.start();
        video.play().then(() => {
          drawFrame();
          setTimeout(() => {
            video.pause();
            if (recorder.state !== "inactive") recorder.stop();
          }, previewMs);
        }).catch(() => finish(null));
      } catch {
        finish(null);
      }
    });
    video.src = url;
  });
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
    created: "Created",
    funded: "Funds locked",
    delivered: "Delivered",
    settled: "Settled",
    unlocked: "Unlocked",
  };
  if (status === "cancelled" || status === "expired") {
    return `
      <ol class="stepper" aria-label="Deal status">
        <li class="cancelled">Deal ${esc(status)} — any held funds returned to the brand.</li>
      </ol>
    `;
  }
  const idx = order.indexOf(status);
  return `
    <ol class="stepper" aria-label="Deal status">
      ${order
        .map((st, i) => {
          const cls = i < idx || status === "unlocked" ? "done" : i === idx ? "active" : "";
          return `<li class="${cls}"><span class="step-num">Step ${i + 1}</span><span class="step-label">${labels[st]}</span></li>`;
        })
        .join("")}
    </ol>
  `;
}

function renderPresenceBanner(deal, myRole) {
  const otherRole = myRole === "creator" ? "brand" : "creator";
  const otherOnline = myRole === "creator" ? deal.presence?.brandOnline : deal.presence?.creatorOnline;
  const otherLabel = otherRole === "creator" ? "Creator" : "Brand";
  const terminal = deal.status === "unlocked" || deal.status === "cancelled" || deal.status === "expired";
  if (terminal) return "";
  if (!otherOnline) {
    return `<div class="banner warn"><strong>${otherLabel} is currently offline.</strong> Keep this tab open and ask the ${otherRole} to open their ClipLock tab so the payment can go through.</div>`;
  }
  return `<div class="banner ok"><strong>${otherLabel} is online.</strong> Keep both tabs open until the deal finishes.</div>`;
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
    <section class="home-hero">
      <div>
        <div class="hero-kicker">Nervos Fiber Network · Testnet</div>
        <h1>Pay for the clip, get the clip.</h1>
        <p class="lead">
          The brand locks payment before the creator delivers the raw video.
          Settling pays the creator and unlocks the clean file in the same step — no middleman holding funds.
        </p>
        <div class="hero-actions">
          <a class="btn" href="/creator" data-nav>I'm a creator</a>
          <a class="btn secondary" href="/brand" data-nav>I'm a brand</a>
        </div>
        <p class="hero-meta">Non-custodial browser wallets · Separate creator and brand views</p>
      </div>

      <div class="preview-card" aria-label="Example ClipLock deal flow">
        <div class="preview-card-head">
          <div>
            <div class="preview-card-title">UGC skincare clip — 30s raw</div>
            <div class="preview-card-sub">Deal #4c70ee · 10 CKB (testnet)</div>
          </div>
          <span class="pill-live">Funds locked</span>
        </div>
        <ul class="preview-steps">
          <li class="is-done"><span>1. Brand locks payment</span><span>Held</span></li>
          <li class="is-done"><span>2. Creator uploads protected clip</span><span>Encrypted</span></li>
          <li class="is-now"><span>3. Brand approves watermarked preview</span><span>Verified</span></li>
          <li><span>4. Creator releases key &amp; gets paid</span><span>Atomic</span></li>
        </ul>
        <div class="preview-card-foot">
          <span>Keys stay in your browser</span>
          <span>FNN / fiber-js v0.10.1</span>
        </div>
      </div>
    </section>

    <section class="how-section">
      <h2>How a deal runs</h2>
      <div class="how-grid">
        <div class="how-card">
          <div class="how-num">1</div>
          <h3>Lock funds first</h3>
          <p>The creator sends a deal link. The brand locks payment in a Fiber hold invoice before any raw footage is uploaded.</p>
        </div>
        <div class="how-card">
          <div class="how-num">2</div>
          <h3>Verify the watermarked preview</h3>
          <p>The raw clip is encrypted in the creator's browser. The brand plays a watermarked preview and approves it.</p>
        </div>
        <div class="how-card">
          <div class="how-num">3</div>
          <h3>Release and get paid together</h3>
          <p>Settling claims payment and sends the decryption key to the brand's node in one action. Cancel refunds held funds.</p>
        </div>
      </div>
    </section>

    <section class="panel subtle">
      <h3>How to try it live</h3>
      <p class="hint" style="margin-bottom:0;">
        Open <a href="/creator" data-nav>Creator</a> in one browser profile and <a href="/brand" data-nav>Brand</a> in a second profile, claim free testnet CKB from the faucet, and run a real Fiber hold invoice end to end. A local two-node sandbox is also available by following SETUP.md in the repo.
      </p>
    </section>
  `;
}

// ---------------------------------------------------------------------------
// 2. CREATOR VIEW (/creator and /creator/:dealId)
// ---------------------------------------------------------------------------
function renderCreator(dealId = null) {
  appEl.innerHTML = `
    <div class="page-header">
      <h1>Creator</h1>
      ${dealId ? `<a class="btn secondary small" href="/creator" data-nav>New deal</a>` : ""}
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
                <h3>Recent deals on this device</h3>
                <ul class="list-plain">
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
      // Remove stale deal from local recent list so the user isn't stuck on it.
      const all = loadCreatorSecrets();
      if (all[dealId]) {
        delete all[dealId];
        localStorage.setItem(CREATOR_DEALS_KEY, JSON.stringify(all));
      }
      bodyEl.innerHTML = `
        <div class="panel">
          <h3>Deal link not found or expired</h3>
          <p class="hint">
            This deal is no longer active on the server (it may have expired or been cleared during a server restart).
          </p>
          <a class="btn" href="/creator" data-nav>Create a new deal</a>
        </div>
      `;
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
          <p class="hint">Send this link to the brand so they can review the brief and lock payment.</p>
          <div class="row">
            <input readonly value="${esc(shareUrl)}" id="c-share-url" />
            <button type="button" class="secondary small" id="c-copy-link">Copy link</button>
          </div>

          ${renderTimelineHtml(d.status)}

          <dl class="facts">
            <dt>Brief</dt><dd style="font-family:inherit;">${esc(d.brief)}</dd>
            ${d.deadline ? `<dt>Deadline</dt><dd style="font-family:inherit;">${esc(d.deadline)}</dd>` : ""}
          </dl>
          <details>
            <summary>Payment &amp; invoice details</summary>
            <dl class="facts" style="border-top:0; padding-top:0.35rem;">
              <dt>Payment hash</dt><dd>${esc(d.paymentHash)}</dd>
              <dt>Hold invoice</dt><dd>${esc(d.invoiceAddress)}</dd>
            </dl>
          </details>
          <div id="c-deal-msg" style="margin-top:0.75rem;"></div>
        </div>

        ${
          !secret
            ? `<div class="banner warn">This deal's encryption key was not found in this browser. Open this link in the browser where you created the deal to upload or get paid.</div>`
            : ""
        }

        <div class="panel">
          <h3>Upload your raw clip</h3>
          <p class="hint">
            ${
              canDeliver
                ? "Payment is locked. Choose your raw video below — it is protected in your browser before uploading so the brand only sees a watermarked preview until you get paid."
                : "Wait for the brand to lock payment first. Once funds are locked, you can upload your raw clip here."
            }
          </p>
          <label>
            Raw video file (up to 50 MB)
            <input type="file" id="c-clip-file" accept="video/*" ${canDeliver && secret ? "" : "disabled"} />
          </label>
          <button id="c-upload-btn" class="full" disabled>Protect &amp; upload raw clip</button>
        </div>

        <div class="panel">
          <h3>Get paid or cancel</h3>
          ${
            d.status === "delivered" && d.brandApproved
              ? `<div class="banner ok">The brand approved your watermarked preview. Click below to release the clean clip and claim your ${esc(d.priceCkb)} CKB.</div>`
              : d.status === "delivered" && d.brandFeedback
                ? `<div class="banner warn">Brand requested changes: "${esc(d.brandFeedback)}". You can upload a revised clip above or cancel and refund.</div>`
                : d.status === "delivered"
                  ? `<div class="banner warn">Waiting for the brand to review your watermarked preview. Once they approve (or when you are ready), click below to release the clean clip and get paid.</div>`
                  : ""
          }
          <p class="hint">
            Releasing the clip pays you ${esc(d.priceCkb)} CKB and unlocks the raw video for the brand at the exact same moment.
          </p>
          <div class="row">
            <button id="c-settle" ${canSettle ? "" : "disabled"}>Release clip &amp; get paid (${esc(d.priceCkb)} CKB)</button>
            <button id="c-cancel" class="danger" ${canCancel ? "" : "disabled"}>Cancel deal &amp; refund brand</button>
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
        uploadBtn.textContent = "Protecting clip & creating watermarked preview…";
        try {
          const bytes = new Uint8Array(await selectedFile.arrayBuffer());
          const preimageBytes = hexToBytes(secret.preimageHex);
          const { iv, ciphertext } = await encryptFile(preimageBytes, bytes);
          const [posterDataUrl, previewVideoDataUrl] = await Promise.all([
            captureWatermarkedPoster(selectedFile),
            captureWatermarkedPreviewVideo(selectedFile),
          ]);

          const res = await relay.deliverClip(d.id, secret.creatorToken, {
            fileName: selectedFile.name,
            mimeType: selectedFile.type || "video/mp4",
            iv: bytesToBase64(iv),
            ciphertext: bytesToBase64(ciphertext),
            posterDataUrl,
            previewVideoDataUrl,
          });
          deal = res.deal;
          renderDealPanel(deal);
        } catch (err) {
          showMsg(formatFiberError(err), "bad");
          uploadBtn.disabled = false;
          uploadBtn.textContent = "Protect & upload raw clip";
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
        updated.brandApproved !== deal.brandApproved ||
        updated.brandFeedback !== deal.brandFeedback ||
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
    <div class="page-header">
      <h1>Brand</h1>
      ${dealId ? `<a class="btn secondary small" href="/brand" data-nav>Open another deal</a>` : ""}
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
      const savedBrandDeals = Object.values(loadBrandDeals()).reverse().slice(0, 5);
      bodyEl.innerHTML = `
        <div class="panel">
          <h2>Open a creator's deal link</h2>
          <p class="hint">Paste the deal link or deal ID the creator sent you.</p>
          <div class="row">
            <input id="b-deal-input" placeholder="${esc(window.location.origin)}/deal/a1b2c3d4e5f6 or a1b2c3d4e5f6" />
            <button id="b-open-deal">Open deal</button>
          </div>
        </div>
        ${
          savedBrandDeals.length
            ? `<div class="panel">
                <h3>Recent deals on this device</h3>
                <ul class="list-plain">
                  ${savedBrandDeals
                    .map(
                      (s) =>
                        `<li><a href="/deal/${esc(s.id)}" data-nav>Deal ${esc(s.id)}</a> — ${esc(s.brief || "UGC clip")} (${esc(s.priceCkb)} CKB · ${esc(s.status)})</li>`,
                    )
                    .join("")}
                </ul>
              </div>`
            : ""
        }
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
      saveBrandDeal(deal);
    } catch (err) {
      const all = loadBrandDeals();
      if (all[dealId]) {
        delete all[dealId];
        localStorage.setItem(BRAND_DEALS_KEY, JSON.stringify(all));
      }
      bodyEl.innerHTML = `
        <div class="panel">
          <h3>Deal link not found or expired</h3>
          <p class="hint">
            This deal is no longer active on the server. Ask the creator for a fresh deal link or open another deal.
          </p>
          <a class="btn" href="/brand" data-nav>Open another deal</a>
        </div>
      `;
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
          <h2>Deal #${esc(d.id)} — ${esc(d.priceCkb)} CKB</h2>
          ${renderTimelineHtml(d.status)}
          <dl class="facts">
            <dt>Brief</dt><dd style="font-family:inherit;">${esc(d.brief)}</dd>
            ${d.deadline ? `<dt>Deadline</dt><dd style="font-family:inherit;">${esc(d.deadline)}</dd>` : ""}
          </dl>
          <details>
            <summary>Payment &amp; invoice details</summary>
            <dl class="facts" style="border-top:0; padding-top:0.35rem;">
              <dt>Creator node pubkey</dt><dd>${esc(d.creatorPubkey)}</dd>
              <dt>Payment hash</dt><dd>${esc(d.paymentHash)}</dd>
              <dt>Hold invoice</dt><dd>${esc(d.invoiceAddress)}</dd>
            </dl>
          </details>
          <div id="b-msg" style="margin-top:0.75rem;"></div>
        </div>

        ${
          wallet.node && d.status === "created" && !hasEnoughLiquidity
            ? `<div class="panel">
                <h3>Activate your payment channel</h3>
                <p class="hint">
                  Move at least ${AUTO_ACCEPT_CHANNEL_CKB} testnet CKB from your wallet into a payment channel (about 1 minute; keep ~${RECOMMENDED_WALLET_CKB} testnet CKB in your wallet).
                  Most of this is channel collateral for sending and receiving capacity, not the deal price, and it is free testnet CKB from the faucet.
                  ${CHANNEL_RESERVE_CKB} CKB stays as a network deposit, leaving ${usableAfterReserveCkb(recFund)} CKB ready for deals.
                </p>
                <div class="row">
                  <input id="b-fund-amt" type="number" value="${recFund}" min="${AUTO_ACCEPT_CHANNEL_CKB}" step="10" style="max-width:150px;" />
                  <button id="b-open-channel">Activate payment channel (~1 min)</button>
                </div>
                <input id="b-target-peer" type="hidden" value="${esc(defaultPeerAddr)}" />
                <div id="b-ch-status" class="hint" style="margin-bottom:0;"></div>
              </div>`
            : ""
        }

        <div class="panel">
          <h3>Lock payment, review preview &amp; download</h3>
          ${
            d.previewVideoDataUrl
              ? `<video class="poster-img" src="${esc(d.previewVideoDataUrl)}" ${d.posterDataUrl ? `poster="${esc(d.posterDataUrl)}"` : ""} controls playsinline></video>`
              : d.posterDataUrl
                ? `<img class="poster-img" src="${esc(d.posterDataUrl)}" alt="Watermarked preview frame from creator" />`
                : `<p class="hint">No preview yet. Once you lock payment, the creator uploads the clip and a watermarked preview appears here for you to review.</p>`
          }
          ${
            d.status === "delivered" && !d.brandApproved
              ? `<div class="panel subtle" style="margin:0.75rem 0;">
                  <h4>Review the watermarked preview</h4>
                  <p class="hint" style="margin:0 0 0.65rem;">
                    Watch the watermarked preview above. If you are happy with the clip, approve it so the creator can release the clean file and collect payment.
                  </p>
                  <div class="row">
                    <button id="b-approve">Approve preview — ready to release</button>
                    <button id="b-request-changes" class="secondary">Request changes</button>
                  </div>
                </div>`
              : d.status === "delivered" && d.brandApproved
                ? `<div class="banner ok">Preview approved. Waiting for the creator to click Release clip &amp; get paid — your clean download will unlock immediately after.</div>`
                : ""
          }
          <div class="row">
            ${d.status === "created" ? `<button id="b-pay" ${canPay ? "" : "disabled"}>Lock ${esc(d.priceCkb)} CKB for this deal</button>` : ""}
            ${d.status === "settled" || d.status === "unlocked" ? `<button id="b-unlock" ${canUnlock ? "" : "disabled"}>Download raw clip</button>` : ""}
          </div>
          <p class="hint">
            ${
              !wallet.node
                ? "Unlock your wallet above to pay or download."
                : d.status === "created" && !hasEnoughLiquidity
                  ? "Activate your payment channel above first so you have funds ready."
                  : d.status === "funded"
                    ? "Payment is locked. Waiting for the creator to upload the watermarked preview."
                    : d.status === "settled"
                      ? "The creator released the clip. Click Download raw clip to save the unwatermarked video."
                      : d.status === "unlocked"
                        ? "Deal complete. You can download the raw clip again anytime while this deal is saved."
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
        chStatus.textContent = "Connecting to the payment network…";
        try {
          if (!useDirectPeer && fundingAmountCkb < AUTO_ACCEPT_CHANNEL_CKB) {
            throw new Error(`Minimum activation deposit is ${AUTO_ACCEPT_CHANNEL_CKB} testnet CKB.`);
          }
          if (wallet.onChainCkb !== null && wallet.onChainCkb < fundingAmountCkb + 62) {
            throw new Error(`Wallet not funded: need roughly ${fundingAmountCkb + 62} CKB on-chain (${fundingAmountCkb} CKB deposit plus fees).`);
          }
          await wallet.node.connectPeer(peerAddr);
          chStatus.textContent = "Step 1 of 3: Setting up your payment channel…";
          await wallet.node.openChannel({
            pubkey: targetPubkey,
            fundingAmountCkb,
            isPublic: false,
          });
          chStatus.textContent = "Step 2 of 3: Signing and submitting to the network…";

          const deadline = Date.now() + 240_000;
          while (Date.now() < deadline) {
            const list = await wallet.node.listChannels({ includeClosed: false });
            const ch = list?.channels?.find((c) => c.pubkey === targetPubkey) ?? list?.channels?.[0];
            const st = ch?.state?.state_name ?? ch?.state ?? "pending";
            chStatus.textContent = friendlyChannelState(st);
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

      bodyEl.querySelector("#b-approve")?.addEventListener("click", async () => {
        const btn = bodyEl.querySelector("#b-approve");
        btn.disabled = true;
        try {
          const res = await relay.approvePreview(d.id, { approved: true });
          deal = res.deal;
          saveBrandDeal(deal);
          renderDealPanel(deal);
        } catch (err) {
          showMsg(formatFiberError(err), "bad");
          btn.disabled = false;
        }
      });

      bodyEl.querySelector("#b-request-changes")?.addEventListener("click", async () => {
        const note = window.prompt("What should the creator change?", "Please reshoot with brighter lighting");
        if (!note) return;
        try {
          const res = await relay.approvePreview(d.id, { approved: false, feedback: note });
          deal = res.deal;
          renderDealPanel(deal);
          showMsg("Sent your change request to the creator.");
        } catch (err) {
          showMsg(formatFiberError(err), "bad");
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
        updated.brandApproved !== deal.brandApproved ||
        updated.presence?.creatorOnline !== deal.presence?.creatorOnline
      ) {
        deal = updated;
        saveBrandDeal(deal);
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
// 4. LOCAL SANDBOX (/sandbox) — local-only via SETUP.md
// ---------------------------------------------------------------------------
function renderSandbox() {
  const devMock = new URLSearchParams(window.location.search).get("dev") === "1";
  appEl.innerHTML = `
    <div class="banner warn">
      <strong>Local Sandbox (/sandbox)</strong> — This route is for local setups running two FNN v0.10.1 nodes via <code>SETUP.md</code> and is disabled on the hosted free tier.
      To test live right now, use <a href="/creator" data-nav>Creator</a> and <a href="/brand" data-nav>Brand</a> in the top nav with browser wallets.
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

  log(devMock ? "Sandbox ready (DEV MOCK mode)." : "Checking sandbox node status…");
  if (!devMock) {
    fetch("/healthz")
      .then((r) => r.json())
      .then((h) => {
        if (h.sandbox === "ready") {
          log("Sandbox ready — connected to local FNN v0.10.1 testnet nodes.");
        } else if (h.sandbox === "warming") {
          log("Local sandbox nodes are warming up. Refresh shortly, or use Creator and Brand above right away.");
        } else {
          log("Hosted sandbox is disabled on this free-tier server. Use Creator and Brand in the top nav with browser wallets, or run the local sandbox via SETUP.md.");
        }
      })
      .catch(() => log("Could not check sandbox status."));
  }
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
