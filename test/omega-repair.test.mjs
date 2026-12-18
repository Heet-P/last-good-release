import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runRepairWorkflow } from '../src/omega-repair-workflow.mjs';
import { runReleaseWorkflow } from '../src/omega-release-workflow.mjs';

const patch = 'diff --git a/package.json b/package.json\nfixture patch, not a GitProxy repair\n';
const tarball = Buffer.from('fixture bytes, not a package');
const tirion = { schema_version: 1, exit_code: 0, exit_classification: 'success',
  outcome: { status: 'completed' }, session_id: 'fixture-session' };
function fixtureProbe(candidate = false) {
  const versions = ['1.19.2', '2.1.0', '2.1.1', ...(candidate ? ['candidate'] : [])];
  return { exitCode: 0, http: { check: 'installed-web-ui', releases: versions.map(version => {
    const status = version === '2.1.0' ? 404 : 200;
    return { version, installedVersion: version === 'candidate' ? '2.1.0' : version, status,
      expectedStatus: status, endpoint: 'http://127.0.0.1:8080/', rendersUi: status === 200, passed: true };
  }) } };
}

async function fixture(t) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'lgr-repair-'));
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
  const runId = 'fixture-repair';
  const directory = join(workspaceRoot, 'runs', runId);
  const read = async name => JSON.parse(await readFile(join(directory, name), 'utf8'));
  return { workspaceRoot, runId, directory, read };
}

function worker(calls) {
  return {
    probeBaseline() { calls.push('baseline'); return fixtureProbe(); },
    repair({ baseline }) {
      calls.push('repair');
      assert.deepEqual(baseline, fixtureProbe());
      return { tirion, patch };
    },
    async verify({ patch: saved, publishTarball }) {
      calls.push('verify');
      assert.equal(saved, patch);
      await publishTarball(tarball);
      return fixtureProbe(true);
    }
  };
}

const forbidden = () => assert.fail('Unexpected stage execution');

test('fixture repair orders real checkpoints and a green exact-main Sonar gate never clears the candidate', async t => {
  const { directory, read, ...options } = await fixture(t);
  const calls = [];
  const sha = 'a'.repeat(40);
  const report = await runRepairWorkflow({ ...options, worker: worker(calls), orchestratorSha: sha, readGate(asked) {
    calls.push('sonar');
    assert.equal(asked, sha);
    return { sha, analysisId: 'fixture-main-analysis', status: 'passed' };
  } });
  assert.deepEqual(calls, ['baseline', 'repair', 'verify', 'sonar'], JSON.stringify(report.errors));
  assert.deepEqual(await read('result.json'), report);
  assert.equal(report.mode, 'offline-fixture');
  assert.equal(report.workflowStatus, 'succeeded');
  assert.equal(report.machineVerdict, 'candidate-http-verified');
  assert.equal(report.repair.tirionSessionId, tirion.session_id);
  assert.equal(await readFile(join(directory, report.repair.patch), 'utf8'), patch);
  assert.deepEqual(await readFile(join(directory, report.candidate.artifact)), tarball);
  assert.equal(report.candidate.sha256, createHash('sha256').update(tarball).digest('hex'));
  assert.deepEqual(report.baseline, fixtureProbe());
  assert.deepEqual(report.candidate.probe, fixtureProbe(true));
  assert.deepEqual(report.gates.orchestrator, {
    sha, analysisId: 'fixture-main-analysis', status: 'passed', project: 'Heet-P_last-good-release',
    branch: 'main', scope: 'orchestrator-only'
  });
  assert.equal(report.gates.candidate.status, 'pending');
  assert.equal(report.mergeReady, false);
  const handover = await readFile(join(directory, 'morning-report.md'), 'utf8');
  assert.match(handover, /Offline fixture/);
  assert.match(handover, /\| Patched candidate \| 200 \|/);
  const { checkpoint } = await read('checkpoint.json');
  assert.equal(checkpoint.phase, 'finished');
  assert.deepEqual(checkpoint.completedNodeIds, ['input', 'published-http', 'repair-source', 'candidate-http', 'orchestrator-gate', 'final']);
  await assert.rejects(runReleaseWorkflow({ ...options, resume: true }), /Checkpoint does not belong/);
  await assert.rejects(runRepairWorkflow({ ...options, resume: true }), /requires offline-fixture mode/);
});

test('wrong or duplicate published machine slots block Tirion even if the probe reports pass', async t => {
  for (const change of [
    releases => { releases[1].status = 200; },
    releases => { releases[2].rendersUi = false; },
    releases => { releases[2] = releases[1]; }
  ]) {
    const { read, directory, ...options } = await fixture(t);
    const probe = fixtureProbe();
    change(probe.http.releases);
    const report = await runRepairWorkflow({ ...options, worker: {
      probeBaseline: () => probe, repair: forbidden, verify: forbidden
    } });
    assert.equal(report.workflowStatus, 'failed');
    assert.equal(report.machineVerdict, 'incomplete');
    assert.deepEqual(report.baseline, probe);
    assert.equal(report.errors[0].stage, 'published-http');
    assert.deepEqual((await read('checkpoint.json')).checkpoint.completedNodeIds, ['input']);
  }
});

