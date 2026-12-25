import { Effect } from "effect";
import { IntegrationFailure, present, type TaggedFailure } from "../core/runtime/effect-boundary.js";
import { assertInstallationInstance } from "../core/runtime/installation-instance.js";
import { nodeInstallationPaths, nodeUserInstallationPaths } from "../adapters/installation/_install-host.js";
import { cutoverNodeInstallationPlatformState } from "../adapters/runtime/_node-platform-state-cutover.js";

const HA_HELP = [
  "Usage:",
  "  zelavis ha cutover --target <absolute-path> [--installation-id <id>] [--instance <name>] [--prefix <path>] [--user] [--dry-run] [--json]",
  "",
  "Host-local live storage cutover for moving a running standalone Platform onto a mounted replicated HA volume (for example DRBD 9) without dropping HTTP requests or restarting Projects.",
  "No HTTP endpoint exists for host-local HA inventory cutover.",
].join("\n");

const runHaCommandProgram = Effect.fn("HaCLI.run")(function* (args: readonly string[]): Effect.fn.Return<void, TaggedFailure> {
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    console.log(HA_HELP);
    return;
  }
  const subcommand = args[0];
  if (subcommand !== "cutover") {
    return yield* new IntegrationFailure(new Error(`Unknown ha command: ${subcommand}. Expected: cutover.`));
  }
  let targetDirectory: string | undefined;
  let installationId: string | undefined;
  let instance = "default";
  let prefix: string | undefined;
  let user = false;
  let dryRun = false;
  let json = false;
  const value = (index: number, flag: string) => {
    const next = args[index];
    if (!next || next.startsWith("--")) throw new Error(`${flag} requires a value.`);
    return next;
  };
  for (let i = 1; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--target") targetDirectory = value(++i, arg);
    else if (arg === "--installation-id") installationId = value(++i, arg);
    else if (arg === "--instance") instance = value(++i, arg);
    else if (arg === "--prefix") prefix = value(++i, arg);
    else if (arg === "--user") user = true;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--json") json = true;
    else return yield* new IntegrationFailure(new Error(`Unknown ha cutover option: ${arg}`));
  }
  if (!targetDirectory) {
    return yield* new IntegrationFailure(new Error("zelavis ha cutover requires --target <absolute-path>."));
  }
  assertInstallationInstance(instance);
  if (user && instance !== "default") {
    return yield* new IntegrationFailure(new Error("Named instances require system mode."));
  }
  const resolvedPrefix = prefix ?? (user ? nodeUserInstallationPaths().prefix : nodeInstallationPaths(process.env, instance).prefix);
  const result = yield* cutoverNodeInstallationPlatformState({
    prefix: resolvedPrefix,
    instance,
    targetDirectory,
    ...(installationId ? { installationId } : {}),
    dryRun,
  });
  if (json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (result.dryRun) {
    console.log(`Dry run passed: Platform ${result.release.version} can cut over live from ${result.previousDataDirectory} to ${result.targetDataDirectory} (installation ID ${result.installationId}). No changes were made.`);
    return;
  }
  console.log([
    `Live Platform state cutover complete (${result.release.version}, generation ${result.generation}).`,
    `  Previous data directory (preserved untouched): ${result.previousDataDirectory}`,
    `  Active replicated data directory: ${result.targetDataDirectory}`,
    `  HA installation ID: ${result.installationId}`,
    "Next: disable local auto-start (systemctl disable zelavis.service), install zelavis-platform-ha-guard.conf, and take Pacemaker out of maintenance mode to adopt the running service without restart.",
  ].join("\n"));
});

export function runHaCommand(args: readonly string[]): Promise<void> {
  return present(runHaCommandProgram(args));
}
