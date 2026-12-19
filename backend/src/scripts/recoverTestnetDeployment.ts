/**
 * Rebuilds the disposable Stellar testnet environment used by staging.
 *
 * This is intentionally opt-in: a typo must never rotate a production
 * deployment or silently invalidate the current testnet credentials.
 */
import fs from "node:fs";
import path from "node:path";
import { deployTestnetEscrow } from "./testnetDeployer.js";

const backendRoot = process.cwd();
const envPath = path.join(backendRoot, ".env.testnet.local");
const lockPath = path.join(backendRoot, ".testnet-recovery.lock");
const archiveRoot = path.join(backendRoot, "artifacts", "testnet-recovery");

function requireSafeReset(): void {
  const network = (process.env.STELLAR_NETWORK ?? "").toLowerCase();
  if (network && network !== "testnet") {
    throw new Error(`Refusing recovery on STELLAR_NETWORK=${process.env.STELLAR_NETWORK}`);
  }
  if (process.env.ALLOW_TESTNET_RESET !== "1") {
    throw new Error("Set ALLOW_TESTNET_RESET=1 to confirm a disposable testnet reset.");
  }
}

function acquireLock(): void {
  try {
    const fd = fs.openSync(lockPath, "wx");
    fs.writeFileSync(fd, `${process.pid}\n${new Date().toISOString()}\n`);
    fs.closeSync(fd);
  } catch {
    throw new Error(`Another recovery is running (lock: ${lockPath}).`);
  }
}

async function main(): Promise<void> {
  requireSafeReset();
  acquireLock();
  try {
    fs.mkdirSync(archiveRoot, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    if (fs.existsSync(envPath)) {
      fs.copyFileSync(envPath, path.join(archiveRoot, `${stamp}.env`));
      console.log(`Archived previous testnet credentials under ${archiveRoot}`);
    }

    const manifest = await deployTestnetEscrow();
    fs.writeFileSync(
      path.join(archiveRoot, `${stamp}.json`),
      JSON.stringify(
        {
          recoveredAt: new Date().toISOString(),
          network: manifest.network,
          escrowContractId: manifest.escrowContractId,
          usdcTokenContractId: manifest.usdcTokenContractId,
        },
        null,
        2,
      ) + "\n",
    );
    console.log(`Testnet recovery complete: ${manifest.escrowContractId}`);
  } finally {
    fs.rmSync(lockPath, { force: true });
  }
}

main().catch((error: unknown) => {
  console.error("Testnet recovery failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
