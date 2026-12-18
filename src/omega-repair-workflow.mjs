import { createHash } from 'node:crypto';
import { AgentWorkflowRunner, OmegaRuntime, ToolRegistry, defineWorkflow, toolStep } from '@future-agi/omega-core';
import { candidateSlot, endpoint, publishedSlots } from '../rehearsal/gitproxy-http.mjs';
import { sourceCommit } from './gitproxy-repair-source.mjs';
import { liveRepairWorker } from './gitproxy-repair-worker.mjs';
import { openRunFiles } from './omega-run-files.mjs';
import { renderRepairMorningReport } from './repair-morning-report.mjs';
import { readSonarGate } from './sonar-gate.mjs';

const workflowId = 'last-good-release-gitproxy-repair';
const workflowVersion = '1';
const patchName = 'gitproxy-repair.patch';
const tarballName = 'candidate.tgz';
const steps = { baseline: 'published-http', repair: 'repair-source', verify: 'candidate-http', gate: 'orchestrator-gate' };
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const auditEvents = new Set([
  'workflow.started', 'workflow.step.started', 'workflow.step.finished', 'workflow.step.failed',
  'workflow.finished', 'workflow.failed'
]);

function requireProbe(probe, candidate = false) {
  const expected = candidate ? [...publishedSlots, candidateSlot] : publishedSlots;
  const releases = probe?.http?.releases;
  if (probe?.http?.check !== 'installed-web-ui' || !Array.isArray(releases) || releases.length !== expected.length) {
    throw new Error('Invalid installed-web-ui machine JSON: missing or unexpected probe slots.');
  }
  for (const slot of expected) {
    const matching = releases.filter(entry => entry?.version === slot.version);
    const [result] = matching;
    if (matching.length !== 1 || result.installedVersion !== (slot.installedVersion ?? slot.version)
      || result.endpoint !== endpoint || result.expectedStatus !== slot.expectedStatus
      || result.status !== slot.expectedStatus || result.rendersUi !== (slot.expectedStatus === 200)
      || result.passed !== true) {
      throw new Error(`Installed UI check for ${slot.version}: expected HTTP ${slot.expectedStatus}, got ${result?.status ?? 'no status'}, or wrong package/UI evidence.`);
    }
  }
  if (probe.exitCode !== 0) throw new Error('Docker probe did not exit successfully.');
}

function validateRepair({ tirion, patch }) {
  if (tirion?.schema_version !== 1 || tirion.exit_code !== 0 || tirion.exit_classification !== 'success'
      || tirion.outcome?.status !== 'completed' || typeof tirion.session_id !== 'string' || !tirion.session_id.trim()) {
    throw new Error('Tirion did not return a completed headless result.');
  }
  if (typeof patch !== 'string' || !patch.startsWith('diff --git ')) throw new Error('Missing GitProxy repair diff.');
}

function validateSettings(settings, mode) {
  if (settings?.mode !== mode) throw new Error(`Repair checkpoint requires ${settings?.mode ?? 'known'} mode, not ${mode}.`);
  const sha = settings.orchestratorSha;
  if (sha !== undefined && (typeof sha !== 'string' || sha.length !== 40 || /[^0-9a-f]/i.test(sha))) {
    throw new Error('Expected a full 40-hex Last Good Release main SHA for --orchestrator-sha.');
  }
}

