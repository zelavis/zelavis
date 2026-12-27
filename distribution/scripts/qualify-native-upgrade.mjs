/**
 * The native upgrade gate's steps, run inside the disposable Debian/systemd container by qualify-native-upgrade-host.sh.
 * Two Projects made by a published release, one running and one stopped, must keep their engine, their data and every
 * later write through the update to the candidate, an interrupted one, the way back, and their own upgrade. An API key
 * that may read where Projects run, under the permission name the published release had for it, must keep that access.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { refreshQualificationOwner } from './lib/qualification-auth.mjs';
import { stopProject } from './lib/stop-project.mjs';
import { prepareLocalCandidate, updateToLocalCandidate } from './lib/candidate-update.mjs';

if (process.env.ZELAVIS_PROVISIONING_DISPOSABLE !== '1') throw Error('Disposable qualification only');
await readFile('/.dockerenv');
const [phase, from, to] = process.argv.slice(2);
const baseUrl = 'http://127.0.0.1:3000', stateFile = '/var/lib/zelavis/native-upgrade-state.json';
const storeFile = '/var/lib/zelavis/system/zelavis.sqlite', ids = ['nexus', 'dormant'];
const previous = `/opt/zelavis/releases/${from}`;
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const pass = message => console.log(`PASS: ${message}`);

async function sdk() {
  const { createZelavisClient } = await import(pathToFileURL(`${await realpath('/opt/zelavis/current')}/platform/dist/sdk/fetch.js`).href);
  let cookie = await refreshQualificationOwner(baseUrl);
  const send = (url, init) => fetch(url, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), cookie, origin: baseUrl }, signal: AbortSignal.timeout(300_000) });
  // A phase outlives an access token, and each release words its expiry differently. A second 401 is a real one.
  return createZelavisClient({ baseUrl, fetch: async (url, init) => {
    const response = await send(url, init);
    if (response.status !== 401) return response;
    await response.body?.cancel();
    cookie = await refreshQualificationOwner(baseUrl, { force: true });
    return send(url, init);
  } });
}
async function settled(client, id, status) {
  let project;
  for (let attempt = 0; attempt < 240; attempt++) {
    project = await client.projects.get(id);
    if (project.runtime.status === status) return project;
    await wait(500);
  }
  assert.equal(project.runtime.status, status, JSON.stringify(project.runtime));
}
const current = async () => (await realpath('/opt/zelavis/current')).split('/').at(-1);
const stored = (namespace) => {
  const db = new DatabaseSync(storeFile, { readOnly: true });
  try { return Object.fromEntries(db.prepare('SELECT record_key, value_json FROM zelavis_system_records WHERE namespace = ?').all(namespace).map(row => [row.record_key, JSON.parse(row.value_json)])); }
  finally { db.close(); }
};
const readState = async () => JSON.parse(await readFile(stateFile, 'utf8'));
const saveState = state => writeFile(stateFile, JSON.stringify(state));

/** Every document ever written still reads as it was, and the Project takes another one. */
async function exercise(client, id, state, label) {
  const documents = client.data(id).documents;
  for (const [key, body] of Object.entries(state.notes[id])) assert.deepEqual((await documents.get('notes', key))?.data, body, `${id}: document ${key}`);
  const key = `w${Object.keys(state.notes[id]).length}`, body = { text: label, n: Object.keys(state.notes[id]).length };
  await documents.insert('notes', { id: key, data: body });
  assert.deepEqual((await documents.get('notes', key)).data, body);
  state.notes[id][key] = body;
}
/** Starts the Project. A refusal hides its reason from the caller and early releases log none; the Project's record keeps it. */
async function start(client, id) {
  try { await client.projects.start(id); }
  catch (error) { throw new Error(`${id} did not start on ${await current()}: ${JSON.stringify((await client.projects.get(id)).runtime)}`, { cause: error }); }
}
/** The running Project serves, and the stopped one starts, serves and stops. */
async function serving(client, state, label) {
  await settled(client, 'nexus', 'running');
  await exercise(client, 'nexus', state, label);
  await start(client, 'dormant');
  await settled(client, 'dormant', 'running');
  await exercise(client, 'dormant', state, label);
  await stopProject(client, 'dormant', await current());
  await settled(client, 'dormant', 'stopped');
  await saveState(state);
}
const runner = async id => {
  const directory = '/var/lib/zelavis/projects/.agent-processes';
  for (const file of (await readdir(directory)).filter(name => name.endsWith('.json'))) {
    const value = JSON.parse(await readFile(`${directory}/${file}`, 'utf8'));
    if (value.workloadId === id) return value.pid;
  }
};
/** Runs the update and does `harm` once the host's journal says the candidate is taking over. No Project runs on it yet, so its only worker is the Platform's. */
async function interrupted(harm) {
  let done = false, harmed = false;
  const breaking = (async () => {
    while (!done && !harmed) {
      const workers = execFileSync('ps', ['-eo', 'pid,args'], { encoding: 'utf8' }).split('\n')
        .filter(line => line.includes(`/releases/${to}/`) && line.includes('_node-runtime-worker.js')).map(line => Number(line.trim().split(' ')[0]));
      const journal = JSON.parse(await readFile('/var/lib/zelavis/runtime-handover.json', 'utf8').catch(() => 'null'));
      if (workers.length > 0 && journal?.transition?.target.version === to && ['activating', 'committing'].includes(journal.transition.phase)) { harm(workers); harmed = true; }
      await wait(5);
    }
  })();
  let failure;
  try { await updateToLocalCandidate({ previous, to, baseUrl, expected: 'rolled-back' }); } catch (error) { failure = error; }
  done = true;
  await breaking;
  assert.equal(harmed, true, `The candidate was not interrupted while it took over${failure ? `: ${failure.message}` : ''}`);
  return failure;
}
const isolationWith = async (state, path) => (await fetch(`${baseUrl}/zelavis/api/v1/runtime/${path}`, { headers: { authorization: `Bearer ${state.key}` }, signal: AbortSignal.timeout(30_000) })).status;
/** The key works on the release that runs now. The candidate renames its permission when the update is committed, moments after it answers. */
async function keyWorks(state) {
  const path = await current() === to ? 'isolation' : 'deployment-backends';
  let status;
  for (let attempt = 0; attempt < 60 && status !== 200; attempt++) { if (attempt > 0) await wait(500); status = await isolationWith(state, path); }
  assert.equal(status, 200, `the API key made on ${from} reads /runtime/${path}`);
}
const earlierRecords = state => {
  const projects = stored('projects');
  for (const id of ids) {
    assert.equal(projects[id].recipe?.name, '@zelavis/app', `${id} is stored in the shape ${from} reads`);
    assert.equal(projects[id].isolationMode, undefined);
    assert.equal(projects[id].engineVersion, state.recorded ? from : undefined);
  }
  assert.deepEqual(stored('project-state-upgrade'), {});
};

