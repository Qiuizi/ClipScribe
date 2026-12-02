/**
 * 项目文件读写、最近项目和自动保存（主进程）
 */
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { addRecent, PROJECT_EXT, type RecentProject } from '../../shared/project.js';

const MAX_PROJECT_BYTES = 50 * 1024 * 1024;

function recentFile(): string {
  return path.join(app.getPath('userData'), 'recent-projects.json');
}

export function autosaveFile(): string {
  return path.join(app.getPath('userData'), 'autosave.' + PROJECT_EXT);
}

export function isProjectPath(p: string): boolean {
  return typeof p === 'string' && path.isAbsolute(p) && path.extname(p).toLowerCase() === '.' + PROJECT_EXT;
}

export function listRecent(): RecentProject[] {
  try {
    const list = JSON.parse(fs.readFileSync(recentFile(), 'utf8')) as RecentProject[];
    return Array.isArray(list) ? list.filter((r) => r && typeof r.path === 'string' && fs.existsSync(r.path)) : [];
  } catch {
    return [];
  }
}

export function rememberRecent(filePath: string): void {
  const next = addRecent(listRecent(), { path: filePath, name: path.basename(filePath, '.' + PROJECT_EXT), savedAt: Date.now() });
  writeAtomic(recentFile(), JSON.stringify(next, null, 2));
}

export function writeAtomic(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

export function readProjectText(file: string): string {
  const { size } = fs.statSync(file);
  if (size > MAX_PROJECT_BYTES) throw new Error('项目文件太大');
  return fs.readFileSync(file, 'utf8');
}
