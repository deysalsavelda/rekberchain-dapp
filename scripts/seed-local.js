/**
 * Mengisi jaringan Hardhat lokal dengan beberapa transaksi contoh (untuk uji UI/demo).
 *   1) npx hardhat node
 *   2) npm run deploy:local
 *   3) npm run dev:mock            (server lokal + IPFS tiruan, di terminal lain)
 *   4) npm run seed:local
 *
 * Akun Hardhat: #0 owner/arbiter, #1 pembeli utama, #2 & #3 penjual, #4 pembeli lain.
 */
const hre = require("hardhat");
const fs = require("fs");
const path = require("path");

const DEV_SERVER = process.env.DEV_SERVER_URL || "http://localhost:5173";
const SAMPLE_DIR = path.join(__dirname, "..", "docs", "contoh-berkas");
const DAY = 24 * 60 * 60;

async function upload(name, buffer, type) {
  const form = new FormData();
  form.append("file", new Blob([buffer], { type }), name);
  form.append("name", name);
  const res = await fetch(`${DEV_SERVER}/api/upload`, { method: "POST", body: form });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data.cid;
}
const uploadJson = (name, obj) => upload(name, Buffer.from(JSON.stringify(obj, null, 2)), "application/json");
const uploadSample = (file) => upload(file, fs.readFileSync(path.join(SAMPLE_DIR, file)), "image/png");

async function main() {
  const { ethers } = hre;
  const deployment = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "deployments", `${hre.network.name}.json`), "utf8"));
  const escrow = await ethers.getContractAt("RekberEscrow", deployment.address);
  const [owner, buyer, sellerA, sellerB, buyer2] = await ethers.getSigners();

  const meta = async (title, description, seller, buyerAddr, amountEth, days, attachmentFile) => {
    let attachment = null;
    if (attachmentFile) attachment = { cid: await uploadSample(attachmentFile), name: attachmentFile, type: "image/png" };
    return uploadJson(`metadata-${Date.now()}.json`, {
      schema: "rekberchain/deal-metadata@1",
      name: title,
      title,
      description,
      image: attachment ? `ipfs://${attachment.cid}` : undefined,
      attachment,
      amountEth,
      buyer: buyerAddr,
      seller,
      shipWindowDays: days,
      chainId: 31337,
      contract: deployment.address,
      createdAt: new Date().toISOString(),
    });
  };

  const create = async (from, seller, title, description, amountEth, days, attachmentFile) => {
    const cid = await meta(title, description, seller.address, from.address, amountEth, days, attachmentFile);
    const tx = await escrow.connect(from).createDeal(seller.address, title, cid, days * DAY, { value: ethers.parseEther(amountEth) });
    const rc = await tx.wait();
    const id = rc.logs.map((l) => { try { return escrow.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === "DealCreated").args.id;
    console.log(`#${id} ${title} (${amountEth} ETH)`);
    return id;
  };

  const resiCid = await uploadSample("resi-pengiriman-contoh.png");
  const sengketaCid = await uploadSample("bukti-sengketa-contoh.png");

  // 1. Selesai (dikonfirmasi pembeli)
  const d1 = await create(buyer, sellerB, "Kamera Mirrorless Sony A6000 + Kit Lens", "Bekas mulus, shutter count 8.200. Termasuk charger dan tas.", "0.12", 3);
  await (await escrow.connect(sellerB).markShipped(d1, resiCid)).wait();
  await (await escrow.connect(buyer).confirmReceived(d1)).wait();

  // 2. Sengketa (headphone rusak)
  const d2 = await create(buyer, sellerA, "Headphone Bluetooth ANC", "Baru, segel, garansi toko 1 bulan.", "0.03", 2);
  await (await escrow.connect(sellerA).markShipped(d2, resiCid)).wait();
  await (await escrow.connect(buyer).raiseDispute(d2, sengketaCid)).wait();

  // 3. Pengguna sebagai penjual (menunggu dikirim)
  await create(buyer2, buyer, "Jasa Desain Logo UMKM (3 revisi)", "File akhir AI + PNG transparan, dikirim lewat tautan.", "0.02", 5);

  // 4. Dikirim, menunggu konfirmasi pembeli
  const d4 = await create(
    buyer,
    sellerA,
    "Laptop ThinkPad T480 bekas",
    "Core i5-8350U, RAM 16 GB, SSD 512 GB. Baterai normal, ada lecet halus di cover. Kirim via ekspedisi reguler ke Kota Tegal.",
    "0.05",
    3,
    "foto-barang-contoh.png"
  );
  await (await escrow.connect(sellerA).markShipped(d4, resiCid)).wait();

  console.log("Seed selesai. Owner/arbiter:", owner.address, "| Pembeli utama:", buyer.address);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
