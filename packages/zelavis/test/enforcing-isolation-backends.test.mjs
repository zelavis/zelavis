import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { Semaphore } from "effect";
import {
  BACKEND_MIGRATION_PHASES,
  ZelavisBackendMigrationError,
  ZelavisDeploymentBackendConflictError,
  ZelavisIsolationPolicyError,
  allocateProjectUidGid,
  buildHardenedSystemdUnitProperties,
  compareIsolationProfiles,
  createBackendMigrationController,
  createBuiltinDeploymentBackends,
  createDeploymentBackendManager,
  createDeploymentBackendProjectRuntime,
  detectFirecrackerMicroVm,
  validateFirecrackerMicroVmSpec,
  validateHardenedNativeProfile,
  validateOciContainerPolicy,
} from "../dist/backends/index.js";
import {
  ZelavisConfinementError,
  assertNoSymlinkOrHardlinkEscape,
  createNodeBackendHostProbes,
  verifyLinuxHardenedExecution,
} from "../dist/adapters/node.js";
import { createMemorySystemStore, createProjectManager } from "../dist/index.js";

function createFakeHost(options = {}) {
  const existingPaths = new Set(options.existingPaths ?? []);
  const commands = options.commands ?? {};
  return {
    platform: options.platform ?? "linux",
    async pathExists(path) {
      return existingPaths.has(path);
    },
    async readTextFile() {
      return undefined;
    },
    async runProbeCommand(executable, args) {
      const key = `${executable} ${args.join(" ")}`;
      const entry = commands[key] ?? commands[executable];
      if (!entry) {
        return { code: 127, stdout: "", stderr: "not found", missing: true, timedOut: false };
      }
      return {
        code: entry.code ?? 0,
        stdout: entry.stdout ?? "",
        stderr: entry.stderr ?? "",
        missing: entry.missing ?? false,
        timedOut: entry.timedOut ?? false,
      };
    },
  };
}

test("hardened-native profile enforces stable unprivileged UID/GID, strict paths, namespaces, seccomp, and systemd properties", () => {
  const allocA = allocateProjectUidGid("proj-alpha");
  const allocB = allocateProjectUidGid("proj-alpha");
  const allocOther = allocateProjectUidGid("proj-beta");
  assert.deepEqual(allocA, allocB);
  assert.ok(allocA.uid >= 20_000 && allocA.uid <= 59_999);
  assert.equal(allocA.uid, allocA.gid);
  assert.notEqual(allocA.uid, allocOther.uid);
  assert.throws(
    () => allocateProjectUidGid("proj-alpha", { min: 0, max: 5000 }),
    ZelavisIsolationPolicyError,
  );

  const validSpec = {
    projectId: "proj-alpha",
    uid: allocA.uid,
    gid: allocA.gid,
    projectRoot: "/var/lib/zelavis/projects/proj-alpha",
    readOnlyCodePath: "/var/lib/zelavis/projects/proj-alpha/code",
    writablePaths: [
      "/var/lib/zelavis/projects/proj-alpha/data",
      "/var/lib/zelavis/projects/proj-alpha/media",
    ],
    privateTmp: true,
    privateRun: true,
    privateProc: true,
    rejectSymlinksAndHardlinks: true,
    namespaces: ["mount", "pid", "ipc", "uts"],
    seccompProfile: "strict-service",
    macPolicy: "apparmor",
    limits: {
      memoryMaxBytes: 256 * 1024 * 1024,
      pidsMax: 128,
      cpuQuotaPercent: 100,
      diskQuotaBytes: 1024 * 1024 * 1024,
      inodeQuota: 10_000,
    },
  };

  assert.equal(validateHardenedNativeProfile(validSpec).ok, true);
  const props = buildHardenedSystemdUnitProperties(validSpec);
  assert.ok(props.includes(`User=${allocA.uid}`));
  assert.ok(props.includes("ProtectSystem=strict"));
  assert.ok(props.includes("PrivateTmp=yes"));
  assert.ok(props.includes("ProtectProc=invisible"));
  assert.ok(props.includes("NoNewPrivileges=yes"));
  assert.ok(props.includes("TasksMax=128"));

  const invalid = validateHardenedNativeProfile({
    ...validSpec,
    uid: 0,
    writablePaths: [
      "/var/lib/zelavis/projects/proj-alpha/code/sub",
      "/etc",
    ],
    privateTmp: false,
    rejectSymlinksAndHardlinks: false,
    namespaces: ["mount"],
  });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.violations.some((v) => v.includes("uid")));
  assert.ok(invalid.violations.some((v) => v.includes("overlaps readOnlyCodePath")));
  assert.ok(invalid.violations.some((v) => v.includes("escapes projectRoot")));
  assert.ok(invalid.violations.some((v) => v.includes("rejectSymlinksAndHardlinks")));
  assert.throws(() => buildHardenedSystemdUnitProperties({ ...validSpec, uid: 0 }), ZelavisIsolationPolicyError);
});

