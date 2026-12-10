import test from 'node:test';
import assert from 'node:assert/strict';
import { mapCuesToRanges } from '../src/shared/edit.ts';
function legacy(cues, ranges, speed = 1) {
  const out = [], r3 = (n) => Math.round(n * 1000) / 1000;
  let offset = 0;
  for (const r of ranges) {
    for (const c of cues) {
      if (c.end <= r.start || c.start >= r.end) continue;
      const s = Math.max(c.start, r.start), e = Math.min(c.end, r.end);
      if (e - s < 0.01) continue;
      out.push({ ...c, start: r3((s - r.start + offset) / speed), end: r3((e - r.start + offset) / speed) });
    }
    offset += r.end - r.start;
  }
  return out.sort((a, b) => a.start - b.start);
}
test('indexed subtitle remap exactly preserves overlapping, unsorted and reordered edits', () => {
  let state = 11;
  const rng = () => ((state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296);
  const cues = Array.from({ length: 1050 }, (_, i) => {
    const start = Math.floor(rng() * 2000) / 10;
    return { i, start, end: start + rng() * 3, text: 'cue ' + i };
  });
  cues.splice(72, 0, { i: -1, start: -3, end: 750, text: 'long overlap' });
  cues.push({ ...cues[15], i: -2, text: 'stable tie' });
  const ranges = Array.from({ length: 96 }, () => {
    const start = Math.floor(rng() * 2000) / 10;
    return { start, end: start + rng() * 8 };
  });
  ranges.push({ start: 40, end: 40 }, { start: 30, end: 29 }, { start: 40.1, end: 40.105 });
  for (const speed of [0.25, 0.75, 1, 1.375, 4]) {
    assert.deepEqual(mapCuesToRanges(cues, ranges, speed), legacy(cues, ranges, speed));
  }
  assert.deepEqual(mapCuesToRanges(cues, ranges, 0), []);
});

