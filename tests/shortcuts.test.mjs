import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { matches, POINTER_HINTS, SHORTCUTS, shortcutGroups } from '../src/shared/shortcuts.ts';

const ev = (key, mods = {}) => ({ key, ...mods });

test('every shortcut has an id, group, label and display keys; ids are unique', () => {
  const ids = new Set();
  for (const s of SHORTCUTS) {
    assert.ok(s.id && s.group && s.label && s.keys.length, s.id);
    assert.ok(!ids.has(s.id), `duplicate id ${s.id}`);
    ids.add(s.id);
  }
});

test('no two shortcuts fire on the same key press', () => {
  const probes = [];
  const keys = ['a', 'g', 'i', 'o', 's', 'y', 'z', ' ', 'Delete', 'Backspace', 'ArrowLeft', 'ArrowRight', 'Home', 'End', '[', ']', '+', '=', '-', '_', '?', 'F1'];
  for (const key of keys)
    for (const ctrlKey of [false, true])
      for (const shiftKey of [false, true])
        for (const altKey of [false, true]) probes.push(ev(key, { ctrlKey, shiftKey, altKey }));
  for (const p of probes) {
    const hit = SHORTCUTS.filter((s) => s.match(p)).map((s) => s.id);
    // Ctrl+Shift+Z / Ctrl+Y 只触发 redo；其余按键最多一个动作
    assert.ok(hit.length <= 1, `${JSON.stringify(p)} -> ${hit.join(',')}`);
  }
});

test('actual key behaviour of the registry', () => {
  assert.ok(matches('split', ev('s')));
  assert.ok(matches('split', ev('S')));
  assert.ok(!matches('split', ev('s', { ctrlKey: true })));
  assert.ok(matches('save', ev('s', { ctrlKey: true })));
  assert.ok(matches('saveAs', ev('s', { ctrlKey: true, shiftKey: true })));
  assert.ok(matches('save', ev('s', { metaKey: true })), 'Cmd works like Ctrl');
  assert.ok(matches('undo', ev('z', { ctrlKey: true })));
  assert.ok(matches('redo', ev('z', { ctrlKey: true, shiftKey: true })));
  assert.ok(matches('redo', ev('y', { ctrlKey: true })));
  assert.ok(matches('open', ev('o', { ctrlKey: true })));
  assert.ok(matches('markOut', ev('o')), 'plain O is out-point, Ctrl+O is open');
  assert.ok(matches('prevKeyframe', ev('[')));
  assert.ok(matches('nextKeyframe', ev(']')));
  assert.ok(matches('gotoTime', ev('g')));
  assert.ok(matches('help', ev('?', { shiftKey: true })));
  assert.ok(matches('help', ev('F1')));
  assert.ok(!matches('help', ev('?', { ctrlKey: true })));
  assert.ok(matches('seekBackBig', ev('ArrowLeft', { shiftKey: true })));
  assert.ok(matches('seekBack', ev('ArrowLeft')));
  assert.ok(matches('playPause', ev(' ')));
});

test('shortcutGroups covers every shortcut exactly once', () => {
  const flat = shortcutGroups().flatMap((g) => g.items.map((i) => i.id));
  assert.deepEqual([...flat].sort(), SHORTCUTS.map((s) => s.id).sort());
  assert.ok(POINTER_HINTS.length >= 1);
});

test('the real key handlers use the registry: every shortcut id is consumed via matches(...) in the renderer', () => {
  const dir = new URL('../src/renderer/', import.meta.url);
  const files = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name)) files.push(p);
    }
  };
  walk(fileURLToPath(dir));
  const src = files.map((f) => readFileSync(f, 'utf8')).join('\n');
  for (const s of SHORTCUTS) assert.ok(new RegExp(`matches\\('${s.id}'`).test(src), `${s.id} is listed in the help dialog but no handler uses it`);
  // 反过来：处理代码里用到的 id 都存在于注册表
  const used = [...src.matchAll(/matches\('([A-Za-z]+)'/g)].map((m) => m[1]);
  for (const id of used) assert.ok(SHORTCUTS.some((s) => s.id === id), `handler uses unknown shortcut ${id}`);
});
