/**
 * 静音分段（纯函数）：解析 ffmpeg silencedetect 的输出，把静音区间变成片段分割。
 * 主进程负责跑 ffmpeg，渲染进程负责把结果变成可撤销的分割。
 */
import { MIN_SEGMENT, splitAt, type Segment, type TimeRange } from './edit';

export interface SilenceOptions {
  /** 低于这个电平算静音（dB，负数） */
  noiseDb: number;
  /** 静音至少持续这么久才算（秒） */
  minDur: number;
}

export const SILENCE_DEFAULTS: SilenceOptions = { noiseDb: -35, minDur: 0.5 };
export const SILENCE_LIMITS = { noiseDb: { min: -90, max: -10 }, minDur: { min: 0.1, max: 30 } };

export function clampSilenceOptions(o: Partial<SilenceOptions>): SilenceOptions {
  const n = Number(o.noiseDb);
  const d = Number(o.minDur);
  const L = SILENCE_LIMITS;
  return {
    noiseDb: Number.isFinite(n) ? Math.min(L.noiseDb.max, Math.max(L.noiseDb.min, Math.round(n * 10) / 10)) : SILENCE_DEFAULTS.noiseDb,
    minDur: Number.isFinite(d) ? Math.min(L.minDur.max, Math.max(L.minDur.min, Math.round(d * 100) / 100)) : SILENCE_DEFAULTS.minDur,
  };
}

/** silencedetect 的参数，如 silencedetect=noise=-35dB:d=0.5 */
export function silenceFilter(o: SilenceOptions): string {
  return `silencedetect=noise=${o.noiseDb}dB:d=${o.minDur}`;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * 解析 ffmpeg stderr 里的 silence_start / silence_end。
 * 文件以静音结尾时只有 start 没有 end，到 duration 为止；duration 未知则丢弃这一段。
 * 负的起点（ffmpeg 有时报 -0.001）按 0 算。
 */
export function parseSilenceDetect(stderr: string, duration: number): TimeRange[] {
  const out: TimeRange[] = [];
  let open: number | null = null;
  for (const line of stderr.split(/\r?\n/)) {
    const s = /silence_start:\s*(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/i.exec(line);
    if (s) {
      open = Math.max(0, Number(s[1]));
      continue;
    }
    const e = /silence_end:\s*(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/i.exec(line);
    if (e && open !== null) {
      const end = duration > 0 ? Math.min(duration, Number(e[1])) : Number(e[1]);
      if (end - open >= MIN_SEGMENT) out.push({ start: r3(open), end: r3(end) });
      open = null;
    }
  }
  if (open !== null && duration > open + MIN_SEGMENT) out.push({ start: r3(open), end: r3(duration) });
  return out;
}

/** 在每段静音的起点和终点处分割（跳过贴着片段两端、会产生碎片的点）；返回新的片段列表 */
export function splitBySilences(segments: Segment[], silences: TimeRange[], idGen?: () => string): Segment[] {
  let next = segments;
  const points = silences.flatMap((s) => [s.start, s.end]).sort((a, b) => a - b);
  for (const t of points) next = idGen ? splitAt(next, t, idGen()) : splitAt(next, t);
  return next;
}

const EDGE = 0.06;

/** 完全落在某段静音里的片段（分割之后用来标出静音段）；返回片段 id 和它所属的静音序号 */
export function silentSegments(segments: Segment[], silences: TimeRange[]): { id: string; silence: number }[] {
  const out: { id: string; silence: number }[] = [];
  for (const g of segments) {
    const i = silences.findIndex((s) => g.start >= s.start - EDGE && g.end <= s.end + EDGE);
    if (i >= 0) out.push({ id: g.id, silence: i });
  }
  return out;
}

/**
 * 时间轴上要标出来的静音：现在仍有片段完整落在这段静音里的。
 * - 刚按静音分段完：每段静音都有自己的片段，都标出来；
 * - 撤销了分割（静音又并回大片段）或已经被删掉：不再标，重做后又回来；
 * - 用户在静音里再手动分割：仍然标出来。
 */
export function liveSilences(segments: Segment[], silences: TimeRange[]): TimeRange[] {
  return silences.filter((s) => silentSegments(segments, [s]).length > 0);
}

export function totalDuration(ranges: TimeRange[]): number {
  return ranges.reduce((a, r) => a + (r.end - r.start), 0);
}
