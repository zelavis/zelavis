import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";

import {
  DIAGNOSTIC_MAX_CHARS,
  EXIT_FAIL,
  EXIT_INVALID,
  EXIT_PASS,
  LAB_MAX_BYTES,
  LabInputError,
  assertPathWithinRoot,
  buildSshArgs,
  exitCodeForResult,
  parseCliMode,
  readLab,
  redactDiagnostic,
  withLabRun,
  writeResult,
} from "../scripts/failover/lab.mjs";

function makeValidLab(overrides = {}) {
  return {
    runId: randomUUID(),
    disposable: true,
    hosts: [
      { id: "node-a", ssh: "lab-a", machineId: "11111111111111111111111111111111", failureDomain: "rack-a" },
      { id: "node-b", ssh: "lab-b", machineId: "22222222222222222222222222222222", failureDomain: "rack-b" },
      { id: "node-c", ssh: "lab-c", machineId: "33333333333333333333333333333333", failureDomain: "rack-c" },
    ],
    ...overrides,
  };
}

async function writeOwnerOnlyJson(dir, name, value) {
  const file = join(dir, name);
  await writeFile(file, typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await chmod(file, 0o600);
  return file;
}

test("readLab validates owner-only regular JSON files and rejects unsafe inputs", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zv-lab-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const validFile = await writeOwnerOnlyJson(dir, "valid.json", makeValidLab({
    origin: "https://qualify.zelavis.invalid",
    hosts: [
      ...makeValidLab().hosts,
      { id: "obs-1", ssh: "lab-obs-1", machineId: "44444444444444444444444444444444", failureDomain: "net-ext-1" },
    ],
    observers: ["obs-1"],
  }));
  const loaded = await readLab({
    filePath: validFile,
    minHosts: 3,
    requireOrigin: true,
    requirePublicOrigin: true,
    requireObservers: true,
    servingCount: 3,
  });
  assert.equal(loaded.disposable, true);
  assert.equal(loaded.hosts.length, 4);
  assert.equal(loaded.distinctFailureDomains, 4);
  assert.equal(loaded.sharedPhysicalDomains, false);
  assert.equal(loaded.origin, "https://qualify.zelavis.invalid");
  assert.deepEqual(loaded.observers, ["obs-1"]);

  // Missing or relative path
  await assert.rejects(() => readLab({ filePath: "" }), LabInputError);
  await assert.rejects(() => readLab({ filePath: "relative/lab.json" }), LabInputError);

  // Symlink rejected
  const linkPath = join(dir, "link.json");
  await symlink(validFile, linkPath);
  await assert.rejects(() => readLab({ filePath: linkPath }), /symlink/i);

  // World/group-readable permissions rejected on POSIX
  if (process.platform !== "win32") {
    const looseFile = await writeOwnerOnlyJson(dir, "loose.json", makeValidLab());
    await chmod(looseFile, 0o644);
    await assert.rejects(() => readLab({ filePath: looseFile }), /owner-only/i);
  }

  // Oversized file (> 64 KiB) rejected
  const hugeFile = await writeOwnerOnlyJson(dir, "huge.json", " ".repeat(LAB_MAX_BYTES + 10));
  await assert.rejects(() => readLab({ filePath: hugeFile }), /65536/);

  // Unknown fields rejected
  const extraField = await writeOwnerOnlyJson(dir, "extra.json", makeValidLab({ unexpected: 1 }));
  await assert.rejects(() => readLab({ filePath: extraField }), /Unknown field/);

  // Non-disposable rejected
  const prodFile = await writeOwnerOnlyJson(dir, "prod.json", makeValidLab({ disposable: false }));
  await assert.rejects(() => readLab({ filePath: prodFile }), /disposable: true/);

  // Duplicate machine IDs rejected
  const dupMachine = await writeOwnerOnlyJson(dir, "dup-machine.json", makeValidLab({
    hosts: [
      { id: "node-a", ssh: "lab-a", machineId: "same-id", failureDomain: "rack-a" },
      { id: "node-b", ssh: "lab-b", machineId: "same-id", failureDomain: "rack-b" },
    ],
  }));
  await assert.rejects(() => readLab({ filePath: dupMachine }), /Duplicate machineId/);

  // Shell syntax in SSH alias rejected
  const shellAlias = await writeOwnerOnlyJson(dir, "shell.json", makeValidLab({
    hosts: [{ id: "node-a", ssh: "lab-a;rm -rf /", machineId: "aaa", failureDomain: "rack-a" }],
  }));
  await assert.rejects(() => readLab({ filePath: shellAlias }), /shell syntax/i);

  // Embedded private key / token rejected
  const secretFile = await writeOwnerOnlyJson(dir, "secret.json", makeValidLab({
    hosts: [{ id: "node-a", ssh: "lab-a", machineId: "-----BEGIN PRIVATE KEY-----", failureDomain: "rack-a" }],
  }));
  await assert.rejects(() => readLab({ filePath: secretFile }), /private keys|secrets/i);

  // Control characters rejected
  const ctrlFile = await writeOwnerOnlyJson(dir, "ctrl.json", makeValidLab({
    hosts: [{ id: "node-a", ssh: "lab-a", machineId: "abc\u0007def", failureDomain: "rack-a" }],
  }));
  await assert.rejects(() => readLab({ filePath: ctrlFile }), /control characters/i);

  // Non-HTTPS or local-only origin rejected when public origin required
  const httpOrigin = await writeOwnerOnlyJson(dir, "http.json", makeValidLab({ origin: "http://example.com" }));
  await assert.rejects(() => readLab({ filePath: httpOrigin, requireOrigin: true }), /https:/);
  const localOrigin = await writeOwnerOnlyJson(dir, "local.json", makeValidLab({ origin: "https://pool.example.test" }));
  await assert.rejects(() => readLab({ filePath: localOrigin, requireOrigin: true, requirePublicOrigin: true }), /public HTTPS/i);

  // Observer inside serving set rejected
  const badObserver = await writeOwnerOnlyJson(dir, "obs.json", makeValidLab({ observers: ["node-a"] }));
  await assert.rejects(() => readLab({ filePath: badObserver, requireObservers: true, servingCount: 3 }), /outside the serving set/i);

  // Shared physical domains recorded honestly
  const sharedDomainFile = await writeOwnerOnlyJson(dir, "shared.json", makeValidLab({
    hosts: [
      { id: "node-a", ssh: "lab-a", machineId: "m1", failureDomain: "mac-local" },
      { id: "node-b", ssh: "lab-b", machineId: "m2", failureDomain: "mac-local" },
    ],
  }));
  const shared = await readLab({ filePath: sharedDomainFile });
  assert.equal(shared.sharedPhysicalDomains, true);
  assert.equal(shared.distinctFailureDomains, 1);
});

