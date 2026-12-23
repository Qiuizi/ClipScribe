import {
  TICKS_PER_SECOND,
  clipTimelineEnd,
  primaryAudioTrack,
  primaryVideoTrack,
  type Caption,
  type ProjectView,
} from './types';

export type SourceRange = { startTick: number; endTick: number };

/**
 * 把时间线上的一条字幕区间映射为对应源素材的区间集合。
 * 口播剪口播默认作用于视频轨（纯音频项目回退音频轨）。
 */
export function captionSourceRanges(project: ProjectView, caption: Pick<Caption, 'startTick' | 'endTick'>): {
  sourceId: string;
  ranges: SourceRange[];
} | null {
  const video = primaryVideoTrack(project);
  const audio = primaryAudioTrack(project);
  const candidates = [video, audio].filter(Boolean);
  for (const track of candidates) {
    if (!track || (track.kind !== 'video' && track.kind !== 'audio')) continue;
    const ranges: SourceRange[] = [];
    let sourceId: string | null = null;
    for (const clip of track.clips) {
      if (!clip.enabled) continue;
      const clipStart = clip.timelineStartTick;
      const clipEnd = clipTimelineEnd(clip);
      const start = Math.max(caption.startTick, clipStart);
      const end = Math.min(caption.endTick, clipEnd);
      if (end <= start) continue;
      if (sourceId && sourceId !== clip.sourceId) {
        // 跨素材的字幕只在主素材上处理，跳过其他素材
        continue;
      }
      sourceId = clip.sourceId;
      const srcStart = Math.round(clip.sourceInTick + (start - clipStart) * clip.speed);
      const srcEnd = Math.round(clip.sourceInTick + (end - clipStart) * clip.speed);
      if (srcEnd > srcStart) ranges.push({ startTick: srcStart, endTick: srcEnd });
    }
    if (sourceId && ranges.length > 0) {
      ranges.sort((a, b) => a.startTick - b.startTick);
      // 合并相邻/重叠区间
      const merged: SourceRange[] = [];
      for (const range of ranges) {
        const last = merged[merged.length - 1];
        if (last && range.startTick <= last.endTick + 1000) last.endTick = Math.max(last.endTick, range.endTick);
        else merged.push({ ...range });
      }
      return { sourceId, ranges: merged };
    }
  }
  return null;
}

export const FILLER_RE = /^(嗯+|啊+|呃+|额+|哦+|喔+|那个|然后|就是|所以说|怎么说呢|对吧)[，,。.！!？?…\s]*$/;

export function isFillerCaption(caption: Caption): boolean {
  return FILLER_RE.test(caption.text.trim()) || caption.endTick - caption.startTick < Math.round(0.45 * TICKS_PER_SECOND);
}

export function countChars(project: ProjectView): number {
  return project.captions.reduce((sum, c) => sum + c.text.replace(/\s+/g, '').length, 0);
}

export function sourceName(project: ProjectView, sourceId: string): string {
  const source = project.sources.find((s) => s.id === sourceId);
  if (!source) return '未知素材';
  return source.path.split(/[\\/]/).pop() || source.path;
}

export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** 格式化日期用于最近项目列表。 */
export function shortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (sameDay) return `今天 ${time}`;
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

export function isRunningTask(task: { status: string }): boolean {
  return task.status === 'running' || task.status === 'queued';
}