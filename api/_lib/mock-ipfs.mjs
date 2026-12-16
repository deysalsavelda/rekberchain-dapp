/**
 * Penyimpanan IPFS TIRUAN untuk pengembangan offline (npm run dev:mock).
 * Berkas disimpan di folder .ipfs-mock/ dengan CID v1 (codec raw, sha2-256) yang
 * dihitung dari isi berkas — formatnya sama dengan CID asli, tetapi berkas TIDAK
 * tersebar ke jaringan IPFS. Untuk demo/penilaian gunakan mode Pinata sungguhan.
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";

const STORE_DIR = path.resolve(process.cwd(), ".ipfs-mock");
const B32 = "abcdefghijklmnopqrstuvwxyz234567";

function base32(bytes) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

/** CIDv1 = <versi 0x01><codec raw 0x55><multihash sha2-256 0x12 0x20><digest> dalam multibase base32 ("b"). */
export function cidV1Raw(buffer) {
  const digest = createHash("sha256").update(buffer).digest();
  return "b" + base32(Buffer.concat([Buffer.from([0x01, 0x55, 0x12, 0x20]), digest]));
}

export async function storeMock(file, name, type) {
  const buffer = Buffer.from(await file.arrayBuffer());
  const cid = cidV1Raw(buffer);
  await mkdir(STORE_DIR, { recursive: true });
  await writeFile(path.join(STORE_DIR, cid), buffer);
  await writeFile(path.join(STORE_DIR, `${cid}.meta.json`), JSON.stringify({ name, type, size: buffer.length }));
  return { cid, size: buffer.length, name };
}

export async function readMock(cid) {
  if (!/^b[a-z2-7]{20,}$/.test(cid)) return null;
  try {
    const data = await readFile(path.join(STORE_DIR, cid));
    const meta = JSON.parse(await readFile(path.join(STORE_DIR, `${cid}.meta.json`), "utf8"));
    return { data, ...meta };
  } catch {
    return null;
  }
}
