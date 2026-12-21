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

function runFile(path, checkDirectories, format = 'json') {
  return {
    async read({ optional = false } = {}) {
      await checkDirectories();
      const entry = await checkFile(path);
      if (!entry && optional) return null;
      if (!entry) throw new Error(`Missing run file: ${path}`);
      const file = await open(path, readFlags);
      try {
        const opened = await file.stat();
        if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== entry.dev || opened.ino !== entry.ino) {
          throw new Error(`Run file changed while opening: ${path}`);
        }
        await checkDirectories();
        if (format === 'binary') return await file.readFile();
        const text = await file.readFile('utf8');
        return format === 'text' ? text : JSON.parse(text);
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
          await file.writeFile(format === 'json' ? `${JSON.stringify(value, null, 2)}\n` : value);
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

function validateRunId(runId) {
  if (typeof runId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(runId)
      || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(runId)) {
    throw new Error('Invalid run ID: use 1–64 ASCII letters, digits, hyphens or underscores, starting with a letter or digit; no reserved device names.');
  }
}

// Only programmatic callers (e.g. tests) can supply a trusted workspace root.
export async function openRunFiles(runId, resume, workspaceRoot = repositoryRoot) {
  validateRunId(runId);
  const root = join(await realpath(workspaceRoot), 'runs');
  if (!resume) {
    await mkdir(root).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
  }
  return openRunDirectory(root, runId, resume, () => checkDirectory(root));
}

async function openRunDirectory(root, runId, resume, checkRoot) {
  const directory = resolve(root, runId);
  if (!directory.startsWith(root + sep)) throw new Error('Run directory must be beneath its parent.');
  await checkRoot();
  // A fresh run must not replace another run's evidence.
  if (!resume) await mkdir(directory, { mode: 0o700 });
  await checkDirectory(directory);
  const checkDirectories = async () => {
    await checkRoot();
    await checkDirectory(directory);
  };
  const files = {
    directory,
    openChild(id, resume = false) {
      validateRunId(id);
      return openRunDirectory(directory, id, resume, checkDirectories);
    },
    artifact(name, format = 'json') {
      if (!/^[a-z0-9-]+\.[a-z0-9]+$/i.test(name) || !['json', 'text', 'binary'].includes(format)) {
        throw new Error('Invalid run artifact name or format.');
      }
      return runFile(join(directory, name), checkDirectories, format);
    }
  };
  for (const name of ['checkpoint', 'audit', 'result']) {
    const path = join(directory, `${name}.json`);
    await checkFile(path);
    files[name] = runFile(path, checkDirectories);
  }
  return files;
}
