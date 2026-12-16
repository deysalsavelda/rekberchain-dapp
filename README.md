# RekberChain — Rekening Bersama (Escrow) Terdesentralisasi

DApp rekening bersama untuk transaksi jual beli online. Dana pembeli dikunci di smart contract **RekberEscrow** (Ethereum Sepolia) dan baru diteruskan ke penjual setelah barang diterima. Bukti transaksi (detail barang, foto resi, bukti sengketa) disimpan di **IPFS** melalui **Pinata**, sedangkan kontrak hanya menyimpan CID-nya.

> Proyek Akhir (UAS) Mata Kuliah Blockchain — Program Studi Sistem Informasi, Fakultas Teknik dan Ilmu Komputer, Universitas Pancasakti Tegal.
> **Deysalsa Velda Nabila — NIM 6726600023**

| Item | Tautan |
|---|---|
| Contract address (Sepolia) | `ISI_SETELAH_DEPLOY` → https://sepolia.etherscan.io/address/ISI_SETELAH_DEPLOY#code |
| Live demo (Vercel) | `ISI_URL_VERCEL` |
| Video demo | `ISI_URL_VIDEO` |

![Arsitektur](docs/diagram/arsitektur.png)

## Fitur

- **Buat rekber** (transaksi *write* + `payable`): pembeli menyetor ETH, foto & metadata JSON diunggah ke IPFS.
- **Bukti pengiriman**: penjual mengunggah foto resi/PDF ke IPFS lalu memanggil `markShipped`.
- **Konfirmasi / klaim**: pembeli mengonfirmasi barang diterima, atau penjual mengklaim dana setelah masa pemeriksaan habis.
- **Sengketa & arbiter**: pembeli mengajukan sengketa beserta bukti IPFS; arbiter memutus dana ke penjual atau dikembalikan ke pembeli.
- **Pembatalan**: penjual dapat menolak pesanan; pembeli dapat membatalkan bila penjual tidak mengirim sampai batas waktu.
- **Pull payment**: setiap pihak menarik saldonya sendiri lewat `withdraw()` (Checks-Effects-Interactions + `nonReentrant`).
- **Cek transaksi publik** (transaksi *read*) tanpa perlu login MetaMask.
- **Panel admin** (`onlyOwner`): ubah fee (maks. 5%), kelola arbiter, pause/unpause, tarik fee.

## Pemenuhan spesifikasi teknis

| Spesifikasi (Panduan UAS poin 3) | Implementasi |
|---|---|
| Solidity ^0.8.0 | `pragma solidity ^0.8.24`, dikompilasi solc 0.8.28 |
| struct, mapping, array, events | `struct Deal`, `enum Status`, 4 `mapping`, `uint256[]` per alamat, 10 event |
| Custom require/revert | 20 custom error (`revert NotSeller(id)` dll.) + `require` dengan pesan di constructor |
| Access control | `Ownable2Step` (OpenZeppelin), modifier `onlyArbiter`, `onlyBuyer`, `onlySeller`, `inStatus`, `dealExists` |
| Mitigasi Reentrancy | Checks-Effects-Interactions + `ReentrancyGuard` + pola *pull payment*; diuji dengan kontrak penyerang |
| Deploy Sepolia + verifikasi | `scripts/deploy.js` (otomatis verify bila `ETHERSCAN_API_KEY` diisi) |
| Frontend | HTML/CSS/JavaScript murni (`frontend/`) |
| Web3 library | Ethers.js v6.17 (disertakan di `frontend/vendor/`) |
| Autentikasi wallet | MetaMask `window.ethereum` (`eth_requestAccounts`, ganti jaringan otomatis) |
| Read & write | Read: `getDeal`, `getDealIdsOf`, `dealCount`, dll. Write: `createDeal`, `markShipped`, `confirmReceived`, `withdraw`, dll. |
| IPFS (Pinata) | `api/upload.mjs` → Pinata Files API v3; CID disimpan di `metadataCid`, `shippingCid`, `disputeCid` |
| Token ERC-20/721 | Tidak dipakai (kondisional): transaksi memakai ETH native |

## Struktur folder

```
contracts/RekberEscrow.sol        smart contract utama
contracts/test/                   kontrak bantu KHUSUS pengujian (jangan di-deploy)
test/                             unit test Hardhat (34 kasus)
scripts/deploy.js                 deploy + tulis alamat/ABI ke frontend + verify
scripts/verify.js                 verifikasi ulang di Etherscan
scripts/seed-local.js             data contoh untuk jaringan lokal
frontend/                         UI web (index.html, css/, js/, vendor/ethers)
api/                              Vercel Functions: /api/upload, /api/config
dev-server.mjs                    server lokal (frontend + API) tanpa dependensi
docs/                             diagram, screenshot, laporan gas, berkas contoh
```

## Prasyarat

