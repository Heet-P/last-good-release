import assert from 'node:assert/strict';
import test from 'node:test';
import { renderRepairMorningReport } from '../src/repair-morning-report.mjs';

const probe = (...releases) => ({ exitCode: 0, http: { check: 'installed-web-ui', releases } });
const verified = {
  mode: 'live', workflowRunId: 'current-run', workflowStatus: 'succeeded', machineVerdict: 'candidate-http-verified',
  baseline: probe({ version: '1.19.2', status: 200 }, { version: '2.1.0', status: 404 }),
  repair: { tirionSessionId: 'repair-session', patch: 'gitproxy-repair.patch', patchSha256: 'a'.repeat(64) },
  candidate: { artifact: 'candidate.tgz', sha256: 'b'.repeat(64), probe: probe({ version: 'candidate', status: 200 }) },
  gates: { orchestrator: { status: 'passed' }, candidate: { status: 'pending' } },
  mergeReady: false
};

const event = (kind, workflowRunId, timestamp, nodeId) => ({ kind, workflowRunId, timestamp, nodeId });

test('a live verified package is ready for human review, not cleared by the orchestrator gate', () => {
  const markdown = renderRepairMorningReport(verified, [
    event('workflow.started', 'old-run', '2026-01-01T00:00:00Z'),
    event('workflow.started', 'current-run', '2026-01-02T01:00:00Z'),
    event('workflow.finished', 'current-run', '2026-01-02T02:00:00Z')
  ]);
  assert.match(markdown, /^# Last Good Release — Verified package ready for human review/);
  assert.match(markdown, /\| Prior published 1\.19\.2 \| 200 \|\n\| Broken published 2\.1\.0 \| 404 \|\n\| Patched candidate \| 200 \|/);
  assert.match(markdown, /Tirion session: `repair-session`/);
  assert.ok(markdown.includes('Patch path: `gitproxy-repair.patch` · SHA-256: `' + 'a'.repeat(64) + '`'));
  assert.ok(markdown.includes('Candidate package: `candidate.tgz` · SHA-256: `' + 'b'.repeat(64) + '`'));
  assert.match(markdown, /Sonar \(orchestrator only\): `passed`\n- Sonar \(GitProxy candidate\): `pending`/);
  assert.match(markdown, /Next decision:.*GitProxy PR Sonar scan tied to this candidate before considering a merge/);
  assert.match(markdown, /Started: `2026-01-02T01:00:00Z` · Ended: `2026-01-02T02:00:00Z`/);
  assert.doesNotMatch(markdown, /2026-01-01/);
});

test('a failed HTTP check shows measured status, not expected status, even for an offline fixture', () => {
  const markdown = renderRepairMorningReport({
    mode: 'offline-fixture', workflowStatus: 'failed', machineVerdict: 'incomplete',
    baseline: probe({ version: '1.19.2', expectedStatus: 200 }, { version: '2.1.0', status: 404 }),
    candidate: { probe: probe({ version: 'candidate', status: 503, expectedStatus: 200 }) },
    errors: [{ stage: 'candidate-http', error: 'Check failed' }], gates: { candidate: { status: 'pending' } }
  });
  assert.match(markdown, /^# Last Good Release — Offline fixture — incomplete/);
  assert.match(markdown, /\| Prior published 1\.19\.2 \| — \|\n\| Broken published 2\.1\.0 \| 404 \|\n\| Patched candidate \| 503 \|/);
  assert.match(markdown, /Next decision:.*failed patched candidate HTTP check.*Do not merge/);
  assert.match(markdown, /Tirion session: —\n- Patch path: — · SHA-256: —\n- Candidate package: — · SHA-256: —/);
  assert.doesNotMatch(markdown, /Started:|Ended:/);
});

test('verified fixtures stay separate from release decisions and report text stays literal', () => {
  const markdown = renderRepairMorningReport({
    ...verified, mode: 'offline-fixture', repair: { tirionSessionId: '``[click](target) <img src=x>\n| injected ``' }
  });
  assert.match(markdown, /^# Last Good Release — Offline fixture — simulated verification only/);
  assert.match(markdown, /Next decision:.*Run the live workflow/);
  assert.ok(markdown.includes('- Tirion session: ``` ``[click](target) <img src=x> | injected `` ```\n'));
});

test('an audit without a result can identify the failed check without inventing probe data', () => {
  const markdown = renderRepairMorningReport(null, [
    event('workflow.step.failed', 'partial-run', '2026-01-02T02:00:00Z', 'published-http')
  ]);
  assert.match(markdown, /^# Last Good Release — Incomplete/);
  assert.match(markdown, /Next decision:.*failed published baseline HTTP check/);
  assert.match(markdown, /Workflow run: `partial-run` · Status: —/);
  assert.match(markdown, /\| Patched candidate \| — \|/);
  assert.doesNotMatch(markdown, /Started:|Ended:/);
});
