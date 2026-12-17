import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

async function checkDirectory(path) {
  if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) {
    throw new Error(`Run path must be a real directory, not a link: ${path}`);
  }
}

async function checkFile(path) {
  const entry = await lstat(path).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (entry && (!entry.isFile() || entry.nlink !== 1)) {
    throw new Error(`Run file must be a regular file without links: ${path}`);
  }
  return entry;
}

function runFile(path, checkDirectories) {
  return {
    async read() {
      await checkDirectories();
      const entry = await checkFile(path);
      if (!entry) throw new Error(`Missing run file: ${path}`);
      const file = await open(path, readFlags);
      try {
        const opened = await file.stat();
        if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== entry.dev || opened.ino !== entry.ino) {
          throw new Error(`Run file changed while opening: ${path}`);
        }
        await checkDirectories();
        return JSON.parse(await file.readFile('utf8'));
      } finally {
        await file.close();
      }
    },
    async write(value) {
      await checkDirectories();
      await checkFile(path);
      const temporary = `${path}.${randomUUID()}.tmp`;
      const file = await open(temporary, 'wx', 0o600);
      try {
        try {
          await file.writeFile(`${JSON.stringify(value, null, 2)}\n`);
          await file.sync();
        } finally {
          await file.close();
        }
        await checkDirectories();
        await checkFile(path);
        // Same-directory replacement: readers see either the old snapshot or the new one.
        await rename(temporary, path);
      } finally {
        await checkDirectories();
        await rm(temporary, { force: true });
      }
    }
  };
}

// Only programmatic callers (e.g. tests) can supply a trusted workspace root.
export async function openRunFiles(runId, resume, workspaceRoot = repositoryRoot) {
  if (typeof runId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(runId)
      || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(runId)) {
    throw new Error('Invalid run ID: use 1–64 ASCII letters, digits, hyphens or underscores, starting with a letter or digit; no reserved device names.');
  }
  const root = join(await realpath(workspaceRoot), 'runs');
  const directory = resolve(root, runId);
  if (!directory.startsWith(root + sep)) throw new Error('Run directory must be beneath the runs root.');

  if (!resume) {
    await mkdir(root).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
  }
  await checkDirectory(root);
  // A fresh run must not replace another run's evidence.
  if (!resume) await mkdir(directory, { mode: 0o700 });
  await checkDirectory(directory);
  const checkDirectories = async () => {
    await checkDirectory(root);
    await checkDirectory(directory);
  };
  const files = {};
  for (const name of ['checkpoint', 'audit', 'result']) {
    const path = join(directory, `${name}.json`);
    await checkFile(path);
    files[name] = runFile(path, checkDirectories);
  }
  return files;
}
