import {
  generatePreimage,
  paymentHash,
  encryptFile,
  decryptFile,
  verifyPreimage,
  bytesToHex,
  hexToBytes,
} from "./crypto.js";
import { buildDealPackage, serializeDealPackage, parseDealPackage } from "./deal.js";
import {
  FnnRpc,
  DemoApi,
  MockFiber,
  validateAmountCkb,
  waitForInvoiceState,
  formatFiberError,
} from "./fiber.js";

const $ = (id) => document.getElementById(id);
const logEl = $("log");
const MAX_CLIP_BYTES = 50 * 1024 * 1024;
const STORAGE_KEY = "cliplock-creator-deal";

function log(message) {
  const time = new Date().toLocaleTimeString();
  logEl.textContent += `[${time}] ${message}\n`;
  logEl.scrollTop = logEl.scrollHeight;
}

function markStep(step) {
  document.querySelector(`[data-step="${step}"]`)?.classList.add("done");
}

function setFacts(el, pairs) {
  el.replaceChildren(
    ...pairs.flatMap(([k, v]) => {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      return [dt, dd];
    }),
  );
}

function download(filename, blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5_000);
}

// Creator-side state and brand-side state are kept apart on purpose: the
// preimage lives only in `creator`, the brand works from the deal package.
const creator = {
  file: null,
  preimage: null,
  paymentHashHex: null,
  iv: null,
  ciphertext: null,
  invoiceAddress: null,
  posterDataUrl: null,
};

const brand = {
  pkg: null, // parsed deal package (or the same-page equivalent)
};

// Developer-only offline mock mode is hidden unless ?dev=1 is explicitly set.
const devMockEnabled = new URLSearchParams(window.location.search).get("dev") === "1";
if (devMockEnabled) {
  const opt = document.createElement("option");
  opt.value = "mock";
  opt.textContent = "[DEV ONLY] Simulated mock — no Fiber nodes, no real payment";
  $("mode").appendChild(opt);
}

// Default RPC proxy URLs to the current origin when running locally.
if (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1") {
  $("creator-rpc").value = `${window.location.origin}/rpc/creator`;
  $("brand-rpc").value = `${window.location.origin}/rpc/brand`;
}

let mockFiber = null;
function clients() {
  const mode = $("mode").value;
  if (mode === "mock" && devMockEnabled) {
    mockFiber ??= new MockFiber();
    return { creator: mockFiber, brand: mockFiber, mock: true };
  }
  if (mode === "hosted") {
    const api = new DemoApi();
    return { creator: api, brand: api, mock: false, hosted: true };
  }
  return {
    creator: new FnnRpc($("creator-rpc").value.trim()),
    brand: new FnnRpc($("brand-rpc").value.trim()),
    mock: false,
  };
}

function refreshModeNote() {
  const mode = $("mode").value;
  $("mode-note").textContent =
    mode === "mock"
      ? "DEV ONLY — simulated mode (?dev=1): payment steps are faked in this page. No Fiber payment happens and no value moves."
      : mode === "hosted"
        ? "Hosted demo: real Fiber testnet payments through two pre-funded demo nodes on the server, so you need no wallet. Demo accounts are custodial testnet accounts; in production each creator and brand runs their own node."
        : "Fiber testnet mode: both FNN v0.10.1 nodes must be running and funded, with a ChannelReady channel and outbound liquidity from the brand node toward the creator. Use Check to test each endpoint.";
  for (const id of ["check-creator", "check-brand"]) $(id).disabled = mode !== "fiber";
}
$("mode").addEventListener("change", refreshModeNote);
refreshModeNote();

async function checkEndpoint(inputId, statusId, label) {
  const status = $(statusId);
  status.className = "endpoint-status";
  status.textContent = "checking…";
  try {
    const rpc = new FnnRpc($(inputId).value.trim(), { timeoutMs: 8_000 });
    const info = await rpc.nodeInfo();
    const pubkey = info?.pubkey ?? info?.node_id ?? "unknown";
    status.className = "endpoint-status ok";
    status.textContent = `✓ reachable — pubkey ${String(pubkey).slice(0, 18)}…`;
    log(`${label} node reachable, pubkey ${pubkey}`);
  } catch (err) {
    const msg = formatFiberError(err);
    status.className = "endpoint-status bad";
    status.textContent = `✗ ${msg}`;
    log(`${label} node check failed: ${msg}`);
  }
}
$("check-creator").addEventListener("click", () =>
  checkEndpoint("creator-rpc", "creator-status", "creator"));
$("check-brand").addEventListener("click", () =>
  checkEndpoint("brand-rpc", "brand-status", "brand"));

