// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/**
 * @title  RekberEscrow
 * @author Deysalsa Velda Nabila (NIM 6726600023) — Sistem Informasi, UPS Tegal
 * @notice Rekening Bersama (escrow) terdesentralisasi untuk transaksi jual beli online.
 *         Dana pembeli dikunci di smart contract dan baru diteruskan ke penjual setelah
 *         pembeli mengonfirmasi barang diterima, masa pemeriksaan habis, atau arbiter
 *         memutus sengketa. Dokumen pendukung (detail barang, bukti kirim, bukti sengketa)
 *         disimpan di IPFS; kontrak hanya menyimpan CID-nya.
 *
 * Alur status:
 *   Funded ──markShipped──> Shipped ──confirmReceived / claimPayment──> Completed
 *     │                        └──raiseDispute──> Disputed ──resolveDispute──> Completed | Refunded
 *     └──cancelDeal──> Cancelled
 *
 * Keamanan:
 *   - Pola Checks-Effects-Interactions + ReentrancyGuard pada setiap fungsi yang mengirim ETH.
 *   - Pull payment: dana tidak pernah "didorong" otomatis; pihak yang berhak menarik sendiri
 *     lewat withdraw(), sehingga kegagalan satu penerima tidak mengunci alur transaksi lain.
 *   - Access control: Ownable2Step (owner), peran arbiter, serta modifier pembeli/penjual.
 *   - Pausable: owner dapat menghentikan pembuatan transaksi BARU saat darurat,
 *     tetapi penarikan dana dan penyelesaian transaksi berjalan tetap dibuka.
 */
