import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectOfflineRelease, offlineTestProvider } from '../src/omega-offline.mjs';
import { runReleaseWorkflow } from '../src/omega-release-workflow.mjs';

const stages = [
  'input', 'check-prior-release', 'check-broken-release', 'check-upstream-fix-control',
  'release-investigator', 'verification-reviewer', 'machine-evidence'
];

async function runFixture(t) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'lgr-omega-'));
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
  const runId = 'test-run';
  return { options: { workspaceRoot, runId }, directory: join(workspaceRoot, 'runs', runId) };
}

async function readJson(directory, file) {
  return JSON.parse(await readFile(join(directory, file), 'utf8'));
}

function started(audit, runId) {
  return audit.filter(event => event.workflowRunId === runId && event.kind === 'workflow.step.started')
    .map(event => event.nodeId);
}

async function killDuringBrokenCheck({ workspaceRoot, runId }) {
  const workflowModule = new URL('../src/omega-release-workflow.mjs', import.meta.url);
  const offlineModule = new URL('../src/omega-offline.mjs', import.meta.url);
  const child = spawn(process.execPath, ['--input-type=module', '--eval', `
    import { runReleaseWorkflow } from ${JSON.stringify(workflowModule.href)};
    import { inspectOfflineRelease } from ${JSON.stringify(offlineModule.href)};
    await runReleaseWorkflow({ workspaceRoot: process.argv[1], runId: process.argv[2], settings: { mode: 'offline' },
      async inspectFixture(release) {
        if (release.role === 'broken-release') {
          process.stdout.write('inside broken release check\\n');
          await new Promise(resolve => setTimeout(resolve, 60_000));
        }
        return inspectOfflineRelease(release);
      }
    });
  `, workspaceRoot, runId], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const closed = once(child, 'close');
  try {
    const entered = new Promise(resolve => {
      let stdout = '';
      child.stdout.setEncoding('utf8').on('data', chunk => {
        stdout += chunk;
        if (stdout.includes('inside broken release check\n')) resolve(true);
      });
    });
    // This is a watchdog, not a crash delay. Kill as soon as the tool body signals entry.
    const timeout = once(AbortSignal.timeout(30_000), 'abort').then(() => false);
    const result = await Promise.race([entered, closed.then(() => false), timeout]);
    assert.equal(result, true, `Child did not enter the expected check. stderr: ${stderr}`);
    assert.equal(child.kill('SIGKILL'), true);
    const [, signal] = await closed;
    assert.equal(signal, 'SIGKILL', stderr);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
}

test('CLI rejects directory arguments and path-shaped IDs for start and resume', async t => {
  const { options: { workspaceRoot: cwd } } = await runFixture(t);
  const cli = fileURLToPath(new URL('../src/omega-release.mjs', import.meta.url));
  for (const command of [['start', '--offline'], ['resume']]) {
    for (const [option, value, expectedError] of [
      ['--run-dir', 'runs/legacy', /Unknown option/],
      ['--run-id', '../escape', /Invalid run ID/]
    ]) {
      const result = spawnSync(process.execPath, [cli, ...command, option, value], { cwd, encoding: 'utf8' });
      assert.ifError(result.error);
      assert.equal(result.status, 1);
      assert.match(result.stderr, expectedError);
    }
  }
});

test('process crash resumes the real Omega checkpoint without replaying committed stages', async t => {
  const { options, directory } = await runFixture(t);
  await killDuringBrokenCheck(options);

  const before = await readJson(directory, 'checkpoint.json');
  assert.equal(before.checkpoint.phase, 'after_superstep');
  assert.deepEqual(before.checkpoint.completedNodeIds, stages.slice(0, 2));
  assert.deepEqual(before.checkpoint.nextNodeIds, ['check-broken-release']);
  const initialAudit = await readJson(directory, 'audit.json');
  assert.deepEqual(started(initialAudit, before.workflowRunId), stages.slice(0, 3));
  assert.equal(initialAudit.some(event => event.kind === 'workflow.step.finished'
    && event.nodeId === 'check-broken-release'), false);

  // This process has never run the graph for this directory; only the files cross the process boundary.
  const report = await runReleaseWorkflow({ ...options, resume: true });
  assert.deepEqual(await readJson(directory, 'result.json'), report);
  assert.notEqual(report.workflowRunId, before.workflowRunId);
  assert.equal(report.workflowStatus, 'succeeded');
  assert.equal(report.provider, 'deterministic-offline-test');
  assert.equal(report.mode, 'offline');
  assert.equal(report.machineVerdict, 'matches-historical-replay');
  assert.equal(report.repair, 'not-produced');
  assert.deepEqual(report.releases.map(({ role, evidence }) => [role, evidence.hasUi]), [
    ['prior-release', true], ['broken-release', false], ['upstream-fix-control', true]
  ]);
  assert.ok(report.releases.every(({ evidence }) => evidence.source === 'offline-fixture' && evidence.integrity === null));
  assert.equal(report.advisory['release-investigator'].status, 'available');
  assert.equal(report.advisory['verification-reviewer'].status, 'available');

  const final = await readJson(directory, 'checkpoint.json');
  assert.equal(final.checkpoint.phase, 'finished');
  assert.deepEqual(final.checkpoint.completedNodeIds, stages);
  const audit = await readJson(directory, 'audit.json');
  assert.deepEqual(audit.slice(0, initialAudit.length), initialAudit);
  assert.deepEqual(started(audit, report.workflowRunId), stages.slice(2));
});

test('machine evidence overrides advisory text and both agents receive the evidence', async t => {
  const requests = [];
  t.mock.method(offlineTestProvider, 'generate', async request => {
    requests.push(request);
    return { content: 'Everything matches.' };
  });
  const report = await runReleaseWorkflow({
    ...(await runFixture(t)).options, settings: { mode: 'offline' },
    inspectFixture(release) {
      const result = inspectOfflineRelease(release);
      return release.role === 'prior-release' ? { ...result, css: [], hasUi: false } : result;
    }
  });
  assert.equal(report.machineVerdict, 'unexpected-artifacts');
  assert.deepEqual(requests.map(({ agent }) => agent.name), ['Release Investigator', 'Verification Reviewer']);
  for (const { messages, tools } of requests) {
    assert.deepEqual(tools, []);
    assert.match(JSON.stringify(messages), /package\/dist\/build\/assets\/fixture\.css/);
  }
  assert.match(JSON.stringify(requests[1].messages), /Everything matches/);
});

test('a failed machine check is incomplete and can be retried from its checkpoint', async t => {
  const { options, directory } = await runFixture(t);
  const failed = await runReleaseWorkflow({ ...options, settings: { mode: 'offline' },
    inspectFixture(release) {
      if (release.role === 'broken-release') throw new Error('test inspection failed');
      return inspectOfflineRelease(release);
    }
  });
  assert.equal(failed.workflowStatus, 'failed');
  assert.equal(failed.machineVerdict, 'incomplete');
  assert.equal(failed.advisory['release-investigator'].status, 'not-run');
  const saved = await readJson(directory, 'checkpoint.json');
  assert.equal(saved.checkpoint.phase, 'failed');

  const resumed = await runReleaseWorkflow({ ...options, resume: true });
  assert.equal(resumed.workflowStatus, 'succeeded');
  assert.equal(resumed.machineVerdict, 'matches-historical-replay');
  const audit = await readJson(directory, 'audit.json');
  assert.deepEqual(started(audit, resumed.workflowRunId), stages.slice(2));
});

test('advisory provider failure does not change a successful machine verdict', async t => {
  t.mock.method(offlineTestProvider, 'generate', async () => { throw new Error('test provider unavailable'); });
  const { options } = await runFixture(t);
  const report = await runReleaseWorkflow({ ...options, settings: { mode: 'offline' } });
  assert.equal(report.workflowStatus, 'succeeded');
  assert.equal(report.machineVerdict, 'matches-historical-replay');
  assert.equal(report.advisory['release-investigator'].status, 'unavailable');
  assert.equal(report.advisory['verification-reviewer'].status, 'unavailable');
});