test("enforcing Docker/OCI policy accepts locked-down specs and rejects floating tags, host networking, privileged mode, docker.sock, arbitrary bind mounts, and public DB ports", () => {
  const goodSpec = {
    projectId: "proj-oci",
    projectDataDir: "/var/lib/zelavis/projects/proj-oci/data",
    image: "ghcr.io/zelavis/runtime@sha256:" + "a".repeat(64),
    networkName: "zelavis-net-proj-oci",
    networkMode: "project-private",
    privileged: false,
    pidMode: "private",
    ipcMode: "private",
    readOnlyRootfs: true,
    capDrop: ["ALL"],
    noNewPrivileges: true,
    user: "24001:24001",
    volumes: ["zelavis-vol-proj-oci-data"],
    bindMounts: [
      {
        source: "/var/lib/zelavis/projects/proj-oci/data/uploads",
        target: "/app/uploads",
        readOnly: false,
      },
    ],
    portBindings: [
      { hostIp: "127.0.0.1", hostPort: 18080, containerPort: 3000, purpose: "http" },
    ],
    encryptedBackups: true,
    limits: {
      memoryMaxBytes: 512 * 1024 * 1024,
      pidsMax: 256,
      cpuCores: 2,
      diskQuotaBytes: 2 * 1024 * 1024 * 1024,
    },
  };
  assert.deepEqual(validateOciContainerPolicy(goodSpec), { ok: true, violations: [] });

  const hostileSpec = {
    ...goodSpec,
    image: "node:24-alpine",
    networkMode: "host",
    privileged: true,
    pidMode: "host",
    ipcMode: "host",
    readOnlyRootfs: false,
    capDrop: [],
    capAdd: ["SYS_ADMIN"],
    noNewPrivileges: false,
    user: "0:0",
    encryptedBackups: false,
    bindMounts: [
      { source: "/var/run/docker.sock", target: "/var/run/docker.sock", readOnly: false },
      { source: "/srv/other-tenant", target: "/leak", readOnly: true },
    ],
    portBindings: [
      { hostIp: "0.0.0.0", hostPort: 3306, containerPort: 3306, purpose: "database" },
      { hostIp: "0.0.0.0", hostPort: 8080, containerPort: 3000, purpose: "http" },
    ],
  };
  const res = validateOciContainerPolicy(hostileSpec);
  assert.equal(res.ok, false);
  assert.ok(res.violations.some((v) => v.includes("digest-pinned")));
  assert.ok(res.violations.some((v) => v.includes("networkMode")));
  assert.ok(res.violations.some((v) => v.includes("Privileged")));
  assert.ok(res.violations.some((v) => v.includes("docker.sock") || v.includes("control sockets")));
  assert.ok(res.violations.some((v) => v.includes("Arbitrary host bind mount")));
  assert.ok(res.violations.some((v) => v.includes("Database port binding")));
  assert.ok(res.violations.some((v) => v.includes("Public host port binding")));
  assert.ok(res.violations.some((v) => v.includes("encrypted")));
});