test("withLabRun enforces exclusivity, reverse-order teardown on interruption and crash reconciliation", async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), "zv-run-state-"));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const lab = makeValidLab();

  // Reverse-order teardown: stopLoad -> restoreFaults (reverse) -> recheckAuthority -> resources (reverse)
  const order = [];
  const first = await withLabRun(lab, { stateDir, installSignalHandlers: false }, async (ctx) => {
    await ctx.recordInitialState("primary", "node-a");
    ctx.stopLoad(() => { order.push("stop-load-1"); });
    ctx.stopLoad(() => { order.push("stop-load-2"); });
    await ctx.recordFault("fault-1", "node-a", () => { order.push("restore-fault-1"); });
    await ctx.recordFault("fault-2", "node-b", () => { order.push("restore-fault-2"); });
    ctx.recheckAuthority(() => { order.push("recheck-authority"); return true; });
    await ctx.registerResource("res-1", () => { order.push("cleanup-res-1"); });
    await ctx.registerResource("res-2", () => { order.push("cleanup-res-2"); });
    await ctx.recordAction("trial", "bearer secret-token-12345");
    ctx.abort("simulated interruption");
    throw new Error("interrupted");
  });

  assert.equal(first.cleanup, "clean");
  assert.equal(first.aborted, true);
  assert.ok(first.error instanceof Error);
  assert.deepEqual(order, [
    "stop-load-2",
    "stop-load-1",
    "restore-fault-2",
    "restore-fault-1",
    "recheck-authority",
    "cleanup-res-2",
    "cleanup-res-1",
  ]);
  const journalText = await readFile(first.journalPath, "utf8");
  assert.doesNotMatch(journalText, /secret-token-12345/);

  // Manual cleanup blocks blind reactivation until reconciled
  const lab2 = makeValidLab({ hosts: lab.hosts });
  const manual = await withLabRun(lab2, { stateDir, installSignalHandlers: false }, async (ctx) => {
    await ctx.markManual("ambiguous fence on node-a");
  });
  assert.equal(manual.cleanup, "manual");

  const lab3 = makeValidLab({ hosts: lab.hosts });
  await assert.rejects(
    () => withLabRun(lab3, { stateDir, installSignalHandlers: false }, async () => "should not run"),
    /Unreconciled prior run/,
  );

  // Explicit reconciliation clears the journal and lets a new run proceed
  let seenPrevious = null;
  const recovered = await withLabRun(lab3, {
    stateDir,
    installSignalHandlers: false,
    reconcile: async (prev) => { seenPrevious = prev; return true; },
  }, async () => "ok");
  assert.equal(seenPrevious.runId, lab2.runId);
  assert.equal(recovered.value, "ok");
  assert.equal(recovered.cleanup, "clean");
});

