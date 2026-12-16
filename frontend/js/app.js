// RekberChain — logika frontend (HTML/CSS/JS murni + Ethers.js v6 + MetaMask + IPFS)
import { ethers } from "../vendor/ethers-6.17.0.min.js";
import { NETWORKS, APP, STATUS } from "./config.js";
import { CONTRACT, ABI } from "./contract-config.js";
import { initIpfs, uploadFile, uploadJson, fetchJson, cidToUrl, looksLikeCid } from "./ipfs.js";

// ---------------------------------------------------------------------------
// State & utilitas
// ---------------------------------------------------------------------------
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const DAY = 86400;

const NET = NETWORKS[CONTRACT.chainId] || NETWORKS[11155111];
const HAS_CONTRACT = ethers.isAddress(CONTRACT.address) && CONTRACT.address !== ethers.ZeroAddress;
const iface = new ethers.Interface(ABI);

const state = {
  account: null,
  walletChainId: null,
  browserProvider: null,
  signer: null,
  readProvider: null,
  read: null,
  write: null,
  info: null,
  pending: 0n,
  isOwner: false,
  isArbiter: false,
  myDeals: [],
  filter: "all",
  chainOffset: 0, // selisih waktu blok terhadap jam lokal (detik)
  openDealId: null,
  activity: [],
  busy: false,
};

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const short = (addr) => (addr ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : "–");
const same = (a, b) => Boolean(a && b) && a.toLowerCase() === b.toLowerCase();
const nowTs = () => Math.floor(Date.now() / 1000) + state.chainOffset;

function fmtEth(wei, digits = 6) {
  const n = Number(ethers.formatEther(wei ?? 0n));
  return `${n.toLocaleString("id-ID", { maximumFractionDigits: digits })} ETH`;
}
function fmtDate(ts) {
  if (!ts) return "–";
  return new Date(Number(ts) * 1000).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" });
}
function relTime(ts) {
  const diff = Number(ts) - nowTs();
  const abs = Math.abs(diff);
  const d = Math.floor(abs / DAY);
  const h = Math.floor((abs % DAY) / 3600);
  const m = Math.floor((abs % 3600) / 60);
  const txt = d ? `${d} hari ${h} jam` : h ? `${h} jam ${m} menit` : `${Math.max(m, 1)} menit`;
  return diff >= 0 ? `${txt} lagi` : `${txt} lalu`;
}
const txUrl = (hash) => (NET.explorer ? `${NET.explorer}/tx/${hash}` : "");
const addrUrl = (addr) => (NET.explorer ? `${NET.explorer}/address/${addr}` : "");
const statusBadge = (s) => `<span class="badge badge-${STATUS[s].tone}">${STATUS[s].label}</span>`;

function normalizeDeal(d) {
  return {
    id: Number(d.id),
    buyer: d.buyer,
    seller: d.seller,
    amount: d.amount,
    feeBps: Number(d.feeBps),
    createdAt: Number(d.createdAt),
    shipDeadline: Number(d.shipDeadline),
    shippedAt: Number(d.shippedAt),
    status: Number(d.status),
    title: d.title,
    metadataCid: d.metadataCid,
    shippingCid: d.shippingCid,
    disputeCid: d.disputeCid,
  };
}
const reviewEnds = (deal) => (deal.shippedAt ? deal.shippedAt + Number(state.info?.reviewPeriod ?? 0) : 0);

// ---------------------------------------------------------------------------
// Notifikasi, banner, riwayat
// ---------------------------------------------------------------------------
function toast(message, type = "info", timeout = 6000) {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.innerHTML = message;
  $("#toasts").appendChild(el);
  if (timeout) setTimeout(() => el.remove(), timeout);
  return el;
}

function showBanner(html, tone = "warn") {
  const b = $("#banner");
  b.className = `banner ${tone}`;
  b.innerHTML = html;
}
function hideBanner() {
  $("#banner").className = "banner hidden";
}

function logActivity(label, hash, status) {
  const existing = state.activity.find((a) => a.hash === hash);
  if (existing) existing.status = status;
  else state.activity.unshift({ label, hash, status, time: new Date() });
  const list = $("#activityLog");
  list.innerHTML = state.activity
    .map((a) => {
      const link = txUrl(a.hash);
      const hashHtml = link
        ? `<a href="${link}" target="_blank" rel="noopener" class="mono">${short(a.hash)}</a>`
        : `<span class="mono">${short(a.hash)}</span>`;
      const tone = a.status === "berhasil" ? "ok" : a.status === "gagal" ? "danger" : "warn";
      return `<li><span>${a.time.toLocaleTimeString("id-ID")} · ${esc(a.label)}</span><span>${hashHtml} <span class="badge badge-${tone}">${a.status}</span></span></li>`;
    })
    .join("");
}

