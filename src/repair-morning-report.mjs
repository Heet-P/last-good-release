const missing = '—';

function literal(value) {
  if (typeof value !== 'string') return missing;
  const text = value.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  if (!text) return missing;
  // Code spans suppress Markdown, HTML and autolinks. A longer fence keeps embedded backticks literal.
  let fence = '`';
  for (const ticks of text.matchAll(/`+/g)) {
    if (ticks[0].length >= fence.length) fence = '`'.repeat(ticks[0].length + 1);
  }
  return fence.length === 1 ? `\`${text}\`` : `${fence} ${text} ${fence}`;
}

function releases(probe) {
  return Array.isArray(probe?.http?.releases) ? probe.http.releases : [];
}

function httpStatus(probe, version) {
  const matches = releases(probe).filter(entry => entry?.version === version);
  const status = matches.length === 1 ? matches[0].status : undefined;
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : missing;
}

function probeFailed(probe) {
  return (Number.isInteger(probe?.exitCode) && probe.exitCode !== 0)
    || releases(probe).some(entry => entry?.passed === false);
}

export function renderRepairMorningReport(report, audit) {
  const events = Array.isArray(audit) ? audit : [];
  const runId = report?.workflowRunId ?? events.findLast(event => event?.workflowRunId)?.workflowRunId;
  const runEvents = events.filter(event => event && event.workflowRunId === runId);
  const started = runEvents.find(event => event.kind === 'workflow.started')?.timestamp;
  const finished = runEvents.findLast(event => event.kind === 'workflow.finished' || event.kind === 'workflow.failed')?.timestamp;
  const timing = [
    ['Started', started], ['Ended', finished]
  ].map(([label, timestamp]) => [label, literal(typeof timestamp === 'number' ? String(timestamp) : timestamp)])
    .filter(([, timestamp]) => timestamp !== missing)
    .map(([label, timestamp]) => `${label}: ${timestamp}`);

  const { baseline, repair, candidate, gates } = report ?? {};
  const verified = report?.machineVerdict === 'candidate-http-verified';
  const fixture = report?.mode === 'offline-fixture';
  const ready = report?.mode === 'live' && verified;
  const headline = fixture ? (verified ? 'Offline fixture — simulated verification only' : 'Offline fixture — incomplete')
    : ready ? 'Verified package ready for human review' : 'Incomplete';

  const failedStage = report?.errors?.findLast(entry => entry?.stage)?.stage
    ?? (!verified ? runEvents.findLast(event => event.kind === 'workflow.step.failed')?.nodeId : undefined);
  const failedHttp = failedStage === 'published-http' || probeFailed(baseline) ? 'published baseline'
    : failedStage === 'candidate-http' || probeFailed(candidate?.probe) ? 'patched candidate' : null;
  let next;
  if (failedHttp) {
    next = `Investigate the failed ${failedHttp} HTTP check and rerun verification before advancing. Do not merge.`;
  } else if (fixture && verified) {
    next = 'Run the live workflow before making a release decision.';
  } else if (!ready) {
    next = 'Resolve the incomplete run and verify a live candidate before review. Do not merge.';
  } else if (gates?.candidate?.status !== 'passed') {
    next = 'Review the package and obtain a passing GitProxy PR Sonar scan tied to this candidate before considering a merge.';
  } else {
    next = 'Have a human review the package and the candidate gate evidence before considering a merge.';
  }

  return [
    `# Last Good Release — ${headline}`,
    '',
    `**Next decision:** ${next}`,
    '',
    '| Installed web UI | Observed HTTP |',
    '| --- | ---: |',
    `| Prior published 1.19.2 | ${httpStatus(baseline, '1.19.2')} |`,
    `| Broken published 2.1.0 | ${httpStatus(baseline, '2.1.0')} |`,
    `| Patched candidate | ${httpStatus(candidate?.probe, 'candidate')} |`,
    '',
    `- Workflow run: ${literal(runId)} · Status: ${literal(report?.workflowStatus)}`,
    ...(timing.length ? [`- Audit: ${timing.join(' · ')}`] : []),
    ...(failedStage ? [`- Failed step: ${literal(failedStage)}`] : []),
    `- Tirion session: ${literal(repair?.tirionSessionId)}`,
    `- Patch path: ${literal(repair?.patch)} · SHA-256: ${literal(repair?.patchSha256)}`,
    `- Candidate package: ${literal(candidate?.artifact)} · SHA-256: ${literal(candidate?.sha256)}`,
    `- Sonar (orchestrator only): ${literal(gates?.orchestrator?.status)}`,
    `- Sonar (GitProxy candidate): ${literal(gates?.candidate?.status)}`,
    ''
  ].join('\n');
}
