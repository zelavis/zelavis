/**
 * The long-history gate's steps, run inside the disposable Debian/systemd container by
 * qualify-history-host.sh: apps made by old releases are carried forward by live updates and must keep
 * serving, and on the candidate every recipe upgrade must answer every request. Each phase is one step;
 * what the steps share is kept in a state file.
 */
import assert from 'node:assert/strict';
import { readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { refreshQualificationOwner } from './lib/qualification-auth.mjs';
import { releaseHasProjectRole } from './lib/native-release.mjs';
import { installRecipeIfAvailable } from './lib/install-recipe.mjs';

if (process.env.ZELAVIS_PROVISIONING_DISPOSABLE !== '1') throw Error('Disposable qualification only');
await readFile('/.dockerenv');
const phase = process.argv[2];
const baseUrl = 'http://127.0.0.1:3000';
const stateFile = '/var/lib/zelavis/history-state.json';
const projects = '/var/lib/zelavis/projects';
const password = 'Disposable History Password 2026!';
const readState = async () => JSON.parse(await readFile(stateFile, 'utf8'));
const saveState = async (state) => writeFile(stateFile, JSON.stringify(state));

async function sdk() {
  const { createZelavisClient } = await import(pathToFileURL('/opt/zelavis/current/platform/dist/sdk/fetch.js').href);
  const cookie = await refreshQualificationOwner(baseUrl);
  return { cookie, client: createZelavisClient({ baseUrl, headers: { cookie, origin: baseUrl },
    fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(300_000) }) }) };
}

async function running(client, id) {
  let project = await client.projects.get(id);
  for (let attempt = 0; attempt < 240 && project.runtime.status !== 'running'; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    project = await client.projects.get(id);
  }
  assert.equal(project.runtime.status, 'running', JSON.stringify(project.runtime));
  return project;
}

/**
 * Makes an app on a published release. Those give up when a download server does not answer for half a minute (alpha.25 at
 * once), and cannot be changed any more, so the app is made again, as its owner would. Only for making the
 * history: what the candidate does is never tried twice.
 */
async function createOnOldRelease(client, input) {
  for (let attempt = 0; ; attempt++) {
    try { return await client.projects.create(input); } catch (error) {
      if (attempt === 3 || !/^The (?:download failed|server answered (?:5\d\d|429))\b/.test(error.message)) throw error;
      console.log(`NOTE: ${input.name} could not be made (${error.message}) and is made again.`);
      if ((await client.projects.list()).projects.some((project) => project.id === input.id)) await client.projects.remove(input.id);
      await new Promise((resolve) => setTimeout(resolve, 15_000));
    }
  }
}

/** What opening a Project in the dashboard does: its runtime is asked through the Project gateway, which starts its integration host. */
async function open(cookie, id) {
  for (const path of ['/zelavis/api/v1/runtime/config', '/zelavis/api/v1/runtime/access']) {
    // A Project just made or updated may still be starting its runtime; the dashboard asks again, so does this.
    let status = 0;
    for (let attempt = 0; attempt < 120 && status !== 200; attempt++) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 500));
      const response = await fetch(`${baseUrl}/zelavis/api/v1/runtime/projects/${id}/proxy${path}`, { headers: { cookie, origin: baseUrl } });
      await response.arrayBuffer();
      status = response.status;
    }
    assert.equal(status, 200, `opening ${id}: ${path}`);
  }
}

async function login(previewUrl) {
  const page = await fetch(`${previewUrl}/wp-login.php`);
  const cookies = page.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
  const answer = await fetch(`${previewUrl}/wp-login.php`, { method: 'POST', redirect: 'manual', headers: { cookie: cookies },
    body: new URLSearchParams({ log: 'history_owner', pwd: password, testcookie: '1', redirect_to: `${previewUrl}/wp-admin/` }) });
  assert.equal(answer.status, 302, "the owner's WordPress password still logs in");
}