const ERROR_MESSAGES = {
  ZeroAddress: "Alamat tidak boleh alamat nol (0x000…).",
  SelfDeal: "Alamat penjual tidak boleh sama dengan alamat Anda.",
  ZeroAmount: "Nominal harus lebih dari 0.",
  InvalidTitle: "Nama barang wajib diisi (maksimal 100 karakter).",
  EmptyCid: "CID IPFS tidak boleh kosong.",
  InvalidShipWindow: "Batas waktu kirim harus antara 1 sampai 30 hari.",
  DealNotFound: "Nomor transaksi tidak ditemukan.",
  NotBuyer: "Hanya pembeli pada transaksi ini yang dapat melakukan aksi tersebut.",
  NotSeller: "Hanya penjual pada transaksi ini yang dapat melakukan aksi tersebut.",
  NotParty: "Anda bukan pihak dalam transaksi ini.",
  NotArbiter: "Hanya arbiter yang dapat memutus sengketa.",
  ArbiterIsParty: "Arbiter tidak boleh memutus transaksi yang melibatkan dirinya sendiri.",
  InvalidStatus: "Aksi ini tidak sesuai dengan status transaksi saat ini.",
  ShipDeadlinePassed: "Batas waktu pengiriman sudah terlewat.",
  ShipDeadlineNotReached: "Pembeli baru dapat membatalkan setelah batas waktu kirim terlewat.",
  ReviewPeriodActive: "Masa pemeriksaan pembeli belum berakhir.",
  ReviewPeriodEnded: "Masa pemeriksaan sudah berakhir; sengketa tidak dapat diajukan lagi.",
  NothingToWithdraw: "Tidak ada saldo yang dapat ditarik.",
  TransferFailed: "Pengiriman ETH ke alamat tujuan gagal.",
  FeeTooHigh: "Biaya layanan maksimal 500 bps (5%).",
  EnforcedPause: "Kontrak sedang di-pause admin: transaksi baru ditutup sementara.",
  OwnableUnauthorizedAccount: "Hanya owner kontrak yang dapat melakukan aksi ini.",
  ReentrancyGuardReentrantCall: "Panggilan ulang (reentrancy) ditolak kontrak.",
};

function humanError(err) {
  if (err?.code === "ACTION_REJECTED" || err?.info?.error?.code === 4001 || err?.code === 4001) {
    return "Transaksi dibatalkan di MetaMask.";
  }
  if (err?.code === "INSUFFICIENT_FUNDS") return "Saldo ETH tidak cukup untuk nominal dan biaya gas.";
  const revertName = err?.revert?.name;
  if (revertName && ERROR_MESSAGES[revertName]) return ERROR_MESSAGES[revertName];
  const data = err?.data || err?.info?.error?.data?.data || err?.info?.error?.data || err?.error?.data;
  if (typeof data === "string" && data.startsWith("0x") && data.length >= 10) {
    try {
      const parsed = iface.parseError(data);
      if (parsed && ERROR_MESSAGES[parsed.name]) return ERROR_MESSAGES[parsed.name];
    } catch {
      /* bukan custom error kontrak ini */
    }
  }
  return esc(err?.shortMessage || err?.reason || err?.message || "Terjadi kesalahan yang tidak diketahui.");
}

// ---------------------------------------------------------------------------
// Wallet (MetaMask) & jaringan
// ---------------------------------------------------------------------------
async function switchNetwork() {
  try {
    await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: NET.chainIdHex }] });
  } catch (err) {
    if (err?.code === 4902) {
      await window.ethereum.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: NET.chainIdHex,
            chainName: NET.name,
            rpcUrls: [NET.readRpcUrl],
            nativeCurrency: NET.currency,
            blockExplorerUrls: NET.explorer ? [NET.explorer] : undefined,
          },
        ],
      });
    } else {
      throw err;
    }
  }
}

async function connect(requestAccess = true) {
  if (!window.ethereum) {
    toast('MetaMask belum terpasang. Unduh di <a href="https://metamask.io/download/" target="_blank" rel="noopener">metamask.io</a>.', "error", 9000);
    return false;
  }
  try {
    const accounts = await window.ethereum.request({ method: requestAccess ? "eth_requestAccounts" : "eth_accounts" });
    if (!accounts?.length) return false;
    state.browserProvider = new ethers.BrowserProvider(window.ethereum, "any");
    state.walletChainId = Number((await state.browserProvider.getNetwork()).chainId);

    if (state.walletChainId !== CONTRACT.chainId && requestAccess) {
      await switchNetwork(); // halaman dimuat ulang oleh event chainChanged
      return false;
    }
    state.account = ethers.getAddress(accounts[0]);
    state.signer = await state.browserProvider.getSigner(state.account);
    setupContracts();
    renderWallet();
    await refreshAll();
    if (requestAccess) toast(`Terhubung sebagai <span class="mono">${short(state.account)}</span>`, "success", 3500);
    return true;
  } catch (err) {
    toast(humanError(err), "error");
    return false;
  }
}

function setupContracts() {
  const onRightChain = state.browserProvider && state.walletChainId === CONTRACT.chainId;
  // Saat dompet terhubung di jaringan yang benar, data dibaca lewat node MetaMask agar langsung konsisten setelah transaksi.
  const reader = onRightChain ? state.browserProvider : state.readProvider;
  if (!HAS_CONTRACT) return;
  state.read = new ethers.Contract(CONTRACT.address, ABI, reader);
  state.write = onRightChain && state.signer ? new ethers.Contract(CONTRACT.address, ABI, state.signer) : null;
}

async function requireWallet() {
  if (!HAS_CONTRACT) {
    toast("Alamat kontrak belum diatur. Deploy kontrak terlebih dahulu.", "error");
    return false;
  }
  if (!state.account) {
    const ok = await connect(true);
    if (!ok) return false;
  }
  if (state.walletChainId !== CONTRACT.chainId) {
    await switchNetwork();
    return false;
  }
  return Boolean(state.write);
}

