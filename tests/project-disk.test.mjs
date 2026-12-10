import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isProjectText, ProjectDiskQueue, readProjectFile, writeAtomic } from '../src/main/core/project-disk.ts';

test('project disk FIFO preserves newest save then draft deletion, including failed write recovery', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clip-disk-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'autosave.clipscribe');
  const disk = new ProjectDiskQueue();
  const first = disk.run(() => writeAtomic(file, 'old'));
  const invalid = disk.run(() => writeAtomic(dir, 'must not replace a nonempty directory'));
  const last = disk.run(() => writeAtomic(file, '最新版'));
  const read = disk.run(() => readProjectFile(file));
  const cleared = disk.run(() => fs.rm(file));
  assert.equal(disk.busy, true);
  await assert.rejects(invalid);
  await Promise.all([first, last, cleared]);
  assert.equal((await read).text, '最新版');
  await disk.drain();
  assert.equal(disk.busy, false);
  assert.deepEqual(await fs.readdir(dir), []);
  assert.equal(isProjectText('中文'), true);
  assert.equal(isProjectText(null), false);
});
