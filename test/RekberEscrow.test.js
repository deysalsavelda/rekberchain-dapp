const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");

const DAY = 24 * 60 * 60;
const FEE_BPS = 100; // 1%
const REVIEW_PERIOD = 3 * DAY;
const Status = { Funded: 0, Shipped: 1, Completed: 2, Disputed: 3, Refunded: 4, Cancelled: 5 };

const META_CID = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";
const SHIP_CID = "bafkreidivzimqfqtoqxkrpge6bjyhlvxqs3rhe73owtmdulaxr5do5in7u";
const DISPUTE_CID = "bafkreiem4twkqzsq2aj4shbycd4yvoj2cx72vezicletlhi7dijjciqpui";

describe("RekberEscrow", function () {
  async function deployFixture() {
    const [owner, buyer, seller, arbiter, stranger, buyer2] = await ethers.getSigners();
    const Escrow = await ethers.getContractFactory("RekberEscrow");
    const escrow = await Escrow.deploy(owner.address, FEE_BPS, REVIEW_PERIOD);
    await escrow.waitForDeployment();
    await escrow.connect(owner).setArbiter(arbiter.address, true);
    return { escrow, owner, buyer, seller, arbiter, stranger, buyer2 };
  }

  async function fundedDealFixture() {
    const ctx = await deployFixture();
    const amount = ethers.parseEther("1");
    await ctx.escrow
      .connect(ctx.buyer)
      .createDeal(ctx.seller.address, "Laptop bekas ThinkPad T480", META_CID, 3 * DAY, { value: amount });
    return { ...ctx, id: 1n, amount };
  }

  async function shippedDealFixture() {
    const ctx = await fundedDealFixture();
    await ctx.escrow.connect(ctx.seller).markShipped(ctx.id, SHIP_CID);
    return ctx;
  }

  async function expectSolvent(escrow) {
    const balance = await ethers.provider.getBalance(await escrow.getAddress());
    const accounted =
      (await escrow.totalEscrowed()) + (await escrow.totalPendingWithdrawals()) + (await escrow.accruedFees());
    expect(balance).to.equal(accounted);
  }

  describe("Deployment", function () {
    it("menyimpan owner, fee, masa pemeriksaan, dan menjadikan owner sebagai arbiter", async function () {
      const { escrow, owner, arbiter } = await loadFixture(deployFixture);
      expect(await escrow.owner()).to.equal(owner.address);
      expect(await escrow.feeBps()).to.equal(FEE_BPS);
      expect(await escrow.reviewPeriod()).to.equal(REVIEW_PERIOD);
      expect(await escrow.isArbiter(owner.address)).to.equal(true);
      expect(await escrow.isArbiter(arbiter.address)).to.equal(true);
      expect(await escrow.dealCount()).to.equal(0);
    });

    it("menolak fee awal di atas 5% (custom error FeeTooHigh)", async function () {
      const [owner] = await ethers.getSigners();
      const Escrow = await ethers.getContractFactory("RekberEscrow");
      await expect(Escrow.deploy(owner.address, 501, REVIEW_PERIOD))
        .to.be.revertedWithCustomError(Escrow, "FeeTooHigh")
        .withArgs(501);
    });

    it("menolak masa pemeriksaan di luar 1 jam - 30 hari (require dengan pesan)", async function () {
      const [owner] = await ethers.getSigners();
      const Escrow = await ethers.getContractFactory("RekberEscrow");
      await expect(Escrow.deploy(owner.address, FEE_BPS, 60)).to.be.revertedWith(
        "RekberEscrow: masa pemeriksaan harus 1 jam - 30 hari"
      );
    });
  });

  describe("createDeal (transaksi write + payable)", function () {
    it("mengunci dana, menyimpan struct, dan memancarkan event DealCreated", async function () {
      const { escrow, buyer, seller } = await loadFixture(deployFixture);
      const amount = ethers.parseEther("0.5");
      const tx = escrow.connect(buyer).createDeal(seller.address, "Kamera mirrorless", META_CID, 2 * DAY, { value: amount });

      await expect(tx).to.emit(escrow, "DealCreated");
      await expect(tx).to.changeEtherBalances([buyer, escrow], [-amount, amount]);

      const deal = await escrow.getDeal(1);
      expect(deal.buyer).to.equal(buyer.address);
      expect(deal.seller).to.equal(seller.address);
      expect(deal.amount).to.equal(amount);
      expect(deal.status).to.equal(Status.Funded);
      expect(deal.metadataCid).to.equal(META_CID);
      expect(deal.feeBps).to.equal(FEE_BPS);
      expect(deal.shipDeadline - deal.createdAt).to.equal(2 * DAY);
      expect(await escrow.getDealIdsOf(buyer.address)).to.deep.equal([1n]);
      expect(await escrow.getDealIdsOf(seller.address)).to.deep.equal([1n]);
      expect(await escrow.totalEscrowed()).to.equal(amount);
    });

    it("memvalidasi input dengan custom error", async function () {
      const { escrow, buyer, seller } = await loadFixture(deployFixture);
      const v = { value: ethers.parseEther("0.1") };
      const c = escrow.connect(buyer);
      await expect(c.createDeal(ethers.ZeroAddress, "Barang", META_CID, DAY, v)).to.be.revertedWithCustomError(escrow, "ZeroAddress");
      await expect(c.createDeal(buyer.address, "Barang", META_CID, DAY, v)).to.be.revertedWithCustomError(escrow, "SelfDeal");
      await expect(c.createDeal(seller.address, "Barang", META_CID, DAY)).to.be.revertedWithCustomError(escrow, "ZeroAmount");
      await expect(c.createDeal(seller.address, "", META_CID, DAY, v)).to.be.revertedWithCustomError(escrow, "InvalidTitle");
      await expect(c.createDeal(seller.address, "x".repeat(101), META_CID, DAY, v)).to.be.revertedWithCustomError(escrow, "InvalidTitle");
      await expect(c.createDeal(seller.address, "Barang", "", DAY, v)).to.be.revertedWithCustomError(escrow, "EmptyCid");
      await expect(c.createDeal(seller.address, "Barang", META_CID, 60, v))
        .to.be.revertedWithCustomError(escrow, "InvalidShipWindow")
        .withArgs(60);
      await expect(c.createDeal(seller.address, "Barang", META_CID, 31 * DAY, v)).to.be.revertedWithCustomError(escrow, "InvalidShipWindow");
    });

    it("tidak bisa membuat transaksi baru saat kontrak di-pause", async function () {
      const { escrow, owner, buyer, seller } = await loadFixture(deployFixture);
      await escrow.connect(owner).pause();
      await expect(
        escrow.connect(buyer).createDeal(seller.address, "Barang", META_CID, DAY, { value: 1n })
      ).to.be.revertedWithCustomError(escrow, "EnforcedPause");
      await escrow.connect(owner).unpause();
      await expect(escrow.connect(buyer).createDeal(seller.address, "Barang", META_CID, DAY, { value: 1n })).to.emit(
        escrow,
        "DealCreated"
      );
    });
  });

  describe("markShipped", function () {
    it("hanya penjual yang dapat mengunggah bukti kirim", async function () {
      const { escrow, buyer, stranger, id } = await loadFixture(fundedDealFixture);
      await expect(escrow.connect(buyer).markShipped(id, SHIP_CID)).to.be.revertedWithCustomError(escrow, "NotSeller");
      await expect(escrow.connect(stranger).markShipped(id, SHIP_CID)).to.be.revertedWithCustomError(escrow, "NotSeller");
    });

    it("mengubah status menjadi Shipped dan menyimpan CID bukti kirim", async function () {
      const { escrow, seller, id } = await loadFixture(fundedDealFixture);
      await expect(escrow.connect(seller).markShipped(id, SHIP_CID)).to.emit(escrow, "DealShipped");
      const deal = await escrow.getDeal(id);
      expect(deal.status).to.equal(Status.Shipped);
      expect(deal.shippingCid).to.equal(SHIP_CID);
      expect(await escrow.reviewEndsAt(id)).to.equal(deal.shippedAt + BigInt(REVIEW_PERIOD));
    });

    it("menolak bukti kirim setelah batas waktu atau CID kosong", async function () {
      const { escrow, seller, id } = await loadFixture(fundedDealFixture);
      await expect(escrow.connect(seller).markShipped(id, "")).to.be.revertedWithCustomError(escrow, "EmptyCid");
      await time.increase(3 * DAY + 1);
      await expect(escrow.connect(seller).markShipped(id, SHIP_CID)).to.be.revertedWithCustomError(escrow, "ShipDeadlinePassed");
    });

    it("menolak ID transaksi yang tidak ada", async function () {
      const { escrow, seller } = await loadFixture(fundedDealFixture);
      await expect(escrow.connect(seller).markShipped(99, SHIP_CID))
        .to.be.revertedWithCustomError(escrow, "DealNotFound")
        .withArgs(99);
    });
  });

  describe("confirmReceived & withdraw (pull payment)", function () {
    it("mengalokasikan dana ke penjual dikurangi fee 1%", async function () {
      const { escrow, buyer, seller, id, amount } = await loadFixture(shippedDealFixture);
      const fee = (amount * BigInt(FEE_BPS)) / 10000n;
      await expect(escrow.connect(buyer).confirmReceived(id))
        .to.emit(escrow, "DealCompleted")
        .withArgs(id, amount - fee, fee);

      expect((await escrow.getDeal(id)).status).to.equal(Status.Completed);
      expect(await escrow.pendingWithdrawals(seller.address)).to.equal(amount - fee);
      expect(await escrow.accruedFees()).to.equal(fee);
      expect(await escrow.totalEscrowed()).to.equal(0);
      await expectSolvent(escrow);
    });

    it("penjual menarik dana; saldo internal di-nol-kan", async function () {
      const { escrow, buyer, seller, id, amount } = await loadFixture(shippedDealFixture);
      await escrow.connect(buyer).confirmReceived(id);
      const sellerAmount = amount - (amount * BigInt(FEE_BPS)) / 10000n;

      await expect(escrow.connect(seller).withdraw()).to.changeEtherBalances([seller, escrow], [sellerAmount, -sellerAmount]);
      expect(await escrow.pendingWithdrawals(seller.address)).to.equal(0);
      await expect(escrow.connect(seller).withdraw()).to.be.revertedWithCustomError(escrow, "NothingToWithdraw");
      await expectSolvent(escrow);
    });

    it("hanya pembeli yang boleh konfirmasi, dan hanya saat status Shipped", async function () {
      const { escrow, buyer, seller, stranger, id } = await loadFixture(fundedDealFixture);
      await expect(escrow.connect(buyer).confirmReceived(id))
        .to.be.revertedWithCustomError(escrow, "InvalidStatus")
        .withArgs(id, Status.Funded);
      await escrow.connect(seller).markShipped(id, SHIP_CID);
      await expect(escrow.connect(seller).confirmReceived(id)).to.be.revertedWithCustomError(escrow, "NotBuyer");
      await expect(escrow.connect(stranger).confirmReceived(id)).to.be.revertedWithCustomError(escrow, "NotBuyer");
    });
  });

  describe("claimPayment (pembeli tidak merespons)", function () {
    it("ditolak selama masa pemeriksaan, berhasil setelahnya", async function () {
      const { escrow, seller, id, amount } = await loadFixture(shippedDealFixture);
      await expect(escrow.connect(seller).claimPayment(id)).to.be.revertedWithCustomError(escrow, "ReviewPeriodActive");
      await time.increase(REVIEW_PERIOD + 1);
      await expect(escrow.connect(seller).claimPayment(id)).to.emit(escrow, "DealCompleted");
      expect(await escrow.pendingWithdrawals(seller.address)).to.equal(amount - (amount * BigInt(FEE_BPS)) / 10000n);
    });
  });

  describe("cancelDeal", function () {
    it("penjual boleh menolak pesanan kapan saja sebelum kirim; dana kembali penuh ke pembeli", async function () {
      const { escrow, buyer, seller, id, amount } = await loadFixture(fundedDealFixture);
      await expect(escrow.connect(seller).cancelDeal(id)).to.emit(escrow, "DealCancelled").withArgs(id, seller.address);
      expect((await escrow.getDeal(id)).status).to.equal(Status.Cancelled);
      expect(await escrow.pendingWithdrawals(buyer.address)).to.equal(amount);
      await expect(escrow.connect(buyer).withdraw()).to.changeEtherBalance(buyer, amount);
      await expectSolvent(escrow);
    });

    it("pembeli hanya boleh membatalkan setelah batas waktu kirim lewat", async function () {
      const { escrow, buyer, id } = await loadFixture(fundedDealFixture);
      await expect(escrow.connect(buyer).cancelDeal(id)).to.be.revertedWithCustomError(escrow, "ShipDeadlineNotReached");
      await time.increase(3 * DAY + 1);
      await expect(escrow.connect(buyer).cancelDeal(id)).to.emit(escrow, "DealCancelled");
    });

    it("pihak luar tidak bisa membatalkan; transaksi yang sudah dikirim tidak bisa dibatalkan", async function () {
      const { escrow, seller, stranger, id } = await loadFixture(fundedDealFixture);
      await expect(escrow.connect(stranger).cancelDeal(id)).to.be.revertedWithCustomError(escrow, "NotParty");
      await escrow.connect(seller).markShipped(id, SHIP_CID);
      await expect(escrow.connect(seller).cancelDeal(id)).to.be.revertedWithCustomError(escrow, "InvalidStatus");
    });
  });

  describe("Sengketa & arbiter", function () {
    it("pembeli mengajukan sengketa dengan bukti IPFS selama masa pemeriksaan", async function () {
      const { escrow, buyer, id } = await loadFixture(shippedDealFixture);
      await expect(escrow.connect(buyer).raiseDispute(id, DISPUTE_CID)).to.emit(escrow, "DisputeRaised").withArgs(id, DISPUTE_CID);
      const deal = await escrow.getDeal(id);
      expect(deal.status).to.equal(Status.Disputed);
      expect(deal.disputeCid).to.equal(DISPUTE_CID);
    });

    it("sengketa ditolak setelah masa pemeriksaan habis", async function () {
      const { escrow, buyer, id } = await loadFixture(shippedDealFixture);
      await time.increase(REVIEW_PERIOD + 1);
      await expect(escrow.connect(buyer).raiseDispute(id, DISPUTE_CID)).to.be.revertedWithCustomError(escrow, "ReviewPeriodEnded");
    });

    it("arbiter mengembalikan dana ke pembeli (Refunded, tanpa fee)", async function () {
      const { escrow, buyer, arbiter, id, amount } = await loadFixture(shippedDealFixture);
      await escrow.connect(buyer).raiseDispute(id, DISPUTE_CID);
      await expect(escrow.connect(arbiter).resolveDispute(id, false))
        .to.emit(escrow, "DisputeResolved")
        .withArgs(id, arbiter.address, false);
      expect((await escrow.getDeal(id)).status).to.equal(Status.Refunded);
      expect(await escrow.pendingWithdrawals(buyer.address)).to.equal(amount);
      expect(await escrow.accruedFees()).to.equal(0);
      await expectSolvent(escrow);
    });

    it("arbiter meneruskan dana ke penjual (Completed, dengan fee)", async function () {
      const { escrow, buyer, seller, arbiter, id, amount } = await loadFixture(shippedDealFixture);
      await escrow.connect(buyer).raiseDispute(id, DISPUTE_CID);
      await escrow.connect(arbiter).resolveDispute(id, true);
      expect((await escrow.getDeal(id)).status).to.equal(Status.Completed);
      expect(await escrow.pendingWithdrawals(seller.address)).to.equal(amount - (amount * BigInt(FEE_BPS)) / 10000n);
    });

    it("non-arbiter dan arbiter yang terlibat sebagai pihak tidak boleh memutus", async function () {
      const { escrow, owner, buyer, seller, stranger, id } = await loadFixture(shippedDealFixture);
      await escrow.connect(buyer).raiseDispute(id, DISPUTE_CID);
      await expect(escrow.connect(stranger).resolveDispute(id, true)).to.be.revertedWithCustomError(escrow, "NotArbiter");
      // Penjual dijadikan arbiter: tetap tidak boleh memutus perkaranya sendiri.
      await escrow.connect(owner).setArbiter(seller.address, true);
      await expect(escrow.connect(seller).resolveDispute(id, true)).to.be.revertedWithCustomError(escrow, "ArbiterIsParty");
    });
  });

  describe("Administrasi (onlyOwner)", function () {
    it("fee hanya bisa diubah owner, maksimal 5%, dan tidak berlaku surut", async function () {
      const { escrow, owner, buyer, seller, stranger, id, amount } = await loadFixture(shippedDealFixture);
      await expect(escrow.connect(stranger).setFeeBps(200))
        .to.be.revertedWithCustomError(escrow, "OwnableUnauthorizedAccount")
        .withArgs(stranger.address);
      await expect(escrow.connect(owner).setFeeBps(501)).to.be.revertedWithCustomError(escrow, "FeeTooHigh");
      await expect(escrow.connect(owner).setFeeBps(200)).to.emit(escrow, "FeeUpdated").withArgs(FEE_BPS, 200);

      // Transaksi lama tetap memakai fee 1% yang berlaku saat dibuat.
      await escrow.connect(buyer).confirmReceived(id);
      expect(await escrow.pendingWithdrawals(seller.address)).to.equal(amount - (amount * 100n) / 10000n);
    });

    it("owner menarik fee yang terkumpul; pihak lain ditolak", async function () {
      const { escrow, owner, buyer, stranger, id, amount } = await loadFixture(shippedDealFixture);
      await escrow.connect(buyer).confirmReceived(id);
      const fee = (amount * BigInt(FEE_BPS)) / 10000n;
      await expect(escrow.connect(stranger).withdrawFees(stranger.address)).to.be.revertedWithCustomError(
        escrow,
        "OwnableUnauthorizedAccount"
      );
      await expect(escrow.connect(owner).withdrawFees(ethers.ZeroAddress)).to.be.revertedWithCustomError(escrow, "ZeroAddress");
      await expect(escrow.connect(owner).withdrawFees(owner.address)).to.changeEtherBalance(owner, fee);
      expect(await escrow.accruedFees()).to.equal(0);
      await expect(escrow.connect(owner).withdrawFees(owner.address)).to.be.revertedWithCustomError(escrow, "NothingToWithdraw");
    });

    it("pengelolaan arbiter dan pause hanya untuk owner", async function () {
      const { escrow, stranger } = await loadFixture(deployFixture);
      await expect(escrow.connect(stranger).setArbiter(stranger.address, true)).to.be.revertedWithCustomError(
        escrow,
        "OwnableUnauthorizedAccount"
      );
      await expect(escrow.connect(stranger).pause()).to.be.revertedWithCustomError(escrow, "OwnableUnauthorizedAccount");
    });

    it("withdraw tetap bisa dilakukan saat kontrak di-pause (dana pengguna tidak terkunci)", async function () {
      const { escrow, owner, buyer, seller, id } = await loadFixture(shippedDealFixture);
      await escrow.connect(buyer).confirmReceived(id);
      await escrow.connect(owner).pause();
      await expect(escrow.connect(seller).withdraw()).to.emit(escrow, "Withdrawn");
    });

    it("kepemilikan berpindah dua langkah (Ownable2Step)", async function () {
      const { escrow, owner, stranger } = await loadFixture(deployFixture);
      await escrow.connect(owner).transferOwnership(stranger.address);
      expect(await escrow.owner()).to.equal(owner.address);
      expect(await escrow.pendingOwner()).to.equal(stranger.address);
      await escrow.connect(stranger).acceptOwnership();
      expect(await escrow.owner()).to.equal(stranger.address);
    });
  });

  describe("Fungsi baca (read)", function () {
    it("getDeals mengembalikan data berhalaman", async function () {
      const { escrow, buyer, buyer2, seller } = await loadFixture(deployFixture);
      for (let i = 0; i < 3; i++) {
        await escrow.connect(i % 2 ? buyer2 : buyer).createDeal(seller.address, `Barang ${i + 1}`, META_CID, DAY, { value: 1000n });
      }
      const page = await escrow.getDeals(1, 5);
      expect(page.length).to.equal(2);
      expect(page[0].id).to.equal(2n);
      expect(page[1].title).to.equal("Barang 3");
      expect((await escrow.getDeals(5, 5)).length).to.equal(0);
      expect((await escrow.getDeals(0, ethers.MaxUint256)).length).to.equal(3);
      expect(await escrow.getDealIdsOf(seller.address)).to.deep.equal([1n, 2n, 3n]);
    });

    it("validasi tambahan: arbiter nol, ID tidak ada, reviewEndsAt sebelum kirim", async function () {
      const { escrow, owner, id } = await loadFixture(fundedDealFixture);
      await expect(escrow.connect(owner).setArbiter(ethers.ZeroAddress, true)).to.be.revertedWithCustomError(escrow, "ZeroAddress");
      await expect(escrow.getDeal(0)).to.be.revertedWithCustomError(escrow, "DealNotFound").withArgs(0);
      await expect(escrow.getDeal(2)).to.be.revertedWithCustomError(escrow, "DealNotFound").withArgs(2);
      expect(await escrow.reviewEndsAt(id)).to.equal(0);
    });

    it("pembeli yang juga arbiter tetap tidak boleh memutus sengketanya sendiri", async function () {
      const { escrow, owner, buyer, seller, id } = await loadFixture(fundedDealFixture);
      await escrow.connect(seller).markShipped(id, SHIP_CID);
      await escrow.connect(buyer).raiseDispute(id, DISPUTE_CID);
      await escrow.connect(owner).setArbiter(buyer.address, true);
      await expect(escrow.connect(buyer).resolveDispute(id, false)).to.be.revertedWithCustomError(escrow, "ArbiterIsParty");
      await expect(escrow.connect(buyer).raiseDispute(id, "")).to.be.revertedWithCustomError(escrow, "InvalidStatus");
    });

    it("kontrak menolak ETH yang dikirim langsung tanpa createDeal", async function () {
      const { escrow, stranger } = await loadFixture(deployFixture);
      await expect(stranger.sendTransaction({ to: await escrow.getAddress(), value: 1n })).to.be.reverted;
    });
  });
});
