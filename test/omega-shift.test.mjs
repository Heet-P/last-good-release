import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runReleaseWorkflow } from '../src/omega-release-workflow.mjs';
import { observeGitProxyLatest, runOvernightShift } from '../src/omega-shift-workflow.mjs';

const minute = 60_000;
const model = 'qwen2.5-coder:7b';
const latestMetadata = version => ({ ok: true, json: async () => ({ name: '@finos/git-proxy', version }) });
const historicalReport = id => ({
  workflowRunId: `omega-${id}`, workflowStatus: 'succeeded', mode: 'live',
  machineVerdict: 'matches-historical-replay', releases: [], repair: 'not-produced',
  advisory: { 'release-investigator': { status: 'available' }, 'verification-reviewer': { status: 'available' } }
});

async function shiftFixture(t) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'lgr-shift-'));
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
  const runId = 'overnight-test';
  const directory = join(workspaceRoot, 'runs', runId);
  let monotonic = 250;
  let wall = Date.parse('2025-07-15T20:00:00Z');
  const advance = (ms, wallMs = ms) => { monotonic += ms; wall += wallMs; };
  const sleeps = [];
  const clock = {
    monotonicNow: () => monotonic, wallNow: () => wall,
    async sleep(ms) { sleeps.push(ms); advance(ms); }
  };
  return {
    options: { workspaceRoot, runId, model, clock, fetch: async () => latestMetadata('3.0.0'),
      runWorkflow: async ({ runId: id }) => historicalReport(id) },
    advance, sleeps, directory,
    async read(name) { return JSON.parse(await readFile(join(directory, name), 'utf8')); }
  };
}

test('two-minute rehearsal stays anchored, uses real Omega child storage, and records current versions separately', async t => {
  const { options, advance, directory, read, sleeps } = await shiftFixture(t);
  const versions = ['3.0.0', '3.1.0', '3.1.0'];
  const calls = [];
  const summary = await runOvernightShift({ ...options, durationMinutes: 2, intervalMinutes: 1,
    async fetch(url, request) {
      assert.equal(url, 'https://registry.npmjs.org/@finos%2fgit-proxy/latest');
      assert.equal(request.method, 'GET');
      assert.equal(request.redirect, 'error');
      assert.equal(request.cache, 'no-store');
      assert.equal(request.credentials, 'omit');
      assert.ok(request.signal instanceof AbortSignal);
      calls.push(`registry:${versions[0]}`);
      return latestMetadata(versions.shift());
    },
    async runWorkflow(child) {
      calls.push(child.runId);
      assert.deepEqual(child.settings, { mode: 'live', model });
      advance(1000);
      // Exercise the real checkpoint, audit, and report writer without contacting Ollama or npm.
      return runReleaseWorkflow({ ...child, settings: { mode: 'offline' } });
    }
  });
  assert.equal(summary.status, 'complete');
  assert.deepEqual(calls, ['registry:3.0.0', 'tick-0001', 'registry:3.1.0', 'tick-0002', 'registry:3.1.0', 'tick-0003']);
  assert.deepEqual(sleeps, [59_000, 59_000]);
  assert.deepEqual(summary.ticks.map(tick => tick.started.elapsedMs), [0, minute, 2 * minute]);
  assert.deepEqual(summary.ticks.map(tick => tick.kind), ['initial', 'regular', 'final']);
  assert.equal(summary.elapsedMs, 2 * minute + 1000);
  assert.equal(summary.wallElapsedMs, summary.elapsedMs);
  assert.equal(summary.counts.completed, 3);
  assert.equal(summary.oldestRegistryObservation.version, '3.0.0');
  assert.equal(summary.newestRegistryObservation.version, '3.1.0');
  assert.deepEqual(summary.registryChanges.map(({ previousVersion, version }) => [previousVersion, version]), [['3.0.0', '3.1.0']]);
  assert.deepEqual(await read('summary.json'), summary);
  assert.deepEqual((await readdir(join(options.workspaceRoot, 'runs'))), [options.runId]);
  for (const { childRunId, historical } of summary.ticks) {
    assert.equal((await read(`${childRunId}/checkpoint.json`)).checkpoint.phase, 'finished');
    assert.equal((await read(`${childRunId}/result.json`)).workflowRunId, historical.workflowRunId);
    assert.ok((await read(`${childRunId}/audit.json`)).length > 0);
  }
  const log = await read('shift-log.json');
  assert.deepEqual(log.map(entry => entry.event), ['shift-started', ...Array(3).fill([
    'tick-started', 'registry-latest', 'historical-replay', 'tick-finished'
  ]).flat(), 'shift-finished']);
  assert.ok(log.every(({ monotonicMs }, i) => i === 0 || monotonicMs >= log[i - 1].monotonicMs));
  assert.equal(log[2].observation.status, 'observed');
  assert.equal(log[3].report.repair, 'not-produced');
  const handover = await readFile(join(directory, 'morning-report.md'), 'utf8');
  assert.match(handover, /Latest observed version: `3\.1\.0`/);
  assert.match(handover, /Historical artifact replay \(not a new repair\)/);
  assert.match(handover, /3\/3 completed/);
});

