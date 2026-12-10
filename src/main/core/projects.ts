import fs from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';
import { addRecent, PROJECT_EXT, type RecentProject } from '../../shared/project.js';
import { writeAtomic } from './project-disk.js';

function recentFile(): string {
  return path.join(app.getPath('userData'), 'recent-projects.json');
}

export function autosaveFile(): string {
  return path.join(app.getPath('userData'), 'autosave.' + PROJECT_EXT);
}

export function isProjectPath(p: string): boolean {
  return typeof p === 'string' && path.isAbsolute(p) && path.extname(p).toLowerCase() === '.' + PROJECT_EXT;
}

export async function listRecent(): Promise<RecentProject[]> {
  try {
    const list = JSON.parse(await fs.readFile(recentFile(), 'utf8')) as RecentProject[];
    if (!Array.isArray(list)) return [];
    const existing = await Promise.all(list.filter((r) => r && typeof r.path === 'string')
      .map(async (r) => { try { await fs.access(r.path); return r; } catch { return null; } }));
    return existing.filter((r): r is RecentProject => r !== null);
  } catch {
    return [];
  }
}

export async function rememberRecent(filePath: string): Promise<void> {
  const next = addRecent(await listRecent(), { path: filePath, name: path.basename(filePath, '.' + PROJECT_EXT), savedAt: Date.now() });
  await writeAtomic(recentFile(), JSON.stringify(next, null, 2));
}
