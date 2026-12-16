require("@nomicfoundation/hardhat-toolbox");
require("dotenv").config({ quiet: true });

/**
 * Konfigurasi Hardhat — RekberChain DApp
 *
 * Variabel rahasia dibaca dari file .env (lihat .env.example).
 * JANGAN pernah meng-commit file .env ke GitHub.
 */
const {
  SEPOLIA_RPC_URL = "https://ethereum-sepolia-rpc.publicnode.com",
  PRIVATE_KEY = "",
  ETHERSCAN_API_KEY = "",
  REPORT_GAS,
} = process.env;

// Private key opsional: hanya dibutuhkan saat deploy ke Sepolia.
const sepoliaAccounts = PRIVATE_KEY
  ? [PRIVATE_KEY.startsWith("0x") ? PRIVATE_KEY : `0x${PRIVATE_KEY}`]
  : [];

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.28",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "cancun",
    },
  },
  networks: {
    hardhat: { chainId: 31337 },
    localhost: { url: "http://127.0.0.1:8545", chainId: 31337 },
    sepolia: {
      url: SEPOLIA_RPC_URL,
      accounts: sepoliaAccounts,
      chainId: 11155111,
    },
  },
  // hardhat-verify >= 2.1 memakai Etherscan API V2: cukup satu API key.
  etherscan: {
    apiKey: ETHERSCAN_API_KEY,
  },
  sourcify: { enabled: false },
  gasReporter: {
    enabled: Boolean(REPORT_GAS),
    currency: "USD",
    noColors: true,
    outputFile: REPORT_GAS ? "docs/gas-report.txt" : undefined,
  },
  mocha: { timeout: 60000 },
};
