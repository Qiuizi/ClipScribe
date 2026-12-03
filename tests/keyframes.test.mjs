import assert from 'node:assert/strict';
import test from 'node:test';
import { nextKeyframe, prevKeyframe } from '../src/shared/keyframes.ts';

const kf = [0, 2.0, 4.04, 6.0, 10.5];

test('prevKeyframe is strictly before the playhead', () => {
  assert.equal(prevKeyframe(kf, 5), 4.04);
  assert.equal(prevKeyframe(kf, 4.04), 2.0, 'standing on a keyframe jumps to the one before');
  assert.equal(prevKeyframe(kf, 4.05), 2.0, 'within eps still counts as standing on it');
  assert.equal(prevKeyframe(kf, 4.1), 4.04);
  assert.equal(prevKeyframe(kf, 100), 10.5);
  assert.equal(prevKeyframe(kf, 0), null);
  assert.equal(prevKeyframe(kf, 0.01), null);
});

test('nextKeyframe is strictly after the playhead', () => {
  assert.equal(nextKeyframe(kf, 0), 2.0);
  assert.equal(nextKeyframe(kf, 2.0), 4.04);
  assert.equal(nextKeyframe(kf, 1.99), 4.04, 'within eps counts as on the keyframe');
  assert.equal(nextKeyframe(kf, 6.5), 10.5);
  assert.equal(nextKeyframe(kf, 10.5), null);
  assert.equal(nextKeyframe(kf, -5), 0);
});

test('empty keyframe list never jumps', () => {
  assert.equal(prevKeyframe([], 3), null);
  assert.equal(nextKeyframe([], 3), null);
});

test('repeated next walks every keyframe exactly once', () => {
  const seen = [];
  let t = -1;
  for (let n = nextKeyframe(kf, t); n !== null; n = nextKeyframe(kf, n)) seen.push(n);
  assert.deepEqual(seen, kf);
});
