// Run only on a disposable mypanel-lab guest with nginx:alpine already present.
// Use separate projects so a lifecycle operation cannot silently affect both.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Docker } from '../lib/docker.mjs';
import { id } from '../lib/base.mjs';

assert.equal(process.platform, 'linux');
assert.equal(hostname(), 'mypanel-lab');
const root = fs.mkdtempSync(join(tmpdir(), 'mypanel-compose-'));
const docker = new Docker(root);
const prefix = 'review' + id().slice(0, 12);
const name = prefix + 'site';
const peer = prefix + 'peer';
const draft = prefix + 'draft';
const label = (project) => 'label=com.docker.compose.project=mp-' + project;
const list = async (project, resource, format) => {
  const cmd = resource === 'container' ? ['ps', '-a', '--no-trunc'] : [resource, 'ls'];
  const output = await docker.cmd([...cmd, '--filter', label(project), '--format', format]);
  return output.split('\n').filter(Boolean);
};
const states = (project) => list(project, 'container', '{{.State}}');
const volumes = (project) => list(project, 'volume', '{{.Name}}');
const networks = (project) => list(project, 'network', '{{.Name}}');
const yaml = (key) => [
  'services:', '  ' + key + ':', '    image: nginx:alpine',
  '    volumes: [cache:/var/cache/nginx]', '    networks: [frontend]',
  'volumes:', '  cache: {}', 'networks:', '  frontend: {}', '',
].join('\n');
const project = (op, input) => docker.project(op, input);
const owned = [];
const failures = [];
function check(actual, expected, description) {
  try {
    assert.deepEqual(actual, expected);
    console.log('PASS', description);
  } catch (err) {
    failures.push(err);
    console.error('FAIL', description, 'expected', expected, 'got', actual);
  }
}
try {
  await docker.cmd(['image', 'inspect', '--format', '{{.Id}}', 'nginx:alpine']);
  for (const owner of [name, peer, draft]) {
    for (const resources of [states, volumes, networks]) assert.deepEqual(await resources(owner), []);
    owned.push(owner);
  }
  const unsent = await project('save', { name: draft, content: yaml('draft'), deploy: false });
  await project('delete', unsent);
  assert.deepEqual(await states(draft), []);
  console.log('PASS deleting a draft does not create a container');
  await project('save', { name: peer, content: yaml('keep') });
  const ref = await project('save', { name, content: yaml('live') });
  const kept = await volumes(name);
  assert.equal(kept.length, 1);
  const stage = async (service) => {
    const { at } = await project('read', ref);
    await project('save', { ...ref, at, content: yaml(service), deploy: false });
  };
  await stage('pending');
  await project('stop', ref);
  check(await states(name), ['exited'], 'stop targets the running service after a draft rename');
  await project('start', ref);
  check(await states(name), ['running'], 'start brings back the existing service');
  const started = async () => {
    const [container] = await list(name, 'container', '{{.ID}}');
    return docker.cmd(['inspect', '--type', 'container', '--format', '{{.State.StartedAt}}', container]);
  };
  const before = await started();
  await project('restart', ref);
  check((await started()) !== before, true, 'restart changes the existing container start time');
  await project('down', ref);
  check(await states(name), [], 'down removes the live project containers');
  check(await networks(name), [], 'down releases the live project networks');
  check(await volumes(name), kept, 'down preserves named volumes');
  assert.equal((await project('read', ref)).content, yaml('pending'));
  await project('up', ref);
  check(await list(name, 'container', '{{.Label "com.docker.compose.service"}}'), ['pending'],
    'deploy still applies the saved definition');
  await stage('next');
  await project('delete', ref);
  check(await states(name), [], 'delete removes the running containers even after another draft rename');
  check(await networks(name), [], 'delete removes the project network');
  check(await volumes(name), kept, 'delete preserves named volumes');
  check(await states(peer), ['running'], 'independent project keeps running');
  await assert.rejects(project('read', ref), { status: 409 });
  assert.equal(failures.length, 0, 'Compose lifecycle assertions failed');
} finally {
  for (const owner of owned) {
    for (const [resource, remove, format] of [
      ['container', ['rm', '-f'], '{{.ID}}'],
      ['network', ['network', 'rm'], '{{.Name}}'],
      ['volume', ['volume', 'rm'], '{{.Name}}'],
    ]) {
      const names = await list(owner, resource, format);
      if (names.length) await docker.cmd([...remove, ...names]);
    }
  }
  docker.bundles.close();
  fs.rmSync(root, { recursive: true, force: true });
  console.log('CLEANUP OK');
}
