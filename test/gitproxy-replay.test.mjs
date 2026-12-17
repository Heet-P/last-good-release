import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyUi, gitProxyReleases, inspectGitProxyRelease } from '../src/gitproxy-replay.mjs';

test('finds an index and CSS in both real GitProxy release layouts', () => {
  for (const output of ['build', 'dist/build']) {
    const index = `package/${output}/index.html`;
    const css = `package/${output}/assets/index.css`;
    const list = ['package/package.json', index, css].join('\r\n');
    assert.deepEqual(classifyUi(list), { index, css: [css], hasUi: true });
  }
});

test('rejects source assets and a root index without a packaged UI', () => {
  const list = 'package/index.html\npackage/src/ui/index.html\npackage/src/ui/main.css\n';
  assert.deepEqual(classifyUi(list), { index: null, css: [], hasUi: false });
});

test('unsupported versions cannot make registry requests', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected request'));
  for (const version of ['2.1.2', '__proto__', '2.1.0/../2.1.1']) {
    await assert.rejects(inspectGitProxyRelease({ version }), /Unsupported GitProxy release version/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('rejects registry metadata with a different tarball URL before attempting a download', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => Response.json({
    dist: { tarball: 'https://registry.npmjs.org/@finos/git-proxy/-/git-proxy-2.1.1.tgz' }
  }));
  await assert.rejects(inspectGitProxyRelease({ version: '2.1.0' }), /Registry tarball URL mismatch/);
  assert.equal(fetch.mock.callCount(), 1);
});

test('uses fixed destinations and disables redirects for all downloads, then checks integrity', async t => {
  const npm = 'https://registry.npmjs.org';
  for (const release of gitProxyReleases) {
    const metadataUrl = `${npm}/@finos%2fgit-proxy/${release.version}`;
    const tarballUrl = `${npm}/@finos/git-proxy/-/git-proxy-${release.version}.tgz`;
    const urls = [metadataUrl, tarballUrl];
    const fetch = t.mock.method(globalThis, 'fetch', (url, options) => {
      assert.equal(url, urls.shift());
      assert.equal(options.redirect, 'error');
      assert.ok(options.signal instanceof AbortSignal);
      return url === metadataUrl
        ? Response.json({ dist: { tarball: tarballUrl, integrity: 'sha512-not-the-download-hash' } })
        : new Response('tampered bytes');
    });
    try {
      await assert.rejects(inspectGitProxyRelease(release), /Registry integrity mismatch/);
      assert.equal(fetch.mock.callCount(), 2);
    } finally {
      fetch.mock.restore();
    }
  }
});

test('rejects an incomplete UI with CSS outside the index layout', () => {
  const list = 'package/build/index.html\npackage/dist/build/assets/index.css';
  assert.deepEqual(classifyUi(list), { index: 'package/build/index.html', css: [], hasUi: false });
});
