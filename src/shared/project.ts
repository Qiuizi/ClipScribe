/**
 * .clipscribe 项目文件：JSON，只引用原片路径，不复制素材。
 */
import type { ClipOptionsDto, SubtitleCueDto, VideoDetailDto } from './ipc.js';
import type { Segment } from './edit.js';

export const PROJECT_EXT = 'clipscribe';
export const PROJECT_VERSION = 1;

export interface ProjectData {
  source: { path: string; duration: number };
  segments: Segment[];
  clip: Omit<ClipOptionsDto, 'subtitles' | 'subtitleStyle'>;
  subtitles: SubtitleCueDto[];
  subtitleStyle?: ClipOptionsDto['subtitleStyle'];
  detail?: VideoDetailDto | null;
}

export interface ProjectFile extends ProjectData {
  app: 'ClipScribe';
  version: number;
  savedAt: string;
}

export function serializeProject(data: ProjectData, now = new Date()): string {
  const file: ProjectFile = { app: 'ClipScribe', version: PROJECT_VERSION, savedAt: now.toISOString(), ...data };
  return JSON.stringify(file, null, 2) + '\n';
}

const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);

export function parseProject(text: string): ProjectFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('项目文件不是有效的 JSON');
  }
  const p = raw as Partial<ProjectFile>;
  if (!p || typeof p !== 'object' || p.app !== 'ClipScribe') throw new Error('这不是 ClipScribe 项目文件');
  if (typeof p.version !== 'number' || p.version > PROJECT_VERSION) throw new Error('项目文件版本过新，请升级 ClipScribe 后再打开');
  if (!p.source || typeof p.source.path !== 'string' || !p.source.path) throw new Error('项目文件缺少原片路径');
  const duration = num(p.source.duration) ? p.source.duration : 0;
  const segments = Array.isArray(p.segments)
    ? p.segments.filter((s): s is Segment => !!s && typeof s.id === 'string' && num(s.start) && num(s.end) && s.end > s.start)
    : [];
  const subtitles = Array.isArray(p.subtitles)
    ? p.subtitles
        .filter((c) => !!c && num(c.start) && num(c.end) && typeof c.text === 'string')
        .map((c, i) => ({ index: i + 1, start: c.start, end: c.end, text: c.text }))
    : [];
  const clip = p.clip && typeof p.clip === 'object' ? p.clip : { aspect: 'origin' as const };
  return {
    app: 'ClipScribe',
    version: p.version,
    savedAt: typeof p.savedAt === 'string' ? p.savedAt : '',
    source: { path: p.source.path, duration },
    segments,
    clip: { ...clip, aspect: clip.aspect ?? 'origin' },
    subtitles,
    subtitleStyle: p.subtitleStyle,
    detail: p.detail ?? null,
  };
}

export interface RecentProject {
  path: string;
  name: string;
  savedAt: number;
}

export function addRecent(list: RecentProject[], entry: RecentProject, limit = 8): RecentProject[] {
  const key = (p: string) => p.replace(/\\/g, '/').toLowerCase();
  return [entry, ...list.filter((r) => key(r.path) !== key(entry.path))].slice(0, limit);
}