contract RekberEscrow is Ownable2Step, ReentrancyGuard, Pausable {
    // ------------------------------------------------------------------
    // Tipe data
    // ------------------------------------------------------------------

    enum Status {
        Funded,     // 0: dana pembeli sudah dikunci, menunggu pengiriman
        Shipped,    // 1: penjual mengunggah bukti kirim, masa pemeriksaan berjalan
        Completed,  // 2: dana dialokasikan ke penjual
        Disputed,   // 3: pembeli mengajukan sengketa, menunggu arbiter
        Refunded,   // 4: arbiter mengembalikan dana ke pembeli
        Cancelled   // 5: dibatalkan sebelum dikirim, dana kembali ke pembeli
    }

    struct Deal {
        uint256 id;
        address buyer;
        address seller;
        uint256 amount;        // nilai transaksi dalam wei
        uint16 feeBps;         // biaya layanan yang berlaku saat transaksi dibuat (basis poin)
        uint64 createdAt;
        uint64 shipDeadline;   // batas waktu penjual mengirim barang
        uint64 shippedAt;      // waktu bukti kirim diunggah (0 jika belum)
        Status status;
        string title;          // nama barang/jasa singkat
        string metadataCid;    // CID IPFS: metadata JSON (deskripsi, foto barang, kesepakatan)
        string shippingCid;    // CID IPFS: bukti pengiriman (foto resi / PDF)
        string disputeCid;     // CID IPFS: bukti sengketa dari pembeli
    }

    // ------------------------------------------------------------------
    // Konstanta & state
    // ------------------------------------------------------------------

    uint16 public constant MAX_FEE_BPS = 500;          // biaya maksimal 5%
    uint16 public constant BPS_DENOMINATOR = 10_000;
    uint64 public constant MIN_SHIP_WINDOW = 1 days;
    uint64 public constant MAX_SHIP_WINDOW = 30 days;
    uint256 public constant MAX_TITLE_LENGTH = 100;

    /// @notice Lama masa pemeriksaan barang oleh pembeli setelah dikirim (detik).
    uint64 public immutable reviewPeriod;

    /// @notice Biaya layanan untuk transaksi baru, dalam basis poin (100 = 1%).
    uint16 public feeBps;

    uint256 public dealCount;               // jumlah transaksi (ID dimulai dari 1)
    uint256 public totalEscrowed;           // dana yang masih terkunci di transaksi aktif
    uint256 public totalPendingWithdrawals; // dana milik pengguna yang siap ditarik
    uint256 public accruedFees;             // biaya layanan yang belum ditarik owner

    mapping(uint256 => Deal) private _deals;
    mapping(address => uint256[]) private _dealIdsOf;
    mapping(address => uint256) public pendingWithdrawals;
    mapping(address => bool) public isArbiter;

    // ------------------------------------------------------------------
    // Events
    // ------------------------------------------------------------------

    event DealCreated(
        uint256 indexed id,
        address indexed buyer,
        address indexed seller,
        uint256 amount,
        string metadataCid,
        uint64 shipDeadline
    );
    event DealShipped(uint256 indexed id, string shippingCid, uint64 reviewEndsAt);
    event DealCompleted(uint256 indexed id, uint256 sellerAmount, uint256 fee);
    event DealCancelled(uint256 indexed id, address indexed cancelledBy);
    event DisputeRaised(uint256 indexed id, string disputeCid);
    event DisputeResolved(uint256 indexed id, address indexed arbiter, bool releasedToSeller);
    event Withdrawn(address indexed account, uint256 amount);
    event FeesWithdrawn(address indexed to, uint256 amount);
    event FeeUpdated(uint16 oldFeeBps, uint16 newFeeBps);
    event ArbiterUpdated(address indexed account, bool enabled);

    // ------------------------------------------------------------------
    // Custom errors (lebih hemat gas daripada string revert)
    // ------------------------------------------------------------------

    error ZeroAddress();
    error SelfDeal();
    error ZeroAmount();
    error InvalidTitle();
    error EmptyCid();
    error InvalidShipWindow(uint64 window);
    error DealNotFound(uint256 id);
    error NotBuyer(uint256 id);
    error NotSeller(uint256 id);
    error NotParty(uint256 id);
    error NotArbiter();
    error ArbiterIsParty(uint256 id);
    error InvalidStatus(uint256 id, Status current);
    error ShipDeadlinePassed(uint256 id);
    error ShipDeadlineNotReached(uint256 id, uint64 deadline);
    error ReviewPeriodActive(uint256 id, uint64 endsAt);
    error ReviewPeriodEnded(uint256 id);
    error NothingToWithdraw();
    error TransferFailed();
    error FeeTooHigh(uint16 requested);

    // ------------------------------------------------------------------
    // Modifiers (access control & validasi status)
    // ------------------------------------------------------------------

    modifier onlyArbiter() {
        if (!isArbiter[msg.sender]) revert NotArbiter();
        _;
    }

    modifier dealExists(uint256 id) {
        if (id == 0 || id > dealCount) revert DealNotFound(id);
        _;
    }

    modifier onlyBuyer(uint256 id) {
        if (_deals[id].buyer != msg.sender) revert NotBuyer(id);
        _;
    }

    modifier onlySeller(uint256 id) {
        if (_deals[id].seller != msg.sender) revert NotSeller(id);
        _;
    }

    modifier inStatus(uint256 id, Status expected) {
        Status current = _deals[id].status;
        if (current != expected) revert InvalidStatus(id, current);
        _;
    }

    // ------------------------------------------------------------------
    // Constructor
    // ------------------------------------------------------------------

    /**
     * @param initialOwner    alamat pengelola platform (sekaligus arbiter pertama)
     * @param initialFeeBps   biaya layanan awal dalam basis poin (maks. 500 = 5%)
     * @param reviewPeriod_   masa pemeriksaan barang oleh pembeli, dalam detik (1 jam – 30 hari)
     */
    constructor(address initialOwner, uint16 initialFeeBps, uint64 reviewPeriod_)
        Ownable(initialOwner)
    {
        if (initialFeeBps > MAX_FEE_BPS) revert FeeTooHigh(initialFeeBps);
        require(
            reviewPeriod_ >= 1 hours && reviewPeriod_ <= 30 days,
            "RekberEscrow: masa pemeriksaan harus 1 jam - 30 hari"
        );
        feeBps = initialFeeBps;
        reviewPeriod = reviewPeriod_;
        isArbiter[initialOwner] = true;
        emit ArbiterUpdated(initialOwner, true);
    }

    // ------------------------------------------------------------------
    // Fungsi utama alur transaksi
    // ------------------------------------------------------------------

    /**
     * @notice Pembeli membuat transaksi rekber sekaligus menyetor dana (msg.value).
     * @param seller       alamat dompet penjual
     * @param title        nama barang/jasa (1–100 byte)
     * @param metadataCid  CID IPFS metadata JSON transaksi
     * @param shipWindow   batas waktu pengiriman dalam detik (1–30 hari)
     * @return id          nomor transaksi baru
     */
    function createDeal(
        address seller,
        string calldata title,
        string calldata metadataCid,
        uint64 shipWindow
    ) external payable whenNotPaused returns (uint256 id) {
        // Checks
        if (seller == address(0)) revert ZeroAddress();
        if (seller == msg.sender) revert SelfDeal();
        if (msg.value == 0) revert ZeroAmount();
        uint256 titleLength = bytes(title).length;
        if (titleLength == 0 || titleLength > MAX_TITLE_LENGTH) revert InvalidTitle();
        if (bytes(metadataCid).length == 0) revert EmptyCid();
        if (shipWindow < MIN_SHIP_WINDOW || shipWindow > MAX_SHIP_WINDOW) {
            revert InvalidShipWindow(shipWindow);
        }

        // Effects
        id = ++dealCount;
        uint64 nowTs = uint64(block.timestamp);
        Deal storage d = _deals[id];
        d.id = id;
        d.buyer = msg.sender;
        d.seller = seller;
        d.amount = msg.value;
        d.feeBps = feeBps;
        d.createdAt = nowTs;
        d.shipDeadline = nowTs + shipWindow;
        d.status = Status.Funded;
        d.title = title;
        d.metadataCid = metadataCid;

        _dealIdsOf[msg.sender].push(id);
        _dealIdsOf[seller].push(id);
        totalEscrowed += msg.value;

        emit DealCreated(id, msg.sender, seller, msg.value, metadataCid, d.shipDeadline);
        // Tidak ada Interactions: dana cukup diterima lewat msg.value.
    }

    /// @notice Penjual mengunggah bukti pengiriman (CID IPFS) sebelum batas waktu kirim.
    function markShipped(uint256 id, string calldata shippingCid)
        external
        dealExists(id)
        onlySeller(id)
        inStatus(id, Status.Funded)
    {
        Deal storage d = _deals[id];
        if (block.timestamp > d.shipDeadline) revert ShipDeadlinePassed(id);
        if (bytes(shippingCid).length == 0) revert EmptyCid();

        d.shippingCid = shippingCid;
        d.shippedAt = uint64(block.timestamp);
        d.status = Status.Shipped;

        emit DealShipped(id, shippingCid, d.shippedAt + reviewPeriod);
    }

    /// @notice Pembeli mengonfirmasi barang diterima sesuai -> dana dialokasikan ke penjual.
    function confirmReceived(uint256 id)
        external
        dealExists(id)
        onlyBuyer(id)
        inStatus(id, Status.Shipped)
    {
        _releaseToSeller(_deals[id]);
    }

    /// @notice Penjual mengklaim dana jika pembeli diam sampai masa pemeriksaan habis.
    function claimPayment(uint256 id)
        external
        dealExists(id)
        onlySeller(id)
        inStatus(id, Status.Shipped)
    {
        Deal storage d = _deals[id];
        uint64 endsAt = d.shippedAt + reviewPeriod;
        if (block.timestamp <= endsAt) revert ReviewPeriodActive(id, endsAt);
        _releaseToSeller(d);
    }

    /**
     * @notice Membatalkan transaksi yang belum dikirim.
     *         - Penjual boleh membatalkan kapan saja (menolak pesanan).
     *         - Pembeli hanya boleh membatalkan setelah batas waktu kirim terlewati.
     */
    function cancelDeal(uint256 id) external dealExists(id) inStatus(id, Status.Funded) {
        Deal storage d = _deals[id];
        if (msg.sender == d.buyer) {
            if (block.timestamp <= d.shipDeadline) {
                revert ShipDeadlineNotReached(id, d.shipDeadline);
            }
        } else if (msg.sender != d.seller) {
            revert NotParty(id);
        }
        _refundToBuyer(d, Status.Cancelled);
        emit DealCancelled(id, msg.sender);
    }

    /// @notice Pembeli mengajukan sengketa beserta bukti (CID IPFS) selama masa pemeriksaan.
    function raiseDispute(uint256 id, string calldata disputeCid)
        external
        dealExists(id)
        onlyBuyer(id)
        inStatus(id, Status.Shipped)
    {
        Deal storage d = _deals[id];
        if (block.timestamp > d.shippedAt + reviewPeriod) revert ReviewPeriodEnded(id);
        if (bytes(disputeCid).length == 0) revert EmptyCid();

        d.disputeCid = disputeCid;
        d.status = Status.Disputed;
        emit DisputeRaised(id, disputeCid);
    }

    /// @notice Arbiter memutus sengketa: teruskan ke penjual atau kembalikan ke pembeli.
    function resolveDispute(uint256 id, bool releaseToSeller)
        external
        onlyArbiter
        dealExists(id)
        inStatus(id, Status.Disputed)
    {
        Deal storage d = _deals[id];
        if (msg.sender == d.buyer || msg.sender == d.seller) revert ArbiterIsParty(id);

        if (releaseToSeller) {
            _releaseToSeller(d);
        } else {
            _refundToBuyer(d, Status.Refunded);
        }
        emit DisputeResolved(id, msg.sender, releaseToSeller);
    }

    /**
     * @notice Menarik seluruh saldo milik pemanggil (pull payment).
     * @dev    Checks-Effects-Interactions: saldo di-nol-kan SEBELUM ETH dikirim,
     *         ditambah nonReentrant sebagai lapisan pertahanan kedua.
     *         Sengaja tidak memakai whenNotPaused agar dana pengguna tidak pernah terkunci.
     */
    function withdraw() external nonReentrant {
        // Checks
        uint256 amount = pendingWithdrawals[msg.sender];
        if (amount == 0) revert NothingToWithdraw();

        // Effects
        pendingWithdrawals[msg.sender] = 0;
        totalPendingWithdrawals -= amount;
        emit Withdrawn(msg.sender, amount);

        // Interactions
        (bool ok, ) = payable(msg.sender).call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    // ------------------------------------------------------------------
    // Fungsi administrasi (onlyOwner)
    // ------------------------------------------------------------------

    /// @notice Owner menarik biaya layanan yang terkumpul (CEI + nonReentrant).
    function withdrawFees(address payable to) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        uint256 amount = accruedFees;
        if (amount == 0) revert NothingToWithdraw();

        accruedFees = 0;
        emit FeesWithdrawn(to, amount);

        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    /// @notice Mengubah biaya layanan untuk transaksi BARU (transaksi lama tetap memakai fee lama).
    function setFeeBps(uint16 newFeeBps) external onlyOwner {
        if (newFeeBps > MAX_FEE_BPS) revert FeeTooHigh(newFeeBps);
        emit FeeUpdated(feeBps, newFeeBps);
        feeBps = newFeeBps;
    }

    function setArbiter(address account, bool enabled) external onlyOwner {
        if (account == address(0)) revert ZeroAddress();
        isArbiter[account] = enabled;
        emit ArbiterUpdated(account, enabled);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    // ------------------------------------------------------------------
    // Fungsi baca (view)
    // ------------------------------------------------------------------

    function getDeal(uint256 id) external view dealExists(id) returns (Deal memory) {
        return _deals[id];
    }

    /// @notice Daftar ID transaksi yang melibatkan `account` (sebagai pembeli atau penjual).
    function getDealIdsOf(address account) external view returns (uint256[] memory) {
        return _dealIdsOf[account];
    }

    /// @notice Membaca transaksi secara berhalaman (offset dimulai dari 0).
    function getDeals(uint256 offset, uint256 limit) external view returns (Deal[] memory page) {
        if (offset >= dealCount || limit == 0) return new Deal[](0);
        uint256 remaining = dealCount - offset;
        uint256 end = limit >= remaining ? dealCount : offset + limit;
        page = new Deal[](end - offset);
        for (uint256 i = 0; i < page.length; i++) {
            page[i] = _deals[offset + i + 1];
        }
    }

    /// @notice Waktu berakhirnya masa pemeriksaan (0 jika barang belum dikirim).
    function reviewEndsAt(uint256 id) external view dealExists(id) returns (uint64) {
        uint64 shippedAt = _deals[id].shippedAt;
        return shippedAt == 0 ? 0 : shippedAt + reviewPeriod;
    }

    // ------------------------------------------------------------------
    // Internal
    // ------------------------------------------------------------------

    /// @dev Mengalokasikan dana ke saldo penjual (dikurangi fee). Tidak ada transfer ETH di sini.
    function _releaseToSeller(Deal storage d) private {
        uint256 fee = (d.amount * d.feeBps) / BPS_DENOMINATOR;
        uint256 sellerAmount = d.amount - fee;

        d.status = Status.Completed;
        totalEscrowed -= d.amount;
        accruedFees += fee;
        pendingWithdrawals[d.seller] += sellerAmount;
        totalPendingWithdrawals += sellerAmount;

        emit DealCompleted(d.id, sellerAmount, fee);
    }

    /// @dev Mengembalikan seluruh dana ke saldo pembeli (tanpa fee).
    function _refundToBuyer(Deal storage d, Status newStatus) private {
        d.status = newStatus;
        totalEscrowed -= d.amount;
        pendingWithdrawals[d.buyer] += d.amount;
        totalPendingWithdrawals += d.amount;
    }
}
