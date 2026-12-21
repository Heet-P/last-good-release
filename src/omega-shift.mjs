import { parseArgs } from 'node:util';
import { runOvernightShift } from './omega-shift-workflow.mjs';

const usage = `Usage:
  npm run omega:shift -- --run-id <new-id> --model <local-ollama-model>
    [--duration-minutes 390] [--interval-minutes 30]`;

try {
  const { values } = parseArgs({ options: {
    'run-id': { type: 'string' }, model: { type: 'string' },
    'duration-minutes': { type: 'string' }, 'interval-minutes': { type: 'string' },
    help: { type: 'boolean', short: 'h' }
  } });
  if (values.help) {
    console.log(usage);
  } else {
    if (!values['run-id'] || !values.model?.trim()) throw new Error(usage);
    const summary = await runOvernightShift({
      runId: values['run-id'], model: values.model,
      durationMinutes: values['duration-minutes'], intervalMinutes: values['interval-minutes']
    });
    const { status, counts, elapsedMs, newestRegistryObservation } = summary;
    console.log(JSON.stringify({ status, counts, elapsedMs, latestVersion: newestRegistryObservation?.version ?? null,
      handover: `runs/${summary.runId}/morning-report.md` }, null, 2));
    if (status !== 'complete') process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