test('six-hour schedule includes exactly one final check at the deadline; defaults are 390/30', async t => {
  for (const durationMinutes of [360, undefined]) {
    const { options, sleeps } = await shiftFixture(t);
    const summary = await runOvernightShift({ ...options, durationMinutes });
    const duration = (durationMinutes ?? 390) * minute;
    assert.equal(summary.status, 'complete');
    assert.equal(summary.elapsedMs, duration);
    assert.equal(summary.ticks.length, duration / (30 * minute) + 1);
    assert.equal(summary.ticks.filter(tick => tick.kind === 'final').length, 1);
    assert.equal(summary.ticks.at(-1).started.elapsedMs, duration);
    assert.ok(sleeps.every(ms => ms === 30 * minute));
  }
});

test('a slow check skips expired slots without overlap, catches no slots up, and still runs a late final', async t => {
  const { options, advance, sleeps, read } = await shiftFixture(t);
  const calls = [];
  const summary = await runOvernightShift({ ...options, durationMinutes: 2, intervalMinutes: 0.75,
    async fetch() { calls.push('registry'); return latestMetadata('3.0.0'); },
    async runWorkflow({ runId }) {
      calls.push(`${runId} started`);
      if (runId === 'tick-0001') advance(130_000);
      calls.push(`${runId} finished`);
      return historicalReport(runId);
    }
  });
  assert.deepEqual(calls, ['registry', 'tick-0001 started', 'tick-0001 finished', 'registry', 'tick-0004 started', 'tick-0004 finished']);
  assert.deepEqual(sleeps, []);
  assert.deepEqual(summary.ticks.map(tick => tick.status), ['completed', 'missed', 'missed', 'completed']);
  assert.deepEqual(summary.ticks.slice(1, 3).map(tick => tick.childRunId), [undefined, undefined]);
  assert.equal(summary.ticks.at(-1).delayMs, 10_000);
  assert.equal(summary.counts.late, 1);
  assert.equal(summary.counts.missed, 2);
  assert.equal(summary.status, 'incomplete');
  assert.equal((await read('shift-log.json')).filter(event => event.event === 'tick-missed').length, 2);
});

test('a non-aligned deadline caps the last wait and ignores a wall clock jump for scheduling', async t => {
  const { options, advance } = await shiftFixture(t);
  const waits = [];
  options.clock.sleep = async ms => {
    waits.push(ms);
    if (waits.length === 1) advance(ms - 5, ms - 5 + 60 * minute);
    else advance(ms);
  };
  const summary = await runOvernightShift({ ...options, durationMinutes: 2, intervalMinutes: 0.75 });
  assert.deepEqual(waits, [45_000, 5, 45_000, 30_000]);
  assert.deepEqual(summary.ticks.map(tick => tick.started.elapsedMs), [0, 45_000, 90_000, 120_000]);
  assert.equal(summary.wallElapsedMs, 62 * minute);
  assert.equal(summary.status, 'incomplete');
  assert.match(summary.issues.join(' '), /diverged/);
});