test("writeResult formats one redacted JSON line and enforces exit code contract", () => {
  const chunks = [];
  const stream = new Writable({
    write(chunk, _enc, cb) { chunks.push(chunk.toString("utf8")); cb(); },
  });

  const base = {
    runId: randomUUID(),
    revision: "cb2c1ed32b",
    scenario: "platform-ha-preflight",
    runtime: "platform",
    outcome: "pass",
    reason: `ok token=supersecret123 ${"x".repeat(600)}`,
    attempts: 3,
    errors: 0,
    staleSuccesses: 0,
    acknowledged: 10,
    missingAcknowledged: 0,
    firstSuccessMs: 42.6,
    stableMs: 120.2,
    cleanup: "clean",
  };
  const written = writeResult(base, stream);
  const output = chunks.join("");
  assert.equal(output.endsWith("\n"), true);
  assert.equal(output.trim().includes("\n"), false);
  assert.equal(written.reason.length <= DIAGNOSTIC_MAX_CHARS, true);
  assert.doesNotMatch(output, /supersecret123/);
  assert.equal(written.firstSuccessMs, 43);
  assert.equal(exitCodeForResult(written), EXIT_PASS);

  assert.equal(exitCodeForResult({ ...base, outcome: "blocked", cleanup: "untouched" }), EXIT_INVALID);
  assert.equal(exitCodeForResult({ ...base, outcome: "fail" }), EXIT_FAIL);
  assert.equal(exitCodeForResult({ ...base, staleSuccesses: 1 }), EXIT_FAIL);
  assert.equal(exitCodeForResult({ ...base, missingAcknowledged: 1 }), EXIT_FAIL);
  assert.equal(exitCodeForResult({ ...base, cleanup: "manual" }), EXIT_FAIL);

  assert.throws(() => parseCliMode([]), LabInputError);
  assert.deepEqual(parseCliMode(["--check", "--lease-ms=2000"]).mode, "check");
  assert.throws(() => assertPathWithinRoot("../escape", "/var/lib/lab"), LabInputError);
  assert.deepEqual(buildSshArgs("lab-a", "cat /etc/machine-id").slice(0, 6), [
    "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "IdentitiesOnly=yes",
  ]);
  assert.doesNotMatch(redactDiagnostic("-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----"), /abc/);
});
