import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputParent = join(packageRoot, "node_modules", ".cache");
mkdirSync(outputParent, { recursive: true });

const outputDirectory = mkdtempSync(join(outputParent, "zelavis-capacity-test-"));
process.once("exit", () => rmSync(outputDirectory, { recursive: true, force: true }));

execFileSync("pnpm", ["exec", "tsc", "-p", "tsconfig.capacity.json", "--outDir", outputDirectory], {
  cwd: packageRoot,
  stdio: "inherit",
});

const capacity = await import(pathToFileURL(join(outputDirectory, "index.js")).href);

export const {
  PROVISIONING_STATE_NAMESPACE,
  aesGcmSecretCodec,
  capacityIdentity,
  capacityLabels,
  capacityNodeName,
  createCapacityProvider,
  createHetznerCloud,
  createProvisioningState,
  deployKeyName,
  hetznerCapacityStack,
  makeAlchemyRunner,
  platformLabelValue,
  workerFirstBoot,
  workerFirstBootScript,
} = capacity;
