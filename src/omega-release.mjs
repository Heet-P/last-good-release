import { parseArgs } from 'node:util';
import { runReleaseWorkflow } from './omega-release-workflow.mjs';

const usage = `Usage:
  npm run omega -- start --offline --run-dir <new-directory>
  npm run omega -- start --model <local-ollama-model> --run-dir <new-directory>
  npm run omega -- resume --run-dir <existing-directory>`;

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'run-dir': { type: 'string' }, model: { type: 'string' }, offline: { type: 'boolean' },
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
    if (positionals.length !== 1 || !values['run-dir'] || (resume
      ? values.offline !== undefined || values.model !== undefined
      : !validStart)) {
      throw new Error(usage);
    }
    const settings = values.offline ? { mode: 'offline' } : { mode: 'live', model: values.model };
    const report = await runReleaseWorkflow({ directory: values['run-dir'], settings, resume });
    console.log(JSON.stringify(report, null, 2));
    if (report.workflowStatus !== 'succeeded' || report.machineVerdict !== 'matches-historical-replay') {
      process.exitCode = 1;
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