function renderWallet() {
  const btn = $("#connectBtn");
  const pill = $("#networkPill");
  if (state.account) {
    btn.textContent = short(state.account);
    btn.classList.remove("btn-primary");
    btn.classList.add("btn-wallet");
    btn.title = state.account;
  }
  if (!state.account) {
    pill.className = "pill pill-muted";
    pill.innerHTML = `<i class="dot"></i><span>${esc(NET.name)} · mode baca</span>`;
  } else if (state.walletChainId === CONTRACT.chainId) {
    pill.className = "pill pill-ok";
    pill.innerHTML = `<i class="dot"></i><span>${esc(NET.name)}</span>`;
    if (HAS_CONTRACT && !state.info?.paused) hideBanner();
  } else {
    pill.className = "pill pill-danger";
    pill.innerHTML = `<i class="dot"></i><span>Jaringan salah</span>`;
    showBanner(`Dompet Anda berada di jaringan lain. RekberChain berjalan di ${esc(NET.name)}. <button class="btn btn-small" id="switchBtn">Ganti jaringan</button>`, "danger");
    $("#switchBtn").onclick = () => switchNetwork().catch((e) => toast(humanError(e), "error"));
  }
}

// ---------------------------------------------------------------------------
// Membaca data blockchain (transaksi READ)
// ---------------------------------------------------------------------------
async function refreshAll() {
  if (!state.read) return;
  try {
    const r = state.read;
    const provider = r.runner?.provider ?? r.runner;
    const [count, escrowed, fee, review, owner, paused, accrued, block] = await Promise.all([
      r.dealCount(),
      r.totalEscrowed(),
      r.feeBps(),
      r.reviewPeriod(),
      r.owner(),
      r.paused(),
      r.accruedFees(),
      provider.getBlock("latest"),
    ]);
    state.chainOffset = Number(block.timestamp) - Math.floor(Date.now() / 1000);
    state.info = { count: Number(count), escrowed, fee: Number(fee), reviewPeriod: Number(review), owner, paused, accrued };
    renderStats();

    if (state.account) {
      const [pending, isArb, ids] = await Promise.all([
        r.pendingWithdrawals(state.account),
        r.isArbiter(state.account),
        r.getDealIdsOf(state.account),
      ]);
      state.pending = pending;
      state.isArbiter = isArb;
      state.isOwner = same(owner, state.account);
      const deals = await Promise.all(ids.map((id) => r.getDeal(id)));
      state.myDeals = deals.map(normalizeDeal).sort((a, b) => b.id - a.id);
      renderWalletBalance();
      renderMyDeals();
      $("#arbiterTab").classList.toggle("hidden", !state.isArbiter);
      $("#adminTab").classList.toggle("hidden", !state.isOwner);
      if (state.isArbiter) await loadDisputes();
      if (state.isOwner) renderAdmin();
    }
    if (state.openDealId) await openDeal(state.openDealId, true);
  } catch (err) {
    console.error(err);
    showBanner(`Gagal membaca data kontrak: ${humanError(err)}`, "danger");
  }
}

function renderStats() {
  const i = state.info;
  $("#statDeals").textContent = i.count.toLocaleString("id-ID");
  $("#statEscrow").textContent = fmtEth(i.escrowed, 4);
  $("#statFee").textContent = `${(i.fee / 100).toLocaleString("id-ID")}%`;
  const days = i.reviewPeriod / DAY;
  $("#statReview").textContent = days >= 1 ? `${days.toLocaleString("id-ID")} hari` : `${Math.round(i.reviewPeriod / 3600)} jam`;
  $("#createBtn").disabled = i.paused;
  if (i.paused) showBanner("Kontrak sedang di-pause oleh admin: pembuatan transaksi baru ditutup sementara. Penarikan dana tetap dapat dilakukan.", "info");
  updateFeePreview();
}

function renderWalletBalance() {
  $("#statPending").textContent = fmtEth(state.pending);
  $("#withdrawBtn").disabled = state.pending === 0n;
}

function pendingActionFor(deal) {
  const t = nowTs();
  const isBuyer = same(deal.buyer, state.account);
  const isSeller = same(deal.seller, state.account);
  if (deal.status === 0 && isSeller && t <= deal.shipDeadline) return "Kirim barang & unggah resi";
  if (deal.status === 0 && isBuyer && t > deal.shipDeadline) return "Bisa dibatalkan";
  if (deal.status === 1 && isBuyer) return "Konfirmasi penerimaan";
  if (deal.status === 1 && isSeller && t > reviewEnds(deal)) return "Dana bisa diklaim";
  return "";
}

function dealCard(deal, { showRole = true } = {}) {
  const isBuyer = same(deal.buyer, state.account);
  const role = isBuyer ? "Anda pembeli" : same(deal.seller, state.account) ? "Anda penjual" : "";
  const counterpart = isBuyer ? `Penjual: ${short(deal.seller)}` : `Pembeli: ${short(deal.buyer)}`;
  let timing = "";
  if (deal.status === 0) timing = `Batas kirim ${relTime(deal.shipDeadline)}`;
  else if (deal.status === 1) timing = `Pemeriksaan berakhir ${relTime(reviewEnds(deal))}`;
  else timing = `Dibuat ${fmtDate(deal.createdAt)}`;
  const action = pendingActionFor(deal);
  return `
    <article class="deal" data-id="${deal.id}" tabindex="0">
      <div class="deal-id">#${deal.id}</div>
      <div>
        ${showRole && role ? `<span class="role">${role}</span>` : ""}
        <p class="deal-title">${esc(deal.title)}</p>
        <div class="deal-meta"><span>${counterpart}</span><span>${timing}</span></div>
      </div>
      <div class="deal-side">
        ${statusBadge(deal.status)}
        <span class="deal-amount">${fmtEth(deal.amount)}</span>
        ${action ? `<span class="badge badge-warn">${action}</span>` : ""}
      </div>
    </article>`;
}

