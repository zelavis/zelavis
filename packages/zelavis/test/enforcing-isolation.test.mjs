import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { Semaphore } from "effect";
import {
  ZelavisIsolationPolicyError,
  allocateProjectUidGid,
  buildHardenedSystemdUnitProperties,
  createIsolationHost,
  createIsolationManager,
  createIsolationRuntime,
  detectFirecrackerMicroVm,
  validateHardenedNativeProfile,
  validateOciContainerPolicy,
} from "../dist/isolation/index.js";
import {
  ZelavisConfinementError,
  assertNoSymlinkOrHardlinkEscape,
  createNodeIsolationHostProbes,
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

  for (const patch of [
    { networkName: "zelavis-net-proj-oci-other" },
    { volumes: ["zelavis-vol-other-proj-oci-data"] },
    { portBindings: [{ hostIp: "192.168.1.50", hostPort: 18080, containerPort: 3000, purpose: "http" }] },
  ]) assert.equal(validateOciContainerPolicy({ ...goodSpec, ...patch }).ok, false);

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

test("Firecracker detection reports the actual KVM and executable prerequisites", async () => {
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
  assert.match(noKvmDetection.error ?? "", /\/dev\/kvm/i);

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
    if (process.getuid?.() === 0) {
      assert.equal(verification.supported, true);
      assert.equal(verification.unshareVerified, true);
      assert.equal(verification.systemdUnitVerified, true);
      assert.equal(verification.rootWriteBlocked, true);
      assert.ok((verification.isolatedUid ?? 0) >= 1_000);
    } else {
      assert.equal(verification.supported, false);
      assert.match(verification.reason ?? "", /root privileges/i);
      assert.ok((verification.scannedEntries ?? 0) >= 1);
    }

    const realProbes = createNodeIsolationHostProbes();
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
    projectRuntime: driver("process"),
    microVmProjectRuntime: driver("microvm"),
    hardenedProjectRuntime: driver("hardened-os"),
    hardenedQualification: {
      supports: target => target.kind === "recipe" && target.recipe.name === "acme/app",
      probe: async () => ({ ready: hardenedReady }),
    },
    microVmQualification: {
      supports: target => target.kind === "recipe" && target.recipe.name === "acme/app",
      probe: async () => ({ ready: qualified }),
    },
  };
  const host = createIsolationHost(nativeOptions);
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
  const manager = createIsolationManager({ store, host, policyMutationPermit: permit });
  const runtime = createIsolationRuntime({ store, drivers: host.drivers });
  const projects = await createProjectManager({
    store,
    projectRecipes: [{
      service: { name: "acme/app", kind: "app", version: "1.0.0", project: { runtimeKinds: ["native"] } },
      specifier: "acme/app", status: "installed", source: "official",
    }],
    autoReconcile: false,
    isolationPolicyPermit: permit,
    resolveRuntimeIsolationMode: manager.resolveProjectIsolationMode,
    runtime,
  });
  await store.set("projects", "legacy", { runtimeKind: "native" });
  await assert.rejects(runtime.status("legacy"), /invalid isolation assignment/);
  const created = projects.create({ name: "vm", recipeName: "acme/app", start: false });
  await Promise.race([claimEntered.promise, created]);
  let policyChanged = false;
  const switched = manager.setPolicy({ minimum: "microvm" }).then(policy => { policyChanged = true; return policy; });
  await setImmediate();
  const policyDuringClaim = policyChanged;
  allowClaim.resolve();
  const [vm, policy] = await Promise.all([created, switched]);
  assert.equal(policyDuringClaim, false);
  assert.equal(vm.isolationMode, "microvm");
  assert.equal(policy.minimum, "microvm");
  await assert.rejects(projects.create({ name: "unsupported", recipeName: "acme/app", ownerProjectId: "vm" }), /No qualified/);
  assert.equal(await store.get("projects", "unsupported"), undefined);
  await manager.setPolicy({ minimum: "auto" });
  const recipe = { name: "acme/app" };
  assert.equal(await manager.resolveProjectIsolationMode({ kind: "recipe", recipe: { ...recipe, isolation: {
    resources: { cpuMillicores: { limit: 500, enforcement: "required" } },
  } } }), "hardened-os");
  qualified = false;
  assert.equal((await projects.create({ name: "linux", recipeName: "acme/app", start: false })).isolationMode, "hardened-os");
  assert.equal(await manager.resolveProjectIsolationMode({ kind: "recipe", recipe: { name: "acme/other" } }), "process");
  assert.equal(await manager.resolveProjectIsolationMode({ kind: "recipe", recipe }, "1.0.0"), "process");
  assert.equal((await projects.create({ name: "owned", recipeName: "acme/app", start: false, ownerProjectId: "linux" })).isolationMode, "process");
  hardenedReady = false;
  assert.equal((await projects.create({ name: "after-loss", recipeName: "acme/app", start: false })).isolationMode, "process");
  await runtime.status("vm");
  await runtime.status("linux");
  assert.deepEqual(calls, ["microvm:prepare:vm", "hardened-os:prepare:linux",
    "process:prepare:owned", "process:prepare:after-loss", "microvm:status:vm", "hardened-os:status:linux"]);

  const afterRestart = createIsolationRuntime({ store, drivers: host.drivers });
  await afterRestart.status("vm");
  assert.equal(calls.at(-1), "microvm:status:vm");
  const withoutMicroVm = createIsolationRuntime({
    store, drivers: { ...host.drivers, microvm: undefined },
  });
  await assert.rejects(withoutMicroVm.status("vm"), /No Project driver is registered/);
  await store.set("projects", "invalid", { runtimeKind: "native", isolationMode: "constructor" });
  await assert.rejects(runtime.status("invalid"), /invalid isolation assignment/);
  assert.equal(calls.at(-1), "microvm:status:vm");
  const isolated = await createProjectManager({ store, runtime: withoutMicroVm, projectRecipes: [], autoReconcile: false });
  const blocked = await isolated.get("vm");
  assert.equal(blocked.runtime.status, "failed");
  assert.match(blocked.runtime.error, /No Project driver/);
  await assert.rejects(isolated.start("vm"), /No Project driver/);
  assert.equal((await store.get("projects", "vm")).value.isolationMode, "microvm");
  await isolated.close();
  await projects.close();
});
