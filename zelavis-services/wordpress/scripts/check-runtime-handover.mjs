/** Runs only in the disposable Linux/systemd provisioning harness. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, cp, mkdir, readFile, readdir, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { createQualificationFetch, refreshQualificationOwner } from "/workspace/distribution/scripts/lib/qualification-auth.mjs";

if (process.env.ZELAVIS_PROVISIONING_DISPOSABLE !== "1" || process.getuid() !== 0) {
  throw new Error("Disposable root qualification only.");
}
await readFile("/.dockerenv");

const baseUrl = "http://127.0.0.1:3000";
const phase = process.argv[2] ?? "run";
const stateFile = "/var/lib/zelavis/native-handover-state.json";
const stateDirectory = "/var/lib/zelavis/projects/.agent-processes";
const userPassword = "disposable native Project password 2026";
const docCollection = "continuity";
const docKey = "shared-key";

const semverMajor = (version) => {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/.exec(version);
  assert.ok(match, `Candidate version must be an exact semver string: ${version}`);
  const major = Number(match[1]);
  assert.ok(Number.isSafeInteger(major) && major >= 0 && major <= Number.MAX_SAFE_INTEGER - 3,
    `Candidate major version overflows sibling calculation: ${version}`);
  return major;
};

const assertNoRecipeFiles = async (projectId) => {
  await assert.rejects(access(`/var/lib/zelavis/projects/${projectId}/.zelavis/recipe`), (error) => error?.code === "ENOENT");
  const descriptor = JSON.parse(await readFile(`/var/lib/zelavis/projects/${projectId}/project.json`, "utf8"));
  assert.equal(descriptor.kind, "zelavis");
  assert.equal(descriptor.runtimeKind, "native");
  assert.equal("recipe" in descriptor, false, `${projectId} descriptor must not include recipe`);
  assert.equal("recipeStatus" in descriptor, false, `${projectId} descriptor must not include recipeStatus`);
  assert.equal("recipeHistory" in descriptor, false, `${projectId} descriptor must not include recipeHistory`);
  return descriptor;
};

const assertNativeRecord = (project, expectedVersion) => {
  assert.equal(project.kind, "zelavis");
  assert.equal(project.runtimeKind, "native");
  assert.equal(project.recipe, undefined);
  assert.equal(project.recipeStatus, undefined);
  assert.equal(project.recipeHistory, undefined);
  assert.equal(project.engineVersion, expectedVersion);
};

const loadClient = async (root, cookie) => {
  const { createZelavisClient } = await import(pathToFileURL(join(root, "platform/dist/sdk/fetch.js")).href);
  const fetcher = createQualificationFetch(baseUrl, cookie);
  const client = createZelavisClient({ baseUrl, headers: { cookie, origin: baseUrl }, fetch: fetcher });
  const projectClient = (projectId) => createZelavisClient({
    baseUrl,
    rootPath: `/zelavis/api/v1/runtime/projects/${projectId}/proxy/zelavis`,
    headers: { cookie, origin: baseUrl },
    fetch: fetcher,
  });
  return { client, projectClient };
};

const projectAuth = async (previewPort, path, body) => {
  const response = await fetch(`http://127.0.0.1:${previewPort}/zelavis/api/v1/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  return response;
};

const proveUserSignIn = async (previewPort, username, expectedUserId) => {
  const response = await projectAuth(previewPort, "/username-password/sign-in", { username, password: userPassword });
  assert.equal(response.status, 200, `User ${username} must still sign in on preview port ${previewPort}`);
  const payload = await response.json();
  assert.equal(payload.userId, expectedUserId, `User ${username} must keep its original ID`);
};

const installProjectFixtures = async (projectId) => {
  const servicesRoot = `/var/lib/zelavis/projects/${projectId}/.zelavis/services`;
  const frontend = join(servicesRoot, "qualification");
  await mkdir(join(frontend, "dist"), { recursive: true });
  await writeFile(join(frontend, "package.json"), JSON.stringify({
    name: "@qualification/site", version: "1.0.0",
    zelavis: { kind: "frontend", frontend: { runtime: "static", bundle: "dist" } },
  }));
  await writeFile(join(frontend, "dist/index.html"), `<h1>App continuity qualification: ${projectId}</h1>`);
  const engineProof = join(servicesRoot, "engine-proof");
  await mkdir(join(engineProof, "dist"), { recursive: true });
  await writeFile(join(engineProof, "package.json"), JSON.stringify({
    name: "@qualification/engine-proof", version: "1.0.0", type: "module", exports: "./dist/index.js",
    zelavis: { kind: "plugin", namespace: "engineproof" },
  }));
  await writeFile(join(engineProof, "dist/index.js"), `import { zelavis } from "zelavis/sdk";
import { ZELAVIS_VERSION } from "zelavis";
export function register() {
  zelavis.operations.create({
    id: "engine.get", resource: "engine", action: "get", method: "GET", path: "/engine",
    spec: { operationId: "getExecutingEngine", summary: "Report the executing engine" },
    handler: () => ({ status: 200, body: { version: ZELAVIS_VERSION, projectId: ${JSON.stringify(projectId)} } }),
  });
}`);
  execFileSync("chown", ["-R", "zelavis:zelavis", join(servicesRoot, "..")]);
};

const identities = async () => (await Promise.all(
  (await readdir(stateDirectory)).filter((name) => name.endsWith(".json")).map(async (name) =>
    JSON.parse(await readFile(join(stateDirectory, name), "utf8")),
  ),
)).map((value) => `${value.workloadId}:${value.pid}`).sort();

const runUnderTraffic = async (urls, operation, label) => {
  let complete = false;
  const traffic = Promise.all(urls.map(async (url) => {
    let requests = 0;
    while (!complete || requests < 30) {
      const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
      assert.ok([200, 302].includes(response.status), `${label}: ${url}: ${response.status}`);
      await response.arrayBuffer();
      requests++;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }));
  const work = operation().finally(() => { complete = true; });
  const results = await Promise.allSettled([work, traffic]);
  for (const result of results) assert.equal(result.status, "fulfilled", `${label}: ${String(result.reason)}`);
  return results[0].value;
};

if (phase === "cleanup") {
  const state = JSON.parse(await readFile(stateFile, "utf8"));
  const current = await realpath("/opt/zelavis/current");
  const cookie = await refreshQualificationOwner(baseUrl);
  const { client, projectClient } = await loadClient(current, cookie);

  const wp = await client.projects.get("qualification-wordpress");
  assert.equal(wp.runtime.status, "running");
  assert.equal(wp.preview.port, state.wordpress.previewPort, "WordPress preview port survives Platform restart");
  assert.equal(wp.recipe.version, state.wordpress.version, "WordPress recipe version survives Platform restart");
  assert.equal(wp.recipe.artifact.digest, state.wordpress.digest, "WordPress recipe lock digest survives Platform restart");

  for (const entry of [state.app, state.pinned]) {
    const project = await client.projects.get(entry.id);
    assert.equal(project.runtime.status, "running", `${entry.id} stays running across Platform restart`);
    assert.equal(project.preview.port, entry.previewPort, `${entry.id} keeps preview port across restart`);
    assertNativeRecord(project, state.previousVersion);
    await assertNoRecipeFiles(entry.id);
    const proof = await projectClient(entry.id).plugins.engineproof.engine.get();
    assert.equal(proof.version, state.previousVersion, `${entry.id} executes ${state.previousVersion} after restart`);
    assert.equal(proof.projectId, entry.id);
    await proveUserSignIn(entry.previewPort, entry.username, entry.userId);
    assert.deepEqual((await client.data(entry.id).documents.get(docCollection, docKey)).data, entry.document);
  }
  const latest = await client.projects.get(state.latestId);
  assertNativeRecord(latest, state.targetVersion);
  assert.equal(latest.runtime.status, "stopped");
  await assertNoRecipeFiles(state.latestId);
  console.log("PASS: native Projects, WordPress, users, isolation, and sibling pin survived Platform restart.");

  await client.projects.remove(state.latestId);
  await client.projects.remove(state.pinned.id);
  await client.projects.remove(state.app.id);
  await rm(state.target, { recursive: true, force: true });
  await rm(stateFile, { force: true });
  const afterVersions = await client.projects.versions();
  assert.equal(afterVersions.versions.some((entry) => entry.version === state.targetVersion), false,
    "Disposable sibling release is removed after restart checks");
  console.log("PASS: cleaned up disposable native Projects and sibling release artifact.");
  process.exit(0);
}

if (phase !== "run") {
  throw new Error(`Unknown phase: ${phase}`);
}

const previous = await realpath("/opt/zelavis/current");
const manifest = JSON.parse(await readFile(join(previous, "manifest.json"), "utf8"));
const previousVersion = manifest.version;
assert.equal(manifest.name, "zelavis", "Installed candidate manifest must name zelavis");
assert.ok(["linux", "darwin"].includes(manifest.platform), "Candidate manifest must declare a valid platform");
assert.ok(["x64", "arm64"].includes(manifest.architecture), "Candidate manifest must declare a valid architecture");
assert.equal(typeof manifest.nodeVersion, "string", "Candidate manifest must declare nodeVersion");
const previousPackage = JSON.parse(await readFile(join(previous, "platform/package.json"), "utf8"));
assert.equal(previousPackage.name, "zelavis", "Installed platform package must be zelavis");
assert.equal(previousPackage.version, previousVersion, "Installed platform package version must match manifest.json");
const installation = JSON.parse(await readFile("/opt/zelavis/installation.json", "utf8"));
assert.equal(installation.version, previousVersion, "installation.json must match the real candidate version");

const previousArtifact = JSON.parse(await readFile(join(previous, "runtime-artifact.json"), "utf8"));
assert.equal(previousArtifact.metadata?.projectRole, true, "Candidate artifact must advertise direct native Project role");
assert.ok(previousArtifact.files?.includes("platform/dist/adapters/_node-project-role.js"),
  "Candidate artifact must include _node-project-role.js");

const major = semverMajor(previousVersion);
const targetVersion = `${major + 1}.0.0`;
const missingVersion = `${major + 2}.0.0`;
const tamperedVersion = `${major + 3}.0.0`;
assert.notEqual(targetVersion, previousVersion, "Sibling version must differ from candidate version");
const target = `/opt/zelavis/releases/${targetVersion}`;
const tamperedTarget = `/opt/zelavis/releases/${tamperedVersion}`;
await assert.rejects(access(target), (error) => error?.code === "ENOENT",
  `Refusing to overwrite existing release directory: ${target}`);
await assert.rejects(access(tamperedTarget), (error) => error?.code === "ENOENT",
  `Refusing to overwrite existing release directory: ${tamperedTarget}`);

const cookie = await readFile("/var/lib/zelavis/qualification-session", "utf8");
const { client, projectClient } = await loadClient(previous, cookie);
const wp = await client.projects.get("qualification-wordpress");
assert.equal(wp.runtime.status, "running");
const wpLock = { version: wp.recipe.version, digest: wp.recipe.artifact.digest, previewPort: wp.preview.port };

// Create both native Projects explicitly on the initial exact engine BEFORE sealing the sibling.
const appSpec = {
  id: "handover-app", name: "Handover App", username: "alice-handover",
  document: { owner: "handover-app", value: "alpha-isolated-record" },
};
const pinnedSpec = {
  id: "handover-pinned", name: "Handover Pinned", username: "bob-pinned",
  document: { owner: "handover-pinned", value: "beta-isolated-record" },
};

const setupNativeProject = async (spec) => {
  const created = await client.projects.create({ id: spec.id, name: spec.name, engineVersion: previousVersion, start: false });
  assertNativeRecord(created, previousVersion);
  await assertNoRecipeFiles(spec.id);
  await installProjectFixtures(spec.id);
  const started = await client.projects.start(spec.id);
  assert.equal(started.runtime.status, "running");
  assertNativeRecord(started, previousVersion);
  const executing = await projectClient(spec.id).plugins.engineproof.engine.get();
  assert.equal(executing.version, previousVersion, `${spec.id} must execute ${previousVersion}`);
  assert.equal(executing.projectId, spec.id);
  const registrationPath = `/runtime/projects/${spec.id}/auth/registration/settings`;
  const settings = await client.json(registrationPath);
  await client.json(registrationPath, { method: "PUT", body: { enabled: true, expectedRevision: settings.revision } });
  const signUp = await projectAuth(started.preview.port, "/username-password/sign-up", {
    username: spec.username, password: userPassword,
  });
  assert.equal(signUp.status, 200, `${spec.id} creates its distinct user`);
  const userId = (await signUp.json()).userId;
  await client.data(spec.id).collections.create({ name: docCollection });
  await client.data(spec.id).documents.insert(docCollection, { id: docKey, data: spec.document });
  return {
    id: spec.id, username: spec.username, userId, document: spec.document,
    previewPort: started.preview.port, runtimeUrl: started.runtime.url,
  };
};

const app = await setupNativeProject(appSpec);
const pinned = await setupNativeProject(pinnedSpec);
assert.notEqual(app.userId, pinned.userId, "Separate Projects must maintain separate user IDs");
assert.deepEqual((await client.data(app.id).documents.get(docCollection, docKey)).data, app.document);
assert.deepEqual((await client.data(pinned.id).documents.get(docCollection, docKey)).data, pinned.document);

const before = await identities();
assert.ok(before.some((value) => value.startsWith(`${wp.id}:`)));
assert.ok(before.some((value) => value.startsWith(`${app.id}:`)));
assert.ok(before.some((value) => value.startsWith(`${pinned.id}:`)));

const sealSibling = async (destination, version) => {
  await cp(previous, destination, { recursive: true, verbatimSymlinks: true });
  const siblingManifest = { ...manifest, version };
  await writeFile(join(destination, "manifest.json"), JSON.stringify(siblingManifest));
  const packageFile = join(destination, "platform/package.json");
  const packageManifest = JSON.parse(await readFile(packageFile, "utf8"));
  packageManifest.version = version;
  await writeFile(packageFile, JSON.stringify(packageManifest));
  const { Effect } = createRequire(packageFile)("effect");
  const { sealNodeRuntimeArtifact } = await import(pathToFileURL(join(destination, "platform/dist/adapters/runtime/_node-runtime-artifact.js")));
  await Effect.runPromise(sealNodeRuntimeArtifact(destination));
};

await sealSibling(target, targetVersion);
const targetArtifact = JSON.parse(await readFile(join(target, "runtime-artifact.json"), "utf8"));
assert.equal(targetArtifact.version, targetVersion);
assert.equal(targetArtifact.metadata?.projectRole, true);
assert.notEqual(targetArtifact.digest, previousArtifact.digest);

// Negative checks before first selection: bad version, missing release, tampered copy.
for (const badVersion of ["latest", "^2.0.0", "99.0.0"]) {
  await assert.rejects(client.projects.switchVersion(app.id, badVersion), { status: 400 },
    `Bad version ${badVersion} must be refused with 400`);
}
await assert.rejects(client.projects.switchVersion(app.id, missingVersion), (error) => {
  assert.ok(error instanceof Error, "Missing release must reject with an Error");
  assert.match(error.message, /ENOENT|no such file|missing|not found|unavailable|not installed|qualified/i);
  return true;
}, `Missing exact release ${missingVersion} must be refused`);

try {
  await sealSibling(tamperedTarget, tamperedVersion);
  const roleFile = join(tamperedTarget, "platform/dist/adapters/_node-project-role.js");
  await writeFile(roleFile, `${await readFile(roleFile, "utf8")}\n// tampered\n`);
  await assert.rejects(client.projects.switchVersion(app.id, tamperedVersion), (error) => {
    assert.ok(error instanceof Error, "Tampered sibling must reject with an Error");
    assert.match(error.message, /digest|mismatch|invalid|artifact|tamper|unavailable/i);
    return true;
  }, `Tampered disposable copy ${tamperedVersion} must be refused before selection`);
  assert.equal((await projectClient(app.id).plugins.engineproof.engine.get()).version, previousVersion,
    "Refused tampered selection must keep the executing engine unchanged");
} finally {
  await rm(tamperedTarget, { recursive: true, force: true });
}
console.log("PASS: refused invalid version, missing release, and tampered disposable sibling before first selection.");

const { Effect } = createRequire(join(target, "platform/package.json"))("effect");
const { selectNodeInstallationRuntime } = await import(pathToFileURL(join(target, "platform/dist/adapters/runtime/_node-runtime-selection.js")));
const urls = [
  `http://127.0.0.1:${wp.preview.port}/wp-admin/`,
  `http://127.0.0.1:${app.previewPort}/`,
  `http://127.0.0.1:${pinned.previewPort}/`,
];
const mainPid = (unit) => execFileSync("systemctl", ["show", unit, "-p", "MainPID", "--value"], { encoding: "utf8" }).trim();
const platformPid = mainPid("zelavis.service");
const operationAgentPid = mainPid("zelavis-host-agent.service");
const projectPid = before.find((value) => value.startsWith(`${app.id}:`)).split(":").at(-1);
const scoreFile = (pid) => `/proc/${pid}/oom_score_adj`;
assert.equal((await readFile(scoreFile(platformPid), "utf8")).trim(), "-500");
assert.equal((await readFile(scoreFile(projectPid), "utf8")).trim(), "200");
assert.equal((await readFile(scoreFile(operationAgentPid), "utf8")).trim(), "-100");
assert.equal(execFileSync("systemctl", ["show", "zelavis-agent.service", "-p", "OOMPolicy", "--value"], { encoding: "utf8" }).trim(), "continue");

const dropIn = "/etc/systemd/system/zelavis.service.d/oom-qualification.conf";
await mkdir("/etc/systemd/system/zelavis.service.d", { recursive: true });
await writeFile(dropIn, "[Service]\nOOMScoreAdjust=-450\n");
await writeFile(scoreFile(platformPid), "0");
await writeFile(scoreFile(projectPid), "0");
await writeFile(scoreFile(operationAgentPid), "0");

const verifyParentState = async (expectedParent, expectedApp, expectedPinned, expectedIdentities) => {
  assert.equal(mainPid("zelavis.service"), platformPid);
  assert.equal(mainPid("zelavis-host-agent.service"), operationAgentPid);
  assert.deepEqual(await identities(), expectedIdentities);
  assert.equal((await readFile(scoreFile(platformPid), "utf8")).trim(), "-450");
  assert.equal((await readFile(scoreFile(projectPid), "utf8")).trim(), "200");
  assert.equal((await readFile(scoreFile(operationAgentPid), "utf8")).trim(), "-100");
  const wpNow = await client.projects.get(wp.id);
  assert.equal(wpNow.runtime.status, "running");
  assert.equal(wpNow.preview.port, wpLock.previewPort);
  assert.equal(wpNow.recipe.version, wpLock.version);
  assert.equal(wpNow.recipe.artifact.digest, wpLock.digest);
  for (const [entry, version] of [[app, expectedApp], [pinned, expectedPinned]]) {
    const project = await client.projects.get(entry.id);
    assert.equal(project.runtime.status, "running");
    assert.equal(project.runtime.url, entry.runtimeUrl);
    assert.equal(project.preview.port, entry.previewPort);
    assertNativeRecord(project, version);
    await assertNoRecipeFiles(entry.id);
    const descriptor = JSON.parse(await readFile(`/var/lib/zelavis/projects/${entry.id}/project.json`, "utf8"));
    assert.equal(descriptor.engine.runtime.version, version);
    const proof = await projectClient(entry.id).plugins.engineproof.engine.get();
    assert.equal(proof.version, version, `${entry.id} executing worker must report ${version}`);
    assert.equal(proof.projectId, entry.id);
    await proveUserSignIn(entry.previewPort, entry.username, entry.userId);
    assert.deepEqual((await client.data(entry.id).documents.get(docCollection, docKey)).data, entry.document);
  }
  assert.equal(JSON.parse(await readFile("/opt/zelavis/installation.json", "utf8")).version, expectedParent);
  const ownerFile = JSON.parse(await readFile("/var/lib/zelavis/.platform-owner.json", "utf8"));
  const engineCommand = await readFile(`/proc/${ownerFile.pid}/cmdline`, "utf8");
  assert.ok(engineCommand.includes(`/releases/${expectedParent}/runtime/node/bin/node`), engineCommand);
};

// 1. Switch parent forward to sibling while both native Projects stay pinned to initial engine.
await runUnderTraffic(urls, () => Effect.runPromise(selectNodeInstallationRuntime({
  prefix: "/opt/zelavis", instance: "default", dataDirectory: "/var/lib/zelavis", version: targetVersion,
})), `parent forward handover to ${targetVersion}`);
await verifyParentState(targetVersion, previousVersion, previousVersion, before);
console.log(`PASS: parent handover to ${targetVersion} preserved WordPress, both pinned native Projects, PIDs, OOM scores, and traffic.`);

// 2. Switch handover-app live to targetVersion while handover-pinned stays on previousVersion.
const upgraded = await runUnderTraffic(urls, () => client.projects.upgrade(app.id, { engineVersion: targetVersion }), `child upgrade to ${targetVersion}`);
assert.equal(upgraded.runtime.status, "running");
assert.equal(upgraded.runtime.url, app.runtimeUrl);
assert.equal(upgraded.preview.port, app.previewPort);
assertNativeRecord(upgraded, targetVersion);
await assertNoRecipeFiles(app.id);
const appProof = await projectClient(app.id).plugins.engineproof.engine.get();
const pinnedProof = await projectClient(pinned.id).plugins.engineproof.engine.get();
assert.equal(appProof.version, targetVersion, "Upgraded native Project must execute sibling engine");
assert.equal(pinnedProof.version, previousVersion, "Pinned control Project must keep executing initial engine");
await proveUserSignIn(app.previewPort, app.username, app.userId);
await proveUserSignIn(pinned.previewPort, pinned.username, pinned.userId);
assert.deepEqual((await client.data(app.id).documents.get(docCollection, docKey)).data, app.document);
assert.deepEqual((await client.data(pinned.id).documents.get(docCollection, docKey)).data, pinned.document);
console.log(`PASS: independent engines ${targetVersion} and ${previousVersion} run simultaneously with isolated data and users.`);

const afterChildUpgrade = await identities();

// 3. Roll parent back to previousVersion; both Project pins survive.
await runUnderTraffic(urls, () => Effect.runPromise(selectNodeInstallationRuntime({
  prefix: "/opt/zelavis", instance: "default", dataDirectory: "/var/lib/zelavis", version: previousVersion,
})), `parent rollback to ${previousVersion}`);
await verifyParentState(previousVersion, targetVersion, previousVersion, afterChildUpgrade);
console.log(`PASS: parent rollback to ${previousVersion} preserved ${app.id} on ${targetVersion} and ${pinned.id} on ${previousVersion}.`);

await unlink(dropIn);
execFileSync("systemctl", ["daemon-reload"]);
console.log("PASS: live root commit refreshed running OOM scores and respected a systemd drop-in.");

// 4. Implicit creation while parent runs previousVersion chooses the newest qualified engine.
const latestId = "latest-qualified";
const latestApp = await client.projects.create({ id: latestId, name: "Latest Qualified", start: false });
assertNativeRecord(latestApp, targetVersion);
const latestDescriptor = await assertNoRecipeFiles(latestId);
assert.equal(latestDescriptor.engine.runtime.version, targetVersion,
  "new Projects select the latest qualified engine even on an older parent");

// 5. Roll back the child between matching layouts.
const rolledBack = await runUnderTraffic(urls, () => client.projects.switchVersion(app.id, previousVersion), `child rollback to ${previousVersion}`);
assert.equal(rolledBack.runtime.status, "running");
assert.equal(rolledBack.runtime.url, app.runtimeUrl);
assert.equal(rolledBack.preview.port, app.previewPort);
assertNativeRecord(rolledBack, previousVersion);
await assertNoRecipeFiles(app.id);
assert.equal((await projectClient(app.id).plugins.engineproof.engine.get()).version, previousVersion,
  "Rolled-back child must execute initial engine");
await proveUserSignIn(app.previewPort, app.username, app.userId);
assert.deepEqual((await client.data(app.id).documents.get(docCollection, docKey)).data, app.document);
console.log(`PASS: child rolled back to ${previousVersion} with matching data, user session, address, and no recipe.`);

await writeFile(stateFile, JSON.stringify({
  previousVersion, targetVersion, target, latestId, app, pinned, wordpress: wpLock,
}, null, 2), { mode: 0o600 });
