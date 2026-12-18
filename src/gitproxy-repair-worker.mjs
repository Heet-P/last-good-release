import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { applyRepairPatch, checkoutGitProxy, collectRepairPatch, sourceCommit } from './gitproxy-repair-source.mjs';

const exec = promisify(execFile);
const minute = 60_000;
const tirionTools = ['read_slice', 'list_dir', 'grep', 'glob', 'apply_patch'];
const probeFiles = ['Dockerfile', 'gitproxy-http.mjs'];

async function executeCommand(program, args, { acceptProbeFailure = false, ...options }) {
  try {
    const { stdout } = await exec(program, args, {
      ...options, encoding: 'utf8', windowsHide: true, maxBuffer: 4 * 1024 * 1024, killSignal: 'SIGKILL'
    });
    return { stdout, exitCode: 0 };
  } catch (error) {
    if (acceptProbeFailure && error.code === 1 && error.stdout.trim()) {
      return { stdout: error.stdout, exitCode: 1 };
    }
    // Do not reuse (or log) a command string constructed from subprocess output.
    const why = error.killed ? `interrupted or timed out (${options.timeout} ms)` : `failed (${error.code ?? error.signal})`;
    const detail = error.stderr?.trim().slice(-2000);
    throw new Error(`${program} ${why}${detail ? `: ${detail}` : ''}`);
  }
}

async function dockerProbe(execute, directory, target, tarball) {
  const context = await mkdtemp(join(directory, `${target}-image-`));
  for (const file of probeFiles) {
    await copyFile(new URL(`../rehearsal/${file}`, import.meta.url), join(context, file));
  }
  if (tarball) await writeFile(join(context, 'candidate.tgz'), tarball, { flag: 'wx' });
  // BuildKit reuses the published install layers for the candidate. The context never includes
  // the run state, the GitProxy checkout, or the patch; only the probe and (for candidate) the tarball.
  await execute('docker', ['build', '--target', target, '--iidfile', 'image-id.txt', '.'], {
    cwd: context, timeout: 15 * minute, env: { ...process.env, DOCKER_BUILDKIT: '1' }
  });
  const imageId = (await readFile(join(context, 'image-id.txt'), 'utf8')).trim();
  if (imageId.length !== 71 || !/^sha256:[0-9a-f]+$/.test(imageId)) throw new Error('Invalid probe image ID.');
  const name = `lgr-probe-${randomUUID()}`;
  const dockerRun = ['run', '--rm', '--name', name, '--pull=never', '--user', 'node', '--network', 'none',
    '--read-only', '--tmpfs', '/tmp:rw,nosuid,noexec,size=64m', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--pids-limit', '100', '--memory', '512m', '--cpus', '1', imageId];
  let result;
  try {
    result = await execute('docker', dockerRun, { cwd: context, timeout: minute, acceptProbeFailure: true });
  } catch (error) {
    // Killing the docker client may not stop the container; attempt cleanup by this invocation's name.
    await execute('docker', ['rm', '-f', name], { cwd: context, timeout: 15_000 }).catch(() => {});
    throw error;
  }
  return { imageId, exitCode: result.exitCode, http: JSON.parse(result.stdout) };
}

// Only these literal npm arguments go through cmd.exe on Windows. No agent text or path is a shell token.
const npmCommands = [
  ['ci', '--ignore-scripts'], ['run', 'build'], ['pack', '--ignore-scripts']
];

export function createRepairWorker(execute = executeCommand) {
  return {
    probeBaseline({ directory }) {
      return dockerProbe(execute, directory, 'published');
    },

    async repair({ directory, baseline }) {
      const checkout = await mkdtemp(join(directory, 'tirion-checkout-'));
      await checkoutGitProxy(execute, checkout);
      const broken = baseline.http.releases.find(slot => slot.version === '2.1.0');
      const control = baseline.http.releases.find(slot => slot.version === '2.1.1');
      const prompt = `This is a fresh detached checkout of FINOS GitProxy v2.1.0 at ${sourceCommit}. `
        + `The published package installed and started in Docker, but GET / on loopback returned HTTP ${broken.status} `
        + `without the dashboard. Published 2.1.1 is only a positive control: GET / returned HTTP ${control.status} `
        + 'with the dashboard. Diagnose the pinned source and make the smallest local repair so the packed and installed '
        + '2.1.0 serves its built UI. You may change only the files allowlist in package.json and src/service/index.ts. '
        + 'Do not change other fields or files, create new files, run builds or installs, commit, push, or submit. '
        + 'Leave uncommitted changes for the caller to build, pack and verify. Do not look up another patch.';
      const { stdout } = await execute('tirion', ['--mode', 'build', '--access', 'workspace',
        '--prompt-permission-mode', 'fail-on-ask', '--no-subagents', '--no-memory-auto-save',
        ...tirionTools.flatMap(tool => ['--allow-tool', tool]), '--timeout', '600',
        '--format', 'result-json', '--prompt', prompt], { cwd: checkout, timeout: 11 * minute });
      const tirion = JSON.parse(stdout);
      return { tirion, patch: await collectRepairPatch(execute, checkout) };
    },

    async verify({ directory, patch, publishTarball }) {
      // Never build in the edited checkout. Resume (including a crash during npm) gets a clean build tree.
      const checkout = await mkdtemp(join(directory, 'build-checkout-'));
      await checkoutGitProxy(execute, checkout);
      const patchPath = join(checkout, '..', `${randomUUID()}.patch`);
      await writeFile(patchPath, patch, { flag: 'wx' });
      await applyRepairPatch(execute, checkout, patchPath, patch);
      for (const args of npmCommands) {
        const windows = process.platform === 'win32';
        await execute(windows ? 'cmd.exe' : 'npm', windows ? ['/d', '/c', 'npm.cmd', ...args] : args,
          { cwd: checkout, timeout: 15 * minute });
      }
      const bytes = await readFile(join(checkout, 'finos-git-proxy-2.1.0.tgz'));
      await publishTarball(bytes);
      return dockerProbe(execute, directory, 'candidate', bytes);
    }
  };
}

export const liveRepairWorker = createRepairWorker();
