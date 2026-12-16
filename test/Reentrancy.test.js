const { expect } = require("chai");
const { ethers } = require("hardhat");

/**
 * Pengujian keamanan: membandingkan kontrak yang rentan Reentrancy (VulnerableBank)
 * dengan RekberEscrow yang menerapkan Checks-Effects-Interactions + ReentrancyGuard.
 */
describe("Keamanan: Reentrancy Attack", function () {
  const DAY = 24 * 60 * 60;

  it("BUKTI MASALAH: VulnerableBank berhasil dikuras oleh penyerang", async function () {
    const [, victim1, victim2, attackerEOA] = await ethers.getSigners();
    const bank = await (await ethers.getContractFactory("VulnerableBank")).deploy();
    await bank.connect(victim1).deposit({ value: ethers.parseEther("3") });
    await bank.connect(victim2).deposit({ value: ethers.parseEther("2") });

    const attacker = await (await ethers.getContractFactory("ReentrancyAttacker"))
      .connect(attackerEOA)
      .deploy(await bank.getAddress());
    await attacker.connect(attackerEOA).attackVulnerable({ value: ethers.parseEther("1") });

    // Penyerang menyetor 1 ETH tetapi membawa pulang 6 ETH (dana korban ikut terkuras).
    expect(await ethers.provider.getBalance(await bank.getAddress())).to.equal(0);
    expect(await ethers.provider.getBalance(await attacker.getAddress())).to.equal(ethers.parseEther("6"));
    expect(await attacker.successfulReentries()).to.be.greaterThan(0);
  });

  it("MITIGASI: RekberEscrow menolak panggilan ulang withdraw()", async function () {
    const [owner, buyer, buyer2, honestSeller] = await ethers.getSigners();
    const escrow = await (await ethers.getContractFactory("RekberEscrow")).deploy(owner.address, 100, 3 * DAY);
    const attacker = await (await ethers.getContractFactory("ReentrancyAttacker")).deploy(await escrow.getAddress());
    const attackerAddr = await attacker.getAddress();

    // Transaksi 1: penyerang berperan sebagai penjual.
    await escrow.connect(buyer).createDeal(attackerAddr, "Barang A", "bafy-meta-a", DAY, { value: ethers.parseEther("1") });
    // Transaksi 2: milik pengguna lain yang jujur (dana yang ingin dicuri penyerang).
    await escrow.connect(buyer2).createDeal(honestSeller.address, "Barang B", "bafy-meta-b", DAY, { value: ethers.parseEther("5") });

    await attacker.shipAsSeller(1, "bafy-ship-a");
    await escrow.connect(buyer).confirmReceived(1);

    const entitled = await escrow.pendingWithdrawals(attackerAddr); // 0.99 ETH (setelah fee 1%)
    await attacker.attackRekber();

    // Penyerang hanya menerima haknya satu kali; semua percobaan masuk ulang diblokir.
    expect(await ethers.provider.getBalance(attackerAddr)).to.equal(entitled);
    expect(await attacker.successfulReentries()).to.equal(0);
    expect(await attacker.blockedReentries()).to.be.greaterThan(0);

    // Dana transaksi lain tetap utuh dan kontrak tetap solvent.
    const balance = await ethers.provider.getBalance(await escrow.getAddress());
    expect(balance).to.equal(
      (await escrow.totalEscrowed()) + (await escrow.totalPendingWithdrawals()) + (await escrow.accruedFees())
    );
    expect(await escrow.totalEscrowed()).to.equal(ethers.parseEther("5"));
  });

  it("PULL PAYMENT: penerima yang menolak ETH tidak mengganggu pengguna lain", async function () {
    const [owner, buyer, buyer2, honestSeller] = await ethers.getSigners();
    const escrow = await (await ethers.getContractFactory("RekberEscrow")).deploy(owner.address, 100, 3 * DAY);
    const bad = await (await ethers.getContractFactory("RejectingReceiver")).deploy(await escrow.getAddress());

    await escrow.connect(buyer).createDeal(await bad.getAddress(), "Barang A", "bafy-a", DAY, { value: ethers.parseEther("1") });
    await escrow.connect(buyer2).createDeal(honestSeller.address, "Barang B", "bafy-b", DAY, { value: ethers.parseEther("1") });
    await bad.ship(1, "bafy-ship-a");
    await escrow.connect(honestSeller).markShipped(2, "bafy-ship-b");
    await escrow.connect(buyer).confirmReceived(1);
    await escrow.connect(buyer2).confirmReceived(2);

    // Penarikan oleh kontrak penolak gagal dan seluruh perubahan state dibatalkan...
    await expect(bad.pull()).to.be.revertedWithCustomError(escrow, "TransferFailed");
    expect(await escrow.pendingWithdrawals(await bad.getAddress())).to.equal(ethers.parseEther("0.99"));
    // ...tetapi penjual lain tetap bisa menarik dananya.
    await expect(escrow.connect(honestSeller).withdraw()).to.changeEtherBalance(honestSeller, ethers.parseEther("0.99"));
  });
});
