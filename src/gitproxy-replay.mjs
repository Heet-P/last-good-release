import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
export const gitProxyReleases = [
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

function checkRegistryResponse(response, url) {
  if (!response.ok) {
    throw new Error(`npm registry returned HTTP ${response.status} for ${url}`);
  }
  return response;
}

async function readRegistryDist(response, metadataUrl, tarballUrl) {
  const { dist } = await checkRegistryResponse(response, metadataUrl).json();
  if (dist?.tarball !== tarballUrl) {
    throw new Error(`Registry tarball URL mismatch; expected ${tarballUrl}`);
  }
  return dist;
}

async function downloadPublishedRelease(version) {
  switch (version) {
    case '1.19.2': {
      const metadataUrl = 'https://registry.npmjs.org/@finos%2fgit-proxy/1.19.2';
      const tarballUrl = 'https://registry.npmjs.org/@finos/git-proxy/-/git-proxy-1.19.2.tgz';
      const metadata = await fetch(metadataUrl, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
      const dist = await readRegistryDist(metadata, metadataUrl, tarballUrl);
      const download = await fetch(tarballUrl, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
      return { dist, download, tarballUrl };
    }
    case '2.1.0': {
      const metadataUrl = 'https://registry.npmjs.org/@finos%2fgit-proxy/2.1.0';
      const tarballUrl = 'https://registry.npmjs.org/@finos/git-proxy/-/git-proxy-2.1.0.tgz';
      const metadata = await fetch(metadataUrl, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
      const dist = await readRegistryDist(metadata, metadataUrl, tarballUrl);
      const download = await fetch(tarballUrl, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
      return { dist, download, tarballUrl };
    }
    case '2.1.1': {
      const metadataUrl = 'https://registry.npmjs.org/@finos%2fgit-proxy/2.1.1';
      const tarballUrl = 'https://registry.npmjs.org/@finos/git-proxy/-/git-proxy-2.1.1.tgz';
      const metadata = await fetch(metadataUrl, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
      const dist = await readRegistryDist(metadata, metadataUrl, tarballUrl);
      const download = await fetch(tarballUrl, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
      return { dist, download, tarballUrl };
    }
    default:
      throw new Error('Unsupported GitProxy release version');
  }
}

export async function inspectGitProxyRelease(release) {
  const { dist, download, tarballUrl } = await downloadPublishedRelease(release.version);
  const tarball = Buffer.from(await checkRegistryResponse(download, tarballUrl).arrayBuffer());
  const integrity = 'sha512-' + createHash('sha512').update(tarball).digest('base64');
  if (dist.integrity !== integrity) {
    throw new Error(`Registry integrity mismatch for GitProxy ${release.version}`);
  }

  const scratch = await mkdtemp(join(tmpdir(), 'last-good-release-'));
  try {
    const file = join(scratch, 'package.tgz');
    await writeFile(file, tarball);
    const { stdout } = await execute('tar', ['-tzf', file], { timeout: 15_000 });
    return { ...release, integrity, tarballUrl, ...classifyUi(stdout) };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function main() {
  const releases = await Promise.all(gitProxyReleases.map(inspectGitProxyRelease));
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