function renderMyDeals() {
  const list = state.myDeals.filter((d) =>
    state.filter === "buyer" ? same(d.buyer, state.account) : state.filter === "seller" ? same(d.seller, state.account) : true
  );
  const box = $("#myDeals");
  box.innerHTML = list.length
    ? list.map((d) => dealCard(d)).join("")
    : `<p class="empty">${state.myDeals.length ? "Tidak ada transaksi untuk filter ini." : "Belum ada transaksi. Buat rekber pertama Anda di tab “Buat Rekber”."}</p>`;
  const actionable = state.myDeals.filter((d) => pendingActionFor(d)).length;
  const badge = $("#mineCount");
  badge.textContent = actionable;
  badge.classList.toggle("hidden", actionable === 0);
}

async function loadDisputes() {
  const r = state.read;
  const total = state.info.count;
  const all = [];
  for (let offset = 0; offset < total; offset += APP.dealsPageSize) {
    const page = await r.getDeals(offset, APP.dealsPageSize);
    all.push(...page.map(normalizeDeal));
  }
  const disputes = all.filter((d) => d.status === 3);
  $("#disputeList").innerHTML = disputes.length
    ? disputes.map((d) => dealCard(d, { showRole: false })).join("")
    : `<p class="empty">Tidak ada sengketa yang menunggu keputusan.</p>`;
  const badge = $("#disputeCount");
  badge.textContent = disputes.length;
  badge.classList.toggle("hidden", disputes.length === 0);
}

function renderAdmin() {
  $("#feesAccrued").textContent = fmtEth(state.info.accrued);
  $("#withdrawFeesBtn").disabled = state.info.accrued === 0n;
  $("#pauseBtn").textContent = state.info.paused ? "Aktifkan kembali (unpause)" : "Pause kontrak";
  $("#pauseState").textContent = state.info.paused ? "Status: di-pause" : "Status: aktif";
}

// ---------------------------------------------------------------------------
// Detail transaksi + dokumen IPFS (retrieve)
// ---------------------------------------------------------------------------
function docBlock(title, cid, extra = "") {
  if (!cid) return "";
  const url = cidToUrl(cid);
  return `
    <div class="doc">
      <div><div class="doc-title">${title}</div><div class="doc-cid">${esc(cid)}</div></div>
      <a class="btn btn-small" href="${esc(url)}" target="_blank" rel="noopener">Buka di IPFS</a>
      ${extra}
    </div>`;
}

function uploadControl(id, label) {
  return `
    <div class="upload">
      <label class="field"><span>${label}</span>
        <input type="file" id="${id}File" accept="image/png,image/jpeg,image/webp,application/pdf" />
      </label>
      <span class="or">atau tempel CID yang sudah diunggah:</span>
      <input type="text" id="${id}Cid" placeholder="bafy… / Qm…" spellcheck="false" />
    </div>`;
}

