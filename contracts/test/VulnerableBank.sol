// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title  VulnerableBank — HANYA UNTUK DEMONSTRASI PENGUJIAN. JANGAN DI-DEPLOY.
 * @notice Contoh kontrak yang SENGAJA rentan Reentrancy: ETH dikirim (Interaction)
 *         sebelum saldo di-nol-kan (Effect). Dipakai di test/Reentrancy.test.js untuk
 *         membandingkan dengan RekberEscrow yang menerapkan Checks-Effects-Interactions.
 */
contract VulnerableBank {
    mapping(address => uint256) public balances;

    function deposit() external payable {
        balances[msg.sender] += msg.value;
    }

    function withdraw() external {
        uint256 amount = balances[msg.sender];
        require(amount > 0, "VulnerableBank: saldo kosong");

        // SALAH: interaksi eksternal dilakukan sebelum state diperbarui.
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "VulnerableBank: transfer gagal");

        balances[msg.sender] = 0; // terlambat — penyerang sudah masuk ulang
    }
}