/** Visitors on every site for as long as `operation` runs; one unanswered request fails the gate. */
async function underTraffic(urls, operation, label) {
  let finished = false; let served = 0; const failures = []; const started = Date.now();
  const traffic = Promise.all(urls.map(async (url) => {
    do {
      try {
        const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(60_000) });
        await response.arrayBuffer();
        if ([200, 302, 303].includes(response.status)) served++; else failures.push(`${url} ${response.status} at ${Date.now() - started}ms`);
      } catch (error) { failures.push(`${url} ${error.message} at ${Date.now() - started}ms`); }
      await new Promise((resolve) => setTimeout(resolve, 25));
    } while (!finished);
  }));
  const result = await operation().finally(() => { finished = true; });
  await traffic;
  console.log(`TRAFFIC: ${label}: ${served} answered, ${failures.length} failed, ${Date.now() - started}ms`);
  assert.deepEqual(failures, [], `${label}: every request is answered`);
  return result;
}


/** The bound App of a managed app: which engine its host last selected, and the data layout it records. */
async function bound(id) {
  const root = join(projects, id, '.zelavis', 'integration');
  const journal = JSON.parse(await readFile(join(root, 'runtime-handover.json'), 'utf8'));
  const layout = await readFile(join(root, 'data-layout.json'), 'utf8').then((text) => JSON.parse(text), () => undefined);
  const retained = (await readdir(root)).filter((name) => name.startsWith('data.format-'));
  return { engine: journal.selected.version, layout, retained, root };
}

const releaseFormat = async (version) => JSON.parse(await readFile(`/opt/zelavis/releases/${version}/runtime-artifact.json`, 'utf8')).metadata?.dataFormat ?? 2;
const sites = (state) => {
  assert.deepEqual(Object.keys(state.sites).sort(), ['blogger', 'wiki']);
  return Object.values(state.sites);
};