function actionsHtml(deal) {
  if (!state.account) {
    return `<div class="actions"><h3>Aksi</h3><p class="muted">Hubungkan MetaMask sebagai pembeli, penjual, atau arbiter untuk melakukan aksi.</p></div>`;
  }
  const t = nowTs();
  const isBuyer = same(deal.buyer, state.account);
  const isSeller = same(deal.seller, state.account);
  const canArbitrate = state.isArbiter && !isBuyer && !isSeller;
  const parts = [];

  if (deal.status === 0) {
    if (isSeller && t <= deal.shipDeadline) {
      parts.push(`<p>Kirim barang sebelum <b>${fmtDate(deal.shipDeadline)}</b>, lalu unggah bukti pengiriman.</p>
        ${uploadControl("ship", "Foto resi / bukti kirim")}
        <div class="row"><button class="btn btn-primary" data-act="ship">Unggah bukti &amp; tandai dikirim</button>
        <button class="btn btn-ghost" data-act="cancel">Tolak pesanan</button></div>`);
    } else if (isSeller) {
      parts.push(`<p>Batas waktu kirim sudah lewat. Kembalikan dana pembeli dengan membatalkan transaksi.</p>
        <div class="row"><button class="btn" data-act="cancel">Batalkan transaksi</button></div>`);
    } else if (isBuyer && t > deal.shipDeadline) {
      parts.push(`<p>Penjual belum mengirim sampai batas waktu. Anda dapat membatalkan dan menarik dana kembali.</p>
        <div class="row"><button class="btn btn-primary" data-act="cancel">Batalkan &amp; kembalikan dana</button></div>`);
    } else if (isBuyer) {
      parts.push(`<p>Menunggu penjual mengirim barang (batas ${relTime(deal.shipDeadline)}).</p>`);
    }
  }

  if (deal.status === 1) {
    const ends = reviewEnds(deal);
    if (isBuyer) {
      parts.push(`<p>Periksa barang. Masa pemeriksaan berakhir <b>${fmtDate(ends)}</b> (${relTime(ends)}).</p>
        <div class="row"><button class="btn btn-primary" data-act="confirm">Barang diterima sesuai — cairkan dana</button></div>`);
      if (t <= ends) {
        parts.push(`<hr style="border:none;border-top:1px solid #cfe5e1;margin:14px 0" />
          <p><b>Barang tidak sesuai?</b> Ajukan sengketa beserta bukti (foto/video tangkapan, PDF).</p>
          ${uploadControl("dispute", "Bukti sengketa")}
          <div class="row"><button class="btn btn-danger" data-act="dispute">Ajukan sengketa</button></div>`);
      }
    } else if (isSeller) {
      parts.push(
        t > ends
          ? `<p>Masa pemeriksaan sudah berakhir tanpa sengketa.</p><div class="row"><button class="btn btn-primary" data-act="claim">Klaim dana</button></div>`
          : `<p>Menunggu konfirmasi pembeli. Jika pembeli tidak merespons, dana dapat diklaim ${relTime(ends)}.</p>`
      );
    }
  }

  if (deal.status === 3) {
    if (canArbitrate) {
      parts.push(`<p>Tinjau bukti kirim dan bukti sengketa di atas, lalu putuskan:</p>
        <div class="row"><button class="btn btn-primary" data-act="resolve-seller">Teruskan dana ke penjual</button>
        <button class="btn btn-danger" data-act="resolve-buyer">Kembalikan dana ke pembeli</button></div>`);
    } else {
      parts.push(`<p>Sengketa sedang ditinjau arbiter.</p>`);
    }
  }

  if (deal.status === 2 || deal.status === 4 || deal.status === 5) {
    const to = deal.status === 2 ? "penjual" : "pembeli";
    parts.push(`<p>Transaksi selesai. Dana telah dialokasikan ke saldo ${to}; tarik melalui tombol <b>Tarik</b> di bagian atas.</p>`);
  }

  if (!parts.length) parts.push(`<p class="muted">Tidak ada aksi untuk akun Anda pada status ini.</p>`);
  return `<div class="actions"><h3>Aksi</h3>${parts.join("")}</div>`;
}

function dealDetailHtml(deal, { inDialog = true } = {}) {
  const s = deal.status;
  const shipped = deal.shippedAt > 0;
  const finished = s === 2 || s === 4 || s === 5;
  const alert = s === 3 || s === 4 || s === 5;
  const fee = (deal.amount * BigInt(deal.feeBps)) / 10000n;
  return `
    <div class="dialog-head">
      <div><span class="muted mono">Transaksi #${deal.id}</span><h2>${esc(deal.title)}</h2>${statusBadge(s)}</div>
      ${inDialog ? `<button class="close" data-act="close" aria-label="Tutup">×</button>` : ""}
    </div>
    <div class="timeline">
      <div class="step done"><b>Dana dikunci</b>${fmtDate(deal.createdAt)}</div>
      <div class="step ${shipped ? "done" : ""}"><b>Barang dikirim</b>${shipped ? fmtDate(deal.shippedAt) : `batas ${fmtDate(deal.shipDeadline)}`}</div>
      <div class="step ${finished && !alert ? "done" : alert ? "alert" : ""}"><b>${s === 3 ? "Sengketa" : s === 4 ? "Dikembalikan" : s === 5 ? "Dibatalkan" : "Selesai"}</b>${
        shipped && s === 1 ? `pemeriksaan s.d. ${fmtDate(reviewEnds(deal))}` : finished ? "dana dialokasikan" : "–"
      }</div>
    </div>
    <dl class="kv">
      <div><dt>Pembeli</dt><dd class="mono">${linkAddr(deal.buyer)}</dd></div>
      <div><dt>Penjual</dt><dd class="mono">${linkAddr(deal.seller)}</dd></div>
      <div><dt>Nominal dikunci</dt><dd>${fmtEth(deal.amount)}</dd></div>
      <div><dt>Biaya layanan (${deal.feeBps / 100}%)</dt><dd>${fmtEth(fee)} — penjual menerima ${fmtEth(deal.amount - fee)}</dd></div>
    </dl>
    <div class="docs">
      ${docBlock("Metadata transaksi (JSON)", deal.metadataCid, `<div class="doc-desc" id="metaDesc">Memuat deskripsi dari IPFS…</div>`)}
      ${docBlock("Bukti pengiriman", deal.shippingCid, previewTag(deal.shippingCid))}
      ${docBlock("Bukti sengketa", deal.disputeCid, previewTag(deal.disputeCid))}
    </div>
    ${actionsHtml(deal)}`;
}

function linkAddr(addr) {
  const label = same(addr, state.account) ? `${addr} (Anda)` : addr;
  const url = addrUrl(addr);
  return url ? `<a href="${url}" target="_blank" rel="noopener">${esc(label)}</a>` : esc(label);
}

function previewTag(cid) {
  if (!cid) return "";
  // Pratinjau gambar; bila berkas berupa PDF, gambar gagal dimuat lalu disembunyikan.
  return `<img class="doc-preview" src="${esc(cidToUrl(cid))}" alt="Pratinjau berkas IPFS" loading="lazy" onerror="this.remove()" />`;
}

