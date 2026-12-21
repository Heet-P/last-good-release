import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openRunFiles } from '../src/omega-run-files.mjs';

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'lgr-run-files-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function fileSymlink(t, target, path) {
  try {
    await symlink(target, path, 'file');
    return true;
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    t.skip('Creating file symlinks requires Windows Developer Mode or symlink privileges');
    return false;
  }
}

test('rejects invalid IDs before creating or inspecting runs', async t => {
  const root = await workspace(t);
  const invalid = [undefined, '', '.', '..', '../escape', 'nested/run', 'nested\\run', '/absolute',
    'C:\\absolute', 'C:relative', 'run:stream', 'run.', 'run ', 'run\n', 'run\0', 'café', '-run',
    'a'.repeat(65), 'NUL', 'cOn', 'COM1', 'LPT9'];
  for (const resume of [false, true]) {
    for (const id of invalid) {
      await assert.rejects(openRunFiles(id, resume, root), /Invalid run ID/);
    }
  }
  assert.deepEqual(await readdir(root), []);
});

test('writes under runs, resumes the same ID and never overwrites an existing run on start', async t => {
  const root = await workspace(t);
  const id = 'Run_01-A';
  await assert.rejects(openRunFiles(id, true, root), { code: 'ENOENT' });
  assert.deepEqual(await readdir(root), []);
  const files = await openRunFiles(id, false, root);
  await files.checkpoint.write({ stage: 1 });
  await files.checkpoint.write({ stage: 2 });
  await assert.rejects(openRunFiles(id, false, root), { code: 'EEXIST' });
  const resumed = await openRunFiles(id, true, root);
  assert.deepEqual(await resumed.checkpoint.read(), { stage: 2 });
  assert.deepEqual(await readdir(join(root, 'runs', id)), ['checkpoint.json']);
});

test('nested child runs validate IDs and recheck their ancestors before any write', async t => {
  const root = await workspace(t);
  const parent = await openRunFiles('parent', false, root);
  assert.throws(() => parent.openChild('../escape'), /Invalid run ID/);
  const child = await parent.openChild('tick-0001');
  await child.result.write({ ok: true });
  assert.deepEqual(await (await parent.openChild('tick-0001', true)).result.read(), { ok: true });
  await assert.rejects(parent.openChild('tick-0001'), { code: 'EEXIST' });
  const moved = join(root, 'runs', 'moved');
  await rename(parent.directory, moved);
  await writeFile(parent.directory, 'not a directory');
  await assert.rejects(parent.openChild('tick-0002'), /Run path must be a real directory/);
  await assert.rejects(child.result.write({ ok: false }), /Run path must be a real directory/);
  assert.deepEqual(await readdir(moved), ['tick-0001']);
  assert.equal(await readFile(parent.directory, 'utf8'), 'not a directory');
});

test('rejects linked runs roots and run directories without touching their targets', async t => {
  const root = await workspace(t);
  const target = await workspace(t);
  const runs = join(root, 'runs');
  await symlink(target, runs, 'junction');
  for (const resume of [false, true]) {
    await assert.rejects(openRunFiles('trial', resume, root), /not a link/);
  }
  await rm(runs);
  await mkdir(runs);
  await symlink(target, join(runs, 'trial'), 'junction');
  await assert.rejects(openRunFiles('trial', false, root), { code: 'EEXIST' });
  await assert.rejects(openRunFiles('trial', true, root), /not a link/);
  assert.deepEqual(await readdir(target), []);
});

test('rejects a run directory replaced with a link before reading or writing', async t => {
  const root = await workspace(t);
  const target = await workspace(t);
  const files = await openRunFiles('trial', false, root);
  const directory = join(root, 'runs', 'trial');
  await rename(directory, join(root, 'runs', 'moved'));
  await symlink(target, directory, 'junction');
  await assert.rejects(files.checkpoint.read(), /not a link/);
  await assert.rejects(files.checkpoint.write({ stage: 1 }), /not a link/);
  assert.deepEqual(await readdir(target), []);
});

test('rejects symlinks at each evidence filename on resume and at read/write time', async t => {
  const root = await workspace(t);
  const other = await workspace(t);
  const target = join(other, 'evidence.json');
  await writeFile(target, '{"outside":true}');
  const files = await openRunFiles('trial', false, root);
  for (const name of ['checkpoint', 'audit', 'result']) {
    const path = join(root, 'runs', 'trial', `${name}.json`);
    if (!await fileSymlink(t, target, path)) return;
    await assert.rejects(openRunFiles('trial', true, root), /regular file without links/);
    await assert.rejects(files[name].read(), /regular file without links/);
    await assert.rejects(files[name].write({ stage: 1 }), /regular file without links/);
    await rm(path);
  }
  assert.equal(await readFile(target, 'utf8'), '{"outside":true}');
});

test('rejects hard links and non-files at evidence filenames', async t => {
  const root = await workspace(t);
  const files = await openRunFiles('trial', false, root);
  const target = join(root, 'evidence.json');
  const checkpoint = join(root, 'runs', 'trial', 'checkpoint.json');
  await writeFile(target, '{}');
  await link(target, checkpoint);
  await assert.rejects(files.checkpoint.read(), /regular file without links/);
  await rm(checkpoint);
  await mkdir(checkpoint);
  await assert.rejects(files.checkpoint.write({ stage: 1 }), /regular file without links/);
});