test("Firecracker microVM isolation is an optional Native mode that refuses without fallback when KVM/jailer is absent", async () => {
  const noKvmHost = createFakeHost({
    platform: "linux",
    existingPaths: [],
    commands: {
      firecracker: { stdout: "Firecracker v1.9.1\n" },
      jailer: { stdout: "Jailer v1.9.1\n" },
    },
  });
  const noKvmDetection = await detectFirecrackerMicroVm(noKvmHost);
  assert.equal(noKvmDetection.state, "unavailable");
  assert.equal(noKvmDetection.healthy, false);
  assert.equal(noKvmDetection.details?.kvmAvailable, false);
  assert.match(noKvmDetection.error ?? "", /\/dev\/kvm.*not fall back to standard process isolation/i);

  const readyHost = createFakeHost({
    platform: "linux",
    existingPaths: ["/dev/kvm"],
    commands: {
      firecracker: { stdout: "Firecracker v1.9.1\n" },
      jailer: { stdout: "Jailer v1.9.1\n" },
    },
  });
  const readyDetection = await detectFirecrackerMicroVm(readyHost);
  assert.equal(readyDetection.state, "ready");
  assert.equal(readyDetection.installed, true);
  assert.equal(readyDetection.healthy, true);
  assert.equal(readyDetection.version, "1.9.1");

  // Built-in backends stay Native + Docker, with Firecracker exposed as a Native isolation option.
  const stubDriver = { name: "stub-native", runtimeKinds: ["native"] };
  const stubMicroVmDriver = { name: "stub-native-microvm", runtimeKinds: ["native"] };
  const readyStore = createMemorySystemStore();
  const readyManager = createDeploymentBackendManager({
    store: readyStore,
    backends: createBuiltinDeploymentBackends({
      host: readyHost,
      nativeProjectRuntime: stubDriver,
      nativeMicroVmProjectRuntime: stubMicroVmDriver,
    }),
  });
  const snapshots = await readyManager.list();
  assert.deepEqual(snapshots.map((b) => b.id), ["native", "docker"]);
  const nativeSnap = snapshots.find((b) => b.id === "native");
  assert.equal(nativeSnap?.isolationMode, "process");
  assert.equal(nativeSnap?.capabilities.isolationBoundary, "process");
  assert.equal(nativeSnap?.isolationModes?.find((m) => m.id === "microvm")?.state, "ready");
  assert.equal(nativeSnap?.isolationModes?.find((m) => m.id === "microvm")?.available, true);

  // Switching Native to microvm succeeds on a KVM-capable VPS with a registered microVM driver.
  const updatedPolicy = await readyManager.setIsolation("native", "microvm");
  assert.equal(updatedPolicy.isolationModes?.native, "microvm");
  assert.equal(readyManager.projectCapabilities("native", "microvm")?.isolationBoundary, "microvm");
  const updatedNative = (await readyManager.list()).find((b) => b.id === "native");
  assert.equal(updatedNative?.isolationMode, "microvm");
  assert.equal(updatedNative?.capabilities.isolationBoundary, "microvm");

  // Switching to microvm on a VPS without /dev/kvm refuses with ConflictError and never falls back.
  const noKvmManager = createDeploymentBackendManager({
    store: createMemorySystemStore(),
    backends: createBuiltinDeploymentBackends({
      host: noKvmHost,
      nativeProjectRuntime: stubDriver,
      nativeMicroVmProjectRuntime: stubMicroVmDriver,
    }),
  });
  await assert.rejects(
    () => noKvmManager.setIsolation("native", "microvm"),
    (err) => err instanceof ZelavisDeploymentBackendConflictError && /\/dev\/kvm/i.test(err.message),
  );
  assert.equal(noKvmManager.projectCapabilities("native")?.isolationBoundary, "process");

  // Switching to microvm when KVM is ready but no microVM runtime driver is registered also refuses honestly.
  const detectOnlyManager = createDeploymentBackendManager({
    store: createMemorySystemStore(),
    backends: createBuiltinDeploymentBackends({
      host: readyHost,
      nativeProjectRuntime: stubDriver,
    }),
  });
  await assert.rejects(
    () => detectOnlyManager.setIsolation("native", "microvm"),
    (err) => err instanceof ZelavisDeploymentBackendConflictError && /no registered Project runtime driver/i.test(err.message),
  );

  const validVm = {
    projectId: "proj-vm",
    vcpuCount: 2,
    memSizeMib: 512,
    diskBytes: 512 * 1024 * 1024,
    kernelImagePath: "/var/lib/zelavis/vm/vmlinux",
    rootfsImagePath: "/var/lib/zelavis/projects/proj-vm/rootfs.ext4",
    apiSocketPath: "/run/zelavis/vm/proj-vm/firecracker.sock",
    apiSocketMode: 0o600,
    jailer: {
      enabled: true,
      chrootBaseDir: "/var/lib/zelavis/jailer",
      uid: 25_001,
      gid: 25_001,
      seccompLevel: 2,
    },
    network: {
      tapDevice: "fc-projvm01",
      netnsName: "zelavis-ns-proj-vm",
      provisionedByHostOperation: true,
      macAddress: "06:00:ac:10:00:02",
    },
    dockerInMicroVm: true,
  };
  assert.deepEqual(validateFirecrackerMicroVmSpec(validVm), { ok: true, violations: [] });

  const weakVm = validateFirecrackerMicroVmSpec({
    ...validVm,
    apiSocketPath: "/tmp/fc.sock",
    apiSocketMode: 0o666,
    jailer: { ...validVm.jailer, enabled: false, uid: 0, seccompLevel: 0 },
    network: { ...validVm.network, provisionedByHostOperation: false },
  });
  assert.equal(weakVm.ok, false);
  assert.ok(weakVm.violations.some((v) => v.includes("jailer confinement")));
  assert.ok(weakVm.violations.some((v) => v.includes("seccompLevel")));
  assert.ok(weakVm.violations.some((v) => v.includes("0o600")));
  assert.ok(weakVm.violations.some((v) => v.includes("registered host operations")));
});

