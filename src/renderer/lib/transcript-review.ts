import type { SubtitleCueDto } from '@shared/ipc';

type Timing = Pick<SubtitleCueDto, 'start' | 'end'>;
export type ReviewFlag = 'timing' | 'overlap' | 'empty';

function valid({ start, end }: Timing) {
  return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start;
}

// One index build per timing change, not per video frame. For overlaps the earlier line wins.
export function buildPlaybackIndex(cues: readonly Timing[]) {
  const ordered = cues.map((cue, index) => ({ ...cue, index })).filter(valid)
    .sort((a, b) => a.start - b.start || a.index - b.index);
  let maxEnd = -Infinity;
  const ends = ordered.map(({ end }) => (maxEnd = Math.max(maxEnd, end)));
  return (time: number): number | null => {
    if (!Number.isFinite(time)) return null;
    let lo = 0;
    let hi = ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (ends[mid] > time) hi = mid;
      else lo = mid + 1;
    }
    return ordered[lo] && ordered[lo].start <= time ? ordered[lo].index : null;
  };
}

export function findReviewFlags(cues: readonly SubtitleCueDto[]) {
  const flags = new Map<number, Set<ReviewFlag>>();
  const mark = (id: number, flag: ReviewFlag) => {
    let row = flags.get(id);
    if (!row) flags.set(id, row = new Set());
    row.add(flag);
  };
  const ordered: { index: number; start: number; end: number }[] = [];
  cues.forEach((cue, index) => {
    if (!cue.text.trim()) mark(index, 'empty');
    if (!valid(cue)) mark(index, 'timing');
    else ordered.push({ index, start: cue.start, end: cue.end });
  });
  ordered.sort((a, b) => a.start - b.start);
  let furthest: (typeof ordered)[number] | undefined;
  for (const row of ordered) {
    // Neighboring cues sharing one boundary are valid, including 1ms rounding jitter.
    if (furthest && furthest.end - row.start > 0.001) {
      mark(row.index, 'overlap');
      mark(furthest.index, 'overlap');
    }
    if (!furthest || row.end > furthest.end) furthest = row;
  }
  return flags;
}

export function buildLiteralReplacement(cues: SubtitleCueDto[], from: string, to: string) {
  let occurrences = 0;
  const examples: { index: number; before: string; after: string }[] = [];
  if (!from || from === to) return { occurrences, affected: 0, examples, cues };
  let affected = 0;
  const next = cues.map((cue, index) => {
    if (!cue.text.includes(from)) return cue;
    const parts = cue.text.split(from);
    const text = parts.join(to);
    occurrences += parts.length - 1;
    affected++;
    if (examples.length < 3) examples.push({ index, before: cue.text, after: text });
    return { ...cue, text };
  });
  return { occurrences, affected, examples, cues: occurrences ? next : cues };
}

export function splitCueAt(cues: SubtitleCueDto[], index: number, time: number, caret: number) {
  const current = cues[index];
  if (!current || !valid(current) || !Number.isFinite(time) || !Number.isInteger(caret)) return null;
  const at = Math.round(time * 1000) / 1000;
  if (at - current.start < 0.08 || current.end - at < 0.08) return null;
  const left = current.text.slice(0, caret).trimEnd();
  const right = current.text.slice(caret).trimStart();
  if (!left.trim() || !right.trim()) return null;
  if (/[\uD800-\uDBFF]$/.test(left) && /^[\uDC00-\uDFFF]/.test(right)) return null;
  return [...cues.slice(0, index), { ...current, end: at, text: left },
    { ...current, start: at, text: right }, ...cues.slice(index + 1)]
    .map((cue, i) => cue.index === i + 1 ? cue : { ...cue, index: i + 1 });
}

export function mergeCueWithNext(cues: SubtitleCueDto[], index: number) {
  const current = cues[index];
  const next = cues[index + 1];
  if (!current || !next || !valid(current) || !valid(next) || next.start < current.start) return null;
  const text = [current.text.trimEnd(), next.text.trimStart()].filter(Boolean).join('\n');
  return [...cues.slice(0, index), { ...current, end: Math.max(current.end, next.end), text },
    ...cues.slice(index + 2)].map((cue, i) => cue.index === i + 1 ? cue : { ...cue, index: i + 1 });
}

// Only the visible transcript subscribes; a playhead tick never rerenders the app shell.
export function createPlaybackClock() {
  let time = 0;
  const listeners = new Set<() => void>();
  return {
    read: () => time,
    update: (next: number) => {
      if (time === next) return;
      time = next;
      listeners.forEach((notify) => notify());
    },
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
  };
}
export type PlaybackClock = ReturnType<typeof createPlaybackClock>;
