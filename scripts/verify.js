/**
 * Verifikasi ulang kontrak di Sepolia Etherscan memakai data deployments/sepolia.json.
 *   npx hardhat run scripts/verify.js --network sepolia
 */
const hre = require("hardhat");
const fs = require("fs");
const path = require("path");

async function main() {
  const file = path.join(__dirname, "..", "deployments", `${hre.network.name}.json`);
  if (!fs.existsSync(file)) throw new Error(`Belum ada ${file}. Jalankan deploy terlebih dahulu.`);
  const { address, constructorArgs } = JSON.parse(fs.readFileSync(file, "utf8"));
  console.log(`Memverifikasi ${address} dengan argumen ${JSON.stringify(constructorArgs)} ...`);
  await hre.run("verify:verify", { address, constructorArguments: constructorArgs });
  console.log(`✅ Selesai: https://sepolia.etherscan.io/address/${address}#code`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
