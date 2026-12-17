import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const endpoint = 'http://127.0.0.1:8080/';
const releases = [
  { version: '1.19.2', expectedStatus: 200 },
  { version: '2.1.0', expectedStatus: 404 },
  { version: '2.1.1', expectedStatus: 200 }
];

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

async function inspectInstalledRelease({ version, expectedStatus }) {
  const packageDir = `/probe/${version}/node_modules/@finos/git-proxy`;
  const manifest = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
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
    return { version, endpoint, expectedStatus, status: response.status, rendersUi, passed };
  } catch (error) {
    return { version, endpoint, expectedStatus, passed: false, error: error.message, logs };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
    await rm(directory, { recursive: true, force: true });
  }
}

const results = [];
for (const release of releases) results.push(await inspectInstalledRelease(release));
console.log(JSON.stringify({ check: 'installed-web-ui', releases: results }, null, 2));
if (results.some(result => !result.passed)) process.exitCode = 1;
