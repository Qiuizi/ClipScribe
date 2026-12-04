import assert from 'node:assert/strict';
import test from 'node:test';
import { formatTimecode, parseTimecode } from '../src/shared/timecode.ts';

test('parseTimecode: seconds, mm:ss, hh:mm:ss and unit forms', () => {
  assert.equal(parseTimecode('83.5'), 83.5);
  assert.equal(parseTimecode('83'), 83);
  assert.equal(parseTimecode(' 1:23.5 '), 83.5);
  assert.equal(parseTimecode('01:23.500'), 83.5);
  assert.equal(parseTimecode('1:02:03.25'), 3723.25);
  assert.equal(parseTimecode('1h2m3.5s'), 3723.5);
  assert.equal(parseTimecode('1m23s'), 83);
  assert.equal(parseTimecode('83s'), 83);
  assert.equal(parseTimecode('1：23'), 83, 'full-width colon');
  assert.equal(parseTimecode('1,5'), 1.5, 'decimal comma');
});

test('parseTimecode: rejects nonsense instead of guessing', () => {
  for (const bad of ['', '   ', 'abc', '1:2:3:4', '1:75', '-3', '1..2', '1:', ':30', '12x']) assert.equal(parseTimecode(bad), null, JSON.stringify(bad));
});

test('formatTimecode round-trips through parseTimecode', () => {
  for (const t of [0, 0.04, 1.5, 59.999, 83.5, 3600, 3723.25]) assert.equal(parseTimecode(formatTimecode(t)), t);
  assert.equal(formatTimecode(83.5), '01:23.500');
  assert.equal(formatTimecode(3723.25), '01:02:03.250');
  assert.equal(formatTimecode(83.5, false), '01:23');
  assert.equal(formatTimecode(-1), '00:00.000');
  assert.equal(formatTimecode(Number.NaN), '00:00.000');
});
