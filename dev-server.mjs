/**
 * Server pengembangan lokal (tanpa dependensi tambahan).
 *   npm run dev        -> frontend + /api/upload ke Pinata (butuh PINATA_JWT di .env)
 *   npm run dev:mock   -> frontend + IPFS tiruan offline (tanpa akun Pinata)
 *
 * Buka http://localhost:5173 di browser yang memiliki ekstensi MetaMask.
 */
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, "frontend");
const PORT = Number(process.env.PORT || 5173);

// Muat .env sederhana (tanpa paket dotenv) agar PINATA_JWT terbaca.
const envFile = path.join(ROOT, ".env");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
if (process.argv.includes("--mock")) process.env.IPFS_MOCK = "1";

const { handleUpload, handleConfig, isMockMode } = await import("./api/_lib/ipfs.mjs");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
};

function toWebRequest(req) {
  const url = `http://${req.headers.host}${req.url}`;
  const init = { method: req.method, headers: req.headers };
  if (!["GET", "HEAD"].includes(req.method)) {
    init.body = Readable.toWeb(req);
    init.duplex = "half";
  }
  return new Request(url, init);
}

async function sendWebResponse(res, response) {
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}

const server = createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, "http://localhost");

    if (pathname === "/api/upload") return sendWebResponse(res, await handleUpload(toWebRequest(req)));
    if (pathname === "/api/config") return sendWebResponse(res, handleConfig());

    if (pathname.startsWith("/ipfs/") && isMockMode()) {
      const { readMock } = await import("./api/_lib/mock-ipfs.mjs");
      const item = await readMock(pathname.slice(6));
      if (!item) {
        res.writeHead(404).end("CID tidak ditemukan di IPFS tiruan");
        return;
      }
      res.writeHead(200, { "content-type": item.type, "content-disposition": `inline; filename="${item.name}"` });
      res.end(item.data);
      return;
    }

    // Berkas statis frontend
    let filePath = path.normalize(path.join(PUBLIC_DIR, decodeURIComponent(pathname)));
    if (!filePath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403).end("Forbidden");
      return;
    }
    if (pathname.endsWith("/")) filePath = path.join(filePath, "index.html");
    const info = await stat(filePath).catch(() => null);
    if (!info || !info.isFile()) {
      res.writeHead(404).end("Not found");
      return;
    }
    res.writeHead(200, {
      "content-type": MIME[path.extname(filePath)] || "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(await readFile(filePath));
  } catch (err) {
    console.error(err);
    res.writeHead(500).end("Internal error");
  }
});

server.listen(PORT, () => {
  console.log(`RekberChain berjalan di http://localhost:${PORT}`);
  console.log(isMockMode() ? "Mode IPFS: TIRUAN (offline, untuk uji coba)" : "Mode IPFS: Pinata (PINATA_JWT dari .env)");
});
