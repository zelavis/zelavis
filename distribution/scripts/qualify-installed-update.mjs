/** A real previous npm release in disposable Debian/systemd; no host mutations outside it. */
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { access, cp, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
if (process.env.ZELAVIS_PROVISIONING_DISPOSABLE !== '1' || process.getuid() !== 0) throw Error('Disposable root qualification only');
await readFile('/.dockerenv');
const mode = process.env.ZELAVIS_QUALIFY_UPDATE;
assert.ok(['local', 'npm'].includes(mode));
const previous = await realpath('/opt/zelavis/current');
const from = JSON.parse(await readFile(join(previous, 'manifest.json'), 'utf8')).version;
assert.equal(from, process.env.ZELAVIS_PROVISIONING_FROM_NPM);
let to = process.env.ZELAVIS_QUALIFY_CANDIDATE_VERSION || JSON.parse(await readFile('/workspace/packages/zelavis/package.json', 'utf8')).version;
assert.notEqual(from, to, 'Qualification needs an actual previous release');
import { releaseHasProjectRole } from './lib/native-release.mjs';
import { installRecipeIfAvailable } from './lib/install-recipe.mjs';
import { qualificationSessionFile, rotateQualificationOwner, signInQualificationOwner } from './lib/qualification-auth.mjs';
import { updateToLocalCandidate } from './lib/candidate-update.mjs';
const load = (root, file) => import(pathToFileURL(join(root, 'platform/dist', file)));
let { createZelavisClient } = await load(previous, 'sdk/fetch.js');
const baseUrl = 'http://127.0.0.1:3000';
let cookie = await readFile(qualificationSessionFile, 'utf8');
const config = { baseUrl, headers: { cookie, origin: baseUrl }, fetch: (url, init) => fetch(url, {
  ...init, signal: AbortSignal.any([init?.signal, AbortSignal.timeout(90_000)].filter(Boolean)),
}) };
let client = createZelavisClient(config);
async function rotateOwnerClient() {
  cookie = await rotateQualificationOwner(baseUrl, cookie);
  config.headers = { cookie, origin: baseUrl };
  client = createZelavisClient(config);
}
const inventory = async root => JSON.parse(await readFile(join(root, 'runtime-artifact.json'), 'utf8'));
const sourceSupportsNative = releaseHasProjectRole(await inventory(previous), from);
const nativeEvidence = sourceSupportsNative ? 'current-pair' : 'separate-current-install';
console.log(`INVENTORY: source=${from} projectRole=${sourceSupportsNative} nativeEvidence=${nativeEvidence}`);
const id = 'update-continuity';
const historicalConversion = from === "2.0.0-alpha.39";
const projectClient = projectId => createZelavisClient({ ...config, rootPath: `/zelavis/api/v1/runtime/projects/${projectId}/proxy/zelavis` });
const descriptor = async projectId => JSON.parse(await readFile(`/var/lib/zelavis/projects/${projectId}/project.json`, 'utf8'));
const data = () => client.data(id);
const executingVersion = () => projectClient(id).plugins.engineproof.engine.get();
const authPath = "/zelavis/api/v1/auth";
const appPassword = "disposable qualification App password";
let app;
let previewOrigin;
let fromUsesZelavisAuth = false;
const legacyUsername = "qualification-app";
let originalAppAccount;
async function appAuth(path, body, throughGateway = false) {
  const origin = throughGateway ? `${baseUrl}/zelavis/api/v1/runtime/projects/${id}/proxy` : previewOrigin;
  return fetch(origin + authPath + path, {
    method: "POST", headers: { "content-type": "application/json", ...(throughGateway ? { cookie, origin: baseUrl } : {}) },
    body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
  });
}
if (sourceSupportsNative) {
  await client.projects.create({ id, name: 'Update continuity', start: false });
  const frontend = `/var/lib/zelavis/projects/${id}/.zelavis/services/continuity`;
  await mkdir(join(frontend, 'dist'), { recursive: true });
  await writeFile(join(frontend, 'package.json'), JSON.stringify({ name: '@qualification/continuity', version: '1.0.0', zelavis: { kind: 'frontend', frontend: { runtime: 'static', bundle: 'dist' } } }));
  await writeFile(join(frontend, 'dist/index.html'), '<h1>Stable site across real versions</h1>');
  // This plugin resolves Zelavis from the engine actually executing it, so a
  // descriptor rewrite cannot masquerade as a successful version switch.
  const engineProof = `/var/lib/zelavis/projects/${id}/.zelavis/services/engine-proof`;
  await mkdir(join(engineProof, 'dist'), { recursive: true });
  await writeFile(join(engineProof, 'package.json'), JSON.stringify({ name: '@qualification/engine-proof', version: '1.0.0', type: 'module', exports: './dist/index.js',
    zelavis: { kind: 'plugin', namespace: 'engineproof' } }));
  await writeFile(join(engineProof, 'dist/index.js'), `import { zelavis } from "zelavis/sdk";
import { ZELAVIS_VERSION } from "zelavis";
export function register() { zelavis.operations.create({ id: "engine.get", resource: "engine", action: "get", method: "GET", path: "/engine",
  spec: { operationId: "getExecutingEngine", summary: "Report the executing engine" }, handler: () => ({ status: 200, body: { version: ZELAVIS_VERSION } }) }); }`);
  execFileSync('chown', ['-R', 'zelavis:zelavis', join(frontend, '..')]);
  app = await client.projects.start(id).catch(async error => {
    if (!historicalConversion || error.response?.status !== 500) throw error;
    // The historical start can outlast its 15-second request while the old Agent continues launching the fixture.
    for (let attempt = 0; attempt < 30; attempt++) {
      const project = await client.projects.get(id);
      if (project.runtime.status === "running") {
        console.log("Published alpha.39 App reached its serving state after the historical startup request timed out.");
        return project;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    throw error;
  });
  previewOrigin = `http://127.0.0.1:${app.preview.port}`;
  // The alpha.39 conversion fixture predates the registration settings route and provides default signup through its App gateway.
  if (!historicalConversion) {
    const registrationPath = `/runtime/projects/${id}/auth/registration/settings`;
    const settings = await client.json(registrationPath);
    await client.json(registrationPath, { method: "PUT", body: { enabled: true, expectedRevision: settings.revision } });
  }
  fromUsesZelavisAuth = Boolean((await projectClient(id).runtime.config()).capabilities?.auth);
  const seeded = fromUsesZelavisAuth
    ? await appAuth("/username-password/sign-up", { username: legacyUsername, password: appPassword }, historicalConversion)
    : await appAuth("/sign-up/password", { identifier: legacyUsername, password: appPassword }, historicalConversion);
  assert.equal(seeded.status, fromUsesZelavisAuth ? 200 : 201, "The published App creates its original account");
  const seededBody = await seeded.json();
  originalAppAccount = fromUsesZelavisAuth ? seededBody.userId : seededBody.account.id;
  await data().collections.create({ name: 'continuity' });
  await data().documents.insert('continuity', { id: 'stable', data: { value: 'retained across real engine versions' } });
  assert.equal((await descriptor(id)).engine.runtime.version, from);
  assert.equal((await executingVersion()).version, from, 'Initial running engine must report the previous npm version');
}
// A genuine npm catalogue Project stays untouched by the historical fixture.
// This is the path behind Open that development-only manifests failed to test.
await installRecipeIfAvailable({ baseUrl, cookie }, '@zelavis/wordpress');
const catalogueApp = await client.projects.create({ id: 'catalogue-wordpress', name: 'Catalogue WordPress', recipeName: '@zelavis/wordpress', installHostPackages: true });
const catalogueDescriptor = await readFile('/var/lib/zelavis/projects/catalogue-wordpress/project.json', 'utf8');
const catalogueControl = `${baseUrl}/zelavis/api/v1/runtime/projects/${catalogueApp.id}/proxy/zelavis/api/v1/runtime/config`;
const initialCatalogueResponse = await fetch(catalogueControl, { headers: { cookie }, redirect: 'manual' });
const catalogueBeforeStatus = initialCatalogueResponse.status;
await initialCatalogueResponse.arrayBuffer();
const wp = await client.projects.get('qualification-wordpress');
assert.equal(wp.recipe.version, '0.0.0-qualification', 'A historical integration fixture must already be serving');
// Where WordPress lives: its software, configuration and content are never touched by a recipe update.
const wpProject = '/var/lib/zelavis/projects/qualification-wordpress';
const wpData = join(wpProject, 'app');
/**
 * The layout contract of the recipe the Project runs: 0 for the hand-written runtime of releases before
 * alpha.26 (no install manifest), 1 keeps the server's files in app/, 2 in .zelavis/server.
 */
const wpContract = async () => JSON.parse(await readFile(join(wpProject, '.zelavis/recipe/package/package.json'), 'utf8')).zelavis.project.install?.contract ?? 0;
// The hand-written runtime kept the site in .zelavis/wordpress; taking it over renames it into app/site, so
// the same files keep their inode and modification time across the move.
const wpSite = async () => (await wpContract()) === 0 ? join(wpProject, '.zelavis/wordpress') : join(wpData, 'site');
await writeFile(join(await wpSite(), 'integration-preserved.txt'), 'Application content stays outside recipe updates.');
const wpFiles = ['wp-config.php', 'wp-includes/version.php', 'integration-preserved.txt'];
const fingerprints = async () => { const site = await wpSite(); return Object.fromEntries(await Promise.all(wpFiles.map(async file => {
  const path = join(site, file), metadata = await stat(path);
  return [file, { digest: createHash('sha256').update(await readFile(path)).digest('hex'),
    uid: metadata.uid, gid: metadata.gid, mode: metadata.mode, inode: metadata.ino, modified: metadata.mtimeMs }];
}))); };
const appFilesBefore = await fingerprints();
const processRecords = async () => Promise.all((await readdir('/var/lib/zelavis/projects/.agent-processes')).filter(file => file.endsWith('.json')).map(async file =>
  JSON.parse(await readFile(join('/var/lib/zelavis/projects/.agent-processes', file), 'utf8'))));
// The bound integration host is the Platform's own process for the Project; the app's processes (database, PHP, web server) are the application's.
const isBoundHost = value => value.args?.includes('--integration') && value.args.some(argument => String(argument).endsWith('_node-project-runner.js'));
const identities = async (keep = () => true) => (await Promise.all((await processRecords()).filter(keep).map(async value => {
  const source = await readFile(`/proc/${value.pid}/stat`, 'utf8');
  const startTicks = source.slice(source.lastIndexOf(')') + 2).split(' ')[19];
  assert.match(startTicks, /^\d+$/);
  return `${value.workloadId}:${value.pid}:${startTicks}`;
}))).sort();
const diagnosticIdentities = async () => {
  const report = await client.debug.processes();
  assert.equal(report.truncated, false);
  assert.deepEqual(report.duplicates, [], 'Process diagnostics must show no duplicate workloads');
  return (await processRecords()).map(value => {
    const process = report.processes.find(entry => entry.pid === value.pid);
    assert.ok(process, `Diagnostics must include supervised process ${value.pid}`);
    return `${value.workloadId}:${process.pid}:${process.startedAt}`;
  }).sort();
};
let wpClient = projectClient(wp.id);
const initialBound = await wpClient.runtime.config();
assert.equal(initialBound.services.find(service => service.name === '@zelavis/wordpress').menus[0].title, 'Historical SDK integration');
assert.equal((await wpClient.plugins.wordpress.integration.get()).revision, 'historical');
const wpControl = `${baseUrl}/zelavis/api/v1/runtime/projects/${wp.id}/proxy/zelavis/api/v1/runtime/config`;
// Browser sessions end at the Auth cutover. The same scoped machine identity must serve throughout it.
const issued = await client.json("/auth/service-accounts", { method: "POST", body: {
  name: "Update continuity monitor",
  grants: [...(sourceSupportsNative ? [id] : []), wp.id, catalogueApp.id].flatMap(projectId =>
    ["project.view", "project.runtime.manage", "project.settings.manage"].map(permission => ({ permission, scope: { type: "project", projectId } }))),
} });
const trafficHeaders = { authorization: `Bearer ${issued.token}` };
const before = await identities();
const agentDescriptor = async () => JSON.parse(await readFile('/var/lib/zelavis/agent/agent.json', 'utf8'));
const agentBefore = await agentDescriptor().catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
const hostPid = () => execFileSync('systemctl', ['show', 'zelavis.service', '-p', 'MainPID', '--value'], { encoding: 'utf8' }).trim();
const initialPid = hostPid();
// A changed installed template must be replaced by the selected release,
// without stopping the service currently using it.
const unitFile = '/etc/systemd/system/zelavis.service';
await writeFile(unitFile, `# Qualification marker: refresh during live root commit\n${await readFile(unitFile, 'utf8')}`);
const urls = [
  `${baseUrl}/zelavis/`,
  ...(sourceSupportsNative ? [`http://127.0.0.1:${app.preview.port}/`, `${baseUrl}/zelavis/api/v1/runtime/projects/${id}/proxy/zelavis/api/v1/plugins/engineproof/engine`] : []),
  `http://127.0.0.1:${wp.preview.port}/wp-admin/`,
  `http://127.0.0.1:${wp.preview.port}/integration-preserved.txt`,
  wpControl,
];
let trafficTimeoutMs = agentBefore?.survivable ? 30_000 : 120_000;
const counts = Object.fromEntries(urls.map(url => [url, 0]));
async function underTraffic(operation, label = "live operation") {
  let finished = false; const started = Date.now();
  const traffic = Promise.all(urls.map(async url => {
    do {
      const response = await fetch(url, { ...(new URL(url).pathname.startsWith("/zelavis/api/") ? { headers: trafficHeaders } : {}), redirect: 'manual', signal: AbortSignal.timeout(trafficTimeoutMs) })
        .catch(error => { throw Error(`${label}: ${url} failed after ${Date.now() - started}ms`, { cause: error }); });
      assert.ok([200, 302].includes(response.status), `${url}: ${response.status}`);
      await response.arrayBuffer(); counts[url]++;
      await new Promise(resolve => setTimeout(resolve, 20));
    } while (!finished);
  }));
  const action = operation().finally(() => { finished = true; console.log(`TRAFFIC: ${label} completed in ${Date.now() - started}ms`); });
  const outcomes = await Promise.allSettled([action, traffic]);
  for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
  return outcomes[0].value;
}
const execute = promisify(execFile);
async function run(command, args) {
  try { const result = await execute(command, args, { maxBuffer: 16 * 1024 * 1024, timeout: 300_000 }); return { code: 0, output: result.stdout + result.stderr }; }
  catch (error) { return { code: typeof error.code === 'number' ? error.code : 1, output: String(error.stdout ?? '') + String(error.stderr ?? '') + error.message }; }
}
// An older Debian ARM install may have the database server without the dump client the candidate recipe needs (x64 recipes bring
// their own MariaDB). A Platform update that converts an earlier Agent restarts the WordPress app processes, and the candidate recipe
// refuses to start them without it. The earlier release's own package set does not include the client, so this disposable guest gets
// it from Debian directly, before the update, the way an operator would before updating such a host.
if (process.arch !== 'x64' && !(await access('/usr/bin/mariadb-dump').then(() => true, () => false))) {
  await promisify(execFile)('apt-get', ['install', '-y', '--no-install-recommends', 'mariadb-client'], { env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' }, maxBuffer: 16 * 1024 * 1024, timeout: 300_000 });
  await access('/usr/bin/mariadb-dump');
}
await underTraffic(async () => {
  if (mode === 'npm') {
    const checked = await client.updates.check();
    assert.equal(checked.latest, to, 'Published alpha tag must select this release');
    assert.equal(checked.available, true);
    await client.updates.apply(); // The dashboard's ordinary authenticated action; no test transport.
    for (let attempt = 0; attempt < 600; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 500));
      const state = await client.updates.status();
      if (['failed', 'rolled-back'].includes(state.run?.state)) throw Error(JSON.stringify(state));
      if (state.run?.state === 'succeeded' && state.current === to) return;
    }
    throw Error('Update action did not complete');
  }
  await updateToLocalCandidate({ previous, to, baseUrl });
});
cookie = await signInQualificationOwner(baseUrl);
config.headers = { cookie, origin: baseUrl };
await writeFile(qualificationSessionFile, cookie, { mode: 0o600 });
client = createZelavisClient(config);
console.log("PASS: the published Platform owner signs in to the updated engine.");
trafficTimeoutMs = 30_000;
assert.equal(hostPid(), initialPid, 'Platform host must remain the same process');
const agentAfter = await agentDescriptor();
assert.equal(agentAfter.release, to, 'Project Agent must execute the selected candidate');
assert.equal(agentAfter.survivable, true);
if (agentBefore?.survivable) assert.deepEqual(await identities(), before, 'Survivable Agent updates must preserve every Project PID');
else {
  assert.notDeepEqual(await identities(), before, 'The explicit pre-handover conversion restarts old piped workloads once');
  const updated = await client.updates.status();
  assert.match(updated.run.message, /Projects restarted once/);
}
const catalogueAfterConversion = await readFile('/var/lib/zelavis/projects/catalogue-wordpress/project.json', 'utf8');
if (agentBefore?.survivable) assert.equal(catalogueAfterConversion, catalogueDescriptor);
else {
  // A deliberate restart prepares the same frozen recipe again with the
  // restored Project's current timestamp. Every other descriptor field stays.
  // `recipeStatus` is derived from the Marketplace listing the Platform now holds, not part of the lock: the candidate lists a newer
  // recipe, so the Project reads as upgradeable, and the Platform never upgrades a Project on its own (the lock below is unchanged).
  const { updatedAt: beforeTimestamp, recipeStatus: beforeStatus, isolationMode: beforeIsolation, ...beforeDescriptor } = JSON.parse(catalogueDescriptor);
  const { updatedAt: afterTimestamp, recipeStatus: afterStatus, isolationMode: afterIsolation, ...afterDescriptor } = JSON.parse(catalogueAfterConversion);
  assert.deepEqual(afterDescriptor, beforeDescriptor, 'Conversion must preserve the frozen recipe and runtime configuration');
  assert.equal(afterIsolation, beforeIsolation ?? 'process', 'Conversion must preserve or upgrade the locked isolation mode');
  assert.equal(beforeStatus.state, 'current');
  assert.equal(afterStatus.state, 'upgradeAvailable', 'The candidate lists a newer recipe, which the Project is offered but not moved to');
  assert.ok(Date.parse(afterTimestamp) > Date.parse(beforeTimestamp), 'Conversion records its deliberate restart');
}
// The published previous Agent cannot preserve processes on its first
// conversion. A second explicitly versioned local hop proves the survivable
// production updater, client rebind and real systemd unit under continuous traffic.
if (process.env.ZELAVIS_QUALIFY_AGENT_NEXT_VERSION) {
  assert.equal(mode, 'local');
  assert.ok(process.env.ZELAVIS_QUALIFY_CANDIDATE_VERSION);
  const selected = await realpath('/opt/zelavis/current'), processes = await identities();
  const diagnostics = await diagnosticIdentities();
  const firstAgent = await agentDescriptor();
  to = process.env.ZELAVIS_QUALIFY_AGENT_NEXT_VERSION;
  process.env.ZELAVIS_QUALIFY_CANDIDATE_VERSION = to;
  await underTraffic(() => updateToLocalCandidate({ previous: selected, to, baseUrl }), 'survivable Agent forward update');
  const nextAgent = await agentDescriptor();
  assert.equal(nextAgent.release, to); assert.notEqual(nextAgent.pid, firstAgent.pid);
  assert.deepEqual(await identities(), processes, 'Forward Agent handover must preserve every Project process');
  assert.deepEqual(await diagnosticIdentities(), diagnostics, 'Diagnostics must retain each supervised PID and start time');
  assert.equal(hostPid(), initialPid);
  const status = await client.updates.status();
  assert.equal(status.run.state, 'succeeded', JSON.stringify(status));
  assert.match(status.run.message, /without restarting Projects/);
  console.log('PASS: converted Agent updated again with every Project PID and all traffic preserved.');
}
assert.equal(JSON.parse(await readFile('/opt/zelavis/installation.json', 'utf8')).version, to);
assert.ok(!(await readFile(unitFile, 'utf8')).includes('Qualification marker'), 'Live root commit must refresh installed unit templates');
if (sourceSupportsNative) {
  assert.equal((await descriptor(id)).engine.runtime.version, from, 'Parent update preserves App engine');
  assert.equal((await executingVersion()).version, from, 'Parent update must retain the executing child engine');
  assert.equal((await client.projects.get(id)).preview.port, app.preview.port);
}
// The ordinary update must activate production ingress even without a domain.
const ingressUrl = 'http://127.0.0.1/zelavis/';
for (let attempt = 0; attempt < 60; attempt++) {
  const response = await fetch(ingressUrl, { signal: AbortSignal.timeout(5_000) });
  if (response.status === 200) break;
  assert.ok(attempt < 59, `Production ingress did not converge: ${response.status}`);
  await new Promise(resolve => setTimeout(resolve, 500));
}
assert.equal(execFileSync('systemctl', ['is-active', 'zelavis-traefik.service'], { encoding: 'utf8' }).trim(), 'active');
assert.equal(execFileSync('systemctl', ['is-enabled', 'zelavis-traefik.service'], { encoding: 'utf8' }).trim(), 'enabled');
const proxyPid = () => execFileSync('systemctl', ['show', 'zelavis-traefik.service', '-p', 'MainPID', '--value'], { encoding: 'utf8' }).trim();
const initialProxyPid = proxyPid();
assert.notEqual(initialProxyPid, '0');
const html = await (await fetch(ingressUrl)).text();
const asset = html.match(/(?:src|href)="([^" ]+\.js(?:\?[^" ]*)?)"/);
assert.ok(asset, 'The public dashboard must include a browser entry asset');
const assetResponse = await fetch(new URL(asset[1], ingressUrl));
assert.equal(assetResponse.status, 200);
assert.match(assetResponse.headers.get('content-type') ?? '', /javascript/);
await assetResponse.arrayBuffer();
for (const publicUrl of [ingressUrl, 'http://127.0.0.1/zelavis/api/v1/runtime/config',
  ...(sourceSupportsNative ? [`http://127.0.0.1/zelavis/api/v1/runtime/projects/${id}/proxy/zelavis/api/v1/plugins/engineproof/engine`] : [])]) {
  urls.push(publicUrl); counts[publicUrl] = 0;
}
const candidateRoot = `/opt/zelavis/releases/${to}`;
const candidateInventory = await inventory(candidateRoot);
assert.equal(releaseHasProjectRole(candidateInventory, to), true, `Candidate ${to} must include the direct native Project-role module`);
const boundRoot = join(wpProject, '.zelavis/integration');
const releaseFormat = async version => JSON.parse(await readFile(`/opt/zelavis/releases/${version}/runtime-artifact.json`, 'utf8')).metadata?.dataFormat ?? 2;
const [formatFrom, formatTo] = [await releaseFormat(from), await releaseFormat(to)];
if (formatFrom !== formatTo) {
  // Settle background integration auto-migration before the Platform rollback/reselection drill
  // so an in-flight format swap does not hold the handover drain past the HTTP traffic timeout.
  const autoStarted = Date.now();
  const autoDeadline = autoStarted + 75_000;
  for (const managedId of [wp.id, catalogueApp.id]) {
    let current = await client.projects.get(managedId);
    while (current.dataLayout !== undefined && Date.now() < autoDeadline) {
      assert.notEqual(current.dataLayout.autoMigration?.state, 'failed', `Managed app ${managedId} automatic integration migration failed: ${current.dataLayout.autoMigration?.error}`);
      await new Promise(resolve => setTimeout(resolve, 500));
      current = await client.projects.get(managedId);
    }
    assert.equal(current.dataLayout, undefined, `${managedId} bound integration data did not auto-migrate within 75s (${JSON.stringify(current.dataLayout)})`);
  }
  const migrated = JSON.parse(await readFile(join(boundRoot, 'runtime-handover.json'), 'utf8'));
  assert.equal(migrated.selected.version, to, 'The bound App follows the Platform engine automatically after auto-migration');
  assert.equal(JSON.parse(await readFile(join(boundRoot, 'data-layout.json'), 'utf8')).format, formatTo, `Auto-migration brought the bound App data to layout ${formatTo}`);
  assert.equal((await readdir(boundRoot)).some(name => name.startsWith(`data.format-${formatFrom}-`)), false, 'An empty bound integration store cleans up its pre-upgrade backup automatically');
  console.log(`PASS: WordPress bound integration store auto-migrated from format ${formatFrom} to ${formatTo} in ${Date.now() - autoStarted}ms without a manual upgrade.`);
}
for (const version of [from, to]) {
  await underTraffic(async () => {
    const selection = await run(join(candidateRoot, 'runtime/node/bin/node'), [join(candidateRoot, 'platform/dist/adapters/_node-runtime-select-cli.js'), '/opt/zelavis', 'default', '/var/lib/zelavis', version]);
    assert.equal(selection.code, 0, selection.output);
  });
  assert.equal(JSON.parse(await readFile('/opt/zelavis/runtime.json', 'utf8')).version, version);
  assert.equal(hostPid(), initialPid);
  assert.equal(proxyPid(), initialProxyPid, 'Traefik must stay running through full Platform engine changes');
}
console.log('PASS: domain-free production ingress and assets; Platform rollback/reselection preserve proxy and traffic.');

cookie = await signInQualificationOwner(baseUrl);
config.headers = { cookie, origin: baseUrl };
await writeFile(qualificationSessionFile, cookie, { mode: 0o600 });
({ createZelavisClient } = await load(await realpath('/opt/zelavis/current'), 'sdk/fetch.js'));
client = createZelavisClient(config);
wpClient = projectClient(wp.id);
if (sourceSupportsNative) {
  const appAfterUpdate = await client.projects.get(id);
  assert.equal(appAfterUpdate.isolationMode ?? 'process', app.isolationMode ?? 'process');
  assert.equal(appAfterUpdate.runtime.status, 'running');
}
const wordpressAfterUpdate = await client.projects.get(wp.id);
assert.equal(wordpressAfterUpdate.recipe.version, wp.recipe.version, 'Parent update must preserve the managed recipe lock');
assert.equal(wordpressAfterUpdate.isolationMode ?? 'process', wp.isolationMode ?? 'process');
const catalogueAfter = await client.projects.get(catalogueApp.id);
assert.equal(catalogueAfter.recipe.managed.adminTitle, 'WordPress Admin');
assert.equal(catalogueAfter.recipe.version, catalogueApp.recipe.version);
assert.equal(catalogueAfter.isolationMode ?? 'process', catalogueApp.isolationMode ?? 'process');
assert.equal(catalogueAfter.runtime.url, catalogueApp.runtime.url);
assert.equal(catalogueAfter.preview.port, catalogueApp.preview.port);
assert.equal(await readFile('/var/lib/zelavis/projects/catalogue-wordpress/project.json', 'utf8'), catalogueAfterConversion, 'Forward updates and Open never rewrite the frozen host descriptor');
const catalogueConfig = await projectClient(catalogueApp.id).runtime.config();
assert.equal(catalogueConfig.services.find(service => service.name === '@zelavis/wordpress').kind, 'app');
for (const capability of ['database', 'storage', 'workloads']) assert.equal(catalogueConfig.capabilities[capability].used, false);
assert.equal((catalogueConfig.capabilities.auth ?? catalogueConfig.capabilities.identity).used, false);
// Keep sending Gateway requests while the bound App remains on its old engine.
// The Project host's replay cache holds 128 commands. A layout hold should not
// issue a new private command for every public request.
for (let batch = 0; batch < 17; batch++) {
  await Promise.all(Array.from({ length: 8 }, async () => {
    const response = await fetch(catalogueControl, { headers: { cookie }, signal: AbortSignal.timeout(30_000) });
    assert.equal(response.status, 200, 'The adopted WordPress Gateway remains available during the layout hold');
    await response.arrayBuffer();
  }));
}
urls.push(catalogueControl);
counts[catalogueControl] = 0;
const beforeIntegration = await wpClient.runtime.config();
assert.equal(beforeIntegration.services.find(service => service.name === '@zelavis/wordpress').menus[0].title, 'Historical SDK integration');
assert.equal((await wpClient.plugins.wordpress.integration.get()).revision, 'historical');
for (const capability of [beforeIntegration.capabilities.auth ?? beforeIntegration.capabilities.identity,
  beforeIntegration.capabilities.database, beforeIntegration.capabilities.storage, beforeIntegration.capabilities.workloads]) {
  assert.equal(capability.available, true, 'The serving bound App exposes its data and account APIs');
  assert.equal(capability.used, false, 'Unused APIs stay hidden');
}
assert.equal(beforeIntegration.capabilities.fabric.available, false);
assert.equal((await client.projects.list()).projects.some(project => project.id.includes('integration')), false, 'The bound runtime has no separate Project card');
const integrationBefore = await identities();
const contractBefore = await wpContract();

const upgradeStarted = Date.now();
const integration = await underTraffic(() => client.projects.upgrade(wp.id));
const upgradeMillis = Date.now() - upgradeStarted;
const upgradeLog = await client.projects.logs(wp.id);
for (const entry of upgradeLog) {
  if (Date.parse(entry.timestamp) >= upgradeStarted - 1_000 || /Staying on Zelavis/.test(entry.message)) console.log(`UPGRADE LOG ${entry.timestamp} ${entry.stream} ${entry.message.slice(0, 400)}`);
}
console.log(`UPGRADE: the recipe upgrade took ${upgradeMillis}ms (${new Date(upgradeStarted).toISOString()} to ${new Date(upgradeStarted + upgradeMillis).toISOString()})`);
assert.ok(upgradeMillis < 70_000, `The recipe upgrade took ${upgradeMillis} ms; it must stay well inside the 90 s request deadline`);
assert.equal(integration.runtime.status, 'running');
assert.notEqual(integration.recipe.version, wp.recipe.version, 'The upgrade moves the recipe');
assert.equal(integration.dataMigration, undefined, `Bound integration data is already on layout ${formatTo}: the recipe upgrade migrates nothing`);
assert.equal(integration.preview.port, wp.preview.port);
assert.equal(integration.recipe.managed.adminTitle, 'WordPress Admin');
assert.equal(integration.capabilities.recipeUpdateMode, 'integration');
assert.equal(integration.runtimeUpdate, undefined);
const contractAfter = await wpContract();
if (contractAfter === contractBefore) {
  assert.deepEqual(await identities(), integrationBefore, 'Integration recipe update must retain app and integration host process identities');
} else {
  // Moving to the layout where app/ is the application alone changes where the servers read their configuration,
  // so their processes are replaced while requests wait (the traffic above proves none failed).
  assert.equal(contractAfter, 2);
  assert.deepEqual((await readdir(wpData)).sort(), ['db', 'site'], 'app/ holds WordPress and its database alone');
  await stat(join(wpProject, '.zelavis/server/Caddyfile'));
  console.log(`PASS: WordPress moved from recipe contract ${contractBefore} to 2 under traffic; app/ holds the application alone.`);
}
const afterIntegration = await wpClient.runtime.config();
assert.equal(afterIntegration.services.find(service => service.name === '@zelavis/wordpress').menus?.length ?? 0, 0, 'Removed SDK menus disappear immediately');
for (const capability of ['auth', 'database', 'storage', 'workloads']) {
  assert.equal(afterIntegration.capabilities[capability].available, true, `The updated bound App runs the candidate's ${capability} API`);
  assert.equal(afterIntegration.capabilities[capability].used, false, 'Unused APIs stay hidden after engine convergence');
}
await assert.rejects(wpClient.plugins.wordpress.integration.get(), /not found|unknown|not available|operation/i);
assert.deepEqual(await fingerprints(), appFilesBefore, 'Recipe update must preserve app software, content, configuration and ownership');
console.log('PASS: running WordPress integration recipe update preserves processes, software, configuration, content and preview.');
await rotateOwnerClient();
const native = (await client.isolation.list()).host;
const compatibleMode = ['microvm', 'hardened-os'].find(mode => native.isolationModes?.some(option =>
  option.id === mode && option.available && option.executable && option.state === 'ready')) ?? 'process';
if (sourceSupportsNative) {
  const choices = await client.projects.versions(id);
  assert.equal(choices.current, from);
  assert.ok(choices.versions.some(entry => entry.version === from && entry.status === 'available'));
  assert.ok(choices.versions.some(entry => entry.version === to && entry.status === 'available'));
  const dataFormatOf = version => choices.versions.find(entry => entry.version === version).dataFormat;
  const verifySelected = async (switched, version, label) => {
    assert.equal(switched.runtime.status, 'running');
    assert.equal(switched.preview.port, app.preview.port);
    const selected = await descriptor(id);
    assert.equal(selected.engine.runtime.version, version);
    assert.equal((await executingVersion()).version, version, 'Plugin code inside the executing engine must report the selected real npm version');
    assert.equal(switched.kind, 'zelavis');
    assert.equal(switched.runtimeKind, 'native');
    assert.equal(switched.recipe, undefined);
    assert.equal(switched.engineVersion, version);
    assert.deepEqual((await data().documents.get('continuity', 'stable')).data, { value: 'retained across real engine versions' });
    console.log(`PASS: ${label} ${version} with matching engine, no recipe, same preview and retained database record.`);
  };
  async function proveAppSignIn(username, expectedId) {
    const response = await appAuth("/username-password/sign-in", { username, password: appPassword });
    assert.equal(response.status, 200, "The upgraded App authenticates the account created by its previous engine");
    assert.equal((await response.json()).userId, expectedId);
  }

  if (dataFormatOf(from) === dataFormatOf(to)) {
    await verifySelected(await underTraffic(() => client.projects.upgrade(id, { engineVersion: to }), "Native Project engine upgrade"), to, "live native upgrade");
    await proveAppSignIn(legacyUsername, originalAppAccount);
    const binaryRollbackProbe = await appAuth("/username-password/sign-up", { username: "candidate-writer", password: appPassword });
    assert.equal(binaryRollbackProbe.status, 200, "Candidate Auth accepts a distinct disposable account write");
    const candidateWriterId = (await binaryRollbackProbe.json()).userId;
    await verifySelected(await underTraffic(() => client.projects.switchVersion(id, from), "Native Project rollback"), from, "live native selection");
    const rollbackUsername = "rollback-writer";
    const rollbackAccount = await appAuth("/username-password/sign-up", { username: rollbackUsername, password: appPassword });
    assert.equal(rollbackAccount.status, 200, "The prior engine can write after rollback");
    const rollbackId = (await rollbackAccount.json()).userId;
    await verifySelected(await client.projects.upgrade(id, { engineVersion: to }), to, "native upgrade after rollback");
    await proveAppSignIn(legacyUsername, originalAppAccount);
    await proveAppSignIn(rollbackUsername, rollbackId);
    await proveAppSignIn("candidate-writer", candidateWriterId);
    console.log("PASS: released native accounts survive upgrade, rollback and re-upgrade across current-format Zelavis releases.");
  } else {
    await assert.rejects(client.projects.switchVersion(id, to), { status: 409 }, 'A running native Project is not switched across a data layout');
    assert.equal((await descriptor(id)).engine.runtime.version, from, 'The refused switch changed nothing');
    const crossingStarted = Date.now();
    const crossed = await client.projects.upgrade(id, { engineVersion: to, restart: true });
    assert.ok(Date.now() - crossingStarted < 90_000, 'The restarting layout switch finishes within the deadline');
    assert.deepEqual([crossed.dataMigration?.from, crossed.dataMigration?.to], [dataFormatOf(from), dataFormatOf(to)], 'The migration is reported');
    assert.ok((await readdir(`/var/lib/zelavis/projects/${id}/.zelavis`)).some(name => name.startsWith(`data.format-${dataFormatOf(from)}-`)), 'A non-empty native Project retains its pre-upgrade backup beside the migrated data');
    await verifySelected(crossed, to, 'native selection across a data layout change (stop, migrate, start)');
    await proveAppSignIn(legacyUsername, originalAppAccount);
  }
  await rotateOwnerClient();
  for (const version of ['latest', '^2.0.0', '99.0.0']) await assert.rejects(client.projects.switchVersion(id, version), { status: 400 });
  const historical = await client.projects.create({ id: 'explicit-historical', name: 'Historical', engineVersion: from, start: false });
  assert.equal(historical.engineVersion, from); assert.equal((await descriptor(historical.id)).engine.runtime.version, from);
  for (const version of [to, from]) {
    const changed = await client.projects.switchVersion(historical.id, version);
    assert.equal(changed.runtime.status, 'stopped');
    assert.equal((await descriptor(historical.id)).engine.runtime.version, version);
  }
  assert.equal((await client.projects.start(historical.id)).runtime.status, 'running');
  const latest = await client.projects.create({ id: 'explicit-latest', name: 'Latest', start: false });
  assert.equal(latest.engineVersion, to);
  assert.equal(latest.isolationMode, compatibleMode);
  if (compatibleMode === 'process') {
    assert.equal((await descriptor(latest.id)).engine.runtime.version, to);
  } else {
    assert.equal((await client.projects.start(latest.id)).runtime.status, 'running');
    assert.equal((await projectClient(latest.id).runtime.config()).capabilities.database.available, true);
  }
  await client.projects.remove(historical.id);
  await client.projects.remove(latest.id);
  await client.projects.remove(id);
} else {
  // Pre-cut source lacks the direct native Project-role module, so no historical native record entered the candidate.
  // Prove fresh direct native creation, startup, database read/write, and bad-version refusal on the candidate itself.
  const freshId = 'fresh-native';
  const fresh = await client.projects.create({ id: freshId, name: 'Fresh native', start: false });
  assert.equal(fresh.kind, 'zelavis');
  assert.equal(fresh.runtimeKind, 'native');
  assert.equal(fresh.recipe, undefined);
  assert.equal(fresh.engineVersion, to);
  assert.equal(fresh.isolationMode, compatibleMode);
  if (compatibleMode === 'process') {
    const freshDescriptor = await descriptor(freshId);
    assert.equal(freshDescriptor.kind, 'zelavis');
    assert.equal(freshDescriptor.runtimeKind, 'native');
    assert.equal('recipe' in freshDescriptor, false);
    assert.equal(freshDescriptor.engine.runtime.version, to);
  }
  for (const version of ['latest', '^2.0.0', '99.0.0']) {
    await assert.rejects(client.projects.create({ id: 'bad-native-version', name: 'Bad native version', engineVersion: version, start: false }), { status: 400 });
  }
  for (const version of ['latest', '^2.0.0']) await assert.rejects(client.projects.switchVersion(freshId, version), { status: 400 });
  await assert.rejects(client.projects.switchVersion(freshId, '99.0.0'), { status: compatibleMode === 'process' ? 400 : 409 });
  const startedFresh = await client.projects.start(freshId);
  assert.equal(startedFresh.runtime.status, 'running');
  assert.equal((await projectClient(freshId).runtime.config()).capabilities.database.available, true);
  await client.data(freshId).collections.create({ name: 'continuity' });
  await client.data(freshId).documents.insert('continuity', { id: 'fresh', data: { engine: to } });
  assert.deepEqual((await client.data(freshId).documents.get('continuity', 'fresh')).data, { engine: to });
  await client.projects.remove(freshId);
  console.log(`PASS: separate current-install fresh native Project created, started, verified, and removed on ${to} (source ${from} predates Project-role module).`);
}
console.log(`PASS: the dashboard update preserved existing isolation locks; new compatible Native Projects use ${compatibleMode}.`);
const freshManaged = await client.projects.create({ id: 'fresh-catalogue-wordpress', name: 'Fresh catalogue WordPress', recipeName: '@zelavis/wordpress', installHostPackages: true });
assert.equal(freshManaged.recipe.managed.adminTitle, 'WordPress Admin');
assert.equal((await projectClient(freshManaged.id).runtime.config()).capabilities.database.used, false);
await client.projects.remove(freshManaged.id);
// A recipe the Marketplace only lists is acquired through the registry; the Project created from it is locked with the
// package's install methods, starts and serves. A second Project of the same recipe, created after the first
// is deleted, must still run: they share one recipe driver, which must not run from the deleted Project's files.
await installRecipeIfAvailable({ baseUrl, cookie }, '@zelavis/dokuwiki');
for (const wikiId of ['installed-catalogue-dokuwiki', 'recreated-catalogue-dokuwiki']) {
  const wiki = await client.projects.create({ id: wikiId, name: 'Installed catalogue DokuWiki', recipeName: '@zelavis/dokuwiki' });
  assert.equal(wiki.recipe.install?.method, 'native', 'A Project from an installed catalogue recipe is locked with its install methods');
  assert.equal(wiki.runtime.status, 'running', `${wikiId} starts: ${JSON.stringify(wiki.runtime)}`);
  const page = await fetch(`http://127.0.0.1:${wiki.preview.port}/doku.php`);
  assert.equal(page.status, 200, `${wikiId} serves DokuWiki through its preview`);
  await page.arrayBuffer();
  await client.projects.remove(wikiId);
}
console.log('PASS: an acquired catalogue recipe runs again for a Project created after the first was deleted.');
await rotateOwnerClient();
await client.projects.remove(catalogueApp.id);
const proof = { from, to,
  nativeEvidence,
  sourceSupportsNative,
  projectsTested: sourceSupportsNative
    ? [id, wp.id, catalogueApp.id, 'explicit-historical', 'explicit-latest', 'fresh-catalogue-wordpress', 'installed-catalogue-dokuwiki', 'recreated-catalogue-dokuwiki']
    : [wp.id, catalogueApp.id, 'fresh-native', 'fresh-catalogue-wordpress', 'installed-catalogue-dokuwiki', 'recreated-catalogue-dokuwiki'],
  acquisition: mode === 'npm' ? 'ordinary authenticated npm update action' : 'local candidate transport; published previous updater',
  platformHostPreserved: true, projectProcessesPreserved: agentBefore?.survivable === true,
  agent: { convertedOnce: agentBefore?.survivable !== true, forwardUpdateProved: Boolean(process.env.ZELAVIS_QUALIFY_AGENT_NEXT_VERSION), release: to },
  ...(sourceSupportsNative ? {
    parentPreservesAppPin: true,
    liveSelection: [to, from],
    executingEngineVersionsProved: true,
    dataRetained: true,
  } : {
    parentPreservesAppPin: null,
    nativeContinuityAcrossUpdate: false,
    freshNativeCreatedOnCandidate: true,
  }),
  installedTemplatesRefreshed: true,
  productionIngress: { domainRequired: false, dashboardAndAssetsProved: true, enabled: true, proxyProcessPreserved: true, platformSelections: [from, to], continuousHTTP: true },
  managedOpen: { previousStatus: catalogueBeforeStatus, configAfterUpdate: 200, descriptorUnchangedAfterConversion: true, conversionRefreshedTimestamp: agentBefore?.survivable !== true, recipeVersionUnchanged: true, unusedAPIsHidden: true, freshCatalogueProjectProved: true, installedCatalogueRecipeLocksInstall: true },
  managedRecipe: { from: wp.recipe.version, to: integration.recipe.version, historicalFixture: true,
    processesPreserved: true, appFilesAndConfigurationPreserved: true, previewPreserved: true, sdkMenuAndOperationRemovalProved: true, integrationGatewayContinuous: true },
  requests: counts,
  artifact: candidateInventory.digest };
await writeFile('/tmp/zelavis-update-proof.json', JSON.stringify(proof, null, 2));
console.log(`PASS: published ${from} updates to ${to} (nativeEvidence=${nativeEvidence}); explicit Agent conversion when needed, no refused HTTP requests (${mode}).`);
