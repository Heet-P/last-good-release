import { parseArgs } from 'node:util';
import { runRepairWorkflow } from './omega-repair-workflow.mjs';

const usage = `Usage:
  npm run omega:repair -- start --run-id <new-id> [--orchestrator-sha <last-good-release-main-sha>]
  npm run omega:repair -- resume --run-id <existing-id>`;

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'run-id': { type: 'string' }, 'orchestrator-sha': { type: 'string' }, help: { type: 'boolean', short: 'h' }
    }
  });
  const [command] = positionals;
  const resume = command === 'resume';
  if (values.help) {
    console.log(usage);
  } else {
    if (positionals.length !== 1 || !values['run-id'] || !(resume || command === 'start')
      || (resume && values['orchestrator-sha'] !== undefined)) throw new Error(usage);
    const report = await runRepairWorkflow({ runId: values['run-id'], resume, orchestratorSha: values['orchestrator-sha'] });
    console.log(JSON.stringify(report, null, 2));
    if (report.workflowStatus !== 'succeeded' || report.machineVerdict !== 'candidate-http-verified'
      || !['passed', 'not-requested'].includes(report.gates.orchestrator.status)) process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
