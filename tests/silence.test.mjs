import assert from 'node:assert/strict';
import test from 'node:test';
import { initialSegments, mapCuesToRanges, effectiveRanges, removeSourceRange } from '../src/shared/edit.ts';
import { clampSilenceOptions, liveSilences, parseSilenceDetect, silenceFilter, silentSegments, splitBySilences, SILENCE_DEFAULTS, totalDuration } from '../src/shared/silence.ts';

const STDERR = `
[silencedetect @ 0000] silence_start: 1.5
[silencedetect @ 0000] silence_end: 3.2 | silence_duration: 1.7
size=N/A time=00:00:10.00 bitrate=N/A speed= 300x
[silencedetect @ 0000] silence_start: 6
[silencedetect @ 0000] silence_end: 7.25 | silence_duration: 1.25
[silencedetect @ 0000] silence_start: 9.1
`;

test('options are clamped and the filter string is built from them', () => {
  assert.deepEqual(clampSilenceOptions({}), SILENCE_DEFAULTS);
  assert.deepEqual(clampSilenceOptions({ noiseDb: -500, minDur: 0 }), { noiseDb: -90, minDur: 0.1 });
  assert.deepEqual(clampSilenceOptions({ noiseDb: 5, minDur: 999 }), { noiseDb: -10, minDur: 30 });
  assert.deepEqual(clampSilenceOptions({ noiseDb: Number.NaN, minDur: Number.NaN }), SILENCE_DEFAULTS);
  assert.equal(silenceFilter({ noiseDb: -30, minDur: 0.4 }), 'silencedetect=noise=-30dB:d=0.4');
});

test('parseSilenceDetect reads ranges and closes a trailing open silence at the duration', () => {
  assert.deepEqual(parseSilenceDetect(STDERR, 10), [
    { start: 1.5, end: 3.2 },
    { start: 6, end: 7.25 },
    { start: 9.1, end: 10 },
  ]);
  assert.deepEqual(parseSilenceDetect(STDERR, 0), [
    { start: 1.5, end: 3.2 },
    { start: 6, end: 7.25 },
  ], 'unknown duration drops the open tail');
  assert.deepEqual(parseSilenceDetect('nothing here', 5), []);
  assert.deepEqual(parseSilenceDetect('silence_start: -0.001\nsilence_end: 1.2', 5), [{ start: 0, end: 1.2 }]);
});

test('splitBySilences cuts at every start/end, producing silent + speech pieces in order', () => {
  const segs = initialSegments(10, 'a');
  let n = 0;
  const out = splitBySilences(segs, [{ start: 1.5, end: 3.2 }, { start: 6, end: 7.25 }], () => `s${++n}`);
  assert.deepEqual(out.map((s) => [s.start, s.end]), [[0, 1.5], [1.5, 3.2], [3.2, 6], [6, 7.25], [7.25, 10]]);
  assert.equal(out.length, 5);
  assert.deepEqual(silentSegments(out, [{ start: 1.5, end: 3.2 }, { start: 6, end: 7.25 }]).map((x) => x.silence), [0, 1]);
});

test('silence touching the very start or end does not leave sliver segments', () => {
  const out = splitBySilences(initialSegments(10, 'a'), [{ start: 0, end: 1 }, { start: 9, end: 10 }]);
  assert.deepEqual(out.map((s) => [s.start, s.end]), [[0, 1], [1, 9], [9, 10]]);
});

test('deleting all silences leaves the speech, and liveSilences hides what is already gone', () => {
  const silences = [{ start: 1.5, end: 3.2 }, { start: 6, end: 7.25 }];
  let segs = splitBySilences(initialSegments(10, 'a'), silences);
  assert.equal(liveSilences(segs, silences).length, 2);
  for (const r of silences) segs = removeSourceRange(segs, r.start, r.end);
  assert.equal(liveSilences(segs, silences).length, 0);
  const kept = effectiveRanges(segs, 0, 10);
  assert.ok(Math.abs(kept.reduce((a, r) => a + r.end - r.start, 0) - (10 - 1.7 - 1.25)) < 1e-6);
  assert.equal(totalDuration(silences), 1.7 + 1.25);
});

test('liveSilences follows undo/redo of the split: un-split silence is not marked', () => {
  const silences = [{ start: 1.5, end: 3.2 }];
  const whole = initialSegments(10, 'a');
  assert.equal(liveSilences(whole, silences).length, 0, 'before splitting (or after undoing it) nothing is marked');
  const split = splitBySilences(whole, silences);
  assert.equal(liveSilences(split, silences).length, 1);
  const manual = splitBySilences(split, [{ start: 2, end: 2.5 }]);
  assert.equal(liveSilences(manual, silences).length, 1, 'extra manual cuts inside the silence keep it marked');
});

test('subtitle cues are remapped onto the speech after silences are deleted', () => {
  const silences = [{ start: 2, end: 4 }];
  let segs = splitBySilences(initialSegments(10, 'a'), silences);
  segs = removeSourceRange(segs, 2, 4);
  const ranges = effectiveRanges(segs, 0, 10);
  const cues = [
    { start: 0.5, end: 1.5, text: 'before' },
    { start: 5, end: 6, text: 'after' },
    { start: 2.5, end: 3.5, text: 'inside silence' },
  ];
  const mapped = mapCuesToRanges(cues, ranges);
  const by = Object.fromEntries(mapped.map((c) => [c.text, c]));
  assert.ok(by.before && Math.abs(by.before.start - 0.5) < 1e-6);
  assert.ok(by.after && Math.abs(by.after.start - 3) < 1e-6 && Math.abs(by.after.end - 4) < 1e-6, 'shifted earlier by the 2 s of removed silence');
  assert.equal(by['inside silence'], undefined, 'cue that sat entirely in removed silence is dropped');
});
