import { fileURLToPath } from "node:url";
import { createCacheIssuer } from "./agent/_query-cache.js";
import { appShardConfiguration, appShardEnvironment } from "./projects/_app-shard-environment.js";
import { projectLeaseConfiguration, projectLeaseEnvironment, projectLeaseEnvironmentAt, type ProjectLeaseRole } from "./projects/_project-lease-environment.js";
import { openNodeDatabase, type NodeDatabaseLease, type OpenNodeDatabase } from "../db/node-host.js";
import { acquireLocalDataOwnership, acquireLocalEdgeOwnership, type LocalOwnershipLease } from "./runtime/_local-ownership.js";
import { databaseComponent, directoryComponent, sqliteFileComponent, type BackupComponent, type DatabaseBackupsHost } from "../db/node-backups.js";
import { InvalidBackup } from "../db/errors.js";
import { systemStoreComponent } from "../platform/platform-backups.js";
import { join, resolve } from "node:path";
import { attachMasterSecretProvider, loadPlatformMasterSecret, type MasterSecretProvider } from "../platform/master-secret.js";
import { installedLegacyMasterSecretReader, selectNodeMasterSecretProvider } from "./storage/_node-master-secret.js";
import { createZelavisEdgePreviews } from "../edge/previews.js";
import { createAuthoritativeDnsTxtResolver } from "./network/_node-authoritative-dns.js";
export { namecheapRegistrar, createNamecheapRegistrar } from "./providers/_registrar-namecheap.js";
export { godaddyRegistrar, createGoDaddyRegistrar } from "./providers/_registrar-godaddy.js";
export { openSrsRegistrar, createOpenSrsRegistrar } from "./providers/_registrar-opensrs.js";
import { namecheapRegistrar } from "./providers/_registrar-namecheap.js";
import { godaddyRegistrar } from "./providers/_registrar-godaddy.js";
import { openSrsRegistrar } from "./providers/_registrar-opensrs.js";
import { cloudflareDnsProvider } from "./providers/_dns-cloudflare.js";
import { hetznerDnsProvider } from "./providers/_dns-hetzner.js";
import { godaddyDnsProvider } from "./providers/_dns-godaddy.js";
import { ionosDnsProvider } from "./providers/_dns-ionos.js";
import { namecheapDnsProvider } from "./providers/_dns-namecheap.js";
/** Built-in DNS drivers; factories accept custom endpoints for testing or proxies. */
export { cloudflareDnsProvider, createCloudflareDnsProvider } from "./providers/_dns-cloudflare.js";
export { hetznerDnsProvider, createHetznerDnsProvider } from "./providers/_dns-hetzner.js";
export { godaddyDnsProvider, createGoDaddyDnsProvider } from "./providers/_dns-godaddy.js";
export { ionosDnsProvider, createIonosDnsProvider } from "./providers/_dns-ionos.js";
export { namecheapDnsProvider, createNamecheapDnsProvider } from "./providers/_dns-namecheap.js";
import { smtpTransport } from "./network/_node-smtp.js";
import { preflightHostname } from "../edge/onboarding.js";
import { isProjectDomainLoopbackTarget, PROJECT_DOMAIN_PROBE_PATH, type ProjectDomainTlsMode } from "../edge/project-domains.js";
import { fetchNodeSite } from "./network/_node-site-fetch.js";
import { createNodeEdgePreviewHost } from "./network/_node-edge-previews.js";
import {
  defineAdapter,
  type ZelavisOptions,
  type ZelavisResolvedPlatformOptions,
  type ZelavisServiceRegistryEntry,
  type ZelavisServiceSetupContext,
} from "../index.js";
import { createAgentProcessClient } from "./agent/_agent-ipc.js";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { Cause, Effect, Exit, Option, Scope } from "effect";
import { integration, IntegrationFailure, present, unwrapFailure } from "../core/runtime/effect-boundary.js";
import { isRecord, isString } from "../core/json-validation.js";
import type { AppShardPlacementNode } from "../platform/app-data-placement.js";
import { storageEnginesFromLabels } from "../db/storage-engine.js";
import { createNodeEnrollmentAuthority } from "../platform/node-enrollment.js";
import { publishAgentTrust, publishEnrollmentEndpoint } from "../platform/node-routes.js";
import { availableRequirements } from "./recipes/_recipe-requirements.js";
import { runtimePlatform } from "./recipes/_recipe-runtimes.js";
import { provisionableRequirements } from "../project-host-packages.js";
import { composeCloudCapacity } from "../platform/cloud-engine.js";
import type { CloudCapacityController } from "../platform/cloud-capacity.js";
import { loadRemoteNodeSources } from "../platform/remote-node-sources.js";
import { createReplicaTransport, createHttpsProjectDispatcher, probeProjectAgent } from "./agent/_project-dispatch-https.js";
import type { ZelavisProjectDispatcher } from "../project.js";
import type { FabricNode } from "../core/fabric/index.js";
import { createLocalAgentProcessRunner } from "./agent/_agent-process-runner.js";
import { createAgentRemoteEnvironment, REMOTE_ENVIRONMENT_WORKLOAD_PREFIX } from "./agent/_agent-remote-environment.js";
import type { ZelavisAgentProcessRunner } from "../core/agent/process-command.js";
export { createAgentRemoteEnvironment } from "./agent/_agent-remote-environment.js";
export {
  createHttpsProjectDispatcher,
  createProjectDispatchHttpsServer,
  type ProjectDispatchHttpsServer,
} from "./agent/_project-dispatch-https.js";
export { createReplicatedHttpPoolWitness, createHttpPoolWitness, createHttpPoolPeer } from "./network/_http-pool-witness.js";
export { createHttpProjectRuntime } from "./projects/_http-project-runtime.js";
export { createReplicaTransport } from "./agent/_project-dispatch-https.js";
export { createRemoteProjectAgent } from "./agent/_remote-project-agent.js";
import { createLocalSqliteSystemStore } from "./storage/_sqlite-system-store.js";
import { createDatabaseSystemStore, createMirroredDatabaseSystemStore, migrateSystemStoreRecords } from "../db/system-store.js";
import type { ZelavisSystemStore } from "../system-store.js";
import { describeInstallation } from "../cli/installation.js";
import { openCurrentProjectState } from "./runtime/_project-state-upgrade.js";
import { platformReleaseCommitted } from "../auth/subsystem.js";
import {
  createLocalProjectRuntime,
  type LocalProjectRuntimeOptions,
} from "./projects/_local-project-runtime.js";
import {
  createLocalFileStorage,
  createMemoryKeyValueStore,
} from "./storage/local-storage.js";
import {
  normalizeDataDirectory,
  createLocalFrontendDirectoryResolver,
  createLocalServiceSources,
  createLocalRuntimeServiceImporter,
} from "./services/local-services.js";
import type { LocalRuntimeServiceOptions } from "./services/local-service-options.js";
import { createLocalRuntimeServicePackageInstaller } from "./services/package-installer.js";
import { ZELAVIS_VERSION } from "../version.js";
import { createHttpProjectRuntime, DOCKER_PROJECT_OPERATION, HTTP_PROJECT_OPERATION } from "./projects/_http-project-runtime.js";
import { createIsolationHost } from "../isolation/index.js";
import { createFirecrackerProjectRuntime, FIRECRACKER_PROJECT_OPERATION } from "./firecracker/_firecracker-project-runtime.js";
import { createHardenedProjectRuntime, HARDENED_PROJECT_OPERATION } from "./projects/_hardened-project-runtime.js";
import { createNodeIsolationHostProbes } from "./runtime/_node-isolation-host.js";
export { createNodeIsolationHostProbes } from "./runtime/_node-isolation-host.js";
export {
  ZelavisConfinementError,
  assertNoSymlinkOrHardlinkEscape,
  verifyLinuxHardenedExecution,
  type LinuxHardenedExecutionVerification,
} from "./runtime/_linux-hardened-exec.js";
import { installAsyncPluginContextStorage } from "./services/_async-plugin-context.js";
import { installNodePluginWorkerIsolate } from "./services/_plugin-worker-isolate.js";
export {
  createNodePluginWorkerIsolate,
  installNodePluginWorkerIsolate,
  type NodePluginWorkerIsolate,
  type NodePluginWorkerIsolateOptions,
  type NodePluginWorkerIsolateStats,
  type PluginIsolateInvokeRequest,
} from "./services/_plugin-worker-isolate.js";
import { createNodeUpdateControl } from "./_node-updates.js";
import { createNodeDiagnosticsControl } from "./runtime/_node-diagnostics.js";
import { createNodeTelemetryControl } from "./runtime/_node-telemetry.js";
export { createNodeTelemetryCollector, createNodeTelemetryControl } from "./runtime/_node-telemetry.js";
import { createNodeTerminalControl } from "./runtime/_node-terminal.js";
import type { ZelavisTerminalControl } from "../terminal.js";
import { readOrCreatePlatformAuthorityKey } from "./agent/_platform-authority-key.js";
import {
  createHostOperationBroker,
  type ZelavisHostOperationBroker,
} from "../platform/host-operations.js";
import {
  createZelavisEdgeManager,
  createZelavisEdgeRouteStore,
  createZelavisCertificateController,
  createTraefikEdgeAdapter,
  createTraefikCertificateDistributor,
  createAgentHostOperationInvoker,
  toPublicationSummary,
  type ZelavisEdgeManager,
  type ZelavisEdgeRouteStore,
  type ZelavisCertificateController,
} from "../edge/index.js";
export {
  resolveLocalPackageManifest,
  createLocalRuntimeServiceManifestResolver,
} from "./services/local-services.js";
export {
  createNodeFileArtifactStore,
  type NodeFileArtifactStoreOptions,
} from "./storage/_node-artifact-store.js";
export {
  createNodeInstallationUninstaller,
  type NodeInstallationUninstallerOptions,
} from "./installation/_node-installation-uninstaller.js";

