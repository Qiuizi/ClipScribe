import assert from 'node:assert/strict';
import test from 'node:test';
import { buildLiteralReplacement, buildPlaybackIndex, createPlaybackClock, findReviewFlags, splitCueAt, mergeCueWithNext } from '../src/renderer/lib/transcript-review.ts';

const cue = (index, start, end, text = 'Subtitle') => ({ index, start, end, text });

test('playback index handles boundaries, silence, invalid data, nested overlaps and unsorted cues', () => {
  const index = buildPlaybackIndex([
    cue(1, 40, 50), cue(2, 0, 2), cue(3, 0.5, 3), cue(4, NaN, 80), cue(5, 30, 20),
  ]);
  const cases = [[-1, null], [0, 1], [0.5, 1], [1.999, 1], [2, 2], [3, null], [40, 0], [50, null], [NaN, null]];
  for (const [time, expected] of cases) assert.equal(index(time), expected);
});

test('review highlights both overlapping cues without flagging touching or invalid ranges as overlaps', () => {
  const flags = findReviewFlags([
    cue(1, 1, 8), cue(2, 2, 3), cue(3, 4, 5, ' \n'), cue(4, 8, 9),
    cue(5, 20, 19), cue(6, 8.9995, 10), cue(7, -1, 0, ''),
  ]);
  assert.deepEqual([...flags.get(0)], ['overlap']);
  assert.deepEqual([...flags.get(1)], ['overlap']);
  assert.deepEqual([...flags.get(2)], ['empty', 'overlap']);
  assert.equal(flags.has(3), false);
  assert.deepEqual([...flags.get(4)], ['timing']);
  assert.equal(flags.has(5), false);
  assert.deepEqual([...flags.get(6)], ['empty', 'timing']);
});

test('bulk replacement is literal, shows bounded examples, keeps cue timing and shares untouched entries', () => {
  const original = [cue(10, 1, 2, '$. $. 中文'), cue(14, 2, 3, 'other'), cue(20, 3, 4, '$.')];
  const plan = buildLiteralReplacement(original, '$.', '$&还是$');
  assert.equal(plan.occurrences, 3);
  assert.equal(plan.affected, 2);
  assert.deepEqual(plan.cues, [cue(10, 1, 2, '$&还是$ $&还是$ 中文'), original[1], cue(20, 3, 4, '$&还是$')]);
  assert.equal(plan.cues[1], original[1]);
  assert.equal(original[2].text, '$.');
  assert.equal(buildLiteralReplacement(original, '', '新').cues, original);
  assert.equal(buildLiteralReplacement(original, '$.', '$.').cues, original);
  assert.equal(buildLiteralReplacement(original, '$.', '').cues[2].text, '');
  assert.equal(buildLiteralReplacement(Array(10).fill(original[0]), '$.', '晓').examples.length, 3);
});

test('split at playback time preserves bounds, indexes and Unicode', () => {
  const source = [cue(1, 1, 2, '第一句 第二句😀'), cue(2, 2, 3, '另一句')];
  assert.equal(splitCueAt(source, 0, 1.01, 3), null);
  assert.equal(splitCueAt(source, 0, 1.5, 8), null);
  const split = splitCueAt(source, 0, 1.5043, 3);
  assert.deepEqual(split, [cue(1, 1, 1.504, '第一句'), cue(2, 1.504, 2, '第二句😀'), cue(3, 2, 3, '另一句')]);
  assert.deepEqual(mergeCueWithNext(split, 0), [cue(1, 1, 2, '第一句\n第二句😀'), source[1]]);
  assert.equal(mergeCueWithNext(source, 1), null);
});

test('playhead listeners are notified only on change and can unsubscribe', () => {
  const clock = createPlaybackClock();
  const history = [];
  const stop = clock.subscribe(() => history.push(clock.read()));
  clock.update(0);
  clock.update(1);
  clock.update(1);
  clock.update(2);
  stop();
  clock.update(3);
  assert.deepEqual(history, [1, 2]);
});