// Capture a frame from the clip and burn a watermark into it. The brand
// gets this poster in the deal package; the playable preview on this page
// is the creator's own file with an overlay, which the README states
// plainly.
function capturePoster(file) {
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
        ctx.fillStyle = "rgba(255,255,255,0.6)";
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

function showPreview({ posterDataUrl, file }) {
  const poster = $("poster");
  const preview = $("preview");
  if (posterDataUrl) {
    poster.src = posterDataUrl;
    poster.hidden = false;
  } else {
    poster.hidden = true;
  }
  if (file) {
    preview.src = URL.createObjectURL(file);
    preview.hidden = false;
    $("watermark").hidden = false;
  } else {
    preview.hidden = true;
    $("watermark").hidden = true;
  }
  $("preview-empty").hidden = Boolean(posterDataUrl || file);
}

$("clip-file").addEventListener("change", async (event) => {
  const file = event.target.files[0] ?? null;
  creator.file = file;
  $("create-deal").disabled = !file;
  if (!file) return;
  if (file.size > MAX_CLIP_BYTES) {
    log(`clip is ${(file.size / 1e6).toFixed(1)} MB — over the 50 MB demo limit. Trim it first.`);
    $("create-deal").disabled = true;
    return;
  }
  creator.posterDataUrl = await capturePoster(file);
  showPreview({ posterDataUrl: creator.posterDataUrl, file });
  log(`clip selected: ${file.name} (${(file.size / 1e6).toFixed(2)} MB)`);
});

function saveCreatorDeal() {
  // The preimage must survive a page reload or the creator can never
  // settle. It stays in this browser's local storage only.
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        preimageHex: bytesToHex(creator.preimage),
        paymentHashHex: creator.paymentHashHex,
        invoiceAddress: creator.invoiceAddress,
      }),
    );
  } catch {
    log("warning: could not save the key to local storage — keep this tab open until settlement");
  }
}

$("create-deal").addEventListener("click", async () => {
  try {
    const price = validateAmountCkb($("price").value);
    $("create-deal").disabled = true;
    const bytes = new Uint8Array(await creator.file.arrayBuffer());
    creator.preimage = generatePreimage();
    creator.paymentHashHex = bytesToHex(await paymentHash(creator.preimage));
    const { iv, ciphertext } = await encryptFile(creator.preimage, bytes);
    creator.iv = iv;
    creator.ciphertext = ciphertext;
    markStep("encrypted");
    log(`clip encrypted (${ciphertext.length} bytes ciphertext)`);
    log(`payment hash committed: 0x${creator.paymentHashHex}`);

    const { creator: creatorRpc, mock } = clients();
    creator.invoiceAddress = await creatorRpc.createHoldInvoice({
      amountCkb: price,
      paymentHashHex: creator.paymentHashHex,
      description: `ClipLock: ${$("brief").value}`,
    });
    markStep("invoice");
    log(`hold invoice created${mock ? " (demo mode)" : ""}: ${creator.invoiceAddress}`);
    saveCreatorDeal();

    setFacts($("creator-facts"), [
      ["Payment hash", "0x" + creator.paymentHashHex],
      ["Hold invoice", creator.invoiceAddress],
      ["Price", `${price} CKB (testnet)`],
    ]);

    // Same-page brand panel gets the package view of the deal, exactly
    // what an imported deal package would give a brand on another device.
    brand.pkg = parseDealPackage(
      serializeDealPackage(
        buildDealPackage({
          fileName: creator.file.name,
          mimeType: creator.file.type,
          brief: $("brief").value,
          priceCkb: price,
          paymentHashHex: creator.paymentHashHex,
          invoiceAddress: creator.invoiceAddress,
          iv: creator.iv,
          ciphertext: creator.ciphertext,
          posterDataUrl: creator.posterDataUrl,
        }),
      ),
    );
    showBrandDeal();
    $("export-deal").disabled = false;
    $("cancel").disabled = false;
  } catch (err) {
    log(`error creating deal: ${formatFiberError(err)}`);
    $("create-deal").disabled = false;
  }
});

$("export-deal").addEventListener("click", () => {
  const pkg = buildDealPackage({
    fileName: creator.file.name,
    mimeType: creator.file.type,
    brief: $("brief").value,
    priceCkb: validateAmountCkb($("price").value),
    paymentHashHex: creator.paymentHashHex,
    invoiceAddress: creator.invoiceAddress,
    iv: creator.iv,
    ciphertext: creator.ciphertext,
    posterDataUrl: creator.posterDataUrl,
  });
  download(
    "cliplock-deal.json",
    new Blob([serializeDealPackage(pkg)], { type: "application/json" }),
  );
  log("deal package downloaded — send it to the brand. It contains no key.");
});

function showBrandDeal() {
  const pkg = brand.pkg;
  showPreview({ posterDataUrl: pkg.posterDataUrl, file: creator.file });
  setFacts($("brand-facts"), [
    ["You are buying", pkg.brief],
    ["File", pkg.file.name],
    ["Price", `${pkg.priceCkb} CKB (testnet)`],
    ["Payment hash", pkg.paymentHash],
    ["Hold invoice", pkg.invoiceAddress],
  ]);
  $("pay").disabled = false;
  $("unlock").disabled = false;
}

