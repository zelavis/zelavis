import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Effect } from "effect";

import {
  DEFAULT_FIRECRACKER_PREPARE_TIMEOUT_MS,
  STAGE_ONLY_FIRECRACKER_PREPARE_TIMEOUT_MS,
  parseOsReleaseFields,
  prepareFirecrackerGuestIfSupported,
  probeFirecrackerAutoPrepare,
  readTrustedMetadataFile,
} from "../dist/adapters/installation/_firecracker-prepare.js";

const RELEASE_PATH = "/opt/zelavis/releases/2.0.0-alpha.47";
const SCRIPT_PATH = `${RELEASE_PATH}/platform/dist/installation-assets/firecracker/prepare.sh`;
const PARENT_DIRS = [
  "/opt/zelavis",
  "/opt/zelavis/releases",
  RELEASE_PATH,
  `${RELEASE_PATH}/platform`,
  `${RELEASE_PATH}/platform/dist`,
  `${RELEASE_PATH}/platform/dist/installation-assets`,
  `${RELEASE_PATH}/platform/dist/installation-assets/firecracker`,
];

const rootDir = (mode = 0o040755, overrides = {}) => ({
  isCharacterDevice: false,
  isDirectory: true,
  isFile: false,
  isSymbolicLink: false,
  uid: 0,
  mode,
  size: 4096,
  ...overrides,
});

function makeHost(overrides = {}) {
  const calls = [];
  const files = new Map([
    ["/dev/kvm", { isCharacterDevice: true, isDirectory: false, isFile: false, isSymbolicLink: false, uid: 0, mode: 0o20660, size: 0 }],
    ["/sys/fs/cgroup/cgroup.controllers", { isCharacterDevice: false, isDirectory: false, isFile: true, isSymbolicLink: false, uid: 0, mode: 0o100444, size: 64 }],
    ...PARENT_DIRS.map((dir) => [dir, rootDir()]),
    [SCRIPT_PATH, { isCharacterDevice: false, isDirectory: false, isFile: true, isSymbolicLink: false, uid: 0, mode: 0o100644, size: 4096 }],
  ]);
  const texts = new Map([
    ["/etc/os-release", 'ID=ubuntu\nVERSION_CODENAME="noble"\n'],
  ]);
  const commands = new Map([
    ["systemctl show-environment", { code: 0, stdout: "", stderr: "" }],
    ["systemctl is-active --quiet zelavis-host-agent.service", { code: 0, stdout: "", stderr: "" }],
    ["getent group zelavis", { code: 0, stdout: "zelavis:x:998:\n", stderr: "" }],
    [`/bin/bash ${SCRIPT_PATH} --release ${RELEASE_PATH}`, { code: 0, stdout: "Prepared /etc/zelavis/firecracker/2.0.0-alpha.47\n", stderr: "" }],
  ]);

  const host = {
    platform: "linux",
    arch: "x64",
    uid: 0,
    statPath: (path) => Effect.succeed(files.get(path)),
    canOpenReadWrite: (path) => Effect.succeed(path === "/dev/kvm"),
    readText: (path) => Effect.succeed(texts.get(path)),
    runCommand: (command, args, options) => {
      calls.push({ command, args: [...args], options });
      const key = `${command} ${args.join(" ")}`;
      return Effect.succeed(commands.get(key) ?? { code: 1, stdout: "", stderr: `unexpected command: ${key}` });
    },
    ...overrides,
  };
  return { host, calls, files, texts, commands };
}

const baseInput = (host, overrides = {}) => ({
  system: true,
  user: false,
  dryRun: false,
  instance: "default",
  prefix: "/opt/zelavis",
  releasePath: RELEASE_PATH,
  host,
  ...overrides,
});

test("parseOsReleaseFields strips quotes and ignores comments", () => {
  const fields = parseOsReleaseFields('# comment\nID="ubuntu"\nVERSION_CODENAME=noble\nPRETTY_NAME=\'Ubuntu 24.04\'\n');
  assert.deepEqual(fields, { ID: "ubuntu", VERSION_CODENAME: "noble", PRETTY_NAME: "Ubuntu 24.04" });
});

