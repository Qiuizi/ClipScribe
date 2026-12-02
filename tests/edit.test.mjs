import assert from 'node:assert/strict';
import test from 'node:test';
import {
  effectiveRanges,
  emptyHistory,
  initialSegments,
  isUntouched,
  mapCuesToRanges,
  moveSegment,
  pushHistory,
  rangesDuration,
  redoHistory,
  removedRegions,
  removeSegment,
  removeSourceRange,
  splitAt,
  undoHistory,
} from '../src/shared/edit.ts';
import { addRecent, parseProject, serializeProject } from '../src/shared/project.ts';
import { parseCutSuggestions } from '../src/shared/aiCuts.ts';

let n = 0;
const id = () => 'n' + ++n;

test('split at playhead, delete middle, export ranges keep order and total', () => {
  let segs = initialSegments(60, 'a');
  assert.ok(isUntouched(segs, 60));
  segs = splitAt(segs, 10, 'b');
  segs = splitAt(segs, 20, 'c');
  assert.deepEqual(segs.map((s) => [s.id, s.start, s.end]), [['a', 0, 10], ['b', 10, 20], ['c', 20, 60]]);
  // 太靠近边界不分割
  assert.equal(splitAt(segs, 10.01, 'x'), segs);
  segs = removeSegment(segs, 'b');
  assert.ok(!isUntouched(segs, 60));
  const ranges = effectiveRanges(segs, 0, 60);
  assert.deepEqual(ranges, [{ start: 0, end: 10 }, { start: 20, end: 60 }]);
  assert.equal(rangesDuration(ranges), 50);
  assert.deepEqual(removedRegions(segs, 60), [{ start: 10, end: 20 }]);
  // 入点/出点仍然生效
  assert.deepEqual(effectiveRanges(segs, 5, 30), [{ start: 5, end: 10 }, { start: 20, end: 30 }]);
});

test('reorder segments and subtitles follow the new order', () => {
  let segs = splitAt(initialSegments(30, 'a'), 10, 'b');
  segs = moveSegment(segs, 1, 0);
  assert.deepEqual(segs.map((s) => s.id), ['b', 'a']);
  const ranges = effectiveRanges(segs, 0, 30);
  const cues = [
    { index: 1, start: 2, end: 4, text: 'first' },
    { index: 2, start: 12, end: 14, text: 'second' },
    { index: 3, start: 9, end: 11, text: 'across' },
  ];
  const mapped = mapCuesToRanges(cues, ranges);
  // b(10-30) 先播：second 在 2-4，across 的后半在 0-1；a(0-10) 接在 20 秒之后
  assert.deepEqual(
    mapped.map((c) => [c.text, c.start, c.end]),
    [['across', 0, 1], ['second', 2, 4], ['first', 22, 24], ['across', 29, 30]]
  );
  // 倍速
  assert.deepEqual(mapCuesToRanges([cues[1]], ranges, 2).map((c) => [c.start, c.end]), [[1, 2]]);
});

test('removing a subtitle sentence cuts that source range out of every segment', () => {
  let segs = initialSegments(20, 'a');
  segs = removeSourceRange(segs, 5, 8, id);
  assert.deepEqual(segs.map((s) => [s.start, s.end]), [[0, 5], [8, 20]]);
  segs = removeSourceRange(segs, 4, 9, id);
  assert.deepEqual(segs.map((s) => [s.start, s.end]), [[0, 4], [9, 20]]);
  segs = removeSourceRange(segs, 0, 4, id);
  assert.deepEqual(segs.map((s) => [s.start, s.end]), [[9, 20]]);
  assert.equal(rangesDuration(effectiveRanges(segs, 0, 20)), 11);
});

test('undo / redo history', () => {
  let h = emptyHistory();
  let cur = 1;
  h = pushHistory(h, cur); cur = 2;
  h = pushHistory(h, cur); cur = 3;
  let r = undoHistory(h, cur); h = r.history; cur = r.state;
  assert.equal(cur, 2);
  r = undoHistory(h, cur); h = r.history; cur = r.state;
  assert.equal(cur, 1);
  assert.equal(undoHistory(h, cur), null);
  r = redoHistory(h, cur); h = r.history; cur = r.state;
  assert.equal(cur, 2);
  // 新改动清空重做
  h = pushHistory(h, cur); cur = 9;
  assert.equal(redoHistory(h, cur), null);
  // 上限
  let big = emptyHistory();
  for (let i = 0; i < 150; i++) big = pushHistory(big, i, 100);
  assert.equal(big.past.length, 100);
  assert.equal(big.past[0], 50);
});

test('project file round trip and validation', () => {
  const data = {
    source: { path: 'D:\\视频\\a.mp4', duration: 60 },
    segments: [{ id: 'a', start: 0, end: 10 }, { id: 'c', start: 20, end: 60 }],
    clip: { start: 0, end: 60, aspect: 'origin', speed: 1 },
    subtitles: [{ index: 7, start: 1, end: 2, text: '你好' }],
    detail: null,
  };
  const text = serializeProject(data, new Date('2026-12-02T00:00:00Z'));
  const back = parseProject('\uFEFF' + text);
  assert.equal(back.app, 'ClipScribe');
  assert.equal(back.version, 1);
  assert.deepEqual(back.segments, data.segments);
  assert.equal(back.subtitles[0].index, 1);
  assert.equal(back.source.path, data.source.path);
  assert.throws(() => parseProject('nope'), /JSON/);
  assert.throws(() => parseProject('{"app":"x"}'), /不是 ClipScribe/);
  assert.throws(() => parseProject('{"app":"ClipScribe","version":99,"source":{"path":"a"}}'), /版本过新/);
  assert.throws(() => parseProject('{"app":"ClipScribe","version":1,"source":{}}'), /原片路径/);
  // 坏片段被过滤
  const bad = parseProject(JSON.stringify({ app: 'ClipScribe', version: 1, source: { path: 'a' }, segments: [{ id: 'x', start: 5, end: 1 }, { id: 'y', start: 0, end: 1 }] }));
  assert.deepEqual(bad.segments.map((s) => s.id), ['y']);
});

test('recent projects dedupe case-insensitively and cap', () => {
  let list = [];
  for (let i = 0; i < 10; i++) list = addRecent(list, { path: `C:\\p${i}.clipscribe`, name: 'p' + i, savedAt: i });
  assert.equal(list.length, 8);
  list = addRecent(list, { path: 'c:/P5.clipscribe', name: 'again', savedAt: 99 });
  assert.equal(list[0].name, 'again');
  assert.equal(list.filter((r) => r.path.toLowerCase().includes('p5')).length, 1);
});

test('AI cut suggestions parsing keeps only valid, unique indexes', () => {
  const valid = new Set([1, 2, 3, 4]);
  assert.deepEqual(parseCutSuggestions('{"delete":[{"index":3,"reason":"重复"},{"index":9},{"index":3},{"index":1,"reason":"口头禅"}]}', valid), [
    { index: 1, reason: '口头禅' },
    { index: 3, reason: '重复' },
  ]);
  assert.deepEqual(parseCutSuggestions('```json\n{"delete": [2]}\n```', valid), [{ index: 2, reason: '' }]);
  assert.deepEqual(parseCutSuggestions('好的：{"delete": []} 以上', valid), []);
  assert.throws(() => parseCutSuggestions('没有可删的', valid), /不是 JSON/);
  assert.throws(() => parseCutSuggestions('{"foo":1}', valid), /格式不对/);
});