async function loadMetadataInto(container, deal) {
  const target = $("#metaDesc", container);
  if (!target || !deal.metadataCid) return;
  try {
    const meta = await fetchJson(deal.metadataCid);
    const lines = [];
    if (meta.description) lines.push(esc(meta.description));
    if (meta.shipWindowDays) lines.push(`<span class="muted">Batas kirim disepakati: ${esc(meta.shipWindowDays)} hari</span>`);
    target.innerHTML = lines.join("<br>") || `<span class="muted">Tidak ada deskripsi.</span>`;
    const att = meta.attachment?.cid;
    if (att && looksLikeCid(att)) {
      const url = cidToUrl(att);
      const isImage = String(meta.attachment.type || "").startsWith("image/");
      target.insertAdjacentHTML(
        "afterend",
        isImage
          ? `<img class="doc-preview" src="${esc(url)}" alt="Foto barang dari IPFS" loading="lazy" />`
          : `<a class="doc-desc" href="${esc(url)}" target="_blank" rel="noopener">Lampiran barang: ${esc(meta.attachment.name || att)}</a>`
      );
    }
  } catch {
    target.innerHTML = `<span class="muted">Metadata belum dapat dimuat dari gateway IPFS. Coba tombol “Buka di IPFS”.</span>`;
  }
}

async function getDeal(id) {
  return normalizeDeal(await state.read.getDeal(id));
}

async function openDeal(id, silent = false) {
  try {
    const deal = await getDeal(id);
    const dialog = $("#dealDialog");
    const body = $("#dealDialogBody");
    // Jangan menimpa isian berkas yang sedang dipilih pengguna saat refresh berkala.
    if (silent && body.querySelector("input[type=file]")?.files?.length) return;
    body.innerHTML = dealDetailHtml(deal);
    state.openDealId = id;
    bindDealActions(body, deal);
    if (!dialog.open) dialog.showModal();
    loadMetadataInto(body, deal);
  } catch (err) {
    if (!silent) toast(humanError(err), "error");
  }
}

// ---------------------------------------------------------------------------
// Transaksi WRITE (butuh tanda tangan MetaMask + gas fee)
// ---------------------------------------------------------------------------
async function runTx(label, send) {
  if (state.busy) {
    toast("Masih ada transaksi yang diproses. Tunggu sebentar.", "info", 3000);
    return null;
  }
  state.busy = true;
  const pendingToast = toast(`${esc(label)}: menunggu tanda tangan di MetaMask…`, "info", 0);
  try {
    const tx = await send();
    logActivity(label, tx.hash, "menunggu");
    const link = txUrl(tx.hash);
    pendingToast.innerHTML = `${esc(label)}: menunggu konfirmasi blok… ${link ? `<a href="${link}" target="_blank" rel="noopener">lihat tx</a>` : ""}`;
    const receipt = await tx.wait();
    logActivity(label, tx.hash, receipt.status === 1 ? "berhasil" : "gagal");
    pendingToast.remove();
    toast(`${esc(label)} berhasil ✓ ${link ? `<a href="${link}" target="_blank" rel="noopener">Etherscan</a>` : ""}`, "success");
    await refreshAll();
    return receipt;
  } catch (err) {
    pendingToast.remove();
    toast(humanError(err), "error", 9000);
    return null;
  } finally {
    state.busy = false;
  }
}

async function resolveCid(prefix, label) {
  const file = $(`#${prefix}File`)?.files?.[0];
  const pasted = $(`#${prefix}Cid`)?.value.trim();
  if (file) {
    const t = toast(`Mengunggah ${esc(label)} ke IPFS…`, "info", 0);
    try {
      const res = await uploadFile(file, `${prefix}-${Date.now()}-${file.name}`);
      t.remove();
      toast(`${esc(label)} tersimpan di IPFS: <span class="mono">${short(res.cid)}</span>`, "success", 4000);
      return res.cid;
    } catch (err) {
      t.remove();
      throw err;
    }
  }
  if (pasted) {
    if (!looksLikeCid(pasted)) throw new Error("Format CID tidak valid.");
    return pasted.replace(/^ipfs:\/\//, "");
  }
  throw new Error(`Pilih berkas ${label} atau tempel CID-nya.`);
}

function bindDealActions(container, deal) {
  container.querySelectorAll("[data-act]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const act = btn.dataset.act;
      if (act === "close") {
        $("#dealDialog").close();
        return;
      }
      if (!(await requireWallet())) return;
      const c = state.write;
      try {
        if (act === "ship") {
          const cid = await resolveCid("ship", "bukti kirim");
          await runTx(`Tandai dikirim #${deal.id}`, () => c.markShipped(deal.id, cid));
        } else if (act === "confirm") {
          await runTx(`Konfirmasi diterima #${deal.id}`, () => c.confirmReceived(deal.id));
        } else if (act === "dispute") {
          const cid = await resolveCid("dispute", "bukti sengketa");
          await runTx(`Ajukan sengketa #${deal.id}`, () => c.raiseDispute(deal.id, cid));
        } else if (act === "claim") {
          await runTx(`Klaim dana #${deal.id}`, () => c.claimPayment(deal.id));
        } else if (act === "cancel") {
          await runTx(`Batalkan #${deal.id}`, () => c.cancelDeal(deal.id));
        } else if (act === "resolve-seller") {
          await runTx(`Putusan: dana ke penjual #${deal.id}`, () => c.resolveDispute(deal.id, true));
        } else if (act === "resolve-buyer") {
          await runTx(`Putusan: refund pembeli #${deal.id}`, () => c.resolveDispute(deal.id, false));
        }
      } catch (err) {
        toast(humanError(err), "error");
      }
    });
  });
}