test("profile comparison matrix captures real native-Linux baseline evidence for all four profiles", () => {
  const profiles = compareIsolationProfiles();
  assert.deepEqual(profiles.map((p) => p.id), ["native", "hardened-native", "docker", "firecracker"]);
  assert.equal(profiles.find((p) => p.id === "native")?.enforcing, false);
  assert.equal(profiles.find((p) => p.id === "hardened-native")?.enforcing, true);
  assert.equal(profiles.find((p) => p.id === "firecracker")?.backend, "native");
  assert.equal(profiles.find((p) => p.id === "firecracker")?.isolationMode, "microvm");
  assert.equal(profiles.find((p) => p.id === "firecracker")?.sharedKernel, false);
  assert.ok((profiles.find((p) => p.id === "hardened-native")?.measuredBaseline.coldStartMs ?? 0) > 0);
});

test("durable backend migration traverses every phase, refuses unavailable targets, rolls back on verification failure, and reconciles crashes", async () => {
  const store = createMemorySystemStore();
  const readyHost = createFakeHost({
    platform: "linux",
    existingPaths: ["/dev/kvm"],
    commands: {
      docker: { stdout: JSON.stringify({ Server: { Version: "27.1.0", Os: "linux", Arch: "amd64" } }) },
      "docker info --format {{json .SecurityOptions}}": { stdout: '["name=seccomp,profile=builtin"]' },
      firecracker: { stdout: "Firecracker v1.9.1\n" },
      jailer: { stdout: "Jailer v1.9.1\n" },
    },
  });
  const manager = createDeploymentBackendManager({
    store,
    backends: createBuiltinDeploymentBackends({ host: readyHost }),
  });
  const controller = createBackendMigrationController({ store, backends: manager });

  const calls = [];
  const happyHooks = {
    async backupSource() {
      calls.push("backup");
      return { backupId: "bkp-1", checksum: "sha256:abc", encrypted: true };
    },
    async prepareTarget() {
      calls.push("prepare");
    },
    async restoreTarget() {
      calls.push("restore");
    },
    async verifyTarget() {
      calls.push("verify");
      return { healthy: true, checksumMatched: true, restartVerified: true };
    },
    async cutover() {
      calls.push("cutover");
    },
    async rollbackTarget() {
      calls.push("rollback");
    },
  };

  const committed = await controller.migrate(
    {
      migrationId: "mig-happy",
      projectId: "proj-1",
      sourceBackend: "native",
      sourceIsolationMode: "process",
      targetBackend: "native",
      targetIsolationMode: "microvm",
    },
    happyHooks,
  );
  assert.equal(committed.phase, "committed");
  assert.equal(committed.sourceIsolationMode, "process");
  assert.equal(committed.targetIsolationMode, "microvm");
  assert.equal(committed.cutoverCommitted, true);
  assert.deepEqual(committed.phaseHistory, [
    "requested",
    "validating",
    "backing_up",
    "preparing_target",
    "restoring_target",
    "verifying",
    "ready_for_cutover",
    "cutting_over",
    "committed",
  ]);
  assert.deepEqual(calls, ["backup", "prepare", "restore", "verify", "cutover"]);
  assert.ok(BACKEND_MIGRATION_PHASES.includes("ready_for_cutover"));

  // Verification failure rolls back cleanly without cutover
  let rolledBack = false;
  let cutoverCalled = false;
  const failedVerify = await controller.migrate(
    {
      migrationId: "mig-verify-fail",
      projectId: "proj-1",
      sourceBackend: "native",
      targetBackend: "docker",
    },
    {
      ...happyHooks,
      async verifyTarget() {
        return { healthy: true, checksumMatched: false, restartVerified: true, detail: "Checksum mismatch" };
      },
      async cutover() {
        cutoverCalled = true;
      },
      async rollbackTarget() {
        rolledBack = true;
      },
    },
  );
  assert.equal(failedVerify.phase, "rolled_back");
  assert.equal(rolledBack, true);
  assert.equal(cutoverCalled, false);
  assert.match(failedVerify.error ?? "", /Checksum mismatch/);

  // Simulated crash after restoring_target reconciles cleanly to rolled_back
  let reconcileRollback = false;
  const crashed = await controller.migrate(
    {
      migrationId: "mig-crash",
      projectId: "proj-1",
      sourceBackend: "native",
      sourceIsolationMode: "process",
      targetBackend: "native",
      targetIsolationMode: "microvm",
      stopAfterPhase: "restoring_target",
    },
    happyHooks,
  );
  assert.equal(crashed.phase, "restoring_target");
  const recovered = await controller.reconcile(
    "mig-crash",
    {
      ...happyHooks,
      async rollbackTarget() {
        reconcileRollback = true;
      },
    },
    "rollback",
  );
  assert.equal(recovered.phase, "rolled_back");
  assert.equal(reconcileRollback, true);

  // Unavailable target isolation mode (KVM absent) refuses with explanation and never falls back to process
  const noKvmStore = createMemorySystemStore();
  const noKvmManager = createDeploymentBackendManager({
    store: noKvmStore,
    backends: createBuiltinDeploymentBackends({
      host: createFakeHost({ platform: "linux", existingPaths: [] }),
    }),
  });
  const noKvmController = createBackendMigrationController({ store: noKvmStore, backends: noKvmManager });
  await assert.rejects(
    () =>
      noKvmController.migrate(
        {
          migrationId: "mig-no-kvm",
          projectId: "proj-2",
          sourceBackend: "native",
          sourceIsolationMode: "process",
          targetBackend: "native",
          targetIsolationMode: "microvm",
        },
        happyHooks,
      ),
    (err) => err instanceof ZelavisBackendMigrationError && err.code === "target-unavailable" && /\/dev\/kvm/i.test(err.message),
  );
});

