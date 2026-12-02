import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampViewStart,
  percentInView,
  timeAtRatio,
  viewSpan,
  zoomAround,
  zoomToRange,
} from '../src/shared/timelineView.ts';

test('zoom 1 maps a click ratio onto the full duration', () => {
  const duration = 60;
  const span = viewSpan(duration, 1);
  assert.equal(span, 60);
  assert.equal(clampViewStart(0, duration, 1), 0);
  const atHalf = timeAtRatio(0, span, 0.5);
  const atTen = timeAtRatio(0, span, 10 / 60);
  const atTwentySix = timeAtRatio(0, span, 26 / 60);
  assert.equal(Math.round(atHalf * 100) / 100, 30);
  assert.equal(Math.round(atTen * 100) / 100, 10);
  assert.equal(Math.round(atTwentySix * 100) / 100, 26);
  assert.equal(percentInView(0, span, 0), 0);
  assert.equal(percentInView(0, span, 60), 100);
});

test('zoom keeps the anchor time under the pointer', () => {
  const next = zoomAround(60, 1, 0, 30, 2);
  assert.equal(next.zoom, 2);
  assert.equal(next.viewStart, 15);
  const span = viewSpan(60, next.zoom);
  assert.equal(timeAtRatio(next.viewStart, span, 0.5), 30);
});

test('zoom to a 10-26s selection stays inside the source', () => {
  const view = zoomToRange(60, 10, 26);
  assert.ok(view.zoom > 1);
  const span = viewSpan(60, view.zoom);
  assert.ok(view.viewStart <= 10);
  assert.ok(view.viewStart + span >= 26);
  assert.ok(view.viewStart >= 0);
  assert.ok(view.viewStart + span <= 60 + 0.001);
});

test('view start cannot scroll past the end', () => {
  assert.equal(clampViewStart(100, 60, 2), 30);
  assert.equal(clampViewStart(-4, 60, 1), 0);
});
