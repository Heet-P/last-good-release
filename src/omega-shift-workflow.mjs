import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { runReleaseWorkflow } from './omega-release-workflow.mjs';
import { openRunFiles } from './omega-run-files.mjs';
import { buildShiftSummary, renderShiftHandover } from './shift-handover.mjs';

const realClock = { wallNow: Date.now, monotonicNow: () => performance.now(), sleep };
const maxTimerMs = 2_147_483_647;
const registryTimeoutMs = 10_000;
const agentIds = ['release-investigator', 'verification-reviewer'];
const versionPattern = /^\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?$/i;
const message = error => error instanceof Error ? error.message : String(error);

export async function observeGitProxyLatest({ fetch = globalThis.fetch } = {}) {
  const response = await fetch('https://registry.npmjs.org/@finos%2fgit-proxy/latest', {
    method: 'GET', redirect: 'error', cache: 'no-store', credentials: 'omit',
    signal: AbortSignal.timeout(registryTimeoutMs)
  });
  if (!response.ok) throw new Error(`npm latest metadata returned HTTP ${response.status}`);
  const data = await response.json();
  if (data?.name !== '@finos/git-proxy' || typeof data.version !== 'string' || !versionPattern.test(data.version)) {
    throw new Error('npm latest metadata did not contain a valid @finos/git-proxy version');
  }
  return data.version;
}

function minutesToMs(value, name) {
  const decimal = typeof value === 'number' || (typeof value === 'string' && /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value));
  const ms = decimal ? Math.round(Number(value) * 60_000) : NaN;
  if (!Number.isInteger(ms) || ms < 1 || ms > maxTimerMs) {
    throw new Error(`${name} must be positive decimal minutes (1–${maxTimerMs} ms).`);
  }
  return ms;
}

function historicalIssues(report) {
  const issues = [];
  if (report.workflowStatus !== 'succeeded' || report.machineVerdict !== 'matches-historical-replay') {
    issues.push(`Historical replay: ${report.workflowStatus} / ${report.machineVerdict}`);
    for (const { role, error } of report.releases ?? []) {
      if (error) issues.push(`${role}: ${message(error.message ?? error)}`);
    }
  }
  for (const id of agentIds) {
    const agent = report.advisory?.[id];
    if (agent?.status !== 'available') {
      issues.push(`${id}: ${agent?.status ?? 'not-run'}${agent?.error ? ` (${message(agent.error.message ?? agent.error)})` : ''}`);
    }
  }
  return issues;
}

