/**
 * 快捷键注册表：键盘处理代码和应用里的「快捷键一览」都从这里取，不会各写一份。
 * - 处理代码用 matches(id, event) 判断按键；
 * - 一览界面用 SHORTCUTS 渲染（keys 是展示用的写法，match 是实际判断）。
 * 想加 / 改快捷键只改这个文件；tests/shortcuts.test.mjs 会检查没有重复绑定、每个动作都有说明。
 */

export interface KeyLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

export type ShortcutId =
  | 'save'
  | 'saveAs'
  | 'open'
  | 'undo'
  | 'redo'
  | 'split'
  | 'deleteSegment'
  | 'markIn'
  | 'markOut'
  | 'playPause'
  | 'seekBack'
  | 'seekForward'
  | 'seekBackBig'
  | 'seekForwardBig'
  | 'toStart'
  | 'toEnd'
  | 'prevKeyframe'
  | 'nextKeyframe'
  | 'gotoTime'
  | 'zoomIn'
  | 'zoomOut'
  | 'help';

export interface Shortcut {
  id: ShortcutId;
  group: '文件' | '编辑' | '播放与定位' | '时间轴' | '帮助';
  /** 展示用，可有多种写法 */
  keys: string[];
  label: string;
  match: (e: KeyLike) => boolean;
}

const mod = (e: KeyLike) => !!(e.ctrlKey || e.metaKey);
const plain = (e: KeyLike) => !mod(e) && !e.altKey;
const k = (e: KeyLike) => e.key.toLowerCase();

export const SHORTCUTS: Shortcut[] = [
  { id: 'open', group: '文件', keys: ['Ctrl + O'], label: '打开项目', match: (e) => mod(e) && !e.altKey && k(e) === 'o' },
  { id: 'save', group: '文件', keys: ['Ctrl + S'], label: '保存项目', match: (e) => mod(e) && !e.altKey && !e.shiftKey && k(e) === 's' },
  { id: 'saveAs', group: '文件', keys: ['Ctrl + Shift + S'], label: '另存为', match: (e) => mod(e) && !e.altKey && !!e.shiftKey && k(e) === 's' },
  { id: 'undo', group: '编辑', keys: ['Ctrl + Z'], label: '撤销', match: (e) => mod(e) && !e.altKey && !e.shiftKey && k(e) === 'z' },
  { id: 'redo', group: '编辑', keys: ['Ctrl + Shift + Z', 'Ctrl + Y'], label: '重做', match: (e) => mod(e) && !e.altKey && ((!!e.shiftKey && k(e) === 'z') || k(e) === 'y') },
  { id: 'split', group: '编辑', keys: ['S'], label: '在播放头处分割', match: (e) => plain(e) && !e.shiftKey && k(e) === 's' },
  { id: 'deleteSegment', group: '编辑', keys: ['Delete', 'Backspace'], label: '删除选中的片段', match: (e) => plain(e) && (e.key === 'Delete' || e.key === 'Backspace') },
  { id: 'markIn', group: '播放与定位', keys: ['I'], label: '把播放头设为入点', match: (e) => plain(e) && k(e) === 'i' },
  { id: 'markOut', group: '播放与定位', keys: ['O'], label: '把播放头设为出点', match: (e) => plain(e) && k(e) === 'o' },
  { id: 'playPause', group: '播放与定位', keys: ['空格'], label: '播放 / 暂停', match: (e) => plain(e) && e.key === ' ' },
  { id: 'seekBack', group: '播放与定位', keys: ['←'], label: '后退 0.5 秒', match: (e) => plain(e) && !e.shiftKey && e.key === 'ArrowLeft' },
  { id: 'seekForward', group: '播放与定位', keys: ['→'], label: '前进 0.5 秒', match: (e) => plain(e) && !e.shiftKey && e.key === 'ArrowRight' },
  { id: 'seekBackBig', group: '播放与定位', keys: ['Shift + ←'], label: '后退 5 秒', match: (e) => plain(e) && !!e.shiftKey && e.key === 'ArrowLeft' },
  { id: 'seekForwardBig', group: '播放与定位', keys: ['Shift + →'], label: '前进 5 秒', match: (e) => plain(e) && !!e.shiftKey && e.key === 'ArrowRight' },
  { id: 'toStart', group: '播放与定位', keys: ['Home'], label: '到开头', match: (e) => plain(e) && e.key === 'Home' },
  { id: 'toEnd', group: '播放与定位', keys: ['End'], label: '到结尾', match: (e) => plain(e) && e.key === 'End' },
  { id: 'prevKeyframe', group: '播放与定位', keys: ['['], label: '跳到上一个关键帧', match: (e) => plain(e) && e.key === '[' },
  { id: 'nextKeyframe', group: '播放与定位', keys: [']'], label: '跳到下一个关键帧', match: (e) => plain(e) && e.key === ']' },
  { id: 'gotoTime', group: '播放与定位', keys: ['G'], label: '输入时间并跳转', match: (e) => plain(e) && !e.shiftKey && k(e) === 'g' },
  { id: 'zoomIn', group: '时间轴', keys: ['+', '='], label: '放大时间轴', match: (e) => plain(e) && (e.key === '+' || e.key === '=') },
  { id: 'zoomOut', group: '时间轴', keys: ['−', '-'], label: '缩小时间轴', match: (e) => plain(e) && (e.key === '-' || e.key === '_') },
  { id: 'help', group: '帮助', keys: ['?', 'F1'], label: '打开 / 关闭这个快捷键一览', match: (e) => (!mod(e) && !e.altKey && e.key === '?') || e.key === 'F1' },
];

/** 鼠标操作不是按键，单独列在一览底部 */
export const POINTER_HINTS: { keys: string; label: string }[] = [{ keys: '滚轮', label: '以指针为中心缩放时间轴' }];

export function matches(id: ShortcutId, e: KeyLike): boolean {
  const s = SHORTCUTS.find((x) => x.id === id);
  return !!s && s.match(e);
}

export function shortcutGroups(): { group: Shortcut['group']; items: Shortcut[] }[] {
  const order: Shortcut['group'][] = ['文件', '编辑', '播放与定位', '时间轴', '帮助'];
  return order.map((group) => ({ group, items: SHORTCUTS.filter((s) => s.group === group) }));
}