export interface NodeAdapterDatabaseOptions {
  cache?: false | import("../db/node-host.js").NodeQueryCacheOptions;
  /** Directory holding one SQLite file per shard. */
  directory?: string;
  /**
   * Adopted only the first time a Project opens.
   *
   * The stored partition map is authoritative afterwards, so a later start
   * naming a different shard list cannot re-place ranges out from under the
   * data already on them.
   */
  shards?: readonly string[];
  virtualRanges?: number;
  /**
   * What a returned commit survives: `crash` (default) or `power`, which
   * flushes every commit to the device. Reported by the database's health.
   */
  durability?: "crash" | "power";
  /**
   * Take the Project's whole-database writer lease before the database opens, and open nothing when it cannot be taken
   * (`startWriter`). Absent: the database is not lease-guarded.
   */
  lease?: NodeDatabaseLease;
  /**
   * How a Project process reaches the Platform for its shards on other Nodes (the Project channel); the engine reads it
   * from `ZELAVIS_APP_SHARDS_AUTHORITY` and `ZELAVIS_APP_SHARDS_TOKEN`. Absent, shards cannot be placed remotely.
   */
  appShards?: { readonly apiRoot: string; readonly token: string; readonly projectId: string };
}

export type NodeAdapterServiceOptions = LocalRuntimeServiceOptions & {
  catalog?: readonly ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>[];
  /**
   * Folder on this server that services are dropped into.
   *
   * Defaults to `<dataDirectory>/services`. It lives here rather than in an
   * option of its own because two options both named for services is how the
   * folder and the registry drifted apart in the first place.
   */
  directory?: string;
};

export interface NodeAdapterSystemStoreOptions {
  filename?: string;
}

export interface NodeAdapterProjectOptions {
  /** Public preview ingress. Defaults to the installation's exposure; false disables previews. */
  previewHost?: string | false;
  directory?: string;
  startupTimeoutMs?: number;
  startupConcurrency?: number;
  shutdownConcurrency?: number;
  logLimit?: number;
  /**
   * Recipes that provide their own runtime (for example `@zelavis/wordpress`),
   * enabled by this host, with the options each runtime is given. Marketplace
   * allow-listed recipes and, in development, packages in an official-services
   * checkout are trusted without being listed here.
   */
  recipeRuntimes?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /**
   * Run Project processes through a separately supervised Agent.
   *
   * The directory holding its socket and token — what `zelavis agent` created.
   * Omit it and Projects run in the Platform process, which is the default and
   * needs nothing supervised alongside it.
   *
   * Note what this does not yet buy: a Platform restart still stops nothing and
   * adopts nothing. The Agent keeps the processes running, but the new Platform
   * has no handles to them, so it reclaims them and starts fresh.
   */
  agentEndpoint?: string;
  /** Aggregate HTTP pool ceilings. Defaults to 1 CPU, 768 MiB and 96 tasks. */
  httpPoolBudget?: { cpuMillicores: number; memoryMiB: number; pids: number };
  /** Remote Node Agents reached over pinned TLS with signed Project grants. */
  remoteDispatch?: {
    readonly localNodeId: string;
    readonly nodes: Readonly<Record<string, {
      readonly url: string;
      readonly agentId: string;
      readonly caFile: string;
    }>>;
  };
}