if (phase === 'create-wordpress') {
  const { cookie, client } = await sdk();
  await installRecipeIfAvailable({ baseUrl, cookie }, '@zelavis/wordpress');
  await createOnOldRelease(client, { id: 'blogger', name: 'Blogger', recipeName: '@zelavis/wordpress', installHostPackages: true });
  const project = await running(client, 'blogger');
  const previewUrl = `http://127.0.0.1:${project.preview.port}`;
  const install = await fetch(`${previewUrl}/wp-admin/install.php?step=2`, { method: 'POST',
    body: new URLSearchParams({ weblog_title: 'Blogger', user_name: 'history_owner', admin_password: password, admin_password2: password,
      admin_email: 'history@example.test', blog_public: '0', pw_weak: '1', Submit: 'Install WordPress' }) });
  assert.match(await install.text(), /Success!|WordPress has been installed/i);
  await login(previewUrl);
  // An upload WordPress made, which no upgrade may rewrite or lose.
  const site = project.recipe.install ? join(projects, 'blogger', 'app', 'site') : join(projects, 'blogger', '.zelavis', 'wordpress');
  const marker = join(site, 'wp-content', 'history-marker.txt');
  await writeFile(marker, 'an upload from before every update');
  const { ino, mtimeMs } = await stat(marker);
  await open(cookie, 'blogger');
  await saveState({ sites: { blogger: { id: 'blogger', kind: 'wordpress', previewUrl, created: project.recipe.version, marker: { ino, mtimeMs } } } });
} else if (phase === 'create-dokuwiki') {
  const { cookie, client } = await sdk();
  await installRecipeIfAvailable({ baseUrl, cookie }, '@zelavis/dokuwiki');
  await createOnOldRelease(client, { id: 'wiki', name: 'Wiki', recipeName: '@zelavis/dokuwiki', installHostPackages: true });
  const project = await running(client, 'wiki');
  await open(cookie, 'wiki');
  const state = await readState();
  state.sites.wiki = { id: 'wiki', kind: 'dokuwiki', previewUrl: `http://127.0.0.1:${project.preview.port}`, created: project.recipe.version };
  await saveState(state);
} else if (phase === 'open') {
  const { cookie } = await sdk();
  for (const site of sites(await readState())) await open(cookie, site.id);
} else if (phase === 'serving') {
  const { client } = await sdk();
  const state = await readState();
  assert.ok(state.sites.blogger);
  for (const site of Object.values(state.sites)) {
    const project = await running(client, site.id);
    assert.equal(project.runtimeUpdate, undefined, `${site.id} has no unfinished update`);
    // Right after a Platform start a preview may still be opening; within a minute every site answers.
    let status = 'none';
    for (let attempt = 0; attempt < 120 && ![200, 302, 303].includes(status); attempt++) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 500));
      status = await fetch(`${site.previewUrl}/`, { redirect: 'manual', signal: AbortSignal.timeout(10_000) })
        .then(async (page) => { await page.arrayBuffer(); return page.status; }, (error) => error.message);
    }
    assert.ok([200, 302, 303].includes(status), `${site.id} serves: ${status}`);
  }
} else if (phase === 'candidate') {
  const state = await readState();
  const receipt = JSON.parse(await readFile('/input/native-completed.json', 'utf8'));
  assert.deepEqual(receipt, { nativeCompletedOnPredecessor: true, nativePredecessorVersion: '2.0.0-alpha.46' });
  assert.deepEqual(sites(state).map(site => site.id).sort(), ['blogger', 'wiki']);
  const before = await sdk();
  assert.deepEqual((await before.client.projects.list()).projects.map(project => project.id).sort(), ['blogger', 'wiki']);
  assert.equal(state.native, undefined, 'No historical native Project state may cross onto the candidate');
  const { updateToLocalCandidate } = await import('./lib/candidate-update.mjs');
  await updateToLocalCandidate({ previous: await realpath('/opt/zelavis/current'), to: process.env.ZELAVIS_HISTORY_TO, baseUrl });
  const target = process.env.ZELAVIS_HISTORY_TO;
  const artifact = JSON.parse(await readFile(`/opt/zelavis/releases/${target}/runtime-artifact.json`, 'utf8'));
  assert.equal(releaseHasProjectRole(artifact, target), true, 'Candidate release must advertise the direct native Project-role module');
  const agent = JSON.parse(await readFile('/var/lib/zelavis/agent/agent.json', 'utf8'));
  assert.equal(agent.release, process.env.ZELAVIS_HISTORY_TO);
  assert.equal(agent.survivable, true);
  const { client } = await sdk();
  const status = await client.updates.status();
  assert.equal(status.run.state, 'succeeded', JSON.stringify(status));
  assert.match(status.run.message, /Projects restarted once/);
  console.log('PASS: historical Agent conversion is explicit and desired Projects recovered.');

} else if (phase === 'auto-migrated' || phase === 'held') {
  // The Platform moved to an engine that writes another data layout. A managed app's bound App migrates its integration data
  // automatically in the background without restarting the app itself, cleaning up empty pre-upgrade backups and moving its
  // bound host to the Platform's engine.
  const { client } = await sdk();
  const targetFormat = await releaseFormat(process.env.ZELAVIS_HISTORY_TO);
  assert.notEqual(targetFormat, 2, 'this fixture must cross a layout change');
  for (const site of sites(await readState())) {
    const deadline = Date.now() + 90_000;
    let project = await client.projects.get(site.id);
    while (project.dataLayout !== undefined && Date.now() < deadline) {
      assert.notEqual(project.dataLayout.autoMigration?.state, 'failed', `${site.id}: automatic bound integration migration failed: ${project.dataLayout.autoMigration?.error}`);
      await new Promise(resolve => setTimeout(resolve, 500));
      project = await client.projects.get(site.id);
    }
    assert.equal(project.dataLayout, undefined, `${site.id}: bound integration data did not auto-migrate (${JSON.stringify(project.dataLayout)})`);
    const after = await bound(site.id);
    assert.equal(after.engine, process.env.ZELAVIS_HISTORY_TO, `${site.id}: its host follows the Platform engine after auto-migration`);
    assert.deepEqual(after.layout, { format: targetFormat }, `${site.id}: the migrated data layout is recorded`);
    const kept = after.retained.filter((name) => name.startsWith('data.format-2-'));
    assert.equal(kept.length, 0, `${site.id}: empty integration store cleaned its pre-upgrade backup automatically (${after.retained})`);
    console.log(`PASS: ${site.id} auto-migrated its bound integration store to ${after.engine} (format ${targetFormat}) without a manual upgrade.`);
  }
} else if (phase === 'migrated') {
  const { cookie, client } = await sdk();
  for (const site of sites(await readState())) {
    const project = await client.projects.get(site.id);
    assert.equal(project.dataLayout, undefined, `${site.id} no longer offers the migration`);
    const after = await bound(site.id);
    assert.equal(after.engine, process.env.ZELAVIS_HISTORY_TO, `${site.id}: its host now follows the Platform's engine`);
    assert.deepEqual(after.layout, { format: await releaseFormat(after.engine) }, `${site.id}: the data layout is recorded`);
    const kept = after.retained.filter((name) => name.startsWith('data.format-2-'));
    assert.equal(kept.length, 0, `${site.id}: empty integration store cleaned its pre-upgrade backup (${after.retained})`);
    await open(cookie, site.id);
    console.log(`PASS: ${site.id} runs on ${after.engine} with migrated empty integration store (no leftover backup).`);
  }
} else if (phase === 'create-native') {
  // A native Zelavis App made by the last release on the way (the last that writes layout 2), with documents in its own database.
  const { client } = await sdk();
  await client.projects.create({ id: 'nexus', name: 'Nexus' });
  await running(client, 'nexus');
  const data = client.data('nexus');
  await data.collections.create({ name: 'notes' });
  const notes = { n1: { text: 'written by the previous release', n: 1 }, n2: { text: 'second note', n: 2 }, n3: { text: 'third note', n: 3 } };
  for (const [id, body] of Object.entries(notes)) await data.documents.insert('notes', { id, data: body });
  const versions = await client.projects.versions('nexus');
  assert.equal(versions.current, '2.0.0-alpha.42');
  assert.equal(await releaseFormat(versions.current), 2);
  await saveState({ native: { id: 'nexus', notes, engine: versions.current } });
  console.log(`PASS: ${versions.current} made a native App with ${Object.keys(notes).length} documents.`);
} else if (phase === 'native-held') {
  // The Platform moved on. The native App keeps the engine that wrote its data and every document, and says an upgrade is available.
  const { client } = await sdk();
  const { native } = await readState();
  const project = await running(client, native.id);
  assert.equal(project.runtimeUpdate, undefined);
  const versions = await client.projects.versions(native.id);
  assert.equal(versions.current, native.engine, 'the native App stays on the engine that wrote its data');
  for (const [id, body] of Object.entries(native.notes)) assert.deepEqual((await client.data(native.id).documents.get('notes', id)).data, body, `document ${id} is unchanged`);
  console.log(`PASS: the native App stays on ${versions.current} with its documents readable.`);
} else if (phase === 'native-upgrade') {
  const { client } = await sdk();
  const { native } = await readState();
  const upgraded = await client.projects.upgrade(native.id, { restart: true });
  assert.equal(upgraded.runtime.status, 'running');
  const targetEngine = upgraded.engineVersion ?? (await client.projects.versions(native.id)).current;
  assert.equal(targetEngine, '2.0.0-alpha.46');
  assert.ok(upgraded.dataMigration, `the response reports the migration: ${JSON.stringify(upgraded).slice(0, 400)}`);
  assert.equal(upgraded.dataMigration.from, 2);
  assert.equal(upgraded.dataMigration.to, await releaseFormat(targetEngine));
  assert.equal(upgraded.dataMigration.documents, Object.keys(native.notes).length);
  assert.ok(upgraded.dataMigration.eventsCarried >= Object.keys(native.notes).length, "every note's history is carried");
  assert.equal(upgraded.dataMigration.tenantsWithoutHistory, 0, "the App's log was whole");
  console.log(`PASS: predecessor native App upgraded ${native.engine} -> ${targetEngine}; migration ${JSON.stringify(upgraded.dataMigration)}.`);
} else if (phase === 'native-migrated') {
  const { client } = await sdk();
  const state = await readState();
  const { native } = state;
  const project = await running(client, native.id);
  const currentEngine = project.engineVersion ?? (await client.projects.versions(native.id)).current;
  assert.equal(currentEngine, '2.0.0-alpha.46');
  assert.equal(project.dataMigration, undefined, 'the report is not stored');
  for (const [id, body] of Object.entries(native.notes)) assert.deepEqual((await client.data(native.id).documents.get('notes', id)).data, body, `document ${id} survived the migration`);
  // Writes work on the migrated data.
  const id = `after-${Date.now()}`;
  native.notes[id] = { text: 'written on the new predecessor engine' };
  await client.data(native.id).documents.insert('notes', { id, data: native.notes[id] });
  await saveState(state);
  const root = join(projects, native.id, '.zelavis');
  assert.deepEqual(JSON.parse(await readFile(join(root, 'data-layout.json'), 'utf8')), { format: await releaseFormat(currentEngine) });
  const kept = (await readdir(root)).filter((name) => name.startsWith('data.format-2-'));
  assert.equal(kept.length, 1, `the format-2 data is kept (${kept})`);
  const shards = await readdir(join(root, kept[0], 'primary', 'shards'));
  assert.ok(shards.some((name) => name.endsWith('.sqlite')), 'the kept data is the original shards');
  assert.ok((await readdir(root)).every((name) => name !== 'data-migration.json'), 'the swap is settled');
  console.log(`PASS: the predecessor native App runs on ${currentEngine} with its documents; the format-2 data is kept in ${kept[0]}.`);
} else if (phase === 'native-retained-cleanup') {
  // Completed on the compatible predecessor before removing the historical native Project.
  const { client } = await sdk();
  const state = await readState();
  const id = state.native.id;
  const listed = await client.projects.retainedData(id);
  assert.equal(listed.length, 1, `${id}: one retained directory (${JSON.stringify(listed)})`);
  assert.equal(listed[0].kind, 'replaced-by-migration');
  assert.ok(listed[0].bytes > 0, `${id}: the kept data has a size`);
  for (const wrong of ['data', '../data', 'data.format-2-nothere']) await assert.rejects(client.projects.removeRetainedData(id, wrong), `${id}: "${wrong}" is refused`);
  const root = join(projects, id, '.zelavis');
  assert.ok((await readdir(root)).includes(listed[0].name), `${id}: still there after the refused removals`);
  await client.projects.removeRetainedData(id, listed[0].name);
  assert.deepEqual(await client.projects.retainedData(id), [], `${id}: nothing retained any more`);
  assert.ok(!(await readdir(root)).includes(listed[0].name), `${id}: the directory is gone`);
  for (const [docId, body] of Object.entries(state.native.notes)) assert.deepEqual((await client.data(id).documents.get('notes', docId)).data, body, `document ${docId} still reads`);
  console.log(`PASS: predecessor ${id}: ${listed[0].name} (${listed[0].bytes} bytes) listed and removed; wrong names refused.`);
} else if (phase === 'native-remove') {
  const { client } = await sdk();
  const state = await readState();
  const id = state.native.id;
  // installation.json is root-only; the active release link is what this unprivileged check may read.
  const version = basename(await realpath('/opt/zelavis/current'));
  assert.equal(version, '2.0.0-alpha.46');
  await client.projects.remove(id);
  const listed = await client.projects.list();
  assert.equal(listed.projects.some((project) => project.id === id), false, `${id} must be removed before the incompatible hop`);
  await assert.rejects(stat(join(projects, id)), (error) => error?.code === 'ENOENT', `${id} directory must be removed`);
  delete state.native;
  state.nativeCompletedOnPredecessor = true;
  state.nativePredecessorVersion = version;
  await saveState(state);
  console.log(`PASS: removed historical native App ${id} via ${version} SDK before the incompatible hop.`);
} else if (phase === 'retained-cleanup') {
  // Empty migrated integration stores already cleaned up; historical native exercise completed on predecessor.
  const { cookie, client } = await sdk();
  const state = await readState();
  assert.equal(state.native, undefined, 'No historical native Project exists on the candidate');
  for (const site of sites(state)) {
    assert.deepEqual(await client.projects.retainedData(site.id), [], `${site.id}: empty integration store has no leftover backup`);
    await open(cookie, site.id);
  }
  console.log('PASS: managed integration stores have no leftover backups and every site still opens on the candidate.');
} else if (phase === 'unlist') {
  // Run as root with the Platform stopped: the server forgets it installed WordPress, as one whose WordPress
  // came with an earlier Platform never had it installed.
  const { DatabaseSync } = await import('node:sqlite');
  const database = new DatabaseSync('/var/lib/zelavis/system/zelavis.sqlite');
  const row = database.prepare("SELECT value_json FROM zelavis_system_records WHERE namespace = 'services' AND record_key = 'registry'").get();
  const value = JSON.parse(row.value_json);
  value.services = value.services.filter((entry) => entry.name !== '@zelavis/wordpress');
  value.revision = crypto.randomUUID();
  database.prepare("UPDATE zelavis_system_records SET value_json = ?, updated_at = ? WHERE namespace = 'services' AND record_key = 'registry'")
    .run(JSON.stringify(value), new Date().toISOString());
  database.close();
} else if (phase === 'upgrade') {
  const { client } = await sdk();
  const state = await readState();
  const urls = sites(state).flatMap((site) => [`${site.previewUrl}/`, ...(site.kind === 'wordpress' ? [`${site.previewUrl}/wp-login.php`] : [])]);
  for (const site of sites(state)) {
    const before = await client.projects.get(site.id);
    assert.equal(before.recipeStatus?.state, 'upgradeAvailable', `${site.id}: ${JSON.stringify(before.recipeStatus)}`);
    // Every site stays under traffic while each one upgrades, the dashboard's Update recipe.
    const upgraded = await underTraffic(urls, () => client.projects.upgrade(site.id, { restart: true }), `Update recipe ${site.id}`);
    assert.equal(upgraded.runtime.status, 'running');
    assert.ok(upgraded.recipe.install?.method, `${site.id} is locked with an install method`);
    assert.equal(upgraded.recipeStatus?.state, 'current');
    const app = (await readdir(join(projects, site.id, 'app'))).sort();
    assert.deepEqual(app, site.kind === 'wordpress' ? ['db', 'site'] : ['site'], `${site.id}: app/ holds the application alone`);
    if (site.kind === 'wordpress') {
      const { ino, mtimeMs } = await stat(join(projects, site.id, 'app', 'site', 'wp-content', 'history-marker.txt'));
      assert.deepEqual({ ino, mtimeMs }, site.marker, 'the same upload, never rewritten');
      await login(site.previewUrl);
    }
    console.log(`PASS: ${site.id} upgraded from ${before.recipe.version} (made as ${site.created}) to ${upgraded.recipe.version} without a failed request.`);
  }
} else {
  throw Error(`Unknown phase ${phase}`);
}
