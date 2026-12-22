import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as httpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { promisify } from "node:util";

import {
  KVM_PREFLIGHT_SCRIPT,
  REQUIRED_HOST_CONTROLS,
  REQUIRED_PROFILE_FILES,
  computeFirecrackerIdentity,
  evaluateKvmAdmission,
  preflightKvmHost,
  runKvmPreflight,
  runKvmQualification,
  validateFirecrackerProfile,
} from "../scripts/qualify-kvm-guest.mjs";
import { EXIT_INVALID, EXIT_PASS, exitCodeForResult } from "../scripts/failover/lab.mjs";
import { createFirecrackerProjectRuntime } from "../../packages/zelavis/dist/adapters/firecracker/_firecracker-project-runtime.js";
import { ZELAVIS_VERSION } from "../../packages/zelavis/dist/version.js";

const execFileAsync = promisify(execFile);
const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const RUNNER_PATH = resolve(THIS_DIR, "../scripts/qualify-kvm-guest.mjs");

function makeLab(overrides = {}) {
  return {
    runId: randomUUID(),
    disposable: true,
    hosts: [
      { id: "wsl-host", ssh: "wsl-host", machineId: "mid-wsl-001", failureDomain: "win-ws-1" },
    ],
    distinctFailureDomains: 1,
    sharedPhysicalDomains: false,
    ...overrides,
  };
}

function allHostControls(overrides = {}) {
  const controls = {};
  for (const name of REQUIRED_HOST_CONTROLS) controls[name] = true;
  return { ...controls, ...overrides };
}

async function createProfileFixture(baseDir, { release = ZELAVIS_VERSION, appVersion = "1.0.0" } = {}) {
  const profileDir = join(baseDir, release);
  await mkdir(profileDir, { recursive: true, mode: 0o755 });
  await chmod(profileDir, 0o755);

  const contents = {
    firecracker: "#!/bin/sh\nexit 0\n",
    jailer: "#!/bin/sh\nexit 0\n",
    vmlinux: "fake-vmlinux-bytes",
    "rootfs.ext4": "fake-rootfs-bytes",
    VERSION: `${release}\n`,
    APP_VERSION: `${appVersion}\n`,
  };

  const sumLines = [];
  for (const name of REQUIRED_PROFILE_FILES) {
    const target = join(profileDir, name);
    await writeFile(target, contents[name], "utf8");
    const mode = name === "firecracker" || name === "jailer" ? 0o755 : 0o644;
    await chmod(target, mode);
    const digest = createHash("sha256").update(contents[name]).digest("hex");
    sumLines.push(`${digest}  ${name}`);
  }
  const sumsPath = join(profileDir, "SHA256SUMS");
  await writeFile(sumsPath, `${sumLines.join("\n")}\n`, "utf8");
  await chmod(sumsPath, 0o644);
  return profileDir;
}

