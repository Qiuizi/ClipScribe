import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTranscriptText } from '../src/shared/exportFormat.ts';

export function oldTxt(segments) {
  return segments.reduce((text, {text: next}) => {
    const space = /[\p{Script=Latin}\d.!?]$/u.test(text) && /^[\p{Script=Latin}\d]/u.test(next);
    return text + (space ? ' ' : '') + next;
  }, '').trim();
}
test('linear transcript export preserves spacing around Latin Unicode, emoji, Chinese, whitespace and empty cues', () => {
  const chars = ['ll', 'Yes!', '', '12', '…', '、', '汉字', 'é漢', 'e\u0301', '𐞥', '\ud807', '\udfa5', '🙂', '\n', '\r\n', '\u2028', '  ', 'Hello.\n', 'world', '.'];
  let s = 0x12345678;
  const choose = () => chars[((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) >>> 12) % chars.length];
  for (let j = 0; j < 100; j++) {
    const cues = Array.from({ length: 60 }, (_, i) => ({ start:i, end:i+1, text:choose() }));
    assert.equal(makeTranscriptText(cues), oldTxt(cues));
  }
});

