// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IRekber {
    function markShipped(uint256 id, string calldata shippingCid) external;
    function withdraw() external;
}

/**
 * @title  RejectingReceiver — HANYA UNTUK PENGUJIAN. JANGAN DI-DEPLOY.
 * @notice Penjual berupa kontrak yang selalu menolak ETH. Dipakai untuk membuktikan bahwa
 *         pola pull payment membuat kegagalan satu penerima tidak mengganggu pengguna lain.
 */
contract RejectingReceiver {
    IRekber public immutable escrow;

    constructor(address escrow_) {
        escrow = IRekber(escrow_);
    }

    function ship(uint256 id, string calldata cid) external {
        escrow.markShipped(id, cid);
    }

    function pull() external {
        escrow.withdraw();
    }

    receive() external payable {
        revert("RejectingReceiver: menolak ETH");
    }
}
