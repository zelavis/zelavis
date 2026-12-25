import assert from "node:assert/strict";
import test from "node:test";
import { releaseHasProjectRole } from "../scripts/lib/native-release.mjs";
import { readFile } from "node:fs/promises";

const repoFile = (path) => new URL(`../../${path}`, import.meta.url);

test("root package.json wires release:qualify:native cleanly before release:qualify:update without changing release scope", async () => {
  const pkg = JSON.parse(await readFile(repoFile("package.json"), "utf8"));
  const scripts = pkg.scripts ?? {};
  assert.equal(
    scripts["release:qualify:native"],
    "ZELAVIS_QUALIFY_NATIVE=1 bash zelavis-services/wordpress/scripts/wordpress-provisioning-container.sh",
  );
  assert.ok(scripts["release:check"], "release:check must exist");
  const nativeIndex = scripts["release:check"].indexOf("pnpm run release:qualify:native");
  const updateIndex = scripts["release:check"].indexOf("pnpm run release:qualify:update");
  assert.ok(nativeIndex > 0, "release:check must include release:qualify:native");
  assert.ok(updateIndex > nativeIndex, "release:qualify:native must run before release:qualify:update");
  for (const required of [
    "pnpm run verify",
    "pnpm run ci:ui",
    "pnpm run docs:check",
    "pnpm allowlist check",
    "pnpm run distribution:test",
    "pnpm run release:qualify:agent",
    "pnpm run release:qualify:native-upgrade",
    "pnpm run release:qualify:conversion",
    "pnpm run release:qualify:history",
    "pnpm run release:qualify:backups",
    "pnpm run release:qualify:failover",
    "pnpm run release:qualify:shards",
    "pnpm run distribution:qualify:worker",
    "node scripts/release-qualified.mjs",
  ]) {
    assert.ok(scripts["release:check"].includes(required), `release:check must retain ${required}`);
  }
});

test("provisioning container rejects conflicting overrides when ZELAVIS_QUALIFY_NATIVE=1", async () => {
  const containerScript = await readFile(repoFile("zelavis-services/wordpress/scripts/wordpress-provisioning-container.sh"), "utf8");
  const hostScript = await readFile(repoFile("zelavis-services/wordpress/scripts/provisioning-host.sh"), "utf8");
  for (const variable of [
    "ZELAVIS_PROVISIONING_FROM_NPM",
    "ZELAVIS_QUALIFY_UPDATE",
    "ZELAVIS_HARNESS_SKIP",
    "ZELAVIS_QUALIFY_CANDIDATE_VERSION",
    "ZELAVIS_QUALIFY_AGENT_NEXT_VERSION",
  ]) {
    assert.ok(containerScript.includes(variable), `container script must guard ${variable}`);
    assert.ok(hostScript.includes(variable), `host script must guard ${variable}`);
  }
  assert.ok(containerScript.includes('ZELAVIS_QUALIFY_NATIVE=${ZELAVIS_QUALIFY_NATIVE:-}'));
  assert.ok(hostScript.includes("check-runtime-handover.mjs cleanup"),
    "host script must run native handover cleanup after restart checks");
});

test("native handover harness verifies distinct sibling major, dual worker proofs, isolation, tamper refusal, rollback, and deferred cleanup", async () => {
  const harness = await readFile(repoFile("zelavis-services/wordpress/scripts/check-runtime-handover.mjs"), "utf8");
  assert.ok(harness.includes("Number.MAX_SAFE_INTEGER - 3"), "must guard major version overflow");
  assert.ok(harness.includes("${major + 1}.0.0"), "must compute next major .0.0 sibling version");
  assert.ok(harness.includes("Refusing to overwrite existing release directory"), "must refuse existing sibling destination");
  assert.ok(harness.includes("engine-proof"), "must install worker engine-proof plugin on native Projects");
  assert.ok(harness.includes("ZELAVIS_VERSION"), "worker proof must report executing ZELAVIS_VERSION");
  assert.ok(harness.includes("handover-pinned"), "must pin control Project to initial engine");
  assert.ok(harness.includes("shared-key"), "must check isolation with the same document key");
  assert.ok(harness.includes('phase === "cleanup"'), "must defer deletion and sibling removal to cleanup phase");
  assert.ok(harness.includes("tamperedTarget"), "must test tamper refusal on a disposable copy");
  assert.ok(harness.includes("missingVersion"), "must test missing exact release refusal");
  assert.ok(harness.includes('assert.equal(descriptor.kind, "zelavis")'));
  assert.ok(harness.includes('assert.equal("recipe" in descriptor, false'));
  assert.ok(!harness.includes('recipeName: "@zelavis/app"'));
});

