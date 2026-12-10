/**
 * 多片段编辑模型（纯函数，主进程、渲染进程和单测共用）
 *
 * - 片段（Segment）是原片上的一段 [start, end)，数组顺序就是成片里的播放顺序。
 * - 时间轴上的入点 / 出点仍然有效：导出时每个片段先和 [入点, 出点] 求交集。
 * - 删除片段、按字幕删句，都只改片段列表，不动原片。
 */

export interface Segment {
  id: string;
  start: number;
  end: number;
}

export interface TimeRange {
  start: number;
  end: number;
}

/** 片段最短 0.05 秒，更短的视为空 */
export const MIN_SEGMENT = 0.05;

const r3 = (n: number) => Math.round(n * 1000) / 1000;

let idCounter = 0;
export function newSegmentId(): string {
  idCounter += 1;
  return `seg-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

export function initialSegments(duration: number, id = newSegmentId()): Segment[] {
  return duration > 0 ? [{ id, start: 0, end: r3(duration) }] : [];
}

/** 片段是否就是整条原片（没有做过任何片段编辑） */
export function isUntouched(segments: Segment[], duration: number): boolean {
  return segments.length === 1 && segments[0].start <= 0.001 && Math.abs(segments[0].end - duration) <= 0.01;
}

export function segmentIndexAt(segments: Segment[], t: number): number {
  return segments.findIndex((s) => t >= s.start && t < s.end);
}

/** 在原片时间 t 处把所在片段一分为二；t 离片段两端太近时不分割 */
export function splitAt(segments: Segment[], t: number, newId = newSegmentId()): Segment[] {
  const i = segmentIndexAt(segments, t);
  if (i < 0) return segments;
  const seg = segments[i];
  if (t - seg.start < MIN_SEGMENT || seg.end - t < MIN_SEGMENT) return segments;
  const at = r3(t);
  return [...segments.slice(0, i), { ...seg, end: at }, { id: newId, start: at, end: seg.end }, ...segments.slice(i + 1)];
}

export function removeSegment(segments: Segment[], id: string): Segment[] {
  return segments.filter((s) => s.id !== id);
}

/** 把第 from 个片段挪到第 to 个位置（成片顺序） */
export function moveSegment(segments: Segment[], from: number, to: number): Segment[] {
  if (from === to || from < 0 || from >= segments.length) return segments;
  const target = Math.max(0, Math.min(segments.length - 1, to));
  const next = segments.slice();
  const [moved] = next.splice(from, 1);
  next.splice(target, 0, moved);
  return next;
}

/** 从所有片段里挖掉原片区间 [a, b)；被切开的片段右半部分拿新 id */
export function removeSourceRange(segments: Segment[], a: number, b: number, idGen: () => string = newSegmentId): Segment[] {
  if (!(b > a)) return segments;
  const out: Segment[] = [];
  for (const s of segments) {
    if (b <= s.start || a >= s.end) {
      out.push(s);
      continue;
    }
    if (a - s.start >= MIN_SEGMENT) out.push({ ...s, end: r3(a) });
    if (s.end - b >= MIN_SEGMENT) out.push({ id: a - s.start >= MIN_SEGMENT ? idGen() : s.id, start: r3(b), end: s.end });
  }
  return out;
}

/** 导出用的区间：按片段顺序，每段和 [入点, 出点] 求交集 */
export function effectiveRanges(segments: Segment[], inPoint: number, outPoint: number): TimeRange[] {
  const out: TimeRange[] = [];
  for (const s of segments) {
    const start = Math.max(s.start, inPoint);
    const end = Math.min(s.end, outPoint);
    if (end - start >= MIN_SEGMENT) out.push({ start: r3(start), end: r3(end) });
  }
  return out;
}

export function rangesDuration(ranges: TimeRange[]): number {
  return ranges.reduce((sum, r) => sum + (r.end - r.start), 0);
}

/** 原片上没有被任何片段覆盖的区间（时间轴上画成「已剪掉」） */
export function removedRegions(segments: Segment[], duration: number): TimeRange[] {
  const sorted = segments.map((s) => ({ start: s.start, end: s.end })).sort((x, y) => x.start - y.start);
  const out: TimeRange[] = [];
  let cursor = 0;
  for (const s of sorted) {
    if (s.start - cursor >= MIN_SEGMENT) out.push({ start: cursor, end: s.start });
    cursor = Math.max(cursor, s.end);
  }
  if (duration - cursor >= MIN_SEGMENT) out.push({ start: cursor, end: duration });
  return out;
}

/** Source-time overlap index; preserves original order for equal output timestamps. */
function cueOverlapIndex<T extends TimeRange>(cues: T[]) {
  const order = cues.map((_, i) => i).sort((a, b) => cues[a].start - cues[b].start || a - b);
  let leaf = 1;
  while (leaf < order.length) leaf *= 2;
  const maxEnd = new Float64Array(leaf * 2).fill(-Infinity);
  for (let i = 0; i < order.length; i++) maxEnd[leaf + i] = cues[order[i]].end;
  for (let i = leaf - 1; i > 0; i--) maxEnd[i] = Math.max(maxEnd[i * 2], maxEnd[i * 2 + 1]);
  const matches: number[] = [];
  function collect(node: number, lo: number, hi: number, limit: number, start: number): void {
    if (lo >= limit || maxEnd[node] <= start) return;
    if (hi - lo === 1) { matches.push(order[lo]); return; }
    const mid = (lo + hi) / 2;
    collect(node * 2, lo, mid, limit, start);
    collect(node * 2 + 1, mid, hi, limit, start);
  }
  return (r: TimeRange, visit: (cue: T) => void) => {
    let lo = 0;
    let hi = order.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (cues[order[mid]].start < r.end) lo = mid + 1;
      else hi = mid;
    }
    matches.length = 0;
    collect(1, 0, leaf, lo, r.start);
    if (matches.length > 1) matches.sort((a, b) => a - b);
    for (const i of matches) visit(cues[i]);
  };
}

function mapSmallEdit<T extends TimeRange>(cues: T[], ranges: TimeRange[], speed: number): T[] {
  const out: T[] = [];
  let offset = 0;
  for (const r of ranges) {
    for (const c of cues) {
      if (c.end <= r.start || c.start >= r.end) continue;
      const s = Math.max(c.start, r.start);
      const e = Math.min(c.end, r.end);
      if (e - s < 0.01) continue;
      out.push({ ...c, start: r3((s - r.start + offset) / speed), end: r3((e - r.start + offset) / speed) });
    }
    offset += r.end - r.start;
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Map source-time subtitles onto reordered, stitched ranges and adjust for speed. */
export function mapCuesToRanges<T extends TimeRange>(cues: T[], ranges: TimeRange[], speed = 1): T[] {
  if (!(speed > 0) || !cues.length || !ranges.length) return [];
  const finite = (r: TimeRange) => Number.isFinite(r.start) && Number.isFinite(r.end);
  // Keep tiny edits on the linear path; imported cues need not be sorted or disjoint.
  const indexed = ranges.length >= 8 && cues.length * ranges.length >= 65536
    && cues.every(finite) && ranges.every(finite) ? cueOverlapIndex(cues) : null;
  if (!indexed) return mapSmallEdit(cues, ranges, speed);
  const out: T[] = [];
  let offset = 0;
  for (const r of ranges) {
    const visit = (c: T) => {
      if (c.end <= r.start || c.start >= r.end) return;
      const s = Math.max(c.start, r.start);
      const e = Math.min(c.end, r.end);
      if (e - s < 0.01) return;
      out.push({ ...c, start: r3((s - r.start + offset) / speed), end: r3((e - r.start + offset) / speed) });
    };
    indexed(r, visit);
    offset += r.end - r.start;
  }
  return out.sort((a, b) => a.start - b.start);
}

// ---------------- 撤销 / 重做 ----------------

export interface History<T> {
  past: T[];
  future: T[];
}

export const HISTORY_LIMIT = 100;

export function emptyHistory<T>(): History<T> {
  return { past: [], future: [] };
}

/** 记录「改动之前」的状态；新改动会清空重做栈 */
export function pushHistory<T>(h: History<T>, before: T, limit = HISTORY_LIMIT): History<T> {
  const past = [...h.past, before];
  if (past.length > limit) past.splice(0, past.length - limit);
  return { past, future: [] };
}

export function undoHistory<T>(h: History<T>, current: T): { history: History<T>; state: T } | null {
  if (!h.past.length) return null;
  const state = h.past[h.past.length - 1];
  return { history: { past: h.past.slice(0, -1), future: [current, ...h.future] }, state };
}

export function redoHistory<T>(h: History<T>, current: T): { history: History<T>; state: T } | null {
  if (!h.future.length) return null;
  const [state, ...future] = h.future;
  return { history: { past: [...h.past, current], future }, state };
}