test('registry and historical errors are independent; comparison skips unsuccessful observations', async t => {
  const { options, read, directory } = await shiftFixture(t);
  let request = 0;
  const summary = await runOvernightShift({ ...options, durationMinutes: 3, intervalMinutes: 1,
    async fetch() {
      switch (++request) {
        case 1: return latestMetadata('3.0.0');
        case 2: return { ok: false, status: 503 };
        case 3: return latestMetadata('4.0.0');
        default: throw new DOMException('timed out', 'TimeoutError');
      }
    },
    async runWorkflow({ runId }) {
      const report = historicalReport(runId);
      if (runId === 'tick-0001') throw new Error('child start failed');
      if (runId === 'tick-0003') {
        report.machineVerdict = 'unexpected-artifacts';
        report.advisory['verification-reviewer'] = { status: 'unavailable', error: 'Ollama unavailable' };
      }
      return report;
    }
  });
  assert.equal(summary.status, 'incomplete');
  assert.equal(summary.counts.completed, 0);
  assert.equal(summary.counts.missed, 0);
  assert.equal(summary.counts.attempted, 4);
  assert.equal(summary.counts.errors, 5);
  assert.equal(summary.oldestHistoricalReplay.childRunId, 'tick-0002');
  assert.equal(summary.newestHistoricalReplay.childRunId, 'tick-0004');
  assert.equal(summary.newestRegistryObservation.childRunId, 'tick-0003');
  assert.equal(summary.newestRegistryObservation.version, '4.0.0');
  assert.equal(summary.newestRegistryObservation.previousVersion, '3.0.0');
  assert.equal(summary.newestRegistryObservation.changed, true);
  assert.equal(summary.ticks[0].historical.workflowRunId, null);
  assert.match(summary.ticks[1].registry.error, /503/);
  assert.match(summary.ticks[3].registry.error, /timed out/);
  const log = await read('shift-log.json');
  assert.deepEqual(log.find(event => event.event === 'tick-started').tick.errors, []);
  const handover = await readFile(join(directory, 'morning-report.md'), 'utf8');
  assert.match(handover, /child start failed/);
  assert.match(handover, /Ollama unavailable/);
  assert.match(handover, /`3\.0\.0` → `4\.0\.0`/);
});

test('latest reader rejects malformed, missing or wrong-package metadata rather than reporting a version', async () => {
  for (const data of [null, {}, { name: 'different', version: '1.0.0' },
    { name: '@finos/git-proxy', version: 1 }, { name: '@finos/git-proxy', version: 'latest' }]) {
    await assert.rejects(observeGitProxyLatest({ fetch: async () => ({ ok: true, json: async () => data }) }), /valid @finos/);
  }
  await assert.rejects(observeGitProxyLatest({ fetch: async () => new Response('not JSON') }), SyntaxError);
});

test('CLI rejects unsafe IDs and invalid minute values before doing live work', async t => {
  const { options } = await shiftFixture(t);
  const cli = fileURLToPath(new URL('../src/omega-shift.mjs', import.meta.url));
  for (const [args, expected] of [
    [['--run-id', '../escape', '--model', model], /Invalid run ID/],
    [['--run-id', 'test', '--model', model, '--duration-minutes', '0'], /duration-minutes/],
    [['--run-id', 'test', '--model', model, '--interval-minutes', 'Infinity'], /interval-minutes/],
    [['--run-id', 'test', '--model', model, '--duration-minutes', '1e2'], /duration-minutes/],
    [['--run-id', 'test', '--model', model, '--registry-url', 'example'], /Unknown option/]
  ]) {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd: options.workspaceRoot, encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, expected);
  }
});
