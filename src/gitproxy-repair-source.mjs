import { lstat, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export const sourceCommit = '2f6bd7cceda3c8a7600234ec2f414103fa6b569b';
const upstream = 'https://github.com/finos/git-proxy.git';
const gitTimeout = 2 * 60_000;
const allowed = new Set(['package.json', 'src/service/index.ts']);

function git(execute, cwd, args, timeout = gitTimeout) {
  return execute('git', ['-c', 'core.autocrlf=false', ...args], { cwd, timeout });
}

export async function checkoutGitProxy(execute, cwd) {
  // No remote is configured, and no later GitProxy release is fetched.
  await git(execute, cwd, ['init', '--template=']);
  await git(execute, cwd, ['fetch', '--no-tags', '--depth=1', upstream, 'refs/tags/v2.1.0']);
  const fetched = await git(execute, cwd, ['rev-parse', 'FETCH_HEAD^{commit}']);
  if (fetched.stdout.trim() !== sourceCommit) throw new Error('GitProxy v2.1.0 no longer points at the pinned commit.');
  await git(execute, cwd, ['checkout', '--detach', sourceCommit]);
  await git(execute, cwd, ['config', 'core.autocrlf', 'false']);
}

function validateManifest(before, after) {
  const { files: oldFiles, ...oldManifest } = JSON.parse(before);
  const { files, ...manifest } = JSON.parse(after);
  if (!Array.isArray(oldFiles) || !Array.isArray(files) || files.some(entry => typeof entry !== 'string' || !entry.trim())
    || !isDeepStrictEqual(manifest, oldManifest)) {
    throw new Error('Only the package.json files allowlist may change.');
  }
}

export async function collectRepairPatch(execute, cwd, expectedHead = sourceCommit) {
  const head = await git(execute, cwd, ['rev-parse', 'HEAD']);
  if (head.stdout.trim() !== sourceCommit && head.stdout.trim() !== expectedHead) {
    throw new Error('GitProxy checkout is no longer pinned.');
  }
  const status = await git(execute, cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all',
    '--ignored=matching', '--ignore-submodules=none']);
  const entries = status.stdout.split('\0').filter(Boolean);
  if (!entries.length) throw new Error('Tirion did not produce a diff.');
  for (const entry of entries) {
    const path = entry.slice(3);
    if (![' M', 'M ', 'MM'].includes(entry.slice(0, 2)) || !allowed.has(path)) {
      throw new Error(`Repair contains an out-of-scope checkout change: ${JSON.stringify(entry)}`);
    }
    const file = join(cwd, path);
    const stat = await lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || await realpath(file) !== file) {
      throw new Error(`Repair changed the file type or links for ${path}.`);
    }
    if (path === 'package.json') {
      const before = await git(execute, cwd, ['show', 'HEAD:package.json']);
      validateManifest(before.stdout, await readFile(file, 'utf8'));
    }
  }
  const flags = ['--no-color', '--no-renames', '--no-ext-diff', '--no-textconv'];
  const summary = await git(execute, cwd, ['diff', ...flags, '--summary', 'HEAD', '--']);
  if (summary.stdout) throw new Error('Repair changes file modes or types.');
  const numbers = await git(execute, cwd, ['diff', ...flags, '--numstat', '-z', 'HEAD', '--']);
  if (numbers.stdout.split('\0').filter(Boolean).length !== entries.length
      || numbers.stdout.split('\0').some(line => line.startsWith('-\t'))) {
    throw new Error('Repair must contain only text changes from the pinned checkout.');
  }
  const patch = await git(execute, cwd, ['diff', ...flags, '--src-prefix=a/', '--dst-prefix=b/',
    '--full-index', 'HEAD', '--']);
  if (!patch.stdout.startsWith('diff --git ')) throw new Error('Tirion did not produce a diff.');
  return patch.stdout;
}

export async function applyRepairPatch(execute, cwd, patchPath, patch) {
  await git(execute, cwd, ['apply', '--whitespace=nowarn', '--', patchPath]);
  if (await collectRepairPatch(execute, cwd) !== patch) {
    throw new Error('Reapplying the saved patch did not reproduce the validated GitProxy diff.');
  }
}
