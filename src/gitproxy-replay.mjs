import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const registry = 'https://registry.npmjs.org';
const cases = [
  { version: '1.19.2', role: 'prior-release', expectedUi: true },
  { version: '2.1.0', role: 'broken-release', expectedUi: false },
  { version: '2.1.1', role: 'upstream-fix-control', expectedUi: true }
];

export function classifyUi(tarListing) {
  const members = tarListing.trim().split(/\r?\n/);
  const index = members.find(member => /^package\/(dist\/)?build\/index\.html$/.test(member));
  const assets = index ? index.slice(0, -'index.html'.length) + 'assets/' : null;
  const css = assets ? members.filter(member => member.startsWith(assets) && member.endsWith('.css')) : [];
  return { index: index ?? null, css, hasUi: Boolean(index && css.length) };
}

async function getRegistryResponse(url) {
  if (new URL(url).origin !== registry) {
    throw new Error('Expected an npm registry URL');
  }
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    throw new Error(`npm registry returned HTTP ${response.status} for ${url}`);
  }
  return response;
}

export async function inspectGitProxyRelease(release) {
  const metadata = await getRegistryResponse(`${registry}/@finos%2fgit-proxy/${release.version}`);
  const { dist } = await metadata.json();
  const download = await getRegistryResponse(dist.tarball);
  const tarball = Buffer.from(await download.arrayBuffer());
  const integrity = 'sha512-' + createHash('sha512').update(tarball).digest('base64');
  if (dist.integrity !== integrity) {
    throw new Error(`Registry integrity mismatch for GitProxy ${release.version}`);
  }

  const scratch = await mkdtemp(join(tmpdir(), 'last-good-release-'));
  try {
    const file = join(scratch, 'package.tgz');
    await writeFile(file, tarball);
    const { stdout } = await execute('tar', ['-tzf', file], { timeout: 15_000 });
    return { ...release, integrity, tarballUrl: dist.tarball, ...classifyUi(stdout) };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function main() {
  const releases = await Promise.all(cases.map(inspectGitProxyRelease));
  console.log(JSON.stringify({ check: 'published-tarball-contents', releases }, null, 2));
  if (releases.some(release => release.hasUi !== release.expectedUi)) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
