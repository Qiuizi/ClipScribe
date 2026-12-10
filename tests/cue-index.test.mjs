import assert from 'node:assert/strict';
import test from 'node:test';
import { cueDensityPath, cutLookup } from '../src/renderer/lib/cue-index.ts';

test('indexed cut containment matches linear tolerance for arbitrary cue order and nested cuts', () => {
  const ranges = [{ start: 12, end: 13 }, { start: 1, end: 10 }, { start: 2, end: 3 }, { start: 8, end: 11.9 }];
  const lookup = cutLookup(ranges);
  for (let i = 0; i < 3000; i++) {
    const cue = { start: ((i * 133) % 1401) / 100, end: ((i * 133) % 1401) / 100 + ((i * 53) % 500) / 100 };
    assert.equal(lookup(cue), ranges.some((r) => cue.start >= r.start - 0.02 && cue.end <= r.end + 0.02));
  }
  assert.equal(lookup({ start: 0.98, end: 10.02 }), true);
  assert.equal(lookup({ start: 5, end: 11.1 }), false, 'overlapping cuts are not implicitly merged');
  assert.equal(cutLookup([])({ start: 0, end: 1 }), false);
});

test('dense track retains visible subpixel marks with bounded position and complexity', () => {
  assert.equal(cueDensityPath([{ left: -1, right: 1 }, { left: 1, right: 2 }]), 'M0 0H11V6H0Z');
  assert.equal(cueDensityPath([{ left: -3, right: -1 }, { left: 100, right: 101 }]), '');
  const density = cueDensityPath(Array.from({ length: 10000 }, (_, i) => ({ left: i / 100, right: i / 100 + 0.002 })));
  assert.equal(density, 'M0 0H512V6H0Z');
});
