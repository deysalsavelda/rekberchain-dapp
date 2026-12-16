// Konfigurasi umum frontend RekberChain.
// Alamat kontrak & ABI ada di contract-config.js (ditulis otomatis oleh scripts/deploy.js).

export const NETWORKS = {
  11155111: {
    key: "sepolia",
    name: "Ethereum Sepolia",
    chainIdHex: "0xaa36a7",
    // RPC publik untuk MEMBACA data tanpa MetaMask (boleh diganti RPC Alchemy/Infura milik sendiri).
    readRpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
    explorer: "https://sepolia.etherscan.io",
    currency: { name: "Sepolia Ether", symbol: "SepoliaETH", decimals: 18 },
  },
  31337: {
    key: "localhost",
    name: "Hardhat Lokal",
    chainIdHex: "0x7a69",
    readRpcUrl: "http://127.0.0.1:8545",
    explorer: "",
    currency: { name: "Ether", symbol: "ETH", decimals: 18 },
  },
};

export const APP = {
  name: "RekberChain",
  uploadEndpoint: "/api/upload",
  configEndpoint: "/api/config",
  maxUploadMB: 5,
  // Dipakai bila /api/config tidak tersedia (mis. hosting statis tanpa fungsi serverless).
  fallbackGateways: ["https://gateway.pinata.cloud/ipfs/", "https://ipfs.io/ipfs/", "https://dweb.link/ipfs/"],
  dealsPageSize: 50,
};

// Status sesuai enum Status di RekberEscrow.sol
export const STATUS = [
  { key: "Funded", label: "Dana Terkunci", tone: "info" },
  { key: "Shipped", label: "Dikirim", tone: "warn" },
  { key: "Completed", label: "Selesai", tone: "ok" },
  { key: "Disputed", label: "Sengketa", tone: "danger" },
  { key: "Refunded", label: "Dikembalikan", tone: "muted" },
  { key: "Cancelled", label: "Dibatalkan", tone: "muted" },
];
