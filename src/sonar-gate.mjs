import { pathToFileURL } from 'node:url';

function invalidSha(sha) {
  return {
    sha: typeof sha === 'string' ? sha : null,
    analysisId: null,
    status: 'error',
    error: 'Expected exactly one full 40-hex commit SHA.'
  };
}

async function fetchJson(fetch, url) {
  const response = await fetch(url, {
    method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok) {
    throw new Error(`SonarQube Cloud ${url.pathname} returned HTTP ${response.status}`);
  }
  return response.json();
}

export async function readSonarGate(sha, { fetch = globalThis.fetch } = {}) {
  if (typeof sha !== 'string' || sha.length !== 40 || /[^0-9a-f]/i.test(sha)) {
    return invalidSha(sha);
  }

  let analysisId = null;
  try {
    const search = new URL('https://sonarcloud.io/api/project_analyses/search');
    search.search = new URLSearchParams({
      project: 'Heet-P_last-good-release', branch: 'main', ps: '50'
    }).toString();
    const { analyses } = await fetchJson(fetch, search) ?? {};
    if (!Array.isArray(analyses)) throw new Error('Invalid SonarQube Cloud analyses response');

    const revision = sha.toLowerCase();
    const analysis = analyses.find(entry =>
      typeof entry?.revision === 'string' && entry.revision.toLowerCase() === revision);
    if (!analysis) return { sha, analysisId, status: 'pending' };
    if (typeof analysis.key !== 'string' || !analysis.key.trim()) {
      throw new Error('Matched SonarQube Cloud analysis has no analysis ID');
    }
    analysisId = analysis.key;

    const gate = new URL('https://sonarcloud.io/api/qualitygates/project_status');
    gate.search = new URLSearchParams({ analysisId }).toString();
    const data = await fetchJson(fetch, gate);
    switch (data?.projectStatus?.status) {
      case 'OK': return { sha, analysisId, status: 'passed' };
      case 'ERROR': return { sha, analysisId, status: 'failed' };
      case 'NONE': return { sha, analysisId, status: 'pending' };
      default: throw new Error('Missing or unknown SonarQube Cloud quality gate status');
    }
  } catch (error) {
    return {
      sha, analysisId, status: 'error', error: error instanceof Error ? error.message : String(error)
    };
  }
}

export async function runSonarGateCli(args, { fetch, write = console.log } = {}) {
  const result = args.length === 1 ? await readSonarGate(args[0], { fetch }) : invalidSha(args[0]);
  write(JSON.stringify(result));
  return result.status === 'passed' ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runSonarGateCli(process.argv.slice(2));
}