- Node.js 20 atau lebih baru, npm
- Ekstensi browser MetaMask
- Akun gratis: [Pinata](https://app.pinata.cloud), [Etherscan](https://etherscan.io/register), dan (opsional) [Alchemy](https://www.alchemy.com)/[Infura](https://www.infura.io) untuk RPC Sepolia

## 1. Instalasi & pengujian

```bash
npm install
npm run compile
npm test                # 34 unit test, termasuk simulasi serangan reentrancy
npm run test:gas        # laporan gas -> docs/gas-report.txt
npm run coverage        # cakupan kode -> coverage/index.html
```

## 2. Deploy ke Sepolia

1. Buat akun MetaMask **khusus testnet**, aktifkan jaringan *Sepolia* (Settings → Advanced → Show test networks).
2. Isi saldo Sepolia ETH dari faucet, mis. Google Cloud Web3 Faucet: https://cloud.google.com/application/web3/faucet/ethereum/sepolia (±0,05 ETH sudah cukup).
3. Salin `.env.example` menjadi `.env`, lalu isi:
   - `PRIVATE_KEY` — MetaMask → ⋮ → Account details → Show private key (akun testnet saja!)
   - `ETHERSCAN_API_KEY` — https://etherscan.io/apidashboard (Etherscan API V2)
   - `SEPOLIA_RPC_URL` — boleh dibiarkan default, atau URL Alchemy/Infura
4. Deploy:
   ```bash
   npm run deploy:sepolia
   ```
   Skrip akan mencetak alamat kontrak, menyimpan `deployments/sepolia.json`, menulis alamat + ABI ke `frontend/js/contract-config.js`, lalu memverifikasi kode di Etherscan. Bila verifikasi gagal karena Etherscan belum mengindeks, tunggu ±1 menit lalu jalankan `npm run verify:sepolia`.
5. Buka tautan `https://sepolia.etherscan.io/address/<ALAMAT>#code` dan pastikan muncul tanda centang hijau **Contract Source Code Verified**.

## 3. Konfigurasi IPFS (Pinata)

1. Masuk ke Pinata → **API Keys** → *New Key* → beri izin **Files: Write** (atau Admin untuk uji coba) → salin **JWT**.
2. (Opsional) Buka menu **Gateways**, salin domain gateway Anda, mis. `nama-anda.mypinata.cloud`.
3. Isi di `.env`: `PINATA_JWT=...` dan `PINATA_GATEWAY=...`.

JWT **hanya** dipakai di server (`api/_lib/ipfs.mjs`) sehingga tidak pernah terkirim ke browser. Endpoint membatasi tipe berkas (PDF/PNG/JPG/WEBP/JSON) dan ukuran maksimal 5 MB.

## 4. Menjalankan frontend

```bash
npm run dev          # http://localhost:5173 — unggah ke Pinata sungguhan (butuh PINATA_JWT)
npm run dev:mock     # IPFS tiruan offline, untuk mencoba tanpa akun Pinata
```

Buka di browser yang memasang MetaMask, klik **Hubungkan MetaMask**. Bila dompet berada di jaringan lain, aplikasi meminta pindah ke Sepolia.

### Mencoba di jaringan lokal (tanpa faucet)

```bash
npx hardhat node                 # terminal 1
npm run deploy:local             # terminal 2
npm run dev:mock                 # terminal 3
npm run seed:local               # terminal 2: isi 4 transaksi contoh
```

Impor salah satu private key yang dicetak `npx hardhat node` ke MetaMask dan tambahkan jaringan `http://127.0.0.1:8545` (chain ID 31337). Kembalikan konfigurasi Sepolia dengan menjalankan ulang `npm run deploy:sepolia` sebelum hosting.

## 5. Hosting di Vercel

1. Push repo ke GitHub (pastikan `frontend/js/contract-config.js` sudah berisi alamat Sepolia).
2. Vercel → **Add New Project** → impor repo. `vercel.json` sudah mengatur `outputDirectory: frontend` dan fungsi di folder `api/`.
3. Tambahkan Environment Variables: `PINATA_JWT` dan `PINATA_GATEWAY`.
4. Deploy, lalu buka URL Vercel dan uji alur lengkap.

## Alur penggunaan singkat

1. **Pembeli** mengisi alamat penjual, nama barang, nominal, batas kirim, dan foto → *Unggah ke IPFS & Kunci Dana* → konfirmasi di MetaMask.
2. **Penjual** membuka transaksi → unggah foto resi → *Unggah bukti & tandai dikirim*.
3. **Pembeli** menekan *Barang diterima sesuai — cairkan dana*, atau *Ajukan sengketa* dengan bukti.
4. **Arbiter** (owner/akun yang ditunjuk) memutus sengketa di tab *Arbiter*.
5. Pihak yang berhak menekan **Tarik** untuk menarik saldo ke dompetnya.

Berkas contoh untuk uji coba (berlabel DATA UJI) tersedia di `docs/contoh-berkas/`.

## Keamanan

- Checks-Effects-Interactions dan `ReentrancyGuard` pada `withdraw()` dan `withdrawFees()`; dibuktikan oleh `test/Reentrancy.test.js` (kontrak rentan terkuras 6 ETH, RekberEscrow menolak semua panggilan ulang).
- *Pull payment*: penerima yang menolak ETH tidak dapat memblokir pengguna lain.
- Solidity ≥0.8 melindungi dari overflow/underflow; fee dibatasi 5% dan disimpan per transaksi (tidak berlaku surut).
- Arbiter tidak boleh memutus transaksi yang melibatkan dirinya; kepemilikan berpindah dua langkah (`Ownable2Step`).
- `pause()` hanya menutup transaksi baru; penarikan dana tetap terbuka.
- Data di blockchain dan IPFS bersifat publik: jangan unggah data pribadi sensitif (KTP, nomor rekening) tanpa enkripsi.

## Lisensi

MIT © 2026 Deysalsa Velda Nabila