async function runPythonProbeCase(caseSpec) {
  const harness = `
import errno, importlib.util, json, os, stat, sys
from types import SimpleNamespace

spec = importlib.util.spec_from_file_location("kvm_preflight", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
cfg = json.loads(sys.argv[2])

opened = []
closed = []
ioctls = []

def uname_fn():
    return SimpleNamespace(sysname=cfg["sysname"], machine=cfg["machine"])

def open_fn(path, flags):
    if cfg.get("open_errno"):
        raise OSError(getattr(errno, cfg["open_errno"]), "mock open error")
    fd = 101
    opened.append({"fd": fd, "path": path, "cloexec": bool(flags & getattr(os, "O_CLOEXEC", 0)), "rdwr": (flags & os.O_RDWR) == os.O_RDWR})
    return fd

def fstat_fn(fd):
    mode = cfg.get("st_mode", stat.S_IFCHR | 0o660)
    return SimpleNamespace(st_mode=mode)

def ioctl_fn(fd, req, arg=0):
    ioctls.append([fd, req, arg])
    if req == mod.KVM_GET_API_VERSION:
        if cfg.get("api_errno"):
            raise OSError(getattr(errno, cfg["api_errno"]), "mock api error")
        return cfg.get("api_version", 12)
    if req == mod.KVM_CREATE_VM:
        if cfg.get("vm_errno"):
            raise OSError(getattr(errno, cfg["vm_errno"]), "mock vm error")
        vm_fd = cfg.get("vm_fd", 202)
        if isinstance(vm_fd, int) and vm_fd >= 0:
            opened.append({"fd": vm_fd, "kind": "vm"})
        return vm_fd
    raise AssertionError(f"unexpected ioctl {req}")

def close_fn(fd):
    closed.append(fd)

res = mod.probe_kvm(
    uname_fn=uname_fn,
    open_fn=open_fn,
    fstat_fn=fstat_fn,
    ioctl_fn=ioctl_fn,
    close_fn=close_fn,
)
sys.stdout.write(json.dumps({"result": res, "opened": opened, "closed": closed, "ioctls": ioctls}))
`;
  const { stdout } = await execFileAsync("python3", ["-B", "-c", harness, KVM_PREFLIGHT_SCRIPT, JSON.stringify(caseSpec)], {
    timeout: 10_000,
    encoding: "utf8",
  });
  return JSON.parse(stdout);
}

test("kvm-preflight.py verifies descriptor lifetimes and error mapping across all KVM probe cases", async () => {
  // 1. Missing /dev/kvm
  const missing = await runPythonProbeCase({ sysname: "Linux", machine: "x86_64", open_errno: "ENOENT" });
  assert.deepEqual(missing.result, { apiVersion: null, vmCreated: false, error: "ENOENT" });
  assert.deepEqual(missing.opened, []);
  assert.deepEqual(missing.closed, []);

  // 2. Denied open (EACCES)
  const denied = await runPythonProbeCase({ sysname: "Linux", machine: "x86_64", open_errno: "EACCES" });
  assert.deepEqual(denied.result, { apiVersion: null, vmCreated: false, error: "EACCES" });
  assert.deepEqual(denied.closed, []);

  // 3. World-writable /dev/kvm refused and fd closed once
  const worldWritable = await runPythonProbeCase({ sysname: "Linux", machine: "x86_64", st_mode: 0o020666 });
  assert.deepEqual(worldWritable.result, { apiVersion: null, vmCreated: false, error: "EPERM" });
  assert.deepEqual(worldWritable.closed, [101]);

  // 4. Non-character device refused and fd closed once
  const regularFile = await runPythonProbeCase({ sysname: "Linux", machine: "x86_64", st_mode: 0o100600 });
  assert.deepEqual(regularFile.result, { apiVersion: null, vmCreated: false, error: "ENODEV" });
  assert.deepEqual(regularFile.closed, [101]);

  // 5. Unverified architecture / non-Linux refused without opening device
  const armLinux = await runPythonProbeCase({ sysname: "Linux", machine: "aarch64" });
  assert.deepEqual(armLinux.result, { apiVersion: null, vmCreated: false, error: "EOPNOTSUPP" });
  assert.deepEqual(armLinux.opened, []);
  const darwinHost = await runPythonProbeCase({ sysname: "Darwin", machine: "arm64" });
  assert.deepEqual(darwinHost.result, { apiVersion: null, vmCreated: false, error: "EOPNOTSUPP" });
  assert.deepEqual(darwinHost.opened, []);

  // 6. Wrong KVM API version refused and kvm_fd closed exactly once
  const wrongApi = await runPythonProbeCase({ sysname: "Linux", machine: "x86_64", api_version: 11 });
  assert.deepEqual(wrongApi.result, { apiVersion: 11, vmCreated: false, error: "EINVAL" });
  assert.deepEqual(wrongApi.closed, [101]);

  // 7. Failed KVM_CREATE_VM closes kvm_fd exactly once with no vm_fd leak
  const failedVm = await runPythonProbeCase({ sysname: "Linux", machine: "x86_64", vm_errno: "ENOSYS" });
  assert.deepEqual(failedVm.result, { apiVersion: 12, vmCreated: false, error: "ENOSYS" });
  assert.deepEqual(failedVm.closed, [101]);

  // 8. Successful VM creation opens O_RDWR|O_CLOEXEC and closes both vm_fd and kvm_fd exactly once
  const ok = await runPythonProbeCase({ sysname: "Linux", machine: "x86_64", api_version: 12, vm_fd: 202 });
  assert.deepEqual(ok.result, { apiVersion: 12, vmCreated: true, error: null });
  assert.equal(ok.opened[0].rdwr, true);
  assert.equal(ok.opened[0].cloexec, true);
  assert.deepEqual(ok.closed, [202, 101]);
  assert.deepEqual(ok.ioctls, [[101, 0xAE00, 0], [101, 0xAE01, 0]]);
});

