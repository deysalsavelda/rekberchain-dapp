/**
 * Deploy RekberEscrow lalu menulis konfigurasi frontend secara otomatis.
 *
 *   npx hardhat run scripts/deploy.js --network localhost   (uji lokal)
 *   npx hardhat run scripts/deploy.js --network sepolia     (deploy resmi)
 *
 * Parameter opsional lewat .env:
 *   FEE_BPS=100                    biaya layanan 1% (maks 500 = 5%)
 *   REVIEW_PERIOD_SECONDS=259200   masa pemeriksaan pembeli (default 3 hari)
 */
const hre = require("hardhat");
const fs = require("fs");
const path = require("path");

async function main() {
  const { ethers, network } = hre;
  const [deployer] = await ethers.getSigners();
  if (!deployer) {
    throw new Error("Tidak ada akun deployer. Isi PRIVATE_KEY di file .env untuk jaringan " + network.name);
  }

  const feeBps = Number(process.env.FEE_BPS ?? 100);
  const reviewPeriod = Number(process.env.REVIEW_PERIOD_SECONDS ?? 3 * 24 * 60 * 60);
  const balance = await ethers.provider.getBalance(deployer.address);

  console.log(`Jaringan        : ${network.name} (chainId ${network.config.chainId})`);
  console.log(`Deployer        : ${deployer.address}`);
  console.log(`Saldo deployer  : ${ethers.formatEther(balance)} ETH`);
  console.log(`Fee layanan     : ${feeBps} bps (${feeBps / 100}%)`);
  console.log(`Masa pemeriksaan: ${reviewPeriod} detik`);

  const Escrow = await ethers.getContractFactory("RekberEscrow");
  const escrow = await Escrow.deploy(deployer.address, feeBps, reviewPeriod);
  const deployTx = escrow.deploymentTransaction();
  console.log(`Tx deploy       : ${deployTx.hash}`);
  await escrow.waitForDeployment();
  const receipt = await deployTx.wait(network.name === "sepolia" ? 5 : 1);

  const address = await escrow.getAddress();
  console.log(`\n✅ RekberEscrow ter-deploy di: ${address}`);

  const constructorArgs = [deployer.address, feeBps, reviewPeriod];
  const deployment = {
    contract: "RekberEscrow",
    network: network.name,
    chainId: Number(network.config.chainId),
    address,
    deployer: deployer.address,
    constructorArgs,
    txHash: deployTx.hash,
    blockNumber: receipt.blockNumber,
    gasUsed: receipt.gasUsed.toString(),
    deployedAt: new Date().toISOString(),
  };

  // 1) Simpan catatan deployment
  const depDir = path.join(__dirname, "..", "deployments");
  fs.mkdirSync(depDir, { recursive: true });
  fs.writeFileSync(path.join(depDir, `${network.name}.json`), JSON.stringify(deployment, null, 2));

  // 2) Tulis alamat + ABI untuk frontend
  const artifact = await hre.artifacts.readArtifact("RekberEscrow");
  const frontendConfig =
    `// File ini DIBUAT OTOMATIS oleh scripts/deploy.js — jangan diedit manual.\n` +
    `// Jaringan: ${network.name} | dibuat: ${deployment.deployedAt}\n` +
    `export const CONTRACT = ${JSON.stringify(
      { address, chainId: deployment.chainId, network: network.name, deployTx: deployTx.hash, deployBlock: receipt.blockNumber },
      null,
      2
    )};\n\n` +
    `export const ABI = ${JSON.stringify(artifact.abi, null, 2)};\n`;
  fs.writeFileSync(path.join(__dirname, "..", "frontend", "js", "contract-config.js"), frontendConfig);
  console.log("📝 frontend/js/contract-config.js diperbarui");

  if (network.name === "sepolia") {
    console.log(`🔎 Etherscan: https://sepolia.etherscan.io/address/${address}`);
    if (process.env.ETHERSCAN_API_KEY) {
      console.log("Memverifikasi kontrak di Etherscan...");
      try {
        await hre.run("verify:verify", { address, constructorArguments: constructorArgs });
        console.log("✅ Kontrak terverifikasi");
      } catch (err) {
        const msg = String(err.message || err);
        if (msg.toLowerCase().includes("already verified")) console.log("ℹ️  Kontrak sudah terverifikasi sebelumnya");
        else console.log("⚠️  Verifikasi gagal, jalankan ulang: npm run verify:sepolia\n", msg);
      }
    } else {
      console.log("ℹ️  ETHERSCAN_API_KEY kosong — verifikasi dilewati. Isi .env lalu jalankan: npm run verify:sepolia");
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