function setProgress(steps) {
  const ol = $("#createProgress");
  ol.classList.remove("hidden");
  ol.innerHTML = steps.map((s) => `<li class="${s.state || ""}">${s.text}</li>`).join("");
}

async function onCreate(event) {
  event.preventDefault();
  if (!(await requireWallet())) return;

  const seller = $("#sellerInput").value.trim();
  const title = $("#titleInput").value.trim();
  const description = $("#descInput").value.trim();
  const amountStr = $("#amountInput").value.trim();
  const days = Number($("#windowInput").value);
  const file = $("#itemFileInput").files[0];

  // Validasi sisi klien (kontrak tetap memvalidasi ulang di on-chain)
  $$("#createForm input").forEach((i) => i.classList.remove("invalid"));
  if (!ethers.isAddress(seller)) {
    $("#sellerInput").classList.add("invalid");
    return toast("Alamat penjual tidak valid.", "error");
  }
  if (same(seller, state.account)) {
    $("#sellerInput").classList.add("invalid");
    return toast(ERROR_MESSAGES.SelfDeal, "error");
  }
  if (!title || new TextEncoder().encode(title).length > 100) {
    $("#titleInput").classList.add("invalid");
    return toast(ERROR_MESSAGES.InvalidTitle, "error");
  }
  let value;
  try {
    value = ethers.parseEther(amountStr || "0");
  } catch {
    value = 0n;
  }
  if (value <= 0n) {
    $("#amountInput").classList.add("invalid");
    return toast(ERROR_MESSAGES.ZeroAmount, "error");
  }

  const steps = [
    { text: file ? `Mengunggah ${esc(file.name)} ke IPFS` : "Tidak ada lampiran barang (dilewati)", state: file ? "doing" : "done" },
    { text: "Mengunggah metadata transaksi (JSON) ke IPFS" },
    { text: "Menandatangani transaksi createDeal di MetaMask" },
    { text: "Menunggu konfirmasi blok" },
  ];
  setProgress(steps);
  $("#createBtn").disabled = true;
  try {
    let attachment = null;
    if (file) {
      const up = await uploadFile(file, `barang-${Date.now()}-${file.name}`);
      attachment = { cid: up.cid, name: file.name, type: file.type, size: file.size };
      steps[0] = { text: `Lampiran tersimpan di IPFS · <span class="mono">${short(up.cid)}</span>`, state: "done" };
    }
    steps[1].state = "doing";
    setProgress(steps);

    const metadata = {
      schema: "rekberchain/deal-metadata@1",
      name: title,
      title,
      description,
      image: attachment && attachment.type.startsWith("image/") ? `ipfs://${attachment.cid}` : undefined,
      attachment,
      amountEth: ethers.formatEther(value),
      buyer: state.account,
      seller: ethers.getAddress(seller),
      shipWindowDays: days,
      chainId: CONTRACT.chainId,
      contract: CONTRACT.address,
      createdAt: new Date().toISOString(),
    };
    const meta = await uploadJson(metadata, `metadata-${Date.now()}.json`);
    steps[1] = { text: `Metadata tersimpan di IPFS · <span class="mono">${short(meta.cid)}</span>`, state: "done" };
    steps[2].state = "doing";
    setProgress(steps);

    const receipt = await runTx("Buat rekber", async () => {
      const tx = await state.write.createDeal(ethers.getAddress(seller), title, meta.cid, days * DAY, { value });
      steps[2].state = "done";
      steps[3].state = "doing";
      setProgress(steps);
      return tx;
    });
    if (!receipt) throw new Error("Transaksi tidak selesai");

    const created = receipt.logs
      .map((log) => {
        try {
          return iface.parseLog(log);
        } catch {
          return null;
        }
      })
      .find((ev) => ev?.name === "DealCreated");
    const newId = created ? Number(created.args.id) : null;
    steps[3] = { text: `Tercatat di blok #${receipt.blockNumber}${newId ? ` sebagai transaksi #${newId}` : ""}`, state: "done" };
    setProgress(steps);
    $("#createForm").reset();
    updateFeePreview();
    if (newId) {
      switchTab("mine");
      await openDeal(newId);
    }
  } catch (err) {
    const idx = steps.findIndex((s) => s.state === "doing");
    if (idx >= 0) steps[idx].state = "fail";
    setProgress(steps);
    if (err.message !== "Transaksi tidak selesai") toast(humanError(err), "error", 9000);
  } finally {
    $("#createBtn").disabled = Boolean(state.info?.paused);
  }
}

function updateFeePreview() {
  const el = $("#feePreview");
  const fee = state.info?.fee ?? 0;
  let value = 0n;
  try {
    value = ethers.parseEther($("#amountInput").value || "0");
  } catch {
    value = 0n;
  }
  if (value <= 0n) {
    el.textContent = state.info ? `Biaya layanan ${fee / 100}% dipotong dari dana penjual saat transaksi selesai. Refund ke pembeli tanpa potongan.` : "";
    return;
  }
  const feeWei = (value * BigInt(fee)) / 10000n;
  el.innerHTML = `Penjual menerima <b>${fmtEth(value - feeWei)}</b> setelah biaya layanan ${fee / 100}% (${fmtEth(feeWei)}). Jika dibatalkan/refund, dana kembali utuh.`;
}

// ---------------------------------------------------------------------------
// UI binding
// ---------------------------------------------------------------------------
function switchTab(name) {
  $$(".tab").forEach((t) => {
    const active = t.dataset.tab === name;
    t.classList.toggle("active", active);
    t.setAttribute("aria-selected", String(active));
  });
  $$(".panel").forEach((p) => p.classList.toggle("active", p.id === `panel-${name}`));
}

function bindUI() {
  $("#connectBtn").addEventListener("click", () => (state.account ? navigator.clipboard?.writeText(state.account).then(() => toast("Alamat disalin", "info", 2000)) : connect(true)));
  $$(".tab").forEach((t) => t.addEventListener("click", () => switchTab(t.dataset.tab)));
  $$(".chip").forEach((c) =>
    c.addEventListener("click", () => {
      $$(".chip").forEach((x) => x.classList.toggle("active", x === c));
      state.filter = c.dataset.filter;
      renderMyDeals();
    })
  );
  $("#createForm").addEventListener("submit", onCreate);
  $("#amountInput").addEventListener("input", updateFeePreview);

  const openFromList = (e) => {
    const card = e.target.closest(".deal");
    if (card) openDeal(Number(card.dataset.id));
  };
  $("#myDeals").addEventListener("click", openFromList);
  $("#disputeList").addEventListener("click", openFromList);
  $("#lookupResult").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-open]");
    if (btn) openDeal(Number(btn.dataset.open));
  });

  const dialog = $("#dealDialog");
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => (state.openDealId = null));

  $("#lookupForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.read) return toast("Kontrak belum tersedia.", "error");
    const id = Number($("#lookupInput").value);
    const box = $("#lookupResult");
    box.innerHTML = `<p class="empty">Membaca transaksi #${id} dari blockchain…</p>`;
    try {
      const deal = await getDeal(id);
      box.innerHTML = `<div class="card" style="margin-top:12px">${dealDetailHtml(deal, { inDialog: false }).replace(/<div class="actions">[\s\S]*$/, "")}
        <div class="row" style="margin-top:14px"><button class="btn" data-open="${deal.id}">Buka detail &amp; aksi</button></div></div>`;
      loadMetadataInto(box, deal);
    } catch (err) {
      box.innerHTML = `<p class="empty">${humanError(err)}</p>`;
    }
  });

  $("#withdrawBtn").addEventListener("click", async () => {
    if (!(await requireWallet())) return;
    await runTx("Tarik saldo", () => state.write.withdraw());
  });

  // --- Admin ---
  $("#feeForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!(await requireWallet())) return;
    await runTx("Ubah biaya layanan", () => state.write.setFeeBps(Number($("#feeInput").value)));
  });
  $("#arbiterForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!(await requireWallet())) return;
    const addr = $("#arbiterInput").value.trim();
    if (!ethers.isAddress(addr)) return toast("Alamat arbiter tidak valid.", "error");
    await runTx("Tambah arbiter", () => state.write.setArbiter(addr, true));
  });
  $("#removeArbiterBtn").addEventListener("click", async () => {
    if (!(await requireWallet())) return;
    const addr = $("#arbiterInput").value.trim();
    if (!ethers.isAddress(addr)) return toast("Alamat arbiter tidak valid.", "error");
    await runTx("Cabut arbiter", () => state.write.setArbiter(addr, false));
  });
  $("#pauseBtn").addEventListener("click", async () => {
    if (!(await requireWallet())) return;
    await runTx(state.info.paused ? "Unpause kontrak" : "Pause kontrak", () =>
      state.info.paused ? state.write.unpause() : state.write.pause()
    );
  });
  $("#withdrawFeesBtn").addEventListener("click", async () => {
    if (!(await requireWallet())) return;
    await runTx("Tarik biaya layanan", () => state.write.withdrawFees(state.account));
  });
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
async function init() {
  bindUI();
  await initIpfs();

  const link = $("#contractLink");
  if (HAS_CONTRACT) {
    link.textContent = short(CONTRACT.address);
    link.title = CONTRACT.address;
    link.href = addrUrl(CONTRACT.address) || "#";
  }

  state.readProvider = new ethers.JsonRpcProvider(NET.readRpcUrl, CONTRACT.chainId, { staticNetwork: true });
  setupContracts();
  renderWallet();

  if (!HAS_CONTRACT) {
    showBanner("Alamat kontrak belum diatur. Jalankan <code>npm run deploy:sepolia</code> agar frontend/js/contract-config.js terisi otomatis.", "warn");
  }

  if (window.ethereum) {
    window.ethereum.on?.("accountsChanged", (accounts) => {
      if (!accounts.length) location.reload();
      else connect(false);
    });
    window.ethereum.on?.("chainChanged", () => location.reload());
    await connect(false); // sambung ulang otomatis bila situs sudah pernah diizinkan
  } else if (HAS_CONTRACT) {
    showBanner('MetaMask tidak terdeteksi. Data tetap dapat dibaca; untuk bertransaksi pasang <a href="https://metamask.io/download/" target="_blank" rel="noopener">MetaMask</a>.', "info");
  }

  await refreshAll();
  setInterval(() => {
    if (!document.hidden && !state.busy) refreshAll();
  }, 20000);
}

init();