test("real filesystem confinement rejects symbolic links and hardlinks inside Project trees", async () => {
  const root = await mkdtemp(join(tmpdir(), "zelavis-confinement-"));
  try {
    const cleanDir = join(root, "clean");
    await mkdir(join(cleanDir, "data"), { recursive: true });
    await writeFile(join(cleanDir, "data", "ok.txt"), "hello", "utf8");
    const clean = await assertNoSymlinkOrHardlinkEscape(cleanDir);
    assert.ok(clean.scannedEntries >= 2);

    const symDir = join(root, "with-symlink");
    await mkdir(symDir, { recursive: true });
    await symlink("/etc/hosts", join(symDir, "escape-link"));
    await assert.rejects(
      () => assertNoSymlinkOrHardlinkEscape(symDir),
      (err) => err instanceof ZelavisConfinementError && err.kind === "symlink" && err.offendingPath === "escape-link",
    );

    const hardDir = join(root, "with-hardlink");
    await mkdir(hardDir, { recursive: true });
    const outsideFile = join(root, "outside-secret.txt");
    await writeFile(outsideFile, "secret", "utf8");
    await link(outsideFile, join(hardDir, "hardlinked-secret.txt"));
    await assert.rejects(
      () => assertNoSymlinkOrHardlinkEscape(hardDir),
      (err) => err instanceof ZelavisConfinementError && err.kind === "hardlink" && err.offendingPath === "hardlinked-secret.txt",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("native Linux host verification proves real unshare, hardened systemd-run confinement, and honest Firecracker KVM refusal", async (t) => {
  if (process.platform !== "linux") {
    t.skip("Linux-only native isolation qualification.");
    return;
  }
  const root = await mkdtemp(join(tmpdir(), "zelavis-linux-hardened-"));
  try {
    await writeFile(join(root, "index.txt"), "confined", "utf8");
    const verification = await verifyLinuxHardenedExecution({ rootDir: root });
    assert.equal(verification.supported, true);
    assert.equal(verification.unshareVerified, true);
    assert.equal(verification.systemdUnitVerified, true);
    assert.equal(verification.rootWriteBlocked, true);
    assert.ok((verification.isolatedUid ?? 0) >= 1_000);

    const realProbes = createNodeBackendHostProbes();
    const fcDetection = await detectFirecrackerMicroVm(realProbes);
    if (!fcDetection.details?.kvmAvailable) {
      assert.equal(fcDetection.state, "unavailable");
      assert.match(fcDetection.error ?? "", /\/dev\/kvm/i);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Native Projects keep their locked mode across policy changes, restarts and host capability loss", async () => {
  const calls = [];
  const driver = (name) => ({
    name,
    runtimeKinds: ["native"],
    capabilities: () => ({ statelessRuntimeReplicas: false }),
    async prepare(project) { calls.push(`${name}:prepare:${project.id}`); },
    async status(id) { calls.push(`${name}:status:${id}`); return { status: "stopped" }; },
    async close() {},
  });
  let qualified = true;
  let hardenedReady = true;
  const nativeOptions = {
    host: createFakeHost({ platform: "linux", existingPaths: ["/dev/kvm", "/sys/fs/cgroup/cgroup.controllers", "/run/systemd/system"] }),
    nativeProjectRuntime: driver("process"),
    nativeMicroVmProjectRuntime: driver("microvm"),
    nativeHardenedProjectRuntime: driver("hardened-os"),
    nativeHardenedQualification: {
      supports: recipe => recipe.name === "acme/app",
      probe: async () => ({ ready: hardenedReady }),
    },
    nativeMicroVmQualification: {
      supports: recipe => recipe.name === "acme/app",
      probe: async () => ({ ready: qualified }),
    },
  };
  const backends = createBuiltinDeploymentBackends(nativeOptions);
  const claimEntered = Promise.withResolvers();
  const allowClaim = Promise.withResolvers();
  const data = createMemorySystemStore();
  const store = {
    ...data,
    async setIfAbsent(namespace, key, value) {
      if (namespace === "projects" && key === "vm") {
        claimEntered.resolve();
        await allowClaim.promise;
      }
      return data.setIfAbsent(namespace, key, value);
    },
  };
  const permit = Semaphore.makeUnsafe(1);
  const manager = createDeploymentBackendManager({ store, backends, policyMutationPermit: permit });
  const runtime = createDeploymentBackendProjectRuntime({ store, backends });
  const projects = await createProjectManager({
    store,
    projectRecipes: [{
      service: { name: "acme/app", kind: "app", version: "1.0.0", project: { runtimeKinds: ["native"] } },
      specifier: "acme/app", status: "installed", source: "official",
    }],
    autoReconcile: false,
    backendPolicyPermit: permit,
    resolveRuntimeIsolationMode: (id, recipe, version, owner) => manager.resolveProjectIsolationMode(id, recipe, version, owner),
    runtime,
  });
  await store.set("projects", "legacy", { runtimeKind: "native" });
  await runtime.status("legacy");
  assert.equal((await manager.list()).find(({ id }) => id === "native").isolationMode, "microvm");

  const created = projects.create({ name: "vm", recipeName: "acme/app", start: false });
  await Promise.race([claimEntered.promise, created]);
  let policyChanged = false;
  const switched = manager.setIsolation("native", "process").then(policy => { policyChanged = true; return policy; });
  await setImmediate();
  const policyDuringClaim = policyChanged;
  allowClaim.resolve();
  const [vm, policy] = await Promise.all([created, switched]);
  assert.equal(policyDuringClaim, false);
  assert.equal(vm.isolationMode, "microvm");
  assert.equal(policy.isolationModes.native, "process");
  assert.equal((await projects.create({ name: "explicit-process", recipeName: "acme/app", start: false })).isolationMode, "process");
  assert.equal((await manager.setIsolation("native", "auto")).isolationModes, undefined);
  const recipe = { name: "acme/app" };
  assert.equal(await manager.resolveProjectIsolationMode("native", { ...recipe, isolation: {
    resources: { cpuMillicores: { limit: 500, enforcement: "required" } },
  } }), "hardened-os");
  qualified = false;
  assert.equal((await projects.create({ name: "linux", recipeName: "acme/app", start: false })).isolationMode, "hardened-os");
  assert.equal((await manager.list()).find(({ id }) => id === "native").isolationMode, "hardened-os");
  assert.equal(await manager.resolveProjectIsolationMode("native", { name: "acme/other" }), "process");
  assert.equal(await manager.resolveProjectIsolationMode("native", recipe, "1.0.0"), "process");
  assert.equal((await projects.create({ name: "owned", recipeName: "acme/app", start: false, ownerProjectId: "linux" })).isolationMode, "process");
  hardenedReady = false;
  assert.equal((await projects.create({ name: "after-loss", recipeName: "acme/app", start: false })).isolationMode, "process");
  await runtime.status("vm");
  await runtime.status("linux");
  await runtime.status("legacy");
  assert.deepEqual(calls, ["process:status:legacy", "microvm:prepare:vm", "process:prepare:explicit-process", "hardened-os:prepare:linux",
    "process:prepare:owned", "process:prepare:after-loss", "microvm:status:vm", "hardened-os:status:linux", "process:status:legacy"]);

  const afterRestart = createDeploymentBackendProjectRuntime({ store, backends });
  await afterRestart.status("vm");
  assert.equal(calls.at(-1), "microvm:status:vm");
  const withoutMicroVm = createDeploymentBackendProjectRuntime({
    store, backends: createBuiltinDeploymentBackends({ ...nativeOptions, nativeMicroVmProjectRuntime: undefined }),
  });
  await assert.rejects(withoutMicroVm.status("vm"), /No Project driver is registered/);
  await store.set("projects", "invalid", { runtimeKind: "native", isolationMode: "constructor" });
  await assert.rejects(runtime.status("invalid"), /No Project driver is registered/);
  assert.equal(calls.at(-1), "microvm:status:vm");
  await projects.close();

  const legacyStore = createMemorySystemStore();
  await legacyStore.set("deployment-backends", "policy", {
    defaultBackend: "native", enabledBackends: ["native"], isolationModes: { native: "microvm" },
  });
  await legacyStore.set("projects", "under-legacy-policy", { runtimeKind: "native" });
  const legacyManager = createDeploymentBackendManager({ store: legacyStore, backends });
  await legacyManager.initializeProjectAssignments();
  await legacyManager.setIsolation("native", "process");
  assert.equal((await legacyStore.get("projects", "under-legacy-policy")).value.isolationMode, "microvm");
});
