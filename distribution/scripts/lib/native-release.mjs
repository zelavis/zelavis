import assert from 'node:assert/strict';

// Only scheduled npm predecessors may lack the role module. A damaged or
// mismatched inventory must never turn a current-pair test into a fresh install.
const knownHistoricalPreCutSources = new Set([
  '2.0.0-alpha.25', '2.0.0-alpha.29', '2.0.0-alpha.39',
  '2.0.0-alpha.42', '2.0.0-alpha.46', '2.0.0-alpha.47',
]);
const role = 'platform/dist/adapters/_node-project-role.js';
const engine = 'platform/dist/adapters/_node-project-engine.js';
const digest = /^sha256:[0-9a-f]{64}$/;

export function releaseHasProjectRole(artifact, version) {
  assert.equal(artifact.version, version, 'Installed inventory must match the selected release');
  assert.equal(artifact.formatVersion, 'ZELAVIS_RUNTIME_ARTIFACT_V1');
  assert.match(artifact.digest, digest);
  assert.ok(Array.isArray(artifact.files) && artifact.files.includes(engine), 'Missing Project engine');
  assert.match(artifact.fileDigests?.[engine], digest);
  if (artifact.files.includes(role)) {
    assert.equal(artifact.metadata?.projectRole, true, 'Missing Project role declaration');
    assert.match(artifact.fileDigests?.[role], digest);
    return true;
  }
  assert.equal(artifact.metadata?.projectRole, undefined, 'Role declared without its module');
  assert.equal(artifact.fileDigests[role], undefined, 'Role digest without its module');
  assert.ok(knownHistoricalPreCutSources.has(version), 'Missing Project role on a current release');
  return false;
}
