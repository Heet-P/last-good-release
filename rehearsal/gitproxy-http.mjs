import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const endpoint = 'http://127.0.0.1:8080/';
export const publishedSlots = [
  { version: '1.19.2', expectedStatus: 200 },
  { version: '2.1.0', expectedStatus: 404 },
  { version: '2.1.1', expectedStatus: 200 }
];
export const candidateSlot = { version: 'candidate', installedVersion: '2.1.0', expectedStatus: 200 };

async function waitForUi(child) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
    try {
      return await fetch(endpoint, { signal: AbortSignal.timeout(800), redirect: 'manual' });
    } catch (error) {
      if (!(error instanceof TypeError) && error.name !== 'TimeoutError') throw error;
      await delay(250);
    }
  }
  throw new Error(`GitProxy UI did not respond at ${endpoint}`);
}

async function inspectInstalledRelease({ version, installedVersion = version, expectedStatus }) {
  const packageDir = `/probe/${version}/node_modules/@finos/git-proxy`;
  const manifest = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
  const result = { version, installedVersion: manifest.version, endpoint, expectedStatus };
  if (manifest.name !== '@finos/git-proxy' || manifest.version !== installedVersion) {
    return { ...result, passed: false, error: 'Wrong package installed in probe slot' };
  }
  const directory = await mkdtemp(join(tmpdir(), 'last-good-release-'));
  const child = spawn(process.execPath, [join(packageDir, manifest.bin['git-proxy'])], {
    cwd: directory,
    env: { PATH: process.env.PATH, HOME: directory },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  let logs = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', chunk => { logs = (logs + chunk).slice(-4_000); });
  }
  child.on('error', error => { logs = error.message; });

  try {
    const response = await waitForUi(child);
    const html = await response.text();
    const rendersUi = response.status === 200 && /\bMaterial Dashboard React\b/.test(html);
    const passed = response.status === expectedStatus && rendersUi === (expectedStatus === 200);
    return { ...result, status: response.status, rendersUi, passed };
  } catch (error) {
    return { ...result, passed: false, error: error.message, logs };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--candidate')) {
    throw new Error('Expected no arguments or --candidate');
  }
  const slots = args.length ? [...publishedSlots, candidateSlot] : publishedSlots;
  const results = [];
  for (const release of slots) {
    try {
      results.push(await inspectInstalledRelease(release));
    } catch (error) {
      results.push({ ...release, endpoint, passed: false, error: error.message });
    }
  }
  console.log(JSON.stringify({ check: 'installed-web-ui', releases: results }, null, 2));
  if (results.some(result => !result.passed)) process.exitCode = 1;
}
