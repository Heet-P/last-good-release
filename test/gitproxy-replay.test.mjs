import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyUi } from '../src/gitproxy-replay.mjs';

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

test('rejects an incomplete UI with CSS outside the index layout', () => {
  const list = 'package/build/index.html\npackage/dist/build/assets/index.css';
  assert.deepEqual(classifyUi(list), { index: 'package/build/index.html', css: [], hasUi: false });
});
