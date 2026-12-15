// Thin, non-custodial deal relay for ClipLock.
//
// Stores ONLY: deal metadata, invoice address, payment hash, status events,
// watermarked preview poster, and the client-encrypted clip package.
// NEVER receives or stores any preimage, plaintext clip, or user key.

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

export const ALLOWED_TRANSITIONS = {
  created: new Set(["funded", "cancelled", "expired"]),
  funded: new Set(["delivered", "cancelled", "expired"]),
  delivered: new Set(["settled", "cancelled", "expired"]),
  settled: new Set(["unlocked"]),
  unlocked: new Set(),
  cancelled: new Set(),
  expired: new Set(),
};

function sendJson(res, status, value) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

function containsPreimageField(obj, rawText = "") {
  if (/["']?(payment_)?preimage["']?\s*:/i.test(rawText)) return true;
  if (!obj || typeof obj !== "object") return false;
  for (const [k, v] of Object.entries(obj)) {
    const kl = k.toLowerCase();
    if (kl.includes("preimage") || kl === "fiberkey" || kl === "ckbkey" || kl === "privatekey") {
      return true;
    }
    if (v && typeof v === "object" && containsPreimageField(v)) return true;
  }
  return false;
}

function cleanHash(value) {
  const hash = String(value ?? "").trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("Invalid payment hash (expected 64 hex chars).");
  return hash;
}

function validatePriceCkb(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > 10_000) {
    throw new Error("Price must be between 0.01 and 10,000 testnet CKB.");
  }
  return n;
}

export function createDealRelay({
  maxDeals = Number(process.env.RELAY_MAX_DEALS || 500),
  maxUploadBytes = Number(process.env.RELAY_MAX_UPLOAD_BYTES || 70 * 1024 * 1024),
  rateLimitPerMin = Number(process.env.RELAY_RATE_LIMIT_PER_MIN || 120),
  createLimitPerMin = Number(process.env.RELAY_CREATE_LIMIT_PER_MIN || 20),
  persistFile = null,
} = {}) {
  const deals = new Map(); // id -> full internal deal record
  if (persistFile && existsSync(persistFile)) {
    try {
      const saved = JSON.parse(readFileSync(persistFile, "utf8"));
      if (Array.isArray(saved)) {
        for (const rec of saved) {
          if (rec?.id) deals.set(rec.id, rec);
        }
      }
    } catch {
      // Ignore corrupt persistence file on startup.
    }
  }
  function saveDealsToDisk() {
    if (!persistFile) return;
    try {
      // Persist deal metadata & poster (skip huge raw ciphertext if over 10 MB to keep disk fast).
      const list = [...deals.values()].map((d) => ({
        ...d,
        clip: d.clip && d.clip.ciphertext.length < 10_000_000 ? d.clip : d.clip ? { ...d.clip, ciphertext: d.clip.ciphertext } : null,
      }));
      writeFileSync(persistFile, JSON.stringify(list));
    } catch {
      // Best-effort persistence.
    }
  }
  const subscribers = new Map(); // id -> Set<ServerResponse>
  const rateBuckets = new Map();

  function clientIp(req) {
    const fwd = req.headers["x-forwarded-for"];
    if (typeof fwd === "string" && fwd.trim()) return fwd.split(",")[0].trim();
    return req.socket?.remoteAddress || "unknown";
  }

  function checkRateLimit(key, limit, windowMs = 60_000) {
    const now = Date.now();
    let bucket = rateBuckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowMs };
      rateBuckets.set(key, bucket);
    }
    bucket.count += 1;
    return bucket.count <= limit;
  }

  async function readJsonBody(req, limitBytes) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limitBytes) {
        const err = new Error(
          `Upload too large (max ${Math.round(limitBytes / (1024 * 1024))} MB encoded).`,
        );
        err.statusCode = 413;
        throw err;
      }
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString("utf8") || "{}";
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error("Request body is not valid JSON.");
    }
    if (containsPreimageField(parsed, text)) {
      throw new Error("Refusing payload: preimage or private key fields are never allowed on the relay.");
    }
    return parsed;
  }

  function publicDealView(record) {
    const now = Date.now();
    if (record.status === "created" && now > record.expiresAt) {
      record.status = "expired";
      record.events.push({ status: "expired", at: new Date(now).toISOString(), note: "Deal expired" });
    }
    const PRESENCE_TTL_MS = 25_000;
    return {
      id: record.id,
      brief: record.brief,
      priceCkb: record.priceCkb,
      deadline: record.deadline,
      createdAt: record.createdAt,
      expiresAt: new Date(record.expiresAt).toISOString(),
      creatorPubkey: record.creatorPubkey,
      creatorPeerAddr: record.creatorPeerAddr,
      paymentHash: "0x" + record.paymentHashHex,
      paymentHashHex: record.paymentHashHex,
      invoiceAddress: record.invoiceAddress,
      status: record.status,
      events: record.events,
      presence: {
        creatorOnline: Boolean(record.creatorLastSeenAt && now - record.creatorLastSeenAt < PRESENCE_TTL_MS),
        brandOnline: Boolean(record.brandLastSeenAt && now - record.brandLastSeenAt < PRESENCE_TTL_MS),
        creatorLastSeenAt: record.creatorLastSeenAt ? new Date(record.creatorLastSeenAt).toISOString() : null,
        brandLastSeenAt: record.brandLastSeenAt ? new Date(record.brandLastSeenAt).toISOString() : null,
      },
      hasClip: Boolean(record.clip),
      clipMeta: record.clip
        ? {
            fileName: record.clip.fileName,
            mimeType: record.clip.mimeType,
            ciphertextBytes: record.clip.ciphertextBytes,
            deliveredAt: record.clip.deliveredAt,
          }
        : null,
      posterDataUrl: record.posterDataUrl,
      previewVideoDataUrl: record.previewVideoDataUrl || null,
      brandApproved: Boolean(record.brandApproved),
      brandFeedback: record.brandFeedback || null,
    };
  }

  function broadcast(record) {
    const subs = subscribers.get(record.id);
    if (!subs?.size) return;
    const payload = `data: ${JSON.stringify(publicDealView(record))}\n\n`;
    for (const res of subs) {
      try {
        res.write(payload);
      } catch {
        subs.delete(res);
      }
    }
  }

  function transition(record, nextStatus, note = "") {
    if (record.status === nextStatus) return;
    const allowed = ALLOWED_TRANSITIONS[record.status];
    if (!allowed || !allowed.has(nextStatus)) {
      throw new Error(`Invalid status transition from '${record.status}' to '${nextStatus}'.`);
    }
    record.status = nextStatus;
    record.events.push({
      status: nextStatus,
      at: new Date().toISOString(),
      ...(note ? { note: String(note).slice(0, 200) } : {}),
    });
    saveDealsToDisk();
    broadcast(record);
  }

  return async function handleRelay(req, res, url) {
    const ip = clientIp(req);
    if (!checkRateLimit(`relay:${ip}`, rateLimitPerMin)) {
      return sendJson(res, 429, { error: "Rate limit exceeded — please wait a minute and try again." });
    }

    try {
      // POST /relay/deals — create a new deal link
      if (url.pathname === "/relay/deals" && req.method === "POST") {
        if (!checkRateLimit(`relay-create:${ip}`, createLimitPerMin)) {
          return sendJson(res, 429, { error: "Too many deals created — please wait a minute." });
        }
        if (deals.size >= maxDeals) {
          return sendJson(res, 503, { error: "Relay deal capacity reached — try again later." });
        }
        const body = await readJsonBody(req, 65_536);
        const brief = String(body.brief ?? "").trim();
        if (!brief || brief.length > 300) {
          throw new Error("Brief is required (1–300 characters).");
        }
        const priceCkb = validatePriceCkb(body.priceCkb);
        const paymentHashHex = cleanHash(body.paymentHashHex ?? body.paymentHash);
        const invoiceAddress = String(body.invoiceAddress ?? "").trim();
        if (!invoiceAddress) throw new Error("Hold invoice address is required.");
        const creatorPubkey = String(body.creatorPubkey ?? "").trim();
        if (!creatorPubkey) throw new Error("Creator node pubkey is required.");
        const creatorPeerAddr = body.creatorPeerAddr ? String(body.creatorPeerAddr).trim().slice(0, 300) : null;
        const deadline = String(body.deadline ?? "").trim().slice(0, 64) || null;
        const expiryHours = Math.min(72, Math.max(1, Number(body.expiryHours || 24)));

        const id = randomBytes(6).toString("hex");
        const creatorToken = randomBytes(16).toString("hex");
        const now = Date.now();
        const record = {
          id,
          creatorToken,
          brief,
          priceCkb,
          deadline,
          createdAt: new Date(now).toISOString(),
          expiresAt: now + expiryHours * 3600 * 1000,
          creatorPubkey,
          creatorPeerAddr,
          paymentHashHex,
          invoiceAddress,
          status: "created",
          events: [{ status: "created", at: new Date(now).toISOString(), note: "Hold invoice created" }],
          creatorLastSeenAt: now,
          brandLastSeenAt: null,
          clip: null,
          posterDataUrl: null,
          previewVideoDataUrl: null,
          brandApproved: false,
          brandFeedback: null,
        };
        deals.set(id, record);
        saveDealsToDisk();
        return sendJson(res, 201, { id, creatorToken, deal: publicDealView(record) });
      }

      // Match /relay/deals/:id[/sub]
      const match = url.pathname.match(/^\/relay\/deals\/([0-9a-f]{6,32})(?:\/(deliver|clip|status|events|heartbeat|approve))?$/i);
      if (!match) {
        return sendJson(res, 404, { error: "Unknown relay route." });
      }
      const [, id, sub] = match;
      const record = deals.get(id);
      if (!record) {
        return sendJson(res, 404, { error: "Deal not found or expired." });
      }

      // GET /relay/deals/:id
      if (!sub && req.method === "GET") {
        return sendJson(res, 200, { deal: publicDealView(record) });
      }

      // GET /relay/deals/:id/events (SSE live status stream)
      if (sub === "events" && req.method === "GET") {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        res.write(`data: ${JSON.stringify(publicDealView(record))}\n\n`);
        let set = subscribers.get(id);
        if (!set) {
          set = new Set();
          subscribers.set(id, set);
        }
        set.add(res);
        req.on("close", () => set.delete(res));
        return;
      }

      // GET /relay/deals/:id/clip
      if (sub === "clip" && req.method === "GET") {
        if (!record.clip) {
          return sendJson(res, 404, { error: "Encrypted clip has not been delivered yet." });
        }
        return sendJson(res, 200, { clip: record.clip });
      }

      // POST /relay/deals/:id/deliver — creator uploads encrypted clip + watermarked poster
      if (sub === "deliver" && req.method === "POST") {
        const token = req.headers["x-creator-token"];
        if (token !== record.creatorToken) {
          return sendJson(res, 403, { error: "Only the creator who created this deal can deliver the clip." });
        }
        if (record.status !== "funded" && record.status !== "delivered") {
          throw new Error(
            `Cannot deliver clip while deal is '${record.status}'. Wait until the brand's funds are locked.`,
          );
        }
        const body = await readJsonBody(req, maxUploadBytes);
        const iv = String(body.iv ?? "");
        const ciphertext = String(body.ciphertext ?? "");
        if (!iv || !ciphertext) {
          throw new Error("Encrypted clip must include iv and ciphertext.");
        }
        const fileName = String(body.fileName ?? "clip.mp4").slice(0, 180);
        const mimeType = String(body.mimeType ?? "video/mp4").slice(0, 80);
        const posterDataUrl =
          typeof body.posterDataUrl === "string" && body.posterDataUrl.startsWith("data:image/")
            ? body.posterDataUrl.slice(0, 500_000)
            : null;
        const previewVideoDataUrl =
          typeof body.previewVideoDataUrl === "string" && body.previewVideoDataUrl.startsWith("data:video/")
            ? body.previewVideoDataUrl.slice(0, 6_000_000)
            : null;

        record.clip = {
          fileName,
          mimeType,
          iv,
          ciphertext,
          ciphertextBytes: Math.floor((ciphertext.length * 3) / 4),
          deliveredAt: new Date().toISOString(),
        };
        record.posterDataUrl = posterDataUrl;
        record.previewVideoDataUrl = previewVideoDataUrl;
        record.brandApproved = false;
        record.brandFeedback = null;
        transition(record, "delivered", "Encrypted clip and watermarked preview uploaded");
        return sendJson(res, 200, { deal: publicDealView(record) });
      }

      // POST /relay/deals/:id/approve — brand approves watermarked preview (or requests changes)
      if (sub === "approve" && req.method === "POST") {
        if (record.status !== "delivered") {
          throw new Error("Wait until the creator uploads the preview before approving.");
        }
        const body = await readJsonBody(req, 4_096);
        record.brandApproved = Boolean(body.approved);
        record.brandFeedback = body.feedback ? String(body.feedback).trim().slice(0, 240) : null;
        saveDealsToDisk();
        broadcast(record);
        return sendJson(res, 200, { deal: publicDealView(record) });
      }

      // POST /relay/deals/:id/heartbeat — browser node online presence
      if (sub === "heartbeat" && req.method === "POST") {
        const body = await readJsonBody(req, 4_096);
        const role = String(body.role ?? "").trim().toLowerCase();
        if (role !== "creator" && role !== "brand") {
          throw new Error("Heartbeat role must be 'creator' or 'brand'.");
        }
        const now = Date.now();
        if (role === "creator") record.creatorLastSeenAt = now;
        else record.brandLastSeenAt = now;
        broadcast(record);
        return sendJson(res, 200, { deal: publicDealView(record) });
      }

      // POST /relay/deals/:id/status
      if (sub === "status" && req.method === "POST") {
        const body = await readJsonBody(req, 16_384);
        const nextStatus = String(body.status ?? "").trim();
        if (!nextStatus) throw new Error("Missing status.");
        if ((nextStatus === "settled" || nextStatus === "cancelled") && req.headers["x-creator-token"] !== record.creatorToken) {
          return sendJson(res, 403, { error: "Only the creator can mark this deal settled or cancelled." });
        }
        transition(record, nextStatus, body.note || "");
        return sendJson(res, 200, { deal: publicDealView(record) });
      }

      return sendJson(res, 405, { error: "Method not allowed." });
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { error: err.message });
    }
  };
}
