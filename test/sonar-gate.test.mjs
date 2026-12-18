import assert from 'node:assert/strict';
import test from 'node:test';
import { readSonarGate, runSonarGateCli } from '../src/sonar-gate.mjs';

const sha = 'a'.repeat(40);
const matched = { revision: sha, key: 'matched-analysis' };
const newer = { revision: 'a'.repeat(39) + 'b', key: 'newer-green' };
const analyses = (...entries) => Response.json({ analyses: entries });
const gate = status => Response.json({ projectStatus: { status } });

function mockFetch(t, ...replies) {
  return t.mock.fn(async () => {
    assert.ok(replies.length, 'Unexpected SonarQube Cloud request');
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  });
}

function assertRequest(call, endpoint, params) {
  const [url, options] = call.arguments;
  assert.ok(url instanceof URL);
  assert.equal(`${url.origin}${url.pathname}`, endpoint);
  assert.deepEqual([...url.searchParams], Object.entries(params));
  assert.equal(url.hash, '');
  assert.equal(options.method, 'GET');
  assert.equal(options.redirect, 'error');
  assert.ok(options.signal instanceof AbortSignal);
  assert.equal(options.signal.aborted, false);
  return options.signal;
}

const searchEndpoint = 'https://sonarcloud.io/api/project_analyses/search';
const gateEndpoint = 'https://sonarcloud.io/api/qualitygates/project_status';

test('passes an exact case-insensitive SHA and uses fixed GET destinations with separate timeout signals', async t => {
  const requested = sha.toUpperCase();
  const analysisId = 'matched&branch=other#fragment';
  const fetch = mockFetch(t, analyses({ revision: sha, key: analysisId }), gate('OK'));

  assert.deepEqual(await readSonarGate(requested, { fetch }), {
    sha: requested, analysisId, status: 'passed'
  });
  assert.equal(fetch.mock.callCount(), 2);
  const [search, status] = fetch.mock.calls;
  const searchSignal = assertRequest(search, searchEndpoint, {
    project: 'Heet-P_last-good-release', branch: 'main', ps: '50'
  });
  assert.notEqual(assertRequest(status, gateEndpoint, { analysisId }), searchSignal);
});

test('uses the older failed analysis even when a newer green revision is listed first', async t => {
  const fetch = t.mock.fn(async url => {
    if (url.pathname === '/api/project_analyses/search') return analyses(newer, matched);
    return gate(url.searchParams.get('analysisId') === newer.key ? 'OK' : 'ERROR');
  });

  assert.deepEqual(await readSonarGate(sha, { fetch }), {
    sha, analysisId: matched.key, status: 'failed'
  });
  assert.equal(fetch.mock.callCount(), 2);
  assertRequest(fetch.mock.calls[1], gateEndpoint, { analysisId: matched.key });
});

test('returns pending without a gate request when no revision matches exactly', async t => {
  for (const entries of [[], [newer, { key: 'no-revision' }, { revision: `${sha}\n`, key: 'not-exact' }]]) {
    const fetch = mockFetch(t, analyses(...entries));
    assert.deepEqual(await readSonarGate(sha, { fetch }), { sha, analysisId: null, status: 'pending' });
    assert.equal(fetch.mock.callCount(), 1);
  }
});

test('reports NONE as pending with the matched analysis ID', async t => {
  const fetch = mockFetch(t, analyses(matched), gate('NONE'));
  assert.deepEqual(await readSonarGate(sha, { fetch }), { sha, analysisId: matched.key, status: 'pending' });
  assert.equal(fetch.mock.callCount(), 2);
});

test('rejects invalid SHA inputs before fetching', async t => {
  const fetch = mockFetch(t);
  for (const input of [undefined, null, 123, '', sha.slice(1), `${sha}0`, 'g'.repeat(40), `${sha}\n`, `${sha.slice(1)}\n`]) {
    const result = await readSonarGate(input, { fetch });
    assert.equal(result.status, 'error');
    assert.equal(result.sha, typeof input === 'string' ? input : null);
    assert.equal(result.analysisId, null);
    assert.match(result.error, /full 40-hex/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('reports upstream search errors without attempting a gate request', async t => {
  for (const [reply, message] of [
    [new TypeError('fetch failed'), /fetch failed/],
    [new DOMException('timed out', 'TimeoutError'), /timed out/],
    [new Response(null, { status: 503 }), /HTTP 503/],
    [new Response('not JSON'), /JSON|Unexpected/],
    [Response.json({ analyses: null }), /Invalid SonarQube Cloud analyses/],
    [analyses({ revision: sha, key: ' ' }), /no analysis ID/]
  ]) {
    const fetch = mockFetch(t, reply);
    const result = await readSonarGate(sha, { fetch });
    assert.equal(result.status, 'error');
    assert.equal(result.sha, sha);
    assert.equal(result.analysisId, null);
    assert.match(result.error, message);
    assert.equal(fetch.mock.callCount(), 1);
  }
});

test('reports gate errors and keeps the matched analysis ID', async t => {
  for (const [reply, message] of [
    [new TypeError('fetch failed'), /fetch failed/],
    [new Response(null, { status: 404 }), /HTTP 404/],
    [new Response('not JSON'), /JSON|Unexpected/],
    [Response.json({}), /Missing or unknown/],
    [gate('WARN'), /Missing or unknown/]
  ]) {
    const fetch = mockFetch(t, analyses(matched), reply);
    const result = await readSonarGate(sha, { fetch });
    assert.equal(result.status, 'error');
    assert.equal(result.sha, sha);
    assert.equal(result.analysisId, matched.key);
    assert.match(result.error, message);
    assert.equal(fetch.mock.callCount(), 2);
  }
});

test('CLI emits one JSON result and succeeds only for passed', async t => {
  for (const [args, replies, expectedSha, analysisId, status] of [
    [[sha], [analyses(matched), gate('OK')], sha, matched.key, 'passed'],
    [[sha], [analyses(matched), gate('ERROR')], sha, matched.key, 'failed'],
    [[sha], [analyses()], sha, null, 'pending'],
    [[sha], [new Response(null, { status: 503 })], sha, null, 'error'],
    [[], [], null, null, 'error'],
    [['short'], [], 'short', null, 'error'],
    [[sha, newer.revision], [], sha, null, 'error']
  ]) {
    const fetch = mockFetch(t, ...replies);
    const write = t.mock.fn();
    assert.equal(await runSonarGateCli(args, { fetch, write }), status === 'passed' ? 0 : 1);
    assert.equal(fetch.mock.callCount(), replies.length);
    assert.equal(write.mock.callCount(), 1);
    const [{ arguments: [json] }] = write.mock.calls;
    const result = JSON.parse(json);
    assert.deepEqual({ sha: result.sha, analysisId: result.analysisId, status: result.status }, {
      sha: expectedSha, analysisId, status
    });
  }
});