test("update qualification classifies source by immutable artifact inventory and reports truthful nativeEvidence", async () => {
  const script = await readFile(repoFile("distribution/scripts/qualify-installed-update.mjs"), "utf8");
  assert.ok(script.includes("releaseHasProjectRole(await inventory(previous), from)"));
  assert.ok(script.includes("releaseHasProjectRole(candidateInventory, to)"));
  assert.ok(script.includes("'current-pair'") && script.includes("'separate-current-install'"),
    "must emit nativeEvidence contract values");
  assert.ok(script.includes("if (sourceSupportsNative)"),
    "must gate legacy native record creation behind sourceSupportsNative");
  assert.ok(script.includes("fresh-native"),
    "must create and verify a fresh native Project on the candidate when source predates Project role");
  assert.ok(script.includes("nativeContinuityAcrossUpdate: false"),
    "must not claim native continuity across a pre-cut boundary");
});

test("only complete, version-matched inventories distinguish a current engine from a scheduled predecessor", () => {
  const engine = "platform/dist/adapters/_node-project-engine.js";
  const role = "platform/dist/adapters/_node-project-role.js";
  const digest = "sha256:" + "a".repeat(64);
  const old = {
    version: "2.0.0-alpha.47", formatVersion: "ZELAVIS_RUNTIME_ARTIFACT_V1", digest,
    files: [engine], fileDigests: { [engine]: digest }, metadata: {},
  };
  const current = {
    ...old, version: "2.0.0-alpha.48", files: [engine, role],
    fileDigests: { [engine]: digest, [role]: digest }, metadata: { projectRole: true },
  };
  assert.equal(releaseHasProjectRole(old, old.version), false);
  assert.equal(releaseHasProjectRole(current, current.version), true);
  assert.equal(releaseHasProjectRole({ ...current, version: old.version }, old.version), true);
  assert.throws(() => releaseHasProjectRole(old, current.version), /match the selected release/);
  for (const invalid of [
    { ...old, files: [] }, { ...old, metadata: current.metadata }, { ...old, fileDigests: current.fileDigests },
    { ...old, version: current.version }, { ...current, metadata: {} }, { ...current, fileDigests: old.fileDigests },
    { ...current, digest: "" }, { ...current, files: [role] },
  ]) assert.throws(() => releaseHasProjectRole(invalid, invalid.version), assert.AssertionError);
});

test("long-history qualification isolates and removes layout-2 native migration on the pre-cut predecessor", async () => {
  const host = await readFile(repoFile("distribution/scripts/qualify-history-host.sh"), "utf8");
  const script = await readFile(repoFile("distribution/scripts/qualify-history.mjs"), "utf8");
  const runner = await readFile(repoFile("distribution/scripts/qualify-history.sh"), "utf8");
  assert.match(runner, /for scenario in native managed; do[\s\S]+docker run [\s\S]+qualify-history-host.sh "\$scenario"[\s\S]+docker cp [^\n]+native-completed.json[\s\S]+docker rm -f/);
  assert.match(host, /native\) FROM=2\.0\.0-alpha\.42/);
  const native = host.slice(host.indexOf('if [ "$1" = native ]; then'), host.indexOf("check create-wordpress"));
  assert.deepEqual(native.split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("if ") && line !== "fi"), [
    "check create-native", "hop 2.0.0-alpha.46", "check native-held",
    "systemctl restart zelavis.service", "ready", "check native-held", "check native-upgrade", "check native-migrated",
    "systemctl restart zelavis.service", "ready", "check native-migrated", "check native-retained-cleanup", "check native-remove", "exit 0",
  ]);
  assert.match(host, /check create-wordpress[\s\S]+for VERSION in \$VIA[\s\S]+check create-dokuwiki[\s\S]+qualify-history.mjs candidate/);
  assert.ok(script.includes("nativeCompletedOnPredecessor"));
  assert.ok(script.includes("assert.equal(state.native, undefined"));
  assert.ok(script.includes("releaseHasProjectRole(artifact, target)"));
});

test("the native upgrade gate covers every shape a published release stored, on the updater and rollback a server runs", async () => {
  const runner = await readFile(repoFile("distribution/scripts/qualify-native-upgrade.sh"), "utf8");
  const host = await readFile(repoFile("distribution/scripts/qualify-native-upgrade-host.sh"), "utf8");
  const sources = /ZELAVIS_NATIVE_SOURCES:-([^}]+)\}/.exec(runner)[1].split(" ").map(version => Number(version.split(".").at(-1)));
  for (const [first, last, shape] of [[4, 15, "no engine lock"], [16, 17, "a lock in the files only"], [18, 42, "data format 2"], [43, 44, "data format 4"], [45, 47, "data format 5"]]) {
    assert.ok(sources.some(source => source >= first && source <= last), `${shape} needs a source`);
  }
  assert.ok(sources.includes(18) && sources.includes(42), "both ends of the longest range");
  const checks = [...host.matchAll(/^\s*check ([a-z-]+)$/gmu)].map(match => match[1]);
  for (const required of ["interrupt-candidate", "interrupt-host", "update", "returned", "upgrade", "upgraded", "install", "unlocked"]) assert.ok(checks.includes(required), required);
  assert.match(host, /cli\.js install --from-release "\/opt\/zelavis\/releases\/\$FROM" --allow-downgrade --installed-by script/u);
});