test("readTrustedMetadataFile follows standard symlinked os-release files (Ubuntu 24.04)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zv-os-release-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, "usr-lib-os-release");
  const link = join(dir, "etc-os-release");
  await writeFile(target, 'ID=ubuntu\nVERSION_CODENAME=noble\n', { mode: 0o644 });
  await symlink(target, link);
  const content = await readTrustedMetadataFile(link, { requireRootOwned: false });
  assert.deepEqual(parseOsReleaseFields(content ?? ""), { ID: "ubuntu", VERSION_CODENAME: "noble" });
  if (process.platform === "linux") {
    const live = await readTrustedMetadataFile("/etc/os-release");
    assert.ok(live && parseOsReleaseFields(live).ID, "real /etc/os-release (symlink on Ubuntu 24.04) must be readable");
  }
});

test("automatic guest preparation runs exclusively on supported Linux x86_64 Ubuntu 24.04 KVM systems", async () => {
  const { host, calls } = makeHost();
  const probe = await probeFirecrackerAutoPrepare(baseInput(host));
  assert.deepEqual(probe, { eligible: true, scriptPath: SCRIPT_PATH });

  const result = await prepareFirecrackerGuestIfSupported(baseInput(host));
  assert.deepEqual(result, {
    status: "ready",
    detail: "Prepared /etc/zelavis/firecracker/2.0.0-alpha.47",
    scriptPath: SCRIPT_PATH,
  });
  const prepareCall = calls.find((call) => call.command === "/bin/bash");
  assert.deepEqual(prepareCall?.args, [SCRIPT_PATH, "--release", RELEASE_PATH]);
  assert.equal(prepareCall?.options?.timeoutMs, DEFAULT_FIRECRACKER_PREPARE_TIMEOUT_MS);

  // Stage-only uses a shorter inner timeout than the updater's 12-minute outer budget.
  assert.ok(STAGE_ONLY_FIRECRACKER_PREPARE_TIMEOUT_MS < 12 * 60_000);
  const stageCallHost = makeHost();
  await prepareFirecrackerGuestIfSupported(baseInput(stageCallHost.host, { timeoutMs: STAGE_ONLY_FIRECRACKER_PREPARE_TIMEOUT_MS }));
  const stageCall = stageCallHost.calls.find((call) => call.command === "/bin/bash");
  assert.equal(stageCall?.options?.timeoutMs, STAGE_ONLY_FIRECRACKER_PREPARE_TIMEOUT_MS);
});

test("falls back to /usr/lib/os-release when /etc/os-release is absent", async () => {
  const { host, texts } = makeHost();
  texts.delete("/etc/os-release");
  texts.set("/usr/lib/os-release", "ID=ubuntu\nVERSION_CODENAME=noble\n");
  const probe = await probeFirecrackerAutoPrepare(baseInput(host));
  assert.deepEqual(probe, { eligible: true, scriptPath: SCRIPT_PATH });
});

