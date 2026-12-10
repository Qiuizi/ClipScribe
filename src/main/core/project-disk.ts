import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const MAX_PROJECT_BYTES = 50 * 1024 * 1024;

export function isProjectText(text: unknown): text is string {
  return typeof text === 'string' && text.length <= MAX_PROJECT_BYTES
    && Buffer.byteLength(text, 'utf8') <= MAX_PROJECT_BYTES;
}

/** Preserve the order of explicit saves, autosaves and draft deletion without blocking Electron. */
export class ProjectDiskQueue {
  #tail = Promise.resolve();
  #pending = 0;

  get busy(): boolean { return this.#pending > 0; }

  run<T>(work: () => Promise<T>): Promise<T> {
    this.#pending++;
    const result = this.#tail.then(work).finally(() => { this.#pending--; });
    this.#tail = result.then(() => undefined, () => undefined);
    return result;
  }

  async drain(): Promise<void> {
    let tail: Promise<void>;
    do {
      tail = this.#tail;
      await tail;
    } while (tail !== this.#tail);
  }
}

export async function writeAtomic(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(tmp, text, { encoding: 'utf8', flag: 'wx' });
    await fs.rename(tmp, file);
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

export async function readProjectFile(file: string): Promise<{ text: string; savedAt: number }> {
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat();
    if (stat.size > MAX_PROJECT_BYTES) throw new Error('项目文件太大');
    const text = await handle.readFile('utf8');
    return { text, savedAt: stat.mtimeMs };
  } finally {
    await handle.close();
  }
}
