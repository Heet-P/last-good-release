import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export async function openRunFiles(directory, resume) {
  if (!resume) {
    await mkdir(dirname(directory), { recursive: true });
    // A fresh run must not replace another run's evidence.
    await mkdir(directory);
  }
  return {
    async read(name) {
      return JSON.parse(await readFile(join(directory, name), 'utf8'));
    },
    async write(name, value) {
      const destination = join(directory, name);
      const temporary = `${destination}.${randomUUID()}.tmp`;
      const file = await open(temporary, 'wx', 0o600);
      try {
        try {
          await file.writeFile(`${JSON.stringify(value, null, 2)}\n`);
          await file.sync();
        } finally {
          await file.close();
        }
        // Same-directory replacement: readers see either the old snapshot or the new one.
        await rename(temporary, destination);
      } finally {
        await rm(temporary, { force: true });
      }
    }
  };
}