export async function runOvernightShift({
  runId, model, durationMinutes = 390, intervalMinutes = 30, workspaceRoot,
  clock = realClock, runWorkflow = runReleaseWorkflow, fetch
}) {
  if (typeof model !== 'string' || !model.trim()) throw new Error('A local Ollama model is required.');
  const durationMs = minutesToMs(durationMinutes, 'duration-minutes');
  const intervalMs = minutesToMs(intervalMinutes, 'interval-minutes');
  const plannedChecks = Math.ceil(durationMs / intervalMs) + 1;
  if (plannedChecks > 1000) throw new Error('A shift can schedule at most 1000 checks.');
  const graceMs = Math.min(5_000, intervalMs / 10);
  const files = await openRunFiles(runId, false, workspaceRoot);
  const log = files.artifact('shift-log.json');
  const events = [];
  const ticks = [];
  let previousVersion = null;
  const startedWallMs = clock.wallNow();
  const startedMonotonicMs = clock.monotonicNow();
  let maxClockDriftMs = 0;
  function stamp() {
    const monotonicMs = clock.monotonicNow();
    const wallMs = clock.wallNow();
    const elapsedMs = monotonicMs - startedMonotonicMs;
    const wallElapsedMs = wallMs - startedWallMs;
    maxClockDriftMs = Math.max(maxClockDriftMs, Math.abs(wallElapsedMs - elapsedMs));
    return { at: new Date(wallMs).toISOString(), monotonicMs, elapsedMs, wallElapsedMs };
  }
  async function record(event, details = {}) {
    events.push({ event, ...stamp(), ...details });
    await log.write(events);
  }
  async function waitUntil(offsetMs) {
    let remaining;
    while ((remaining = offsetMs - (clock.monotonicNow() - startedMonotonicMs)) > 0) {
      await clock.sleep(Math.ceil(remaining));
    }
  }

  const started = { at: new Date(startedWallMs).toISOString(), monotonicMs: startedMonotonicMs,
    elapsedMs: 0, wallElapsedMs: 0 };
  const deadlineAt = new Date(startedWallMs + durationMs).toISOString();
  const settings = { mode: 'live', model };
  await record('shift-started', { runId, settings, started, deadlineAt, durationMs, intervalMs, graceMs, plannedChecks });

  for (let slot = 0; slot < plannedChecks; slot++) {
    const final = slot === plannedChecks - 1;
    const offsetMs = final ? durationMs : slot * intervalMs;
    await waitUntil(offsetMs);
    const checkedAt = stamp();
    const delayMs = checkedAt.elapsedMs - offsetMs;
    const schedule = {
      slot, kind: final ? 'final' : slot === 0 ? 'initial' : 'regular', offsetMs,
      scheduledAt: new Date(startedWallMs + offsetMs).toISOString(), delayMs
    };
    if (schedule.kind === 'regular' && (delayMs > graceMs || checkedAt.elapsedMs >= durationMs)) {
      const miss = { ...schedule, status: 'missed', detected: checkedAt, reason: 'Regular slot start window expired' };
      ticks.push(miss);
      await record('tick-missed', { tick: miss });
      continue;
    }

    const childRunId = `tick-${String(slot + 1).padStart(4, '0')}`;
    const tick = { ...schedule, childRunId, started: checkedAt, late: delayMs > graceMs, errors: [] };
    await record('tick-started', { tick: { ...tick, errors: [] } });
    const registryStarted = stamp();
    try {
      const version = await observeGitProxyLatest({ fetch });
      tick.registry = { status: 'observed', version, previousVersion,
        changed: previousVersion !== null && previousVersion !== version, started: registryStarted, finished: stamp() };
      previousVersion = version;
    } catch (error) {
      const reason = message(error);
      tick.registry = { status: 'error', error: reason, started: registryStarted, finished: stamp() };
      tick.errors.push(`Registry latest: ${reason}`);
    }
    await record('registry-latest', { childRunId, observation: tick.registry });

    const historicalStarted = stamp();
    let report = null;
    try {
      report = await runWorkflow({ runId: childRunId, settings, parentRunFiles: files });
      tick.errors.push(...historicalIssues(report));
      tick.historical = {
        status: 'reported', workflowRunId: report.workflowRunId, workflowStatus: report.workflowStatus,
        machineVerdict: report.machineVerdict, repair: report.repair,
        releases: report.releases.map(({ role, version, expectedUi, evidence }) => ({
          role, version, expectedUi, hasUi: evidence?.hasUi ?? null, integrity: evidence?.integrity ?? null
        })),
        started: historicalStarted, finished: stamp()
      };
    } catch (error) {
      const reason = message(error);
      tick.historical = { status: 'error', workflowRunId: null, error: reason,
        started: historicalStarted, finished: stamp() };
      tick.errors.push(`Historical replay: ${reason}`);
    }
    await record('historical-replay', { childRunId, result: tick.historical, report });
    tick.finished = stamp();
    tick.status = tick.errors.length ? 'error' : 'completed';
    ticks.push(tick);
    await record('tick-finished', { tick });
  }

  const finished = stamp();
  const summary = buildShiftSummary({ runId, settings, durationMs, intervalMs, graceMs, plannedChecks,
    started, deadlineAt, finished, maxClockDriftMs, ticks });
  await record('shift-finished', { finished, status: summary.status, counts: summary.counts, issues: summary.issues });
  await files.artifact('summary.json').write(summary);
  await files.artifact('morning-report.md', 'text').write(renderShiftHandover(summary));
  return summary;
}