if (phase === 'create') {
  const client = await sdk(), state = { notes: {} };
  for (const id of ids) {
    await client.projects.create({ id, name: id });
    await settled(client, id, 'running');
    await client.data(id).collections.create({ name: 'notes' });
    state.notes[id] = {};
    for (let n = 0; n < 3; n++) await exercise(client, id, state, `written on ${from}`);
  }
  await stopProject(client, 'dormant', from);
  await settled(client, 'dormant', 'stopped');
  state.recorded = stored('projects').nexus.engineVersion !== undefined;
  state.key = (await client.json('/auth/service-accounts', { method: 'POST', body: { name: 'debug', permissions: ['server.backends.view', 'projects.list'], grants: [] } })).token;
  await keyWorks(state);
  earlierRecords(state);
  await saveState(state);
  pass(`${from} made two native Projects with data; its records ${state.recorded ? 'name' : 'do not name'} the engine.`);
} else if (phase === 'interrupt-candidate') {
  const failure = await interrupted(workers => { for (const pid of workers) process.kill(pid, 'SIGKILL'); });
  assert.ifError(failure);
  assert.equal(await current(), from);
  earlierRecords(await readState());
  pass(`the candidate was killed while taking over; ${from} runs again with its own records.`);
} else if (phase === 'interrupt-host') {
  // The kernel kills the unit's whole cgroup at once. `systemctl kill` walks it, and fails when a thread exits meanwhile.
  const cgroup = execFileSync('systemctl', ['show', '--property=ControlGroup', '--value', 'zelavis.service'], { encoding: 'utf8' }).trim();
  assert.match(cgroup, /zelavis\.service$/);
  await interrupted(() => writeFileSync(`/sys/fs/cgroup${cgroup}/cgroup.kill`, '1'));
  for (let attempt = 0; attempt < 120 && !await fetch(`${baseUrl}/zelavis/api/v1/auth/bootstrap`).then(response => response.ok, () => false); attempt++) await wait(1000);
  assert.equal(await current(), from);
  earlierRecords(await readState());
  pass(`the whole Platform was killed during the update; it came back on ${from} with its own records.`);
} else if (phase === 'update') {
  await updateToLocalCandidate({ previous, to, baseUrl });
  assert.equal(await current(), to);
  pass(`${from} updated itself to the candidate ${to}.`);
} else if (phase === 'install') {
  const { tree, node } = await prepareLocalCandidate({ previous, to });
  execFileSync(node, [`${tree}/platform/dist/cli.js`, 'install', '--from-npm', tree, '--public'], { stdio: ['ignore', 'ignore', 'inherit'], maxBuffer: 64 * 1024 * 1024 });
  assert.equal(await current(), to);
  pass(`the installer replaced ${from} with the candidate ${to}.`);
} else if (phase === 'held') {
  const client = await sdk(), state = await readState(), release = await current();
  const pid = await runner('nexus');
  await keyWorks(state);
  await serving(client, state, `written under ${release} on engine ${from}`);
  assert.equal(await runner('nexus'), pid);
  // The lock in the Project's own files: early releases have no call that reports it.
  for (const id of ids) assert.equal(JSON.parse(await readFile(`/var/lib/zelavis/projects/${id}/project.json`, 'utf8')).engine.runtime.version, from);
  if (release === to) {
    for (const id of ids) {
      assert.equal((await client.projects.get(id)).engineVersion, from);
      assert.equal((await client.projects.versions(id)).current, from);
    }
    for (let attempt = 0; attempt < 60 && !stored('project-state-upgrade').nexus; attempt++) await wait(500);
    const projects = stored('projects');
    for (const id of ids) { assert.equal(projects[id].recipe, undefined); assert.equal(projects[id].isolationMode, 'process'); assert.equal(projects[id].engineVersion, from); }
  }
  pass(`under ${release} both Projects run on engine ${from}, with every document and new writes.`);
} else if (phase === 'returned') {
  assert.equal(await current(), from);
  earlierRecords(await readState());
  pass(`the Platform went back to ${from} and handed it its own records.`);
} else if (phase === 'unlocked') {
  const client = await sdk(), state = await readState();
  for (const id of ids) {
    const project = await client.projects.get(id);
    assert.equal(project.engineVersion, from);
    assert.notEqual(project.runtime.status, 'running');
    await assert.rejects(client.projects.start(id), error => /recorded no engine of its own\. Upgrade the Project/.test(`${error.message} ${JSON.stringify(error.body ?? '')}`));
  }
  assert.ok(state.notes.nexus);
  pass(`Projects of ${from}, which recorded no engine, wait for their upgrade and say so.`);
} else if (phase === 'unreadable') {
  const client = await sdk();
  for (const id of ids) {
    await assert.rejects(client.projects.upgrade(id, { engineVersion: to }), error => /can read this Project's data\. Stage one, such as 2\.0\.0-alpha\.42/.test(`${error.message} ${JSON.stringify(error.body ?? '')}`));
    assert.equal((await client.projects.get(id)).engineVersion, from);
  }
  pass(`without ${from} installed the upgrade changes nothing and names the release to stage.`);
} else if (phase === 'upgrade') {
  const client = await sdk();
  for (const id of ids) {
    await client.projects.upgrade(id, { engineVersion: to, restart: true });
    assert.equal((await client.projects.get(id)).engineVersion, to);
  }
  if ((await client.projects.get('nexus')).runtime.status !== 'running') await start(client, 'nexus');
  pass(`both Projects were upgraded from ${from} to ${to}.`);
} else if (phase === 'upgraded') {
  const client = await sdk(), state = await readState();
  assert.equal(await current(), to);
  await keyWorks(state);
  await serving(client, state, `written on ${to}`);
  for (const id of ids) {
    assert.equal((await client.projects.versions(id)).current, to);
    const descriptor = JSON.parse(await readFile(`/var/lib/zelavis/projects/${id}/project.json`, 'utf8'));
    assert.equal(descriptor.recipe, undefined);
    assert.equal(descriptor.engineVersion, to);
  }
  pass(`both upgraded Projects run on ${to} with every document from ${from} and new writes.`);
} else throw Error(`Unknown phase ${phase}`);
