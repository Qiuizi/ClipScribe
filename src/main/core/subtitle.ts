import { makeSrt, srtTimestamp } from '../../shared/exportFormat.js';
/**
 * 字幕处理 —— SRT 解析、ASS 转换、样式化
 */

/** 一条字幕 */
export interface SubtitleCue {
  index: number;
  start: number;
  end: number;
  text: string;
}

/** 解析 SRT（支持 \r\n / BOM / 多行文本） */
export function parseSrt(content: string): SubtitleCue[] {
  const clean = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
  if (!clean) return [];

  const blocks = clean.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];

  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim().length > 0);
    if (lines.length === 0) continue;

    let timeLine = lines.find((l) => l.includes('-->'));
    if (!timeLine) continue;

    // 去掉序号行
    const idx = lines.indexOf(timeLine);
    if (idx > 0) lines.splice(0, idx);

    const m = timeLine.match(/([\d:.,]+)\s*-->\s*([\d:.,]+)/);
    if (!m) continue;

    const start = parseTimestamp(m[1]);
    const end = parseTimestamp(m[2]);
    if (start === null || end === null) continue;

    const text = lines.slice(1).join('\n').trim();
    if (!text) continue;

    cues.push({ index: cues.length + 1, start, end, text });
  }

  return cues;
}

function parseTimestamp(s: string): number | null {
  const t = s.trim().replace(',', '.');
  const parts = t.split(':');
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const sec = Number(parts[2]);
    if ([h, m, sec].some((n) => Number.isNaN(n))) return null;
    return h * 3600 + m * 60 + sec;
  }
  if (parts.length === 2) {
    const m = Number(parts[0]);
    const sec = Number(parts[1]);
    if ([m, sec].some((n) => Number.isNaN(n))) return null;
    return m * 60 + sec;
  }
  const sec = Number(t);
  return Number.isNaN(sec) ? null : sec;
}

/** 秒 -> SRT 时间戳 */
export const formatSrtTime = srtTimestamp;
export const toSrt = makeSrt;

export interface SubtitleStyle {
  /** 字体名 */
  fontFamily: string;
  /** 字号（基于 1080x1920 画布） */
  fontSize: number;
  /** 文字颜色，#RRGGBB */
  primaryColor: string;
  /** 描边颜色，#RRGGBB */
  outlineColor: string;
  outlineWidth: number;
  shadow: number;
  /** 字幕垂直位置：0=底部 1=顶部 */
  alignment: 'bottom' | 'top' | 'middle';
  marginV: number;
  bold: boolean;
}

/** 抖音短视频常用字幕样式（大号白字黑描边，居中偏下） */
export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = {
  fontFamily: 'Microsoft YaHei',
  fontSize: 64,
  primaryColor: '#FFFFFF',
  outlineColor: '#000000',
  outlineWidth: 4,
  shadow: 1,
  alignment: 'bottom',
  marginV: 220,
  bold: true,
};

function assColor(hex: string): string {
  // ASS 颜色格式为 &HAABBGGRR（注意是 BGR 不是 RGB）
  const h = hex.replace('#', '').padEnd(6, '0');
  const r = h.slice(0, 2);
  const g = h.slice(2, 4);
  const b = h.slice(4, 6);
  return `&H00${b}${g}${r}`.toUpperCase();
}

function assTime(sec: number): string {
  const ticks = Math.max(0, Math.round(sec * 100));
  const two = (n: number) => String(n).padStart(2, '0');
  return `${Math.floor(ticks / 360000)}:${two(Math.floor(ticks / 6000) % 60)}:${two(Math.floor(ticks / 100) % 60)}.${two(ticks % 100)}`;
}

/** 转 ASS（FFmpeg burn 字幕需要 ASS 才能精确控制样式） */
export function toAss(cues: SubtitleCue[], style: SubtitleStyle = DEFAULT_SUBTITLE_STYLE, width = 1080, height = 1920): string {
  const alignment = style.alignment === 'bottom' ? 2 : style.alignment === 'top' ? 8 : 5;
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${style.fontFamily},${style.fontSize},${assColor(style.primaryColor)},${assColor(
    style.primaryColor
  )},${assColor(style.outlineColor)},${assColor(style.outlineColor)},${style.bold ? -1 : 0},0,0,0,100,100,0,0,1,${style.outlineWidth},${
    style.shadow
  },${alignment},60,60,${style.marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const body = cues
    .map(
      (c) =>
        `Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Default,,0,0,0,,${c.text.replace(/\n/g, '\\N')}`
    )
    .join('\n');

  return header + body + '\n';
}

/** 按时间区间裁剪字幕（与视频裁剪保持同步） */
export function trimCues(cues: SubtitleCue[], start: number, end: number): SubtitleCue[] {
  return cues
    .filter((c) => c.end > start && c.start < end)
    .map((c) => ({
      ...c,
      start: Math.max(0, c.start - start),
      end: Math.max(0, Math.min(end, c.end) - start),
    }));
}
