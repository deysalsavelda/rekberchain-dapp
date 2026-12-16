// Modul IPFS: unggah berkas lewat /api/upload (Pinata) dan baca kembali lewat gateway.
import { APP } from "./config.js";

let gateways = [...APP.fallbackGateways];
let mockMode = false;

/** Ambil gateway dari server (PINATA_GATEWAY). Jika gagal, pakai gateway publik cadangan. */
export async function initIpfs() {
  try {
    const res = await fetch(APP.configEndpoint, { cache: "no-store" });
    if (res.ok) {
      const cfg = await res.json();
      mockMode = Boolean(cfg.mock);
      gateways = [cfg.gateway, ...APP.fallbackGateways.filter((g) => g !== cfg.gateway)];
      if (mockMode) gateways = [cfg.gateway];
    }
  } catch {
    /* hosting statis tanpa API: tetap pakai gateway cadangan */
  }
  return { gateway: gateways[0], mock: mockMode };
}

export function isMock() {
  return mockMode;
}

export function cidToUrl(cid) {
  if (!cid) return "";
  const clean = String(cid).replace(/^ipfs:\/\//, "");
  return gateways[0] + clean;
}

/** Validasi ringan format CID (v0 "Qm..." atau v1 "b..."). */
export function looksLikeCid(value) {
  const v = String(value || "").trim().replace(/^ipfs:\/\//, "");
  return /^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(v) || /^b[a-z2-7]{50,}$/.test(v);
}

/** Unggah File/Blob ke IPFS. Mengembalikan { cid, url, size, name }. */
export async function uploadFile(file, name) {
  if (!file) throw new Error("Tidak ada berkas yang dipilih");
  if (file.size > APP.maxUploadMB * 1024 * 1024) throw new Error(`Ukuran berkas maksimal ${APP.maxUploadMB} MB`);
  const form = new FormData();
  form.append("file", file, name || file.name || "berkas");
  form.append("name", name || file.name || "berkas");

  let res;
  try {
    res = await fetch(APP.uploadEndpoint, { method: "POST", body: form });
  } catch {
    throw new Error("Layanan unggah IPFS tidak dapat dihubungi. Jalankan `npm run dev` atau deploy ke Vercel.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.cid) throw new Error(data.error || `Unggah IPFS gagal (HTTP ${res.status})`);
  return data;
}

/** Unggah objek JS sebagai berkas JSON (metadata transaksi). */
export async function uploadJson(obj, name = "metadata.json") {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
  return uploadFile(blob, name);
}

/** Baca JSON dari IPFS dengan mencoba beberapa gateway (retrieve). */
export async function fetchJson(cid, timeoutMs = 8000) {
  const clean = String(cid).replace(/^ipfs:\/\//, "");
  let lastError;
  for (const gw of gateways) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(gw + clean, { signal: ctrl.signal });
      if (res.ok) return await res.json();
      lastError = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastError = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error("Metadata IPFS tidak dapat dibaca");
}