test("non-KVM, non-Ubuntu, containerized, non-root, user, dry-run, named and unsafe-permission hosts skip cleanly with zero builder calls", async () => {
  const cases = [
    { name: "macOS", host: () => makeHost({ platform: "darwin", arch: "arm64" }) },
    { name: "Linux arm64", host: () => makeHost({ arch: "arm64" }) },
    { name: "non-root", host: () => makeHost({ uid: 1000 }) },
    { name: "user mode", host: () => makeHost(), input: { user: true, system: false } },
    { name: "dry-run", host: () => makeHost(), input: { dryRun: true } },
    { name: "named instance", host: () => makeHost(), input: { instance: "staging" } },
    { name: "custom prefix", host: () => makeHost(), input: { prefix: "/tmp/zelavis" } },
    { name: "release path traversal", host: () => makeHost(), input: { releasePath: "/opt/zelavis/releases/../escape" } },
    { name: "Docker container", host: () => { const m = makeHost(); m.files.set("/.dockerenv", { isCharacterDevice: false, isDirectory: false, isFile: true, isSymbolicLink: false, uid: 0, mode: 0o100644, size: 0 }); return m; } },
    { name: "missing /dev/kvm", host: () => { const m = makeHost(); m.files.delete("/dev/kvm"); return m; } },
    { name: "symlinked /dev/kvm", host: () => { const m = makeHost(); m.files.set("/dev/kvm", { isCharacterDevice: false, isDirectory: false, isFile: false, isSymbolicLink: true, uid: 0, mode: 0o120777, size: 0 }); return m; } },
    { name: "world-writable /dev/kvm", host: () => { const m = makeHost(); m.files.set("/dev/kvm", { isCharacterDevice: true, isDirectory: false, isFile: false, isSymbolicLink: false, uid: 0, mode: 0o20666, size: 0 }); return m; } },
    { name: "unopenable /dev/kvm", host: () => makeHost({ canOpenReadWrite: () => Effect.succeed(false) }) },
    { name: "missing cgroup v2", host: () => { const m = makeHost(); m.files.delete("/sys/fs/cgroup/cgroup.controllers"); return m; } },
    { name: "Debian instead of Ubuntu 24.04", host: () => { const m = makeHost(); m.texts.set("/etc/os-release", "ID=debian\nVERSION_CODENAME=bookworm\n"); return m; } },
    { name: "inactive host agent", host: () => { const m = makeHost(); m.commands.set("systemctl is-active --quiet zelavis-host-agent.service", { code: 3, stdout: "", stderr: "" }); return m; } },
    { name: "missing zelavis group", host: () => { const m = makeHost(); m.commands.set("getent group zelavis", { code: 2, stdout: "", stderr: "" }); return m; } },
    { name: "symlinked parent directory", host: () => { const m = makeHost(); m.files.set(`${RELEASE_PATH}/platform/dist`, rootDir(0o120777, { isDirectory: false, isSymbolicLink: true })); return m; } },
    { name: "group-writable parent directory", host: () => { const m = makeHost(); m.files.set(`${RELEASE_PATH}/platform`, rootDir(0o040775)); return m; } },
    { name: "non-root parent directory", host: () => { const m = makeHost(); m.files.set("/opt/zelavis/releases", rootDir(0o040755, { uid: 1000 })); return m; } },
    { name: "non-root prepare.sh", host: () => { const m = makeHost(); m.files.set(SCRIPT_PATH, { isCharacterDevice: false, isDirectory: false, isFile: true, isSymbolicLink: false, uid: 1000, mode: 0o100644, size: 100 }); return m; } },
    { name: "group-writable prepare.sh", host: () => { const m = makeHost(); m.files.set(SCRIPT_PATH, { isCharacterDevice: false, isDirectory: false, isFile: true, isSymbolicLink: false, uid: 0, mode: 0o100664, size: 100 }); return m; } },
  ];

  for (const item of cases) {
    const { host, calls } = item.host();
    const result = await prepareFirecrackerGuestIfSupported(baseInput(host, item.input));
    assert.equal(result.status, "skipped", `${item.name} must skip`);
    assert.equal(calls.some((call) => call.command === "/bin/bash"), false, `${item.name} must never invoke prepare.sh`);
  }
});

test("builder failures return redacted diagnostics and exact retry command without throwing", async () => {
  const { host, commands } = makeHost();
  commands.set(`/bin/bash ${SCRIPT_PATH} --release ${RELEASE_PATH}`, {
    code: 1,
    stdout: "secret=top-secret-value\n",
    stderr: "Firecracker: Requires at least 4 GiB of free disk space under /etc/zelavis/firecracker.\n",
  });
  const result = await prepareFirecrackerGuestIfSupported(baseInput(host));
  assert.equal(result.status, "failed");
  assert.match(result.reason, /Requires at least 4 GiB/);
  assert.doesNotMatch(result.reason, /top-secret-value/);
  assert.equal(result.retryCommand, `sudo bash ${SCRIPT_PATH} --release ${RELEASE_PATH}`);
});