test("profile validation refuses mismatched release, invalid digest, missing control, UID collision, and shared disk before claiming or changing mode", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zelavis-kvm-profile-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const profileDir = await createProfileFixture(dir, { release: ZELAVIS_VERSION, appVersion: "1.0.0" });
  const id = computeFirecrackerIdentity("tenant-app");

  // Valid baseline passes
  const valid = await validateFirecrackerProfile({
    profileDir,
    expectedRelease: ZELAVIS_VERSION,
    expectedAppVersion: "1.0.0",
    projectId: "tenant-app",
    hostControls: allHostControls(),
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.uid, id.uid);

  // Mismatched release
  const badRelease = await validateFirecrackerProfile({
    profileDir,
    expectedRelease: "9.9.9",
    expectedAppVersion: "1.0.0",
    projectId: "tenant-app",
    hostControls: allHostControls(),
  });
  assert.equal(badRelease.ok, false);
  assert.equal(badRelease.code, "RELEASE_MISMATCH");

  // Missing host control
  const missingControl = await validateFirecrackerProfile({
    profileDir,
    expectedRelease: ZELAVIS_VERSION,
    expectedAppVersion: "1.0.0",
    projectId: "tenant-app",
    hostControls: allHostControls({ cgroupV2: false }),
  });
  assert.equal(missingControl.ok, false);
  assert.equal(missingControl.code, "MISSING_CONTROL");

  // Colliding reserved UID (host account and another Project)
  const hostUidCollision = await validateFirecrackerProfile({
    profileDir,
    expectedRelease: ZELAVIS_VERSION,
    expectedAppVersion: "1.0.0",
    projectId: "tenant-app",
    hostControls: allHostControls(),
    existingHostUids: [id.uid],
  });
  assert.equal(hostUidCollision.ok, false);
  assert.equal(hostUidCollision.code, "UID_COLLISION");

  const projectUidCollision = await validateFirecrackerProfile({
    profileDir,
    expectedRelease: ZELAVIS_VERSION,
    expectedAppVersion: "1.0.0",
    projectId: "tenant-app",
    hostControls: allHostControls(),
    reservedProjectUids: { "p-000000000000000000000000": id.uid },
  });
  assert.equal(projectUidCollision.ok, false);
  assert.equal(projectUidCollision.code, "UID_COLLISION");

  // Exclusive disk refusal: a second Project cannot use the same data disk
  const diskPath = join(dir, "shared-data.ext4");
  const sharedDisk = await validateFirecrackerProfile({
    profileDir,
    expectedRelease: ZELAVIS_VERSION,
    expectedAppVersion: "1.0.0",
    projectId: "second-app",
    hostControls: allHostControls(),
    diskPath,
    activeDiskOwners: { [resolve(diskPath)]: "tenant-app" },
  });
  assert.equal(sharedDisk.ok, false);
  assert.equal(sharedDisk.code, "DISK_IN_USE");

  // Tampered digest refused
  await writeFile(join(profileDir, "vmlinux"), "tampered-kernel-bytes", "utf8");
  const badDigest = await validateFirecrackerProfile({
    profileDir,
    expectedRelease: ZELAVIS_VERSION,
    expectedAppVersion: "1.0.0",
    projectId: "tenant-app",
    hostControls: allHostControls(),
  });
  assert.equal(badDigest.ok, false);
  assert.equal(badDigest.code, "DIGEST_MISMATCH");

  // Admission refuses claiming a new microvm Project and never downgrades a locked microvm Project
  const kvmOk = { ok: true, apiVersion: 12, vmCreated: true, error: null, reason: "ok" };
  const refusedNew = evaluateKvmAdmission({ kvmPreflight: kvmOk, profileCheck: badDigest, requestedMinimum: "microvm" });
  assert.equal(refusedNew.allowed, false);
  assert.equal(refusedNew.claimed, false);
  assert.equal(refusedNew.bootAllowed, false);

  const refusedLocked = evaluateKvmAdmission({ kvmPreflight: kvmOk, profileCheck: badDigest, existingLockedMode: "microvm" });
  assert.equal(refusedLocked.allowed, false);
  assert.equal(refusedLocked.bootAllowed, false);
  assert.equal(refusedLocked.selectedMode, "microvm");
  assert.equal(refusedLocked.fallbackApplied, false);
});