export async function runRepairWorkflow({ runId, resume = false, orchestratorSha, workspaceRoot, worker, readGate }) {
  const mode = worker ? 'offline-fixture' : 'live';
  if (readGate && !worker) throw new Error('A fixture gate reader requires a fixture repair worker.');
  if (resume && orchestratorSha !== undefined) throw new Error('Resume uses the stored orchestrator SHA.');
  let settings = { mode, ...(orchestratorSha === undefined ? {} : { orchestratorSha }) };
  if (!resume) validateSettings(settings, mode);
  const files = await openRunFiles(runId, resume, workspaceRoot);
  const saved = resume ? await files.checkpoint.read() : null;
  if (resume) {
    if (saved?.format !== 1 || saved.workflowId !== workflowId || saved.workflowVersion !== workflowVersion) {
      throw new Error('Checkpoint does not belong to this version of the GitProxy repair job.');
    }
    settings = saved.settings;
    validateSettings(settings, mode);
  }
  if (mode === 'offline-fixture' && settings.orchestratorSha && !readGate) {
    throw new Error('Offline fixture with an orchestrator SHA requires an injected gate reader.');
  }
  worker ??= liveRepairWorker;
  readGate ??= readSonarGate;
  const stateFile = files.artifact('repair-state.json');
  const patchFile = files.artifact(patchName, 'text');
  const tarballFile = files.artifact(tarballName, 'binary');
  const observed = {};
  const audit = resume ? (await files.audit.read({ optional: true }) ?? []) : [];

  function completedRepair(state) {
    if (state?.phase !== 'completed' || state.sourceCommit !== sourceCommit || state.patchSha256 !== sha256(state.patch ?? '')) {
      throw new Error('Repair was interrupted or its saved result is invalid. Inspect this run; start a new run ID to retry in a fresh checkout.');
    }
    validateRepair(state);
    return state;
  }

  const tools = new ToolRegistry({ validateInput: true });
  function step(id, properties, args, execute) {
    const tool = {
      name: id, description: id,
      inputSchema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
      execute
    };
    tools.register(tool);
    return toolStep(id, tool, { arguments: args });
  }
  const location = { directory: files.directory };
  const { workflow, agents } = defineWorkflow({
    id: workflowId, name: 'GitProxy 2.1.0 repair', version: workflowVersion,
    steps: [
      step(steps.baseline, {}, {}, async () => {
        observed.baseline = await worker.probeBaseline(location);
        requireProbe(observed.baseline);
        return observed.baseline;
      }),
      step(steps.repair, { baseline: { type: 'object' } }, { baseline: `{{nodes.${steps.baseline}.content}}` },
        async ({ baseline: checkpointEvidence }) => {
          // Omega templates may return hardened objects. Workers consume ordinary JSON data.
          const baseline = JSON.parse(JSON.stringify(checkpointEvidence));
          requireProbe(baseline);
          let state = await stateFile.read({ optional: true });
          if (state) {
            state = completedRepair(state);
          } else {
            // Write the marker before any non-transactional checkout/Tirion action. A diff alone is not completion.
            await stateFile.write({ phase: 'editing', sourceCommit });
            const { tirion, patch } = await worker.repair({ ...location, baseline });
            validateRepair({ tirion, patch });
            state = { phase: 'completed', sourceCommit, tirion, patch, patchSha256: sha256(patch) };
            await stateFile.write(state);
          }
          await patchFile.write(state.patch);
          return { sourceCommit, tirionSessionId: state.tirion.session_id, patch: patchName, patchSha256: state.patchSha256 };
        }),
      step(steps.verify, { patchSha256: { type: 'string' } }, { patchSha256: `{{nodes.${steps.repair}.content.patchSha256}}` },
        async ({ patchSha256 }) => {
          const state = completedRepair(await stateFile.read());
          if (state.patchSha256 !== patchSha256) throw new Error('Saved repair disagrees with the checkpoint.');
          await patchFile.write(state.patch);
          const evidence = observed.candidate = { artifact: null, sha256: null, probe: null };
          evidence.probe = await worker.verify({ ...location, patch: state.patch, async publishTarball(bytes) {
            if (!Buffer.isBuffer(bytes) || !bytes.length || evidence.sha256) throw new Error('Expected one candidate tarball.');
            await tarballFile.write(bytes);
            evidence.artifact = tarballName;
            evidence.sha256 = sha256(bytes);
          } });
          if (!evidence.sha256) throw new Error('No candidate tarball was produced.');
          requireProbe(evidence.probe, true);
          return evidence;
        }),
      step(steps.gate, {}, {}, async () => {
        const sha = settings.orchestratorSha;
        return sha ? await readGate(sha) : { sha: null, analysisId: null, status: 'not-requested' };
      })
    ]
  });
  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools, autoTracing: false, journal: false }), agents, journal: false, durability: 'sync',
    onCheckpoint(checkpoint, context) {
      return files.checkpoint.write({ format: 1, workflowVersion, ...context, settings, checkpoint });
    },
    async onEvent(event) {
      if (!auditEvents.has(event.kind)) return;
      const { kind, timestamp, workflowRunId, superstep, nodeId, attempt, step, error } = event;
      audit.push({ kind, timestamp, workflowRunId, superstep, nodeId, attempt, status: step?.status, error });
      await files.audit.write(audit);
    }
  });
  const input = { input: settings };
  const run = saved ? await runner.resume(workflow, input, { checkpoint: saved.checkpoint, runId: saved.workflowRunId })
    : await runner.run(workflow, input);
  const last = id => run.steps.findLast(node => node.nodeId === id);
  const output = id => last(id)?.status === 'succeeded' ? last(id).output?.content : null;
  const gate = output(steps.gate) ?? {
    sha: settings.orchestratorSha ?? null, analysisId: null, status: settings.orchestratorSha ? 'not-run' : 'not-requested'
  };
  const report = {
    mode, workflowRunId: run.id, workflowStatus: run.status, sourceCommit,
    machineVerdict: output(steps.verify) ? 'candidate-http-verified' : 'incomplete',
    baseline: output(steps.baseline) ?? observed.baseline ?? null,
    repair: output(steps.repair) ?? null,
    candidate: output(steps.verify) ?? observed.candidate ?? null,
    gates: {
      orchestrator: { ...gate, project: 'Heet-P_last-good-release', branch: 'main', scope: 'orchestrator-only' },
      candidate: { project: 'FINOS GitProxy', status: 'pending', reason: 'No PR scan bound to this candidate artifact.' }
    },
    mergeReady: false,
    errors: Object.values(steps).flatMap(id => last(id)?.error ? [{ stage: id, error: last(id).error }] : [])
  };
  await files.result.write(report);
  await files.artifact('morning-report.md', 'text').write(renderRepairMorningReport(report, audit));
  return report;
}