export interface NodeAdapterOptions {
  /**
   * The owner's terminal (a shell inside tmux, behind `server.terminal.use`). On by default for a
   * Platform; `false` removes it, and a control replaces the tmux-backed one.
   */
  terminal?: false | ZelavisTerminalControl;
  role?: "platform" | "project";
  dataDirectory?: string;
  database?: false | NodeAdapterDatabaseOptions;
  systemStore?: false | NodeAdapterSystemStoreOptions;
  projects?: false | NodeAdapterProjectOptions;
  /** Dedicated operation-only Agent. Never used to execute Project processes. */
  hostOperationsEndpoint?: string;
  /**
   * Services: the registry, and the folder they are dropped into.
   *
   * Set to `false` to scan nothing, which is what an installation composing
   * every service itself wants.
   */
  services?: false | NodeAdapterServiceOptions;
  files?: false | {
    rootDirectory?: string;
  };
  kv?: false | {
    kind?: "memory";
  };
  edge?: false;
  /** Fixed local HTTP listener used by the operator's external TLS terminator. */
  externalProjectDomainTarget?: string;
  /** Installer-selected host authority, never inferred from an HTTP request. */
  installation?: { prefix: string; instance: string; edge: boolean; configDirectory?: string };
  /** Override the OS-native master-secret custody provider (defaults to zero-config OS custody). */
  masterSecretProvider?: MasterSecretProvider;
  /** Where machines enroll and the pin to use; published for operators when the host serves one. */
  enrollmentEndpoint?: { url: string; fingerprint: string };
  /**
   * Set false to disable cloud capacity. Otherwise it is composed on Platforms with an enrollment
   * endpoint and System Store. Operators save the machine policy through /runtime/cloud/policy;
   * the provider bundle loads only on first Hetzner use.
   */
  cloud?: false;
  /**
   * More of what a Project's backups capture, beside its database, runtime store and media: a managed app's
   * integration runtime adds the app's own data (`app`, see `stageRecipeBackup`).
   */
  backupComponents?: ReadonlyArray<BackupComponent>;
  /**
   * Whether this release has started and its persistent host has committed it. Until then, Project records and stored
   * permissions of an earlier release keep the shape that release reads, so it can take over again. Defaults to committed.
   */
  releaseCommitted?: () => Promise<boolean>;
}

export const createNodeServicePackageInstaller = createLocalRuntimeServicePackageInstaller;
export const createNodeServiceImporter = createLocalRuntimeServiceImporter;