test("failed KVM preflight blocks qualification without attempting guest boot, and real local probe is bounded on unsupported hosts", async () => {
  let bootAttempted = false;
  const lab = makeLab();

  // Simulated WSL 2 host where /dev/kvm fails with ENOENT
  const blocked = await runKvmQualification(lab, {
    revision: "testrev123",
    platform: "linux",
    arch: "x64",
    wslDistroName: "Ubuntu-24.04",
    readText: async (path) => {
      if (path === "/etc/machine-id") return "mid-wsl-001";
      if (path === "/proc/version") return "Linux version 6.6.87.2-microsoft-standard-WSL2";
      return null;
    },
    statExists: async () => true,
    commandOk: async () => true,
    statFn: async () => { throw Object.assign(new Error("missing"), { code: "ENOENT" }); },
    kvmPreflightRunner: async () => ({
      ok: false,
      apiVersion: null,
      vmCreated: false,
      error: "ENOENT",
      reason: "/dev/kvm is missing.",
    }),
    lifecycleDriver: async () => {
      bootAttempted = true;
      return { outcome: "pass" };
    },
  });

  assert.equal(bootAttempted, false, "No boot may follow a failed KVM check");
  assert.equal(blocked.outcome, "blocked");
  assert.equal(blocked.runtime, "microvm");
  assert.equal(blocked.cleanup, "untouched");
  assert.equal(exitCodeForResult(blocked), EXIT_INVALID);
  assert.match(blocked.scenario, /wsl2/);

  // Real python3 kvm-preflight.py probe on non-Linux or non-x86_64 host returns valid redacted JSON
  if (process.platform !== "linux" || process.arch !== "x64") {
    const localProbe = await runKvmPreflight();
    assert.equal(localProbe.ok, false);
    assert.equal(localProbe.vmCreated, false);
    assert.equal(localProbe.error, "EOPNOTSUPP");

    const hostPreflight = await preflightKvmHost(lab);
    assert.equal(hostPreflight.ok, false);
    assert.equal(hostPreflight.outcome, "blocked");
    assert.equal(hostPreflight.environment, "unsupported");
  }
});

