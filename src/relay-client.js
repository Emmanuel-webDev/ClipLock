// Client for the thin, non-custodial ClipLock deal relay (/relay/*).
// Never transmits any preimage, plaintext clip, or wallet key.

export class RelayClient {
  constructor(base = "") {
    this.base = base.replace(/\/$/, "");
  }

  async request(path, options = {}) {
    const res = await fetch(this.base + path, {
      headers: {
        "content-type": "application/json",
        ...(options.headers || {}),
      },
      ...options,
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(body?.error ?? `Relay HTTP ${res.status}`);
    }
    return body;
  }

  createDeal({
    brief,
    priceCkb,
    deadline,
    creatorPubkey,
    creatorPeerAddr,
    paymentHashHex,
    invoiceAddress,
    expiryHours = 24,
  }) {
    return this.request("/relay/deals", {
      method: "POST",
      body: JSON.stringify({
        brief,
        priceCkb: Number(priceCkb),
        deadline,
        creatorPubkey,
        creatorPeerAddr,
        paymentHashHex,
        invoiceAddress,
        expiryHours,
      }),
    });
  }

  getDeal(id) {
    return this.request(`/relay/deals/${encodeURIComponent(id)}`);
  }

  getClip(id) {
    return this.request(`/relay/deals/${encodeURIComponent(id)}/clip`);
  }

  deliverClip(id, creatorToken, { fileName, mimeType, iv, ciphertext, posterDataUrl, previewVideoDataUrl = null }) {
    return this.request(`/relay/deals/${encodeURIComponent(id)}/deliver`, {
      method: "POST",
      headers: { "x-creator-token": creatorToken },
      body: JSON.stringify({ fileName, mimeType, iv, ciphertext, posterDataUrl, previewVideoDataUrl }),
    });
  }

  approvePreview(id, { approved = true, feedback = "" } = {}) {
    return this.request(`/relay/deals/${encodeURIComponent(id)}/approve`, {
      method: "POST",
      body: JSON.stringify({ approved, feedback }),
    });
  }

  updateStatus(id, status, { note = "", creatorToken = null } = {}) {
    return this.request(`/relay/deals/${encodeURIComponent(id)}/status`, {
      method: "POST",
      headers: creatorToken ? { "x-creator-token": creatorToken } : {},
      body: JSON.stringify({ status, note }),
    });
  }

  heartbeat(id, role) {
    return this.request(`/relay/deals/${encodeURIComponent(id)}/heartbeat`, {
      method: "POST",
      body: JSON.stringify({ role }),
    });
  }

  subscribe(id, onDeal) {
    if (typeof EventSource === "undefined") return () => {};
    const es = new EventSource(`${this.base}/relay/deals/${encodeURIComponent(id)}/events`);
    es.onmessage = (ev) => {
      try {
        onDeal(JSON.parse(ev.data));
      } catch {
        // ignore malformed heartbeat
      }
    };
    return () => es.close();
  }
}