export function nodeAdapter(options: NodeAdapterOptions = {}) {
  installAsyncPluginContextStorage();
  installNodePluginWorkerIsolate();
  let ownership: Promise<LocalOwnershipLease> | undefined;
  let edgeOwnership: Promise<LocalOwnershipLease> | undefined;
  let ownerOptions: ZelavisOptions | undefined;
  const stores = new Set<{ close?(): void | Promise<void> }>();
  let projectRuntime: ReturnType<typeof createLocalProjectRuntime> | undefined;

  return defineAdapter({
    name: "node",
    close(requester) {
      return present(Effect.gen(function* () {
        if (requester && ownerOptions && requester !== ownerOptions) return;
        yield* Effect.forEach([...stores], (store) => integration(() => Promise.resolve(store.close?.())), { concurrency: 8 });
        stores.clear();
        // A failed acquisition left nothing to release, so it is not a failure to close.
        const releaseOwnership = (pending: Promise<LocalOwnershipLease> | undefined) => Effect.option(integration(() => Promise.resolve(pending))).pipe(
          Effect.flatMap((lease) => Option.isSome(lease) && lease.value ? integration(() => lease.value!.release()) : Effect.void),
        );
        yield* releaseOwnership(ownership);
        ownership = undefined;
        yield* releaseOwnership(edgeOwnership);
        edgeOwnership = undefined;
        ownerOptions = undefined;
      }));
    },
    resolve(
      _constructorOptions: ZelavisOptions,
    ): Promise<ZelavisResolvedPlatformOptions> {
      return present(Effect.gen(function* () {
      const dataDirectory = normalizeDataDirectory(options.dataDirectory);
      const isProjectRuntime = options.role === "project";
      if (!isProjectRuntime && options.systemStore !== false) {
        if (ownerOptions && ownerOptions !== _constructorOptions) throw new Error("This adapter already owns a Platform; close it before creating another.");
        ownerOptions = _constructorOptions;
        const pendingOwnership = (ownership ??= acquireLocalDataOwnership(dataDirectory));
        yield* integration(() => pendingOwnership);
        if (options.installation?.edge && options.edge !== false) {
          const pendingEdgeOwnership = (edgeOwnership ??= acquireLocalEdgeOwnership({ ...options.installation, dataDirectory }));
          yield* integration(() => pendingEdgeOwnership);
        }
      }
      // Only the Platform starts Projects, so only it carries the lease configuration for them.
      const projectLeases = isProjectRuntime ? undefined : projectLeaseConfiguration();
      const appShards = isProjectRuntime ? undefined : appShardConfiguration();
      const databaseOptions =
        options.database ?? (isProjectRuntime ? {} : false);
      const nextSubsystems: Record<string, unknown> = isProjectRuntime
        ? { fabric: false }
        : {
            database: false,
            // The frontend service stays on for the Platform: with the
            // dashboard enabled it makes `/` lead there instead of returning a
            // 404 that reads as a broken installation.
            storage: false,
            workloads: false,
          };

      // Every runtime, the Platform and each App, sends its own mail over SMTP.
      nextSubsystems.email = { send: smtpTransport() };

      const systemStoreOptions =
        options.systemStore === false ? undefined : options.systemStore;
      const systemStoreFilename = systemStoreOptions?.filename
        ? resolve(systemStoreOptions.filename)
        : join(
            dataDirectory,
            isProjectRuntime ? "runtime" : "system",
            "zelavis.sqlite",
          );

      // For a Platform runtime, open the unified `zelavis/db` (`services-database/shards`) first so
      // Platform System Store records (`zelavis-system`), Platform services (`service:*`), and
      // `Server → Database` all run directly on `zelavis/db` with 100% parity with Native Projects.
      let platformBackups: DatabaseBackupsHost | undefined;
      let platformServicesDb: OpenNodeDatabase | undefined;
      let platformBackupScope: Scope.Closeable | undefined;
      let platformIdentityDb: OpenNodeDatabase | undefined;

      if (!isProjectRuntime && options.systemStore !== false) {
        platformBackupScope = yield* integration(() => Effect.runPromise(Scope.make()));
        stores.add({ close: () => present(Scope.close(platformBackupScope!, Exit.void).pipe(
          Effect.ensuring(integration(() => platformIdentityDb?.close()).pipe(
            Effect.ensuring(integration(() => platformServicesDb?.close()).pipe(Effect.orDie)),
            Effect.orDie,
          )),
        )) });
        const servicesDirectory = join(dataDirectory, "services-database");
        const shardDirectory = yield* integration(() => stat(join(servicesDirectory, "shards"))).pipe(
          Effect.catchIf((failure) => (unwrapFailure(failure) as NodeJS.ErrnoException).code === "ENOENT", () => Effect.succeed(undefined)),
        );
        if (shardDirectory === undefined) {
          const entries = yield* integration(() => readdir(servicesDirectory)).pipe(
            Effect.catchIf((failure) => (unwrapFailure(failure) as NodeJS.ErrnoException).code === "ENOENT", () => Effect.succeed([] as string[])),
          );
          if (entries.some((name) => name.startsWith("shards.replaced-"))) {
            return yield* new IntegrationFailure(new Error("An interrupted services-database restore needs finishing: run zelavis services-database restore again."));
          }
        }
        platformServicesDb = yield* integration(() => openNodeDatabase({
          directory: join(dataDirectory, "services-database", "shards"),
          nodeId: "local",
          shards: ["services-0"],
          backups: false,
        }));
      }

      const useDatabaseSystemStore = !isProjectRuntime && options.systemStore !== false && systemStoreOptions?.filename === undefined && platformServicesDb !== undefined;
      let systemStore: ZelavisSystemStore | undefined;

      if (useDatabaseSystemStore) {
        const dbStore = createDatabaseSystemStore(platformServicesDb!.api);
        const sqliteRaw = createLocalSqliteSystemStore({ filename: systemStoreFilename });
        stores.add(sqliteRaw);
        const sqliteReady = yield* openCurrentProjectState({
          store: sqliteRaw,
          projectsDirectory: options.projects !== false && options.projects?.directory ? resolve(options.projects.directory) : join(dataDirectory, "projects"),
          engineLocks: describeInstallation(fileURLToPath(new URL("../cli.js", import.meta.url))).kind === "packaged",
          backupFile: `${systemStoreFilename}.before-project-upgrade`,
          selected: integration(() => options.releaseCommitted?.() ?? true),
        });
        stores.delete(sqliteRaw);
        // Hydrate `zelavis-system` in `zelavis/db` from the host SQLite mirror (covers legacy upgrades,
        // `openCurrentProjectState` format upgrades, and restored `records.jsonl` imports) and keep both in sync.
        yield* integration(() => migrateSystemStoreRecords(sqliteReady, dbStore));
        systemStore = createMirroredDatabaseSystemStore(dbStore, sqliteReady);
      } else {
        const storedState =
          options.systemStore === false
            ? undefined
            : createLocalSqliteSystemStore({ filename: systemStoreFilename });
        if (storedState) stores.add(storedState);
        systemStore = storedState && !isProjectRuntime
          ? yield* openCurrentProjectState({
              store: storedState,
              projectsDirectory: options.projects !== false && options.projects?.directory ? resolve(options.projects.directory) : join(dataDirectory, "projects"),
              engineLocks: describeInstallation(fileURLToPath(new URL("../cli.js", import.meta.url))).kind === "packaged",
              backupFile: `${systemStoreFilename}.before-project-upgrade`,
              selected: integration(() => options.releaseCommitted?.() ?? true),
            })
          : storedState;
        if (storedState) stores.delete(storedState);
      }

      if (systemStore) {
        stores.add(systemStore);
        attachMasterSecretProvider(
          systemStore,
          options.masterSecretProvider ?? (yield* selectNodeMasterSecretProvider(systemStore, {
            dataDirectory,
            ...(options.installation?.configDirectory ? { configDirectory: options.installation.configDirectory } : {}),
          })),
          yield* installedLegacyMasterSecretReader(options.installation?.prefix),
        );
      }

      // One Platform backups host captures the System Store, private Auth data and Platform database.
      // The identity database (Platform users' Auth data) remains separate and private, mounted on no route.
      if (!isProjectRuntime && systemStore && platformServicesDb && platformBackupScope) {
        const writeLines = (path: string, lines: ReadonlyArray<string>) => Effect.tryPromise({
          try: () => writeFile(path, lines.length === 0 ? "" : `${lines.join("\n")}\n`, { mode: 0o600 }),
          catch: (cause) => new InvalidBackup({ reason: `system-store.write: ${String(cause)}` }),
        });
        platformIdentityDb = yield* integration(() => openNodeDatabase({
          directory: join(dataDirectory, "identity-database", "shards"),
          nodeId: "local",
          shards: ["identity-0"],
          backups: { directory: join(dataDirectory, "backups"), componentName: "identity", scope: platformBackupScope! },
          backupComponents: [systemStoreComponent(systemStore, writeLines), databaseComponent(platformServicesDb.database, platformServicesDb.engine)],
        }));
        platformBackups = platformIdentityDb.backups;
        nextSubsystems.identityDatabase = platformIdentityDb.api;
        nextSubsystems.servicesDatabase = platformServicesDb.api;
        if (databaseOptions === false) {
          nextSubsystems.database = platformServicesDb.api;
        }
      }

      if (databaseOptions !== false) {
        // The topology is no longer resolved here: the partition map lives in
        // the database's own store, versioned and fenced like any other write,
        // so a second copy in the System Store could only disagree with it.
        nextSubsystems.database = {
          directory: databaseOptions.directory
            ? resolve(databaseOptions.directory)
            : join(dataDirectory, "data", "primary", "shards"),
          nodeId: "local",
          ...(databaseOptions.cache === undefined ? {} : { cache: databaseOptions.cache }),
          ...(databaseOptions.shards ? { shards: databaseOptions.shards } : {}),
          ...(databaseOptions.virtualRanges === undefined
            ? {}
            : { virtualRanges: databaseOptions.virtualRanges }),
          ...(databaseOptions.durability === undefined
            ? {}
            : { engine: { durability: databaseOptions.durability } }),
          ...(databaseOptions.lease === undefined ? {} : { lease: databaseOptions.lease }),
          ...(databaseOptions.appShards === undefined ? {} : { appShards: databaseOptions.appShards }),
          // A Project's backups capture all of it: its database, its runtime store (accounts' sessions, workload
          // definitions and runs, Project metadata) and its media files.
          ...(isProjectRuntime ? {
            backupComponents: [
              ...(systemStore === undefined ? [] : [sqliteFileComponent("runtime", systemStoreFilename)]),
              ...(options.files === false ? [] : [directoryComponent("media", options.files?.rootDirectory ? resolve(options.files.rootDirectory) : join(dataDirectory, "files"))]),
              ...(options.backupComponents ?? []),
            ],
          } : {}),
        };
      }

      const serviceOptions = options.services === false ? undefined : options.services;
      const serviceDirectory = join(dataDirectory, "services");
      const normalizedProjectOptions =
        options.projects === false ? undefined : options.projects;
      const projectsEnabled =
        options.projects !== false &&
        (!isProjectRuntime || normalizedProjectOptions !== undefined);
      const projectOptions = projectsEnabled ? normalizedProjectOptions : undefined;
      const fileStorage =
        options.files === false
          ? undefined
          : createLocalFileStorage(
              options.files?.rootDirectory
                ? resolve(options.files.rootDirectory)
                : join(dataDirectory, "files"),
            );
      const serviceSources = yield* integration(() => createLocalServiceSources({
        dataDirectory,
        services: options.services,
        isProjectRuntime,
        fileStorage,
        systemStore,
        ...(projectsEnabled && !isProjectRuntime
          ? {
              projectsDirectory: projectOptions?.directory
                ? resolve(projectOptions.directory)
                : join(dataDirectory, "projects"),
            }
          : {}),
      }));
      let agentClient: Awaited<ReturnType<typeof createAgentProcessClient>> | undefined;
      let agentRunner: ZelavisAgentProcessRunner | undefined;
      let platformAuthority: Awaited<ReturnType<typeof readOrCreatePlatformAuthorityKey>> | undefined;
      let remoteReplicas: ReturnType<typeof createReplicaTransport> | undefined;
      let projectDispatcher: ZelavisProjectDispatcher | undefined;
      let appShardNodes: (() => Promise<readonly AppShardPlacementNode[]>) | undefined;
      let hostAgentClient: Awaited<ReturnType<typeof createAgentProcessClient>> | undefined;
      if (options.hostOperationsEndpoint) {
        if (isProjectRuntime || !systemStore) throw new Error("A host operation endpoint requires a Platform System Store.");
        platformAuthority = yield* integration(() => readOrCreatePlatformAuthorityKey(join(dataDirectory, "system", "agent-authority")));
        // systemd starts the restricted Agent first; its journal/socket may still be opening.
        for (let attempt = 0; ; attempt++) {
          const connected = yield* Effect.exit(integration(() => createAgentProcessClient({ directory: resolve(options.hostOperationsEndpoint!) })));
          if (Exit.isSuccess(connected)) { hostAgentClient = connected.value; break; }
          const error = unwrapFailure(Cause.squash(connected.cause));
          const code = (error as NodeJS.ErrnoException).code;
          if (attempt >= 39 || !["ENOENT", "ECONNREFUSED", "ECONNRESET"].includes(code ?? "")) throw error;
          yield* Effect.sleep("250 millis");
        }
        stores.add(hostAgentClient!);
      }
      if (projectsEnabled && !projectRuntime) {
        const runtimeOptions: LocalProjectRuntimeOptions = {
          directory: projectOptions?.directory
            ? resolve(projectOptions.directory)
            : join(dataDirectory, "projects"),
          ...(projectOptions?.startupTimeoutMs === undefined
            ? {}
            : { startupTimeoutMs: projectOptions.startupTimeoutMs }),
          ...(projectOptions?.startupConcurrency === undefined
            ? {}
            : { startupConcurrency: projectOptions.startupConcurrency }),
          ...(projectOptions?.shutdownConcurrency === undefined
            ? {}
            : { shutdownConcurrency: projectOptions.shutdownConcurrency }),
          ...(projectOptions?.logLimit === undefined
            ? {}
            : { logLimit: projectOptions.logLimit }),
          // Recipes whose package ships their own runtime. The marketplace's
          // allow-list (or a development checkout) says which may, and the host
          // may also enable some by name.
          recipeRuntimes: {
            ...(serviceSources.recipePackageDirectory
              ? { packageDirectory: serviceSources.recipePackageDirectory }
              : {}),
            trusted: (name: string) => present(Effect.gen(function* () {
              if (projectOptions?.recipeRuntimes?.[name] !== undefined) return true;
              return (yield* integration(() => Promise.resolve(serviceSources.recipeRuntimeTrusted?.(name)))) ?? false;
            })),
          },
          ...(projectOptions?.recipeRuntimes
            ? { recipeRuntimeOptions: projectOptions.recipeRuntimes }
            : {}),
          ...(serviceSources.recipePackageDirectory
            ? { recipePackageDirectory: serviceSources.recipePackageDirectory }
            : {}),
          ...(serviceSources.marketplace
            ? { handDownAllowlist: (directory: string) => serviceSources.marketplace!.handDown(directory) }
            : {}),
          // Lease-guarded Projects, when the operator configured them (`_project-lease-environment.ts`).
          ...(projectLeases !== undefined && systemStore !== undefined
            ? { leaseEnvironment: (projectId: string, role: ProjectLeaseRole) => projectLeaseEnvironment(projectLeases, systemStore, projectId, role) }
            : {}),
          // Remote App shards, when the operator named where Projects reach the Platform (`_app-shard-environment.ts`).
          ...(appShards !== undefined && systemStore !== undefined
            ? { appShardEnvironment: (projectId: string, placement: { readonly nodeId: string; readonly epoch: number }) => appShardEnvironment(appShards, systemStore, projectId, placement.nodeId, placement.epoch) }
            : {}),
          // Without this a frontend Project cannot start at all: the driver
          // refuses rather than falling through to the Zelavis runner and
          // failing in a way that looks like a broken frontend.
          serverFrontend: {
            // The same directory the package installer writes to. Resolving
            // against anything else would look for installed packages where
            // none are.
            resolveFrontendDirectory: createLocalFrontendDirectoryResolver({
              directory: serviceDirectory,
              ...(serviceOptions ?? {}),
            }),
          },
        };
        // The Agent is resolved here rather than left to the driver so the
        // sweep below can run: the adapter's `resolve` is async, and a driver
        // constructor is not.
        // The authority key exists before the Agent is contacted, so an Agent
        // started first finds the trust file as soon as the Platform starts.
        if (!platformAuthority && (projectOptions?.agentEndpoint || projectOptions?.remoteDispatch) &&
            systemStore && !isProjectRuntime) {
          platformAuthority = yield* integration(() => readOrCreatePlatformAuthorityKey(
            join(dataDirectory, "system", "agent-authority"),
          ));
        }
        agentClient = projectOptions?.agentEndpoint
          ? yield* integration(() => createAgentProcessClient({
              directory: resolve(projectOptions.agentEndpoint!),
            }))
          : undefined;
        runtimeOptions.agent = agentClient
          ? // Fails rather than falling back to in-process execution: a host
            // that asked for a supervised Agent and silently got Projects
            // inside the Platform has the opposite of what it configured, and
            // would only find out when the Platform next died.
            agentClient
          : createLocalAgentProcessRunner({
              stateDirectory: join(runtimeOptions.directory, ".agent-processes"),
            });
        agentRunner = runtimeOptions.agent;

        projectRuntime = createLocalProjectRuntime(runtimeOptions);
        if (projectOptions?.remoteDispatch && platformAuthority) {
          const remote = projectOptions.remoteDispatch;
          // Machines that enroll need the Platform's public keys; publishing them also turns enrollment on.
          if (systemStore) yield* publishAgentTrust(systemStore, platformAuthority.trust);
          if (systemStore && options.enrollmentEndpoint) yield* publishEnrollmentEndpoint(systemStore, options.enrollmentEndpoint);
          const sources = yield* loadRemoteNodeSources({
            localNodeId: remote.localNodeId,
            staticNodes: remote.nodes,
            ...(systemStore ? { registry: createNodeEnrollmentAuthority({ store: systemStore }) } : {}),
            loadDestination: (node) =>
              integration(() => readFile(resolve(node.caFile), "utf8")).pipe(
                Effect.map((caPem) => ({ url: node.url, agentId: node.agentId, caPem })),
              ),
            probe: (destination, nodeId) => integration(() => probeProjectAgent(destination, nodeId)),
            workerRuntime: { runtimeEngine: "node", runtimeDriver: "local-project" },
          });
          const dispatchOptions = {
            localNodeId: remote.localNodeId,
            projectsDirectory: runtimeOptions.directory,
            destinations: sources.destinations,
            cacheDestinations: sources.cacheDestinations,
            ...(sources.resolveDestination ? { resolveDestination: sources.resolveDestination } : {}),
            keyId: platformAuthority.signer.keyId,
            privateKey: platformAuthority.signer.privateKey,
          };
          projectDispatcher = createHttpsProjectDispatcher(dispatchOptions);
          if (databaseOptions !== false && nextSubsystems.database) {
            const cluster = createCacheIssuer(dispatchOptions);
            nextSubsystems.database = {
              ...nextSubsystems.database,
              discoverCache: cluster.issue(JSON.stringify(["platform", remote.localNodeId])),
            };
          }
          remoteReplicas = createReplicaTransport(dispatchOptions);
          // Only remote Nodes can host a shard: the local Node has no Agent listener for shard storage.
          appShardNodes = () => present(sources.inventoryNodes().pipe(Effect.map((nodes) => nodes.flatMap((node): AppShardPlacementNode[] => {
            if (node.status !== "ready" || !node.capacity?.cpuCores || !node.capacity.memoryBytes || !node.capacity.diskBytes) return [];
            const storageEngines = storageEnginesFromLabels(node.labels);
            return [{
              id: node.id, ready: true,
              cpuCores: node.capacity.cpuCores, memoryBytes: node.capacity.memoryBytes, diskBytes: node.capacity.diskBytes,
              storageEngines,
            }];
          }))));
          const localNode = {
            id: remote.localNodeId, status: "ready" as const,
            roles: (projectLeases !== undefined
              && projectLeases.node !== remote.localNodeId
              && projectLeases.standby !== remote.localNodeId
              ? ["gateway", "control"] : ["gateway", "control", "worker"]) as readonly ("gateway" | "control" | "worker")[],
            runtimeEngine: "node", runtimeDriver: "local-project",
          };
          nextSubsystems.fabric = {
            localNode,
            inventory: {
              nodes: () => present(sources.inventoryNodes().pipe(
                Effect.map((remoteNodes): FabricNode[] => [localNode, ...remoteNodes]),
              )),
            },
          };
        }

        // Order matters. Adopt first, so a Project the Agent is still running
        // is taken over rather than killed; reclaim second, so what is left
        // afterwards is what nothing can drive. Reclaiming first would stop
        // every Project on the host and then start them again, which is the
        // opposite of what running the Agent separately is for.
        yield* integration(() => projectRuntime!.adopt?.()).pipe(Effect.catch(() => Effect.void));

        // What remains is unowned: processes from a crashed Platform that no
        // driver claimed. Reconciliation would reclaim the Projects it
        // restarts, but a Project the operator has since stopped is never
        // started again — and so would never be reclaimed at all.
        yield* integration(() => runtimeOptions.agent!.reclaim?.(undefined, {
          // Detached environment processes still have replayable pipes in the
          // Agent and are reclaimed by their persisted session, not as orphaned
          // Project runtimes during Platform boot.
          preservePrefixes: [REMOTE_ENVIRONMENT_WORKLOAD_PREFIX],
        })).pipe(Effect.catch(() => Effect.void));
      }
      // Host operations are requestable only through a supervised Agent,
      // and only the Platform holds the key the Agent trusts.
      let hostOperations: ZelavisHostOperationBroker | undefined;
      const operationAgent = hostAgentClient ?? agentClient;
      if (operationAgent && platformAuthority && systemStore) {
        hostOperations = createHostOperationBroker({
          agent: operationAgent,
          signer: platformAuthority.signer,
          store: systemStore,
          allowsOperation: (id) => id !== FIRECRACKER_PROJECT_OPERATION && id !== HARDENED_PROJECT_OPERATION && id !== DOCKER_PROJECT_OPERATION && id !== HTTP_PROJECT_OPERATION,
        });
      }

      // These privileged operations are only reachable from Project lifecycle
      // code. The installed manifest is deliberately absent from the public
      // host-operation catalogue and accepts no caller-supplied paths.
      const isolationAgent = hostAgentClient && platformAuthority && systemStore &&
        options.installation?.instance === "default"
        ? hostAgentClient : undefined;
      const isolationInvoker = (operation: string, timeoutMs: number) => {
        if (!isolationAgent) return undefined;
        const broker = createHostOperationBroker({
          agent: isolationAgent, signer: platformAuthority!.signer, store: systemStore!, rateLimit: false,
          allowsOperation: id => id === operation,
        });
        return createAgentHostOperationInvoker({
          broker: { submit: (input, principal) => broker.submit({ ...input, deadlineMs: timeoutMs }, principal) },
          agent: isolationAgent,
          principal: { id: `system:platform:${operation}`, type: "system", permissions: ["server.isolation.manage"] },
          timeoutMs,
        });
      };
      const firecrackerInvoker = isolationInvoker(FIRECRACKER_PROJECT_OPERATION, 120_000);
      const firecracker = projectsEnabled && !isProjectRuntime ? createFirecrackerProjectRuntime({ execute: firecrackerInvoker?.execute,
        projectsDirectory: projectOptions?.directory ? resolve(projectOptions.directory) : join(dataDirectory, "projects"),
      }) : undefined;
      const firecrackerQualification = firecracker && (projectOptions?.remoteDispatch || projectLeases || appShards
        ? { ...firecracker.qualification, probe: () => Promise.resolve({ ready: false, error: "New Firecracker Projects require a single-node installation with local App data." }) }
        : firecracker.qualification);
      const hardenedInvoker = isolationInvoker(HARDENED_PROJECT_OPERATION, 60_000);
      const dockerInvoker = isolationInvoker(DOCKER_PROJECT_OPERATION, 60_000);
      const httpInvoker = isolationInvoker(HTTP_PROJECT_OPERATION, 60_000);
      const http = projectsEnabled && !isProjectRuntime && dockerInvoker && httpInvoker && !projectLeases && !appShards
        ? createHttpProjectRuntime({
            httpPoolBudget: projectOptions?.httpPoolBudget,
            remote: remoteReplicas, localNodeId: projectOptions?.remoteDispatch?.localNodeId, store: systemStore!,
            execute: (operation, args) => (operation === HTTP_PROJECT_OPERATION ? httpInvoker : dockerInvoker).execute(operation, args),
          }) : undefined;
      const hardened = projectsEnabled && !isProjectRuntime && hardenedInvoker ? createHardenedProjectRuntime({
        execute: hardenedInvoker.execute,
        supportsLocalProjects: !projectOptions?.remoteDispatch && !projectLeases && !appShards,
        retainedProxyPort: id => present(Effect.gen(function* () {
          const project = (yield* integration(() => systemStore!.get("projects", id)))?.value;
          if (!isRecord(project) || project.isolationMode !== "hardened-os" || !isRecord(project.runtime) ||
              project.runtime.status !== "running" || !isString(project.runtime.url)) return undefined;
          const port = Number(/^http:\/\/127\.0\.0\.1:([0-9]{4,5})$/u.exec(project.runtime.url)?.[1]);
          return port >= 1024 && port <= 65535 ? port : undefined;
        })),
      }) : undefined;

      let edgeManager: ZelavisEdgeManager | undefined;
      let edgeRoutes: ZelavisEdgeRouteStore | undefined;
      let edgeCertificates: ZelavisCertificateController | undefined;
      if (options.edge !== false && options.installation?.edge !== false && !isProjectRuntime && systemStore) {
        edgeRoutes = createZelavisEdgeRouteStore({ store: systemStore });
        const masterSecret = yield* integration(() => loadPlatformMasterSecret(systemStore));
        edgeCertificates = createZelavisCertificateController({
          store: systemStore,
          masterSecret,
        });

        if (hostOperations && operationAgent) {
          const invoker = createAgentHostOperationInvoker({
            broker: hostOperations,
            agent: operationAgent,
          });
          const baseDir = join(dataDirectory, "edge", "traefik");
          const traefikAdapter = createTraefikEdgeAdapter({
            baseDir,
            invoker,
            routeStore: edgeRoutes,
          });
          const traefikCerts = createTraefikCertificateDistributor({
            baseDir,
            invoker,
            certificateResolver: (ref) => present(Effect.gen(function* () {
              const resolved = yield* integration(() => Promise.resolve(edgeCertificates?.resolveCertificate(ref)));
              return resolved ? { certPem: resolved.certPem, keyPem: resolved.keyPem } : undefined;
            })),
          });
          const routeStore = edgeRoutes;
          edgeManager = createZelavisEdgeManager({
            store: systemStore,
            defaultAdapterId: "traefik",
            adapters: [traefikAdapter],
            certificates: traefikCerts,
            getPublication: () => present(Effect.gen(function* () {
              const current = yield* integration(() => routeStore.getCurrentPublication());
              return current ? toPublicationSummary(current) : undefined;
            })),
          });
          yield* integration(() => edgeManager!.reconcile()).pipe(Effect.catch(() => Effect.void));
        }
      }

      const externalTarget = options.externalProjectDomainTarget;
      if (externalTarget !== undefined && !isProjectDomainLoopbackTarget(externalTarget)) {
        return yield* new IntegrationFailure(new Error("External Project domain ingress requires a fixed IPv4 loopback HTTP target with a port."));
      }
      const probeProjectDomain = (hostname: string, mode: ProjectDomainTlsMode, target?: string) => present(Effect.gen(function* () {
        const url = new URL(PROJECT_DOMAIN_PROBE_PATH, target ?? (mode === "managed" ? "https://127.0.0.1" : "http://127.0.0.1"));
        const result = yield* integration(() => fetchNodeSite(url, {
          method: "GET", headers: { host: hostname }, signal: AbortSignal.timeout(2500),
        }, mode === "managed" ? { servername: hostname } : undefined));
        if (result.body) yield* integration(() => result.body!.cancel());
        return result.status === 204 && result.headers.get("x-zelavis-project-domain") === "ready";
      }));
      const probeProjectDomainWithdrawal = (hostname: string) => present(Effect.gen(function* () {
        const reachable = yield* integration(() => probeProjectDomain(hostname, "external"));
        if (!reachable) return false;
        // The fixed local adapter may fall back to its own certificate after withdrawal.
        const response = yield* integration(() => fetchNodeSite(new URL(PROJECT_DOMAIN_PROBE_PATH, "https://127.0.0.1"), {
          method: "GET", headers: { host: hostname }, signal: AbortSignal.timeout(2500),
        }, { servername: hostname, rejectUnauthorized: false }));
        if (response.body) yield* integration(() => response.body!.cancel());
        return response.status === 404 && !response.headers.has("x-zelavis-project-domain");
      }));

      const remoteEnvironment = !isProjectRuntime && agentRunner
        ? createAgentRemoteEnvironment({ runner: agentRunner })
        : undefined;
      const edgePreviews = !isProjectRuntime && projectsEnabled && systemStore && projectOptions?.previewHost !== false
        ? createZelavisEdgePreviews({
            store: systemStore,
            host: createNodeEdgePreviewHost(projectOptions?.previewHost ?? (options.installation?.edge ? "0.0.0.0" : "127.0.0.1")),
          })
        : undefined;
      if (edgePreviews) stores.add(edgePreviews);

      let cloudCapacity: CloudCapacityController | undefined;
      if (options.cloud !== false && options.enrollmentEndpoint && systemStore && !isProjectRuntime) {
        const endpoint = options.enrollmentEndpoint;
        const store = systemStore;
        const masterSecret = yield* integration(() => loadPlatformMasterSecret(store));
        // One stable id per installation: it labels every machine this Platform creates.
        const platformId = yield* integration(() => store.setIfAbsent("fabric.cloud-platform.v1", "id", crypto.randomUUID()))
          .pipe(Effect.map((result) => String(result.record.value)));
        cloudCapacity = yield* composeCloudCapacity({
          store, masterSecret, platformId, bundlePath: fileURLToPath(new URL("./capacity/bundle.js", import.meta.url)), endpoint,
          workDir: join(dataDirectory, "system", "cloud"),
        }).pipe(Effect.mapError((error) => new IntegrationFailure(error)));
      }

      const authoritativeDns = createAuthoritativeDnsTxtResolver();
      return {
        subsystems: nextSubsystems,
        role: isProjectRuntime ? "project" : "platform",
        ...(!isProjectRuntime && options.releaseCommitted ? { [platformReleaseCommitted]: options.releaseCommitted } : {}),
        ...(serviceSources.bundleStore ? { bundleStore: serviceSources.bundleStore } : {}),
        serviceRegistry: serviceSources.serviceRegistry,
        ...(projectDispatcher ? { projectDispatcher } : {}),
        ...(appShardNodes ? { appShards: { nodes: appShardNodes } } : {}),
        ...(appShards !== undefined && systemStore !== undefined
          ? { appShardEnvironment: (projectId: string, nodeId: string, epoch: number) => appShardEnvironment(appShards, systemStore, projectId, nodeId, epoch) }
          : {}),
        ...(projectLeases !== undefined && systemStore !== undefined ? {
          projectLeases: {
            nodeId: projectLeases.node,
            standbyNodeId: projectLeases.standby,
            environment: (projectId: string, nodeId: string, role: ProjectLeaseRole) => projectLeaseEnvironmentAt(projectLeases, systemStore, projectId, nodeId, role),
          },
        } : {}),
        resources: {
          systemStore,
          publicSiteFetch: fetchNodeSite,
          projectRuntime: projectsEnabled ? projectRuntime : undefined,
          ...(firecracker?.migration ? { firecrackerMigration: {
            ...firecracker.migration,
            candidate: (project) => projectOptions?.remoteDispatch || projectLeases || appShards
              ? present(new IntegrationFailure(new Error("Firecracker migration requires local placement and local App data.")))
              : firecracker.migration!.candidate(project),
            cleanupSource: (project) => projectRuntime!.destroy(project.id),
          } } : {}),
          isolationHost: isProjectRuntime
            ? undefined
            : createIsolationHost({
                host: createNodeIsolationHostProbes(),
                engineVersion: ZELAVIS_VERSION,
                dockerRuntime: http?.driver,
                httpRuntime: http?.driver,
                sampleReplicaLoad: http?.sample,
                remoteHttpReplicas: !!remoteReplicas && !!http,
                dockerProbe: http?.probe,
                storage: http?.storage,
                projectRuntime: projectsEnabled ? projectRuntime : undefined,
                hardenedProjectRuntime: hardened?.driver,
                hardenedQualification: hardened ? {
                  probe: hardened.probe,
                  supports: (target) => target.kind === "zelavis",
                } : undefined,
                microVmProjectRuntime: firecracker?.driver,
                microVmQualification: firecrackerQualification,
              }),
          ...(hostOperations ? { hostOperations } : {}),
          ...(cloudCapacity ? { cloudCapacity } : {}),
          // What recipes can be installed here: the tools already present, plus what an approved package
          // set (with the operation Agent) or Homebrew could add. Checked when a Project is created or started.
          ...(!isProjectRuntime ? { projectInstallHost: () => present(availableRequirements(provisionableRequirements(hostOperations !== undefined)).pipe(
            Effect.map((requirements) => ({ drivers: http ? ["js" as const, "oci" as const] : ["js" as const], requirements, ...(runtimePlatform() ? { platform: runtimePlatform()! } : {}) })))) } : {}),
          ...(remoteEnvironment ? { remoteEnvironment } : {}),
          ...(!isProjectRuntime && systemStore ? {
            edgeDnsProviders: [cloudflareDnsProvider, hetznerDnsProvider, godaddyDnsProvider, ionosDnsProvider, namecheapDnsProvider],
            edgeRegistrars: [namecheapRegistrar, godaddyRegistrar, openSrsRegistrar],
            edgeAuthoritativeTxt: authoritativeDns,
          } : {}),
          ...(!isProjectRuntime && systemStore ? { projectDomainIngress: {
            dns: authoritativeDns,
            ...(externalTarget ? { externalTarget } : {}),
            preflight: (hostname: string) => present(Effect.gen(function* () {
              const dns = yield* integration(() => preflightHostname(hostname));
              return dns.valid && dns.dnsResolved && (yield* integration(() => probeProjectDomain(hostname, "external")));
            })),
            probe: (hostname: string, mode: ProjectDomainTlsMode) => probeProjectDomain(hostname, mode,
              mode === "external" ? externalTarget : undefined),
            probeWithdrawal: probeProjectDomainWithdrawal,
          } } : {}),
          ...(edgeManager ? { edge: edgeManager } : {}),
          ...(edgeRoutes ? { edgeRoutes } : {}),
          ...(edgePreviews ? { edgePreviews } : {}),
          ...(edgeCertificates ? { edgeCertificates } : {}),
          kv: options.kv === false ? undefined : createMemoryKeyValueStore(),
          files: fileStorage,
          servicePackages: serviceSources.servicePackages,
          ...(serviceSources.marketplace ? { marketplace: serviceSources.marketplace.control } : {}),
          ...(!isProjectRuntime && systemStore ? { updates: createNodeUpdateControl({ dataDirectory }) } : {}),
          ...(!isProjectRuntime && systemStore ? { diagnostics: createNodeDiagnosticsControl({ dataDirectory }) } : {}),
          ...(!isProjectRuntime && systemStore ? { telemetry: createNodeTelemetryControl({ dataDirectory }) } : {}),
          ...(!isProjectRuntime && systemStore && options.terminal !== false ? { terminal: options.terminal ?? createNodeTerminalControl({ dataDirectory }) } : {}),
          ...(platformBackups === undefined ? {} : { platformBackups }),
        },
        metadata: {
          runtime: "node",
          role: isProjectRuntime ? "project" : "platform",
          ...(systemStore
            ? { systemStore: systemStoreFilename }
            : {}),
          ...(projectRuntime ? { projectRuntime: projectRuntime.name } : {}),
        },
      };
      }));
    },
  });
}
