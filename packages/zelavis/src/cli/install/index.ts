import { Effect, Scope } from "effect";
import { integration, IntegrationFailure, present, type TaggedFailure } from "../../core/runtime/effect-boundary.js";
import { assertInstallationInstance, assertInstallationPort, installationInstanceScope } from "../../core/runtime/installation-instance.js";
import { runWorkerInstallProgram } from "./worker.js";
import { acquireNodeInstallerLock } from "../../adapters/runtime/_local-ownership.js";
import { preflightZelavisInstallProgram } from "../../core/runtime/installation-health.js";
import { createNodeInstallHost, nodeInstallationPaths, nodeUserInstallationPaths, assertNodeInstallationPrivilege } from "../../adapters/installation/_install-host.js";
import { firstRoutableAddress } from "../../adapters/network/_host-address.js";
import { assembleNpmReleaseTreeProgram } from "../../adapters/installation/_release-tree.js";
import { prepareFirecrackerGuestIfSupportedProgram, STAGE_ONLY_FIRECRACKER_PREPARE_TIMEOUT_MS } from "../../adapters/installation/_firecracker-prepare.js";
import { executeZelavisInstallationPlanProgram, planZelavisReleaseInstallProgram, validateInstallationPaths, readNativeInstallationReceiptProgram, type ZelavisNativeInstallationReceipt } from "../../core/runtime/installation-plan.js";

