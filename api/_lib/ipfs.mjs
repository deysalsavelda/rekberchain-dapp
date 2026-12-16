/**
 * Logika bersama unggah IPFS (dipakai fungsi serverless Vercel dan dev-server lokal).
 *
 * PINATA_JWT disimpan HANYA di server (environment variable), tidak pernah dikirim ke browser.
 * Endpoint Pinata yang dipakai: Files API v3 — POST https://uploads.pinata.cloud/v3/files
 */

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
export const ALLOWED_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/json",
]);

const PINATA_UPLOAD_URL = "https://uploads.pinata.cloud/v3/files";

export function isMockMode() {
  return process.env.IPFS_MOCK === "1" || process.env.IPFS_MOCK === "true";
}

/** URL dasar gateway untuk membaca berkas (retrieve) dari IPFS. */
export function gatewayBase() {
  if (isMockMode()) return "/ipfs/";
  const gw = (process.env.PINATA_GATEWAY || "").trim();
  if (!gw) return "https://gateway.pinata.cloud/ipfs/";
  return `https://${gw.replace(/^https?:\/\//, "").replace(/\/+$/, "")}/ipfs/`;
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function safeName(name) {
  return String(name || "berkas").replace(/[^\w.\-]+/g, "_").slice(0, 80);
}

async function pinToPinata(file, name) {
  const jwt = (process.env.PINATA_JWT || "").trim();
  if (!jwt) {
    const err = new Error("PINATA_JWT belum diatur di environment server.");
    err.status = 500;
    throw err;
  }
  const form = new FormData();
  form.append("file", file, name);
  form.append("network", "public"); // berkas publik agar bisa dibaca lewat gateway mana pun
  form.append("name", name);

  const res = await fetch(PINATA_UPLOAD_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${jwt}` },
    body: form,
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload?.data?.cid) {
    const reason = payload?.error?.message || payload?.error || payload?.message || `HTTP ${res.status}`;
    const err = new Error(`Pinata menolak unggahan: ${reason}`);
    err.status = 502;
    throw err;
  }
  return { cid: payload.data.cid, size: payload.data.size, name: payload.data.name };
}

/** Handler POST /api/upload — menerima multipart/form-data dengan field "file". */
export async function handleUpload(request) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (request.method !== "POST") return json({ error: "Gunakan metode POST" }, 405);

  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ error: "Body harus multipart/form-data dengan field 'file'" }, 400);
  }

  const file = form.get("file");
  if (!file || typeof file === "string") return json({ error: "Field 'file' tidak ditemukan" }, 400);
  if (file.size === 0) return json({ error: "Berkas kosong" }, 400);
  if (file.size > MAX_UPLOAD_BYTES) return json({ error: "Ukuran berkas maksimal 5 MB" }, 413);

  const type = (file.type || "").split(";")[0].trim();
  if (!ALLOWED_TYPES.has(type)) {
    return json({ error: `Tipe berkas tidak diizinkan (${type || "tidak diketahui"}). Gunakan PDF, PNG, JPG, WEBP, atau JSON.` }, 415);
  }

  const name = safeName(form.get("name") || file.name);
  try {
    let result;
    if (isMockMode()) {
      const { storeMock } = await import("./mock-ipfs.mjs");
      result = await storeMock(file, name, type);
    } else {
      result = await pinToPinata(file, name);
    }
    return json({ ...result, url: gatewayBase() + result.cid, mock: isMockMode() });
  } catch (err) {
    return json({ error: err.message || "Gagal mengunggah ke IPFS" }, err.status || 500);
  }
}

/** Handler GET /api/config — memberi tahu frontend gateway IPFS yang dipakai. */
export function handleConfig() {
  return json({ gateway: gatewayBase(), mock: isMockMode(), maxUploadBytes: MAX_UPLOAD_BYTES });
}
