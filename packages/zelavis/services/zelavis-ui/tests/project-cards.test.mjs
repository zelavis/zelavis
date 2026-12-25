import test from "node:test";
import assert from "node:assert/strict";
import { isManagedProject, shouldShowCardUpgradeNotice, upgradeDoneMessage } from "../app/project-upgrade-model.ts";

test("managed apps never show routine Update recipe banners on /projects cards", () => {
  const wordpress = {
    id: "wp",
    name: "WordPress",
    recipe: { name: "@zelavis/wordpress", version: "1.0.1", managed: { adminTitle: "WordPress Admin", adminPath: "/wp-admin/" } },
    capabilities: { recipeUpdateMode: "integration" },
    recipeStatus: { state: "upgradeAvailable", version: "1.0.2" },
  };
  assert.equal(isManagedProject(wordpress), true);
  assert.equal(shouldShowCardUpgradeNotice(wordpress), false);

  const dokuwikiWithRunningAutoMigration = {
    id: "wiki",
    name: "Wiki",
    recipe: { name: "@zelavis/dokuwiki", version: "1.0.0", managed: { adminTitle: "Wiki Admin" } },
    capabilities: { recipeUpdateMode: "integration" },
    recipeStatus: { state: "current" },
    dataLayout: { state: "upgradeRequired", from: 2, to: 5, autoMigration: { state: "running" } },
  };
  assert.equal(shouldShowCardUpgradeNotice(dokuwikiWithRunningAutoMigration), false);

  const dokuwikiBeforeAutoMigration = {
    ...dokuwikiWithRunningAutoMigration,
    dataLayout: { state: "upgradeRequired", from: 2, to: 5 },
  };
  assert.equal(shouldShowCardUpgradeNotice(dokuwikiBeforeAutoMigration), false);
});

test("managed apps show a /projects card notice only for active upgrades, recovery, or failed auto-migration", () => {
  const base = {
    id: "wp",
    name: "WordPress",
    recipe: { name: "@zelavis/wordpress", version: "1.0.1", managed: { adminTitle: "WordPress Admin" } },
    capabilities: { recipeUpdateMode: "integration" },
    recipeStatus: { state: "current" },
  };
  assert.equal(shouldShowCardUpgradeNotice({ ...base, upgrade: { id: "u1", state: "running", phase: "Migrating data" } }), true);
  assert.equal(shouldShowCardUpgradeNotice({ ...base, upgrade: { id: "u1", state: "failed", error: "boom" } }), true);
  assert.equal(shouldShowCardUpgradeNotice({ ...base, runtimeUpdate: { error: "interrupted" } }), true);
  assert.equal(shouldShowCardUpgradeNotice({
    ...base,
    dataLayout: { state: "upgradeRequired", from: 2, to: 5, autoMigration: { state: "failed", error: "disk full" } },
  }), true);
  assert.equal(shouldShowCardUpgradeNotice({ ...base, deletion: { status: "running" }, upgrade: { id: "u1", state: "failed", error: "boom" } }), false);
});

test("non-managed recipe Projects show Upgrade recipe notices on /projects cards", () => {
  const recipeApp = {
    id: "nexus",
    name: "Nexus",
    kind: "acme-site",
    recipe: { name: "@acme/site", version: "1.0.0" },
    capabilities: { recipeUpdateMode: "live", zeroDowntimeUpdates: true },
    recipeStatus: { state: "upgradeAvailable", version: "1.1.0" },
  };
  assert.equal(isManagedProject(recipeApp), false);
  assert.equal(shouldShowCardUpgradeNotice(recipeApp), true);
  assert.equal(shouldShowCardUpgradeNotice({ ...recipeApp, recipeStatus: { state: "current" } }), false);
});

test("native Zelavis Projects never show recipe upgrade notices on /projects cards", () => {
  const nativeProject = {
    id: "direct",
    name: "Direct",
    kind: "zelavis",
    engineVersion: "2.0.0-alpha.47",
    capabilities: { independentRuntimeVersion: true, zeroDowntimeUpdates: true },
  };
  assert.equal(isManagedProject(nativeProject), false);
  assert.equal(shouldShowCardUpgradeNotice(nativeProject), false);
  assert.equal(shouldShowCardUpgradeNotice({ ...nativeProject, runtimeUpdate: { error: "interrupted" } }), true);
});

test("upgradeDoneMessage formats migration-only retries clearly", () => {
  const message = upgradeDoneMessage({
    name: "WordPress",
    dataMigration: { from: 2, to: 5, documents: 0, eventsCarried: 0 },
  }, "migration");
  assert.match(message, /WordPress's integration data is up to date/);
  assert.match(message, /format 2 to format 5/);
});