/** Host-local acquisition and execution of the shared installation plan. */
const runReleaseInstallProgram = Effect.fn("InstallationCLI.runReleaseInstall")(function* (args: readonly string[]): Effect.fn.Return<void, TaggedFailure, Scope.Scope> {
  let invokingPath: string | undefined, invokingHome: string | undefined;
  let instance = "default", port: number | undefined;
  let source: string | undefined, npmPrepared: string | undefined;
  let dryRun = false, json = false, allowDowngrade = false, user = false, live = false, stageOnly = false;
  let role: "platform" | "worker" = "platform";
  const platformOnly: string[] = [];
  // The management listener is private unless the operator explicitly exposes it.
  let publicBind: boolean | undefined;
  let installedBy: ZelavisNativeInstallationReceipt["installedBy"] = "cli";
  const forceEnvironment = process.env.ZELAVIS_FORCE_BIN === "1";
  let force = forceEnvironment;
  const value = (i: number, flag: string) => {
    const result = args[i];
    if (!result || result.startsWith("--")) throw new Error(`${flag} requires a value.`);
    return result;
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--role") {
      const chosen = value(++i, arg);
      if (chosen !== "platform" && chosen !== "worker") return yield* new IntegrationFailure(new Error("--role must be platform or worker."));
      role = chosen;
    }
    else if (arg === "--instance") { instance = value(++i, arg); platformOnly.push(arg); }
    else if (arg === "--port") { port = Number(value(++i, arg)); platformOnly.push(arg); }
    else if (arg === "--from-release") source = value(++i, arg);
    else if (arg === "--invoking-home") invokingHome = value(++i, arg);
    else if (arg === "--invoking-path") invokingPath = value(++i, arg);
    else if (arg === "--from-npm") npmPrepared = value(++i, arg);
    else if (arg === "--installed-by") {
      const origin = value(++i, arg);
      if (!["cli", "script", "deb", "create"].includes(origin)) return yield* new IntegrationFailure(new Error("Invalid installation entry point."));
      installedBy = origin as typeof installedBy;
    }
    else if (arg === "--user") { user = true; platformOnly.push(arg); }
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--json") json = true;
    else if (arg === "--force") force = true;
    else if (arg === "--public") { publicBind = true; platformOnly.push(arg); }
    else if (arg === "--live") { live = true; platformOnly.push(arg); }
    else if (arg === "--stage-only") { stageOnly = true; platformOnly.push(arg); }
    else if (arg === "--allow-downgrade") allowDowngrade = true;
    else return yield* new IntegrationFailure(new Error(`Unknown install option: ${arg}`));
  }
  if (role === "worker") {
    return yield* runWorkerInstallProgram({ source, npmPrepared, dryRun, json, force, allowDowngrade, installedBy: (["script", "create", "cli"] as const).find((origin) => origin === (installedBy as string)) ?? "cli", invokingPath, platformOnly });
  }
  if (source && npmPrepared) return yield* new IntegrationFailure(new Error("Choose either --from-release <path> or --from-npm <path>."));
  if (stageOnly && dryRun) return yield* new IntegrationFailure(new Error("--stage-only cannot be combined with --dry-run; staging writes a release."));
  if (stageOnly && !npmPrepared) return yield* new IntegrationFailure(new Error("--stage-only prepares a release from --from-npm; there is nothing to prepare from a staged tree."));
  if (stageOnly && live) return yield* new IntegrationFailure(new Error("Choose either --stage-only or --live."));
  if (!source && !npmPrepared) return yield* new IntegrationFailure(new Error("zelavis install requires --from-release <absolute staged-release path> or --from-npm <absolute prepared path>."));
  assertInstallationInstance(instance);
  if (port !== undefined) assertInstallationPort(port);
  if (user && instance !== "default") return yield* new IntegrationFailure(new Error("Named instances require system mode."));
  const host = createNodeInstallHost({ invokingPath });
  const paths = user ? nodeUserInstallationPaths() : nodeInstallationPaths(process.env, instance);
  validateInstallationPaths(paths);
  const system = !user && process.getuid?.() === 0 && !!(yield* integration(() => host.which("systemctl")));
  // Production ingress belongs to Traefik; the internal listener stays on loopback.
  const bindPublic = publicBind ?? false;
  if (!user && paths.prefix === "/opt/zelavis") {
    if (process.platform !== "linux") return yield* new IntegrationFailure(new Error("System installation requires Linux with systemd; use --user on this host."));
    if (!dryRun && process.getuid?.() !== 0) return yield* new IntegrationFailure(new Error("System installation must run as root. Use create-zelavis for safe elevation, or --user."));
    if (!dryRun && !system) return yield* new IntegrationFailure(new Error("System installation requires systemd."));
  }
  if (system && !dryRun) (yield* integration(() => assertNodeInstallationPrivilege(paths)));
  const probeSystem = !user && process.platform === "linux" && !!(yield* integration(() => host.which("systemctl")));
  const invokingUserPrefix = invokingHome ? nodeUserInstallationPaths(invokingHome).prefix : undefined;
  if (invokingUserPrefix) validateInstallationPaths(nodeUserInstallationPaths(invokingHome));
  const otherPrefixes = paths.prefix === "/opt/zelavis" || user ? [nodeInstallationPaths().prefix, nodeUserInstallationPaths().prefix, ...invokingUserPrefix ? [invokingUserPrefix] : []] : [];
  if (!dryRun) yield* Effect.acquireRelease(integration(() => acquireNodeInstallerLock(paths.prefix)), lock => integration(() => lock.release()).pipe(Effect.orDie));
  {
    // Preparing a release changes nothing about the running installation, so it checks nothing
    // about it: the Platform is expected to be running and to hold its data and port.
    if (stageOnly) {
      const prepared = (yield* assembleNpmReleaseTreeProgram(npmPrepared!));
      const release = `${paths.prefix}/releases/${prepared.version}`;
      if (!(yield* integration(() => host.exists(release)))) {
        (yield* integration(() => host.execute({ kind: "mkdir", path: `${paths.prefix}/releases`, mode: user ? 0o700 : 0o755 })));
        (yield* integration(() => host.execute({ kind: "copy", source: npmPrepared!, path: release })));
      }
      if (system) yield* integration(() => host.execute({ kind: "command", command: "chown", args: ["-R", "root:root", release] }));
      const firecrackerProfile = yield* prepareFirecrackerGuestIfSupportedProgram({
        system, user, dryRun: false, instance, prefix: paths.prefix, releasePath: release,
        timeoutMs: STAGE_ONLY_FIRECRACKER_PREPARE_TIMEOUT_MS,
      });
      if (json) {
        console.log(JSON.stringify({
          prepared: prepared.version,
          release,
          ...(firecrackerProfile.status === "skipped" ? {} : { firecrackerProfile }),
        }));
      } else {
        console.log(`Prepared Zelavis ${prepared.version} at ${release}. Nothing was switched or restarted.`);
        if (firecrackerProfile.status === "ready") console.log(firecrackerProfile.detail);
        else if (firecrackerProfile.status === "failed") {
          console.error(`Warning: Firecracker guest preparation failed (${firecrackerProfile.reason}). Rerun: ${firecrackerProfile.retryCommand}`);
        }
      }
      return;
    }
    if (live && !user && !system) return yield* new IntegrationFailure(new Error("--live swaps a running installation; there is nothing to swap here."));
    const { stopPlatform } = (yield* preflightZelavisInstallProgram({ host, paths, system: dryRun ? probeSystem : system, user, force, otherPrefixes, port, live }));
    // The bootstrap fetched the private Node and the package; this completes the tree.
    if (npmPrepared) (yield* assembleNpmReleaseTreeProgram(npmPrepared));
    port ??= ((yield* readNativeInstallationReceiptProgram(host, paths.prefix, instance)))?.port ?? 3000;
    // An update keeps the bind the installation already has: moving it would restart the held socket.
    const keptHost = live ? (JSON.parse((yield* integration(() => host.read(installationInstanceScope(paths.prefix, instance).runtime))) ?? "{}") as { host?: unknown }).host : undefined;
    const plan = (yield* planZelavisReleaseInstallProgram({ host, source: npmPrepared ?? source!, paths, system: dryRun ? probeSystem : system, user, force, port, public: keptHost === undefined ? bindPublic : keptHost === "0.0.0.0", live, allowDowngrade, stopPlatform, sourceKind: npmPrepared ? "package" : (yield* releaseSourceKindProgram(host, paths, instance, source!)), installedBy }));
    if (dryRun) {
      console.log(json ? JSON.stringify(plan, null, 2) : ["Zelavis install plan", ...plan.steps.map((step) => `  ${step.id}: ${step.description} (idempotent: ${step.idempotent})`), ...plan.warnings, "No changes were made."].join("\n"));
      return;
    }
    for (const warning of plan.warnings) console.error(warning);
    const output = (yield* executeZelavisInstallationPlanProgram(host, plan));
    const releasePath = plan.installation.path.endsWith("/platform/dist/cli.js")
      ? plan.installation.path.slice(0, -"/platform/dist/cli.js".length)
      : "";
    const firecrackerProfile = live
      ? ({ status: "skipped", reason: "Live handover skips guest assembly; stage-only prepares new releases ahead of handover." } as const)
      : (yield* prepareFirecrackerGuestIfSupportedProgram({
          system, user, dryRun: false, instance, prefix: paths.prefix, releasePath,
        }));
    if (json) {
      console.log(JSON.stringify({
        installed: true,
        plan,
        output,
        ...(firecrackerProfile.status === "skipped" ? {} : { firecrackerProfile }),
      }, null, 2));
    } else {
      const productionIngress = system && instance === "default";
      const address = productionIngress || (system && bindPublic) ? serverAddress() : "127.0.0.1";
      console.log(`Zelavis instance ${instance} installed.\nOpen the dashboard: http://${address}${productionIngress ? "" : `:${port}`}/zelavis/`);
      if (user) console.log(`Add ${paths.commandPath.slice(0, paths.commandPath.lastIndexOf("/"))} to PATH, then run: zelavis serve${bindPublic ? " --host 0.0.0.0" : ""}`);
      if (productionIngress) console.log(`Traefik serves production ingress on ports 80 and 443. Claim the owner account now and add a hostname with HTTPS in the setup wizard. The management listener uses port ${port}.`);
      if (system && !productionIngress && !bindPublic) console.log(`This instance listens on 127.0.0.1 only. From your local machine: ssh -N -L ${port}:127.0.0.1:${port} <user>@<server>`);
      for (const line of output) console.log(line);
      if (firecrackerProfile.status === "ready") console.log(firecrackerProfile.detail);
      else if (firecrackerProfile.status === "failed") {
        console.error(`Warning: Firecracker guest preparation failed (${firecrackerProfile.reason}). Rerun: ${firecrackerProfile.retryCommand}`);
      }
    }
  }
});
export function runReleaseInstall(args: readonly string[]): Promise<void> { return present(Effect.scoped(runReleaseInstallProgram(args))); }

/** The server's first routable IPv4 address, for the URL to open; a placeholder when there is none. */
const serverAddress = (): string => firstRoutableAddress() ?? "<server-ip>";

/**
 * Where an installation came from. A release tree that is already one of this installation's
 * own (a rollback selects the previous one again) is the same installation, so it keeps its
 * receipt's source instead of becoming a "release" install.
 */
const releaseSourceKindProgram = Effect.fn("InstallationCLI.releaseSourceKind")(function* (host: Parameters<typeof readNativeInstallationReceiptProgram>[0], paths: { prefix: string }, instance: string, source: string): Effect.fn.Return<"release" | "package", TaggedFailure> {
  if (!source.startsWith(`${paths.prefix}/releases/`)) return "release";
  return ((yield* readNativeInstallationReceiptProgram(host, paths.prefix, instance)))?.source ?? "release";
});