$("deal-file").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    brand.pkg = parseDealPackage(await file.text());
    showBrandDeal();
    log(`deal package imported: ${brand.pkg.file.name}, ${brand.pkg.priceCkb} CKB`);
    log("check the brief, price, and preview before paying.");
  } catch (err) {
    log(`could not import deal package: ${err.message}`);
  }
});

$("pay").addEventListener("click", async () => {
  try {
    $("pay").disabled = true;
    const { creator: creatorRpc, brand: brandRpc, mock } = clients();
    await brandRpc.payInvoice(brand.pkg.invoiceAddress, brand.pkg.paymentHashHex);
    log(`brand paid the hold invoice${mock ? " (demo mode)" : ""} — waiting for the funds to be held…`);
    await waitForInvoiceState(creatorRpc, brand.pkg.paymentHashHex, ["Received", "Paid"], {
      onTick: (status) => log(`invoice state: ${status}`),
    });
    markStep("held");
    log("funds are held by Fiber. The creator cannot claim them until settlement, and cancelling returns them.");
    $("settle").disabled = false;
  } catch (err) {
    log(`error paying: ${formatFiberError(err)}`);
    $("pay").disabled = false;
  }
});

$("settle").addEventListener("click", async () => {
  try {
    $("settle").disabled = true;
    const { creator: creatorRpc, brand: brandRpc, mock } = clients();
    if (!creator.preimage) {
      // Page was reloaded: recover the creator key from local storage.
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
      if (saved?.paymentHashHex === brand.pkg?.paymentHashHex) {
        creator.preimage = hexToBytes(saved.preimageHex);
        creator.paymentHashHex = saved.paymentHashHex;
        log("recovered the creator key from this browser's local storage");
      } else {
        throw new Error("creator key not found in this browser — settle from the browser that created the deal");
      }
    }
    await creatorRpc.settleInvoice(creator.paymentHashHex, bytesToHex(creator.preimage));
    await waitForInvoiceState(creatorRpc, creator.paymentHashHex, ["Paid"], {
      onTick: (status) => log(`invoice state: ${status}`),
    });
    markStep("settled");
    log(`settled${mock ? " (demo mode)" : ""} — creator paid, key revealed`);

    // Primary unlock path: the brand node returns the exact preimage in
    // get_payment after settlement (FNN v0.10.1). Manual release below is
    // only a fallback for older nodes.
    const recovered = await brandRpc.tryRecoverPreimage(creator.paymentHashHex);
    const releasedHex = recovered ?? bytesToHex(creator.preimage);
    $("preimage-input").value = "0x" + releasedHex;
    $("released-key").value = "0x" + releasedHex;
    $("released-key-row").hidden = false;
    log(
      recovered
        ? "brand node returned the preimage from settlement — that is the decryption key"
        : "brand node did not return the preimage (older FNN?) — creator client released it as a fallback",
    );
    localStorage.removeItem(STORAGE_KEY);
    $("cancel").disabled = true;
  } catch (err) {
    log(`error settling: ${formatFiberError(err)}`);
    $("settle").disabled = false;
  }
});

$("cancel").addEventListener("click", async () => {
  try {
    const { creator: creatorRpc, mock } = clients();
    const hash = creator.paymentHashHex ?? brand.pkg?.paymentHashHex;
    if (!hash) throw new Error("no deal to cancel");
    await creatorRpc.cancelInvoice(hash);
    log(`invoice cancelled${mock ? " (demo mode)" : ""} — any held funds return to the brand`);
    $("settle").disabled = true;
    $("cancel").disabled = true;
    localStorage.removeItem(STORAGE_KEY);
  } catch (err) {
    log(`error cancelling: ${formatFiberError(err)}`);
  }
});

$("unlock").addEventListener("click", async () => {
  try {
    if (!brand.pkg) throw new Error("import or create a deal first");
    const entered = $("preimage-input").value.trim();
    if (!entered) {
      // One more try at reading it from the brand node before asking.
      const { brand: brandRpc } = clients();
      const recovered = await brandRpc.tryRecoverPreimage(brand.pkg.paymentHashHex);
      if (recovered) $("preimage-input").value = "0x" + recovered;
    }
    const preimage = hexToBytes($("preimage-input").value.trim());
    if (!(await verifyPreimage(preimage, brand.pkg.paymentHashHex))) {
      throw new Error("that key does not match the invoice payment hash — do not pay again, ask the creator to check it");
    }
    log("key verified against the invoice payment hash");
    const plaintext = await decryptFile(preimage, brand.pkg.iv, brand.pkg.ciphertext);
    download(
      brand.pkg.file.name,
      new Blob([plaintext], { type: brand.pkg.file.mimeType || "video/mp4" }),
    );
    $("watermark").hidden = true;
    markStep("unlocked");
    log("raw clip decrypted and downloaded. Deal complete.");
  } catch (err) {
    log(`error unlocking: ${formatFiberError(err)}`);
  }
});

log("ClipLock ready. Start both FNN v0.10.1 nodes (or choose Hosted demo when running against a hosted server) and pick a clip to begin.");
