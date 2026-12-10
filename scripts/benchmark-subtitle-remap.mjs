// node --import tsx scripts/benchmark-subtitle-remap.mjs
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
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
for (const [n, k] of [[600, 1], [2400, 300], [7200, 1800]]) {
  const cues = Array.from({ length: n }, (_, i) => ({ start: i * 2, end: i * 2 + 1.8, text: 'Cue ' + i }));
  const ranges = Array.from({ length: k }, (_, i) => {
    const start = (n - 2 - i * Math.floor((n - 2) / k)) * 2 + 0.3;
    return { start, end: start + 2.25 };
  });
  const speed = 1.25;
  assert.deepEqual(mapCuesToRanges(cues, ranges, speed), legacy(cues, ranges, speed));
  for (let i = 0; i < 3; i++) { legacy(cues, ranges, speed); mapCuesToRanges(cues, ranges, speed); }
  const before = [], after = [];
  const time = (fn, seq) => {
    const start = performance.now();
    for (let i = 0; i < 10; i++) fn(cues, ranges, speed);
    seq.push((performance.now() - start) / 10);
  };
  for (let i = 0; i < 9; i++) {
    if (i % 2) { time(mapCuesToRanges, after); time(legacy, before); }
    else { time(legacy, before); time(mapCuesToRanges, after); }
  }
  const median = (a) => a.sort((x, y) => x - y)[4];
  console.log(JSON.stringify({ cues: n, ranges: k, identical: true, legacyMs: +median(before).toFixed(3), newMs: +median(after).toFixed(3), speedup: +(median(before) / median(after)).toFixed(2) }));
}

