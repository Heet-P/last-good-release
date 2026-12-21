const clockDriftThresholdMs = 5_000;

export function buildShiftSummary({ ticks, finished, maxClockDriftMs, ...shift }) {
  const ran = ticks.filter(tick => tick.status !== 'missed');
  const registry = ran.filter(tick => tick.registry.status === 'observed')
    .map(({ childRunId, registry }) => ({ childRunId, ...registry }));
  const historical = ran.filter(tick => tick.historical.status === 'reported')
    .map(({ childRunId, historical }) => ({ childRunId, ...historical }));
  const counts = {
    scheduled: shift.plannedChecks,
    attempted: ran.length,
    completed: ran.filter(tick => tick.status === 'completed').length,
    missed: ticks.filter(tick => tick.status === 'missed').length,
    late: ran.filter(tick => tick.late).length,
    checksWithErrors: ran.filter(tick => tick.status === 'error').length,
    errors: ran.reduce((sum, tick) => sum + tick.errors.length, 0),
    registryObservations: registry.length,
    registryChanges: registry.filter(observation => observation.changed).length,
    historicalReports: historical.length
  };
  const issues = [];
  if (counts.completed !== counts.scheduled) issues.push('Not all scheduled checks completed successfully.');
  if (counts.missed) issues.push(`${counts.missed} regular check(s) missed their start window.`);
  if (counts.late) issues.push(`${counts.late} check(s) ran after their start window.`);
  if (maxClockDriftMs > clockDriftThresholdMs) issues.push('Wall and monotonic elapsed times diverged by more than 5 seconds.');
  const final = ticks.at(-1);
  if (final?.kind !== 'final' || !(final.started?.elapsedMs >= shift.durationMs)) {
    issues.push('No final check started at or after the monotonic deadline.');
  }
  return {
    ...shift, finished, status: issues.length ? 'incomplete' : 'complete', issues, counts,
    elapsedMs: finished.elapsedMs, wallElapsedMs: finished.wallElapsedMs, maxClockDriftMs,
    oldestRegistryObservation: registry[0] ?? null, newestRegistryObservation: registry.at(-1) ?? null,
    oldestHistoricalReplay: historical[0] ?? null, newestHistoricalReplay: historical.at(-1) ?? null,
    registryChanges: registry.filter(observation => observation.changed), ticks
  };
}

const seconds = ms => `${(ms / 1000).toFixed(3)} s`;
const text = value => String(value).replace(/\s+/g, ' ').replace(/[\\`*_{}\[\]<>()!|]/g, '\\$&');
const registryLine = observation => observation
  ? `\`${observation.version}\` at ${observation.finished.at} (${observation.childRunId})`
  : 'none observed';
const historicalLine = result => result
  ? `${result.machineVerdict} at ${result.finished.at} (${result.childRunId}, Omega ID ${text(result.workflowRunId)})`
  : 'no workflow report';

export function renderShiftHandover(summary) {
  const { counts, ticks } = summary;
  const problems = [
    ...summary.issues.map(issue => `- ${issue}`),
    ...ticks.flatMap(tick => (tick.errors ?? []).map(error => `- ${tick.childRunId}: ${text(error)}`))
  ];
  const lines = [
    `# Night Shift handover: ${summary.runId}`,
    '',
    `- Status: **${summary.status}**. Ollama model: ${text(summary.settings.model)}.`,
    `- Started: ${summary.started.at}. Planned deadline: ${summary.deadlineAt}. Finished: ${summary.finished.at}.`,
    `- Elapsed: ${seconds(summary.elapsedMs)} monotonic; ${seconds(summary.wallElapsedMs)} wall. Maximum clock difference: ${seconds(summary.maxClockDriftMs)}.`,
    `- Checks: ${counts.completed}/${counts.scheduled} completed; ${counts.attempted} attempted, ${counts.missed} skipped, ${counts.late} late, ${counts.checksWithErrors} with errors (${counts.errors} errors).`,
    '',
    '## Current npm registry: @finos/git-proxy latest',
    '',
    `- Latest observed version: ${registryLine(summary.newestRegistryObservation)}.`,
    `- Oldest observation: ${registryLine(summary.oldestRegistryObservation)}.`,
    `- ${counts.registryObservations} successful observations; ${counts.registryChanges} version changes.`,
    ...summary.registryChanges.map(observation => `- ${observation.finished.at}: \`${observation.previousVersion}\` → \`${observation.version}\` (${observation.childRunId}).`),
    '',
    '## Historical artifact replay (not a new repair)',
    '',
    `- Oldest result: ${historicalLine(summary.oldestHistoricalReplay)}.`,
    `- Newest result: ${historicalLine(summary.newestHistoricalReplay)}.`,
    ...(summary.newestHistoricalReplay?.releases ?? []).map(({ role, version, hasUi, expectedUi }) =>
      `- ${role} ${version}: UI ${hasUi === null ? 'unverified' : hasUi ? 'present' : 'absent'} (expected ${expectedUi ? 'present' : 'absent'}).`),
    '- Replaying these fixed releases does not produce a repair or verify the installed UI. Docker was not run.',
    '',
    '## Timeline (UTC)',
    '',
    '| Slot | Due | Started | Finished (or missed detected) | Child | Registry latest | Historical result |',
    '| --- | --- | --- | --- | --- | --- | --- |'
  ];
  for (const tick of ticks) {
    lines.push(`| ${tick.kind}${tick.late ? ' (late)' : ''} | ${tick.scheduledAt} | ${tick.started?.at ?? '—'} | ${tick.finished?.at ?? tick.detected.at} | ${tick.childRunId ?? 'missed'} | ${tick.registry?.version ?? tick.registry?.status ?? 'not run'} | ${tick.historical?.machineVerdict ?? tick.historical?.status ?? 'not run'} |`);
  }
  return [...lines, '', '## Misses and errors', '', ...(problems.length ? problems : ['- None.']), '',
    'See `summary.json` for child run IDs and per-check timestamps, `shift-log.json` for the chronological observations and findings, and each child directory for Omega checkpoints, audit, and machine evidence.', ''].join('\n');
}