test('resume reuses completed Tirion result even before Omega committed the repair stage', async t => {
  const { directory, read, ...options } = await fixture(t);
  const blockedPath = join(directory, 'gitproxy-repair.patch');
  const first = await runRepairWorkflow({ ...options, worker: {
    ...worker([]), async repair() {
      await mkdir(blockedPath); // Fail the separate patch write after the atomic completion record.
      return { tirion, patch };
    }, verify: forbidden
  } });
  assert.equal(first.workflowStatus, 'failed');
  assert.deepEqual((await read('checkpoint.json')).checkpoint.completedNodeIds, ['input', 'published-http']);
  assert.deepEqual((await read('repair-state.json')).tirion, tirion);
  await rm(blockedPath, { recursive: true });
  const calls = [];
  const pickUp = { ...worker(calls), probeBaseline: forbidden, repair: forbidden };
  const failed = await runRepairWorkflow({ ...options, resume: true, worker: {
    ...pickUp, async verify(args) {
      const probe = await pickUp.verify(args);
      probe.http.releases.at(-1).installedVersion = '2.1.1';
      return probe;
    }
  } });
  assert.equal(failed.errors[0].stage, 'candidate-http');
  assert.equal(failed.candidate.probe.http.releases.at(-1).installedVersion, '2.1.1');
  assert.equal(failed.mergeReady, false);
  const resumed = await runRepairWorkflow({ ...options, resume: true, worker: pickUp });
  assert.deepEqual(calls, ['verify', 'verify']);
  assert.notEqual(resumed.workflowRunId, first.workflowRunId);
  assert.equal(resumed.machineVerdict, 'candidate-http-verified');
  assert.equal(resumed.gates.orchestrator.status, 'not-requested');
});

test('a process killed during fixture Tirion work cannot resume from partial edits', async t => {
  const { directory, read, workspaceRoot, runId } = await fixture(t);
  const module = new URL('../src/omega-repair-workflow.mjs', import.meta.url);
  const child = spawn(process.execPath, ['--input-type=module', '--eval', `
    import { writeFile } from 'node:fs/promises';
    import { join } from 'node:path';
    import { runRepairWorkflow } from ${JSON.stringify(module.href)};
    await runRepairWorkflow({ workspaceRoot: process.argv[1], runId: process.argv[2], worker: {
      probeBaseline: () => (${fixtureProbe.toString()})(), async repair({ directory }) {
        await writeFile(join(directory, 'partial-fixture-edit'), 'not a completed repair');
        process.stdout.write('editing\\n');
        await new Promise(resolve => setTimeout(resolve, 60_000));
      }
    } });
  `, workspaceRoot, runId], { stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = once(child, 'close');
  let errors = '';
  child.stderr.setEncoding('utf8').on('data', message => { errors += message; });
  try {
    const entered = once(child.stdout, 'data').then(([chunk]) => chunk.toString().trim());
    const timedOut = once(AbortSignal.timeout(15_000), 'abort').then(() => 'timed out');
    assert.equal(await Promise.race([entered, closed.then(() => errors), timedOut]), 'editing');
    assert.equal(child.kill('SIGKILL'), true);
    assert.equal((await closed)[1], 'SIGKILL');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
  assert.equal(await readFile(join(directory, 'partial-fixture-edit'), 'utf8'), 'not a completed repair');
  assert.equal((await read('repair-state.json')).phase, 'editing');
  const blocked = await runRepairWorkflow({ workspaceRoot, runId, resume: true, worker: {
    probeBaseline: forbidden, repair: forbidden, verify: forbidden
  } });
  assert.equal(blocked.workflowStatus, 'failed');
  assert.match(JSON.stringify(blocked.errors), /interrupted.*new run ID/);
});

test('repair CLI rejects unsafe IDs, fixture mode and new SHA on resume without live work', async t => {
  const { workspaceRoot } = await fixture(t);
  const cli = fileURLToPath(new URL('../src/omega-repair.mjs', import.meta.url));
  for (const [args, message] of [
    [['start', '--run-id', '../escape'], /Invalid run ID/],
    [['start', '--run-id', 'ok', '--offline'], /Unknown option/],
    [['start', '--run-id', 'ok', '--orchestrator-sha', 'main'], /full 40-hex/],
    [['resume', '--run-id', 'ok', '--orchestrator-sha', 'a'.repeat(40)], /Usage:/]
  ]) {
    const proc = spawnSync(process.execPath, [cli, ...args], { cwd: workspaceRoot, encoding: 'utf8' });
    assert.ifError(proc.error);
    assert.equal(proc.status, 1);
    assert.match(proc.stderr, message);
  }
});