test("simulated microVM fixture verifies vsock request assertions, restart durability, interruption cleanup, and zero fallback", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zelavis-kvm-sim-"));
  const stateDir = join(dir, "run-state");
  const fcStateDir = await mkdtemp("/tmp/zv-kvm-qual-");
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
    await rm(fcStateDir, { recursive: true, force: true });
  });

  const project = {
    id: "qual-app",
    name: "Qualification App",
    kind: "zelavis",
    runtimeKind: "native",
    isolationMode: "microvm",
    engineVersion: ZELAVIS_VERSION,
    recipe: { name: "@zelavis/app", title: "Zelavis App", specifier: "@zelavis/app", version: "1.0.0", runtimeKinds: ["native"] },
  };
  const identity = computeFirecrackerIdentity(project.id);
  const socketPath = join(fcStateDir, "jails", "firecracker", identity.jail, "root", "sock", "guest.sock");
  await mkdir(dirname(socketPath), { recursive: true });

  // Simulated guest state persisted across stop/start
  const persistedDocs = new Map();
  let guestRunning = false;
  let profileAvailable = true;
  const activeResources = new Set();

  const control = httpServer(async (req, res) => {
    let response = {};
    if (req.url === "/health") {
      response = { projectId: project.id, running: guestRunning, version: ZELAVIS_VERSION, appVersion: "1.0.0", migrationVersion: 1 };
    } else {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
      if (req.url === "/start") guestRunning = true;
      if (req.url === "/stop") guestRunning = false;
      if (req.url === "/sign") response = { token: "only-from-control-port", projectId: body?.projectId };
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(response));
  });

  const ingress = httpServer(async (req, res) => {
    if (req.url === "/sign") {
      res.end("guest app /sign");
      return;
    }
    if (req.method === "POST" && req.url === "/docs") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      persistedDocs.set(body.id, body.value);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ acknowledged: true, id: body.id }));
      return;
    }
    if (req.method === "GET" && req.url?.startsWith("/docs/")) {
      const id = req.url.slice("/docs/".length);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ id, value: persistedDocs.get(id) ?? null }));
      return;
    }
    res.statusCode = 404;
    res.end("not found");
  });

  const sockets = new Set();
  const listener = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    let pending = "";
    const handshake = (chunk) => {
      pending += chunk;
      if (!pending.includes("\n")) return;
      socket.off("data", handshake);
      const target = pending === "CONNECT 1024\n" ? control : pending === "CONNECT 1025\n" ? ingress : undefined;
      if (!target) { socket.destroy(); return; }
      socket.write("OK 1073741824\n");
      target.emit("connection", socket);
    };
    socket.on("data", handshake);
  });

  async function stopListener() {
    for (const sock of sockets) sock.destroy();
    if (listener.listening) await new Promise((r) => listener.close(r));
    guestRunning = false;
  }
  t.after(stopListener);

  const { driver, qualification } = createFirecrackerProjectRuntime({
    stateDirectory: fcStateDir,
    projectsDirectory: join(fcStateDir, "projects"),
    bundledAppVersion: "1.0.0",
    async execute(operation, args) {
      assert.equal(operation, "zelavis.firecracker-project");
      if (args.action === "probe") {
        return profileAvailable ? { ready: true, version: args.release, appVersion: "1.0.0" } : { ready: false };
      }
      if (args.action === "start" || args.action === "resume") {
        if (!profileAvailable) throw new Error("Firecracker host profile is unavailable.");
        if (!listener.listening) {
          listener.listen(socketPath);
          await once(listener, "listening");
        }
        activeResources.add(`jail:${identity.jail}`);
      }
      if (args.action === "stop") await stopListener();
      if (args.action === "destroy") {
        await stopListener();
        activeResources.delete(`jail:${identity.jail}`);
      }
      return {};
    },
  });

  const lab = makeLab();
  const linuxWslOptions = {
    revision: "testrev123",
    stateDir,
    installSignalHandlers: false,
    platform: "linux",
    arch: "x64",
    wslDistroName: "Ubuntu-24.04",
    readText: async (path) => {
      if (path === "/etc/machine-id") return "mid-wsl-001";
      if (path === "/proc/version") return "Linux version 6.6.87.2-microsoft-standard-WSL2";
      return null;
    },
    statExists: async () => true,
    commandOk: async () => true,
    statFn: async () => ({ isCharacterDevice: () => true, mode: 0o020660 }),
    kvmPreflightRunner: async () => ({
      ok: true,
      apiVersion: 12,
      vmCreated: true,
      error: null,
      reason: "KVM API 12 verified.",
    }),
  };

  // Run full simulated lifecycle (mirroring firecracker-project-runtime.test.mjs assertions)
  const result = await runKvmQualification(lab, {
    ...linuxWslOptions,
    lifecycleDriver: async (_lab, ctx) => {
      assert.equal(qualification.supports(project.recipe), true);
      await ctx.registerResource(`project:${project.id}`, async () => {
        await driver.destroy(project.id);
      });

      await driver.prepare(project, project.recipe);
      const first = await driver.start(project);
      assert.equal(first.status, "running");

      // Mirror firecracker-project-runtime.test.mjs:97-98 ingress vs control port separation
      assert.equal(await fetch(`${first.url}/sign`).then((r) => r.text()), "guest app /sign");
      assert.equal(await driver.signGatewayAuthority(project.id, { projectId: project.id }), "only-from-control-port");

      // Write document through vsock Gateway
      const writeRes = await fetch(`${first.url}/docs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "doc-1", value: "durable-payload" }),
      }).then((r) => r.json());
      assert.equal(writeRes.acknowledged, true);

      // Stop and restart, then verify document persisted
      await driver.stop(project.id);
      const restarted = await driver.start({ ...project, storageReady: true });
      const readBack = await fetch(`${restarted.url}/docs/doc-1`).then((r) => r.json());
      assert.equal(readBack.value, "durable-payload");

      // Unavailable profile refuses locked microvm Project without fallback
      await driver.stop(project.id);
      profileAvailable = false;
      await qualification.probe();
      await assert.rejects(driver.start({ ...project, storageReady: true }), /unavailable|profile|KVM/i);

      // Restore profile and recover
      profileAvailable = true;
      await qualification.probe();
      const recovered = await driver.start({ ...project, storageReady: true });
      const readAfterRecovery = await fetch(`${recovered.url}/docs/doc-1`).then((r) => r.json());
      assert.equal(readAfterRecovery.value, "durable-payload");

      return {
        outcome: "pass",
        attempts: 3,
        errors: 0,
        staleSuccesses: 0,
        acknowledged: 1,
        missingAcknowledged: 0,
        fallbackOccurred: false,
        guestHasOutboundNic: false,
        orphansRemaining: false,
      };
    },
  });

  assert.equal(result.outcome, "pass");
  assert.equal(result.cleanup, "clean");
  assert.equal(result.missingAcknowledged, 0);
  assert.equal(exitCodeForResult(result), EXIT_PASS);
  assert.equal(activeResources.size, 0, "Normal deletion via cleanup must leave zero orphan jails");

  // Interrupted startup cleans up in reverse order and leaves zero orphans
  const interruptedLab = makeLab();
  const interrupted = await runKvmQualification(interruptedLab, {
    ...linuxWslOptions,
    lifecycleDriver: async (_lab, ctx) => {
      await ctx.registerResource(`project:${project.id}`, async () => {
        await driver.destroy(project.id);
      });
      await driver.start(project);
      ctx.abort("simulated-SIGINT");
      throw new Error("Interrupted mid-startup");
    },
  });
  assert.equal(interrupted.outcome, "fail");
  assert.equal(interrupted.cleanup, "clean");
  assert.equal(activeResources.size, 0, "Interrupted startup must clean up guest resources");
});

test("qualify-kvm-guest.mjs --check without inventory returns exit 2 with redacted JSON and zero mutation", async () => {
  let exitCode = 0;
  let stdout = "";
  try {
    const res = await execFileAsync(process.execPath, [RUNNER_PATH, "--check"], {
      env: { ...process.env, ZELAVIS_LAB_FILE: "" },
      timeout: 10_000,
      encoding: "utf8",
    });
    stdout = res.stdout;
  } catch (error) {
    exitCode = error.code;
    stdout = error.stdout ?? "";
  }
  assert.equal(exitCode, EXIT_INVALID);
  const parsed = JSON.parse(stdout.trim());
  assert.equal(parsed.runtime, "microvm");
  assert.equal(parsed.outcome, "blocked");
  assert.equal(parsed.cleanup, "untouched");
});

test("the packaged profile builder matches the distribution source, parses with bash, and enforces pinned sources and usage", async () => {
  const script = resolve(THIS_DIR, "../firecracker/prepare.sh");
  const asset = resolve(THIS_DIR, "../../packages/zelavis/dist/installation-assets/firecracker/prepare.sh");
  const content = await readFile(script, "utf8");
  assert.equal(await readFile(asset, "utf8"), content);
  await execFileAsync("bash", ["-n", script]);
  assert.match(content, /--proto '=https' --proto-redir '=https'/);
  assert.match(content, /sha256sum -c -/);
  assert.match(content, /--force-check-gpg --keyring=\/usr\/share\/keyrings\/ubuntu-archive-keyring\.gpg/);
  assert.match(content, /--release/);
  await assert.rejects(
    execFileAsync("bash", [script, "--unknown-flag"], { timeout: 5_000, encoding: "utf8" }),
    /Usage: prepare\.sh/,
  );
});

test("profile verification rejects unrelated checksums and oversized metadata", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kvm-metadata-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const profileDir = await createProfileFixture(dir);
  const verify = () => validateFirecrackerProfile({
    profileDir, expectedRelease: ZELAVIS_VERSION, expectedAppVersion: "1.0.0", hostControls: allHostControls(),
  });
  const sums = join(profileDir, "SHA256SUMS");
  await writeFile(sums, (await readFile(sums, "utf8")) + "0".repeat(64) + "  ../outside\n");
  assert.equal((await verify()).code, "INVALID_CHECKSUM_FORMAT");
  await writeFile(sums, "x".repeat(4097));
  assert.equal((await verify()).code, "INVALID_PROFILE_FILE");
});

test("live profile fault must match the specific refused operation", async () => {
  const { findCollidingUidProjectId, profileRefused } = await import("../scripts/failover/kvm-live.mjs");
  const reference = "aabbccddeeff1234";
  const failure = { status: 500, body: { correlationId: reference }, message: "The request could not be completed." };
  const journal = async () => ({
    stdout: 'Request failed (reference ' + reference + '): Error: Host operation "zelavis.firecracker-project" failed.\n',
  });
  assert.equal(await profileRefused(failure, journal), true);
  assert.equal(await profileRefused({ ...failure, body: { correlationId: "1234123412341234" } }, journal), false);
  assert.equal(await profileRefused(failure, async () => ({ stdout: "Other error" })), false);
  assert.equal(await profileRefused({ ...failure, status: 401 }, journal), false);
  assert.equal(await profileRefused({ status: 409, message: "Firecracker UID/GID is already reserved for another Project." }, journal), true);
  assert.equal(await profileRefused({ status: 409, message: "Firecracker jail identity differs from Project." }, journal), true);

  const primary = computeFirecrackerIdentity("kvm-primary-test");
  const colliding = findCollidingUidProjectId(primary.uid, "kvm-primary-test", computeFirecrackerIdentity, "kvm-uid-test");
  assert.equal(colliding.uid, primary.uid);
  assert.notEqual(colliding.id, "kvm-primary-test");
  assert.notEqual(colliding.jail, primary.jail);
});

test("packaged guest persists Project writes before the VMM can be stopped", async () => {
  const unit = await readFile(resolve(THIS_DIR, "../../packages/zelavis/dist/installation-assets/firecracker/var-lib-zelavis-guest.mount"), "utf8");
  assert.match(unit, /^Options=nodev,nosuid,sync$/m);
});
