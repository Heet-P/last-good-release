import { parseArgs } from 'node:util';
import { runReleaseWorkflow } from './omega-release-workflow.mjs';

const usage = `Usage:
  npm run omega -- start --offline --run-id <new-id>
  npm run omega -- start --model <local-ollama-model> --run-id <new-id>
  npm run omega -- resume --run-id <existing-id>`;

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'run-id': { type: 'string' }, model: { type: 'string' }, offline: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' }
    }
  });
  const [command] = positionals;
  const resume = command === 'resume';
  const validStart = command === 'start' && (values.offline
    ? values.model === undefined
    : Boolean(values.model?.trim()));
  if (values.help) {
    console.log(usage);
  } else {
    if (positionals.length !== 1 || !values['run-id'] || (resume
      ? values.offline !== undefined || values.model !== undefined
      : !validStart)) {
      throw new Error(usage);
    }
    const settings = values.offline ? { mode: 'offline' } : { mode: 'live', model: values.model };
    const report = await runReleaseWorkflow({ runId: values['run-id'], settings, resume });
    console.log(JSON.stringify(report, null, 2));
    if (report.workflowStatus !== 'succeeded' || report.machineVerdict !== 'matches-historical-replay') {
      process.exitCode = 1;
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
