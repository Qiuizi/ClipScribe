/**
 * 智能模式（帧精确的无损导出）。
 *
 * 普通无损只能从关键帧开始，入点会往前贴。智能模式把一段 [入点, 出点) 拆成三块：
 *   头：入点 → 下一个关键帧，重新编码（尽量沿用源的 codec / profile / level / 像素格式 / 颜色 / 帧率）
 *   中：关键帧 → 关键帧，-c copy，一个字节都不动
 *   尾：最后一个关键帧 → 出点，重新编码
 * 三块各自写成带内嵌参数集的 MPEG-TS，再用 concat 拼接；音频不拆，整段按帧边界一次重编码，所以没有接缝。
 * 只有 H.264 / H.265 8-bit 4:2:0 的 mp4 / m4v / mov / mkv 走智能模式，参数匹配不了就返回 reason，由调用方回退到普通无损。
 *
 * 帧表只用 ffmpeg 自己的 `-c copy -f framecrc`（逐包 dts / pts / 关键帧标志 / CRC），不需要 ffprobe。
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runFfmpegWithProgress } from './ffmpeg.js';

export const SMART_EXT = ['mp4', 'm4v', 'mov', 'mkv'];

export interface Packet {
  dts: number;
  pts: number;
  dur: number;
  size: number;
  crc: string;
  key: boolean;
}

export interface FrameTable {
  /** 按显示顺序排列的帧时间（秒） */
  times: number[];
  /** 每个 dts 位置的包对应的显示序号 */
  rank: number[];
  packets: Packet[];
  /** 可以当作 copy 边界的关键帧（前面没有依赖它之前帧的 open-GOP 前导帧，也没有显示在它之后的更早包） */
  usable: { dtsPos: number; rank: number }[];
  /** 所有关键帧的显示序号（升序） */
  keyRanks: number[];
  /** 关键帧总数 / 其中 open-GOP 的个数 */
  keys: number;
  openKeys: number;
  /** 一帧大约多长（秒） */
  frameDur: number;
  /** 恒定帧率：所有帧间隔都在 frameDur ±1.5 毫秒内（毫秒时间基的 mkv 把 33.33 ms 写成 33 / 34 ms 也算）。手机拍的变帧率素材不是 */
  cfr: boolean;
  /**
   * ffmpeg 给出的第一帧时间（B 帧延迟造成的几十毫秒起始偏移，如 mkv）。播放器和 ffprobe 看到的时间轴从 0 开始，
   * 所以对外（计划、字幕）用 times - origin，调 ffmpeg 时再加回来。
   */
  origin: number;
}

/** 解析 `-f framecrc` 的输出 */
export function parseFramecrc(text: string): { tb: number; packets: Packet[] } {
  const tbm = /#tb 0:\s*(\d+)\/(\d+)/.exec(text);
  const tb = tbm ? Number(tbm[1]) / Number(tbm[2]) : 0;
  const packets: Packet[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line || line[0] === '#') continue;
    const m = /^\s*0,\s*(-?\d+),\s*(-?\d+),\s*(\d+),\s*(\d+),\s*(0x[0-9a-fA-F]+)(?:,\s*F=0x([0-9a-fA-F]+))?/.exec(line);
    if (!m) continue;
    const flags = m[6] === undefined ? 1 : parseInt(m[6], 16);
    packets.push({ dts: Number(m[1]) * tb, pts: Number(m[2]) * tb, dur: Number(m[3]) * tb, size: Number(m[4]), crc: m[5].toLowerCase(), key: (flags & 1) === 1 });
  }
  return { tb, packets };
}

export function buildFrameTable(packets: Packet[]): FrameTable {
  const n = packets.length;
  const order = packets.map((_, i) => i).sort((a, b) => packets[a].pts - packets[b].pts || a - b);
  const rank = new Array<number>(n);
  order.forEach((p, r) => (rank[p] = r));
  const times = order.map((p) => packets[p].pts);
  const diffs: number[] = [];
  for (let i = 1; i < times.length; i++) diffs.push(times[i] - times[i - 1]);
  diffs.sort((a, b) => a - b);
  const frameDur = diffs.length ? diffs[Math.floor(diffs.length / 2)] || packets[0]?.dur || 1 / 30 : packets[0]?.dur || 1 / 30;
  const usable: FrameTable['usable'] = [];
  let keys = 0;
  let openKeys = 0;
  const keyRanks: number[] = [];
  let maxRankBefore = -1;
  for (let q = 0; q < n; q++) {
    if (packets[q].key) {
      keys++;
      keyRanks.push(rank[q]);
      // 在下一个关键帧之前，dts 更靠后却显示在它之前的包 = 前导帧（open GOP）
      let leading = false;
      for (let j = q + 1; j < n && !packets[j].key; j++) {
        if (rank[j] < rank[q]) {
          leading = true;
          break;
        }
      }
      if (leading) openKeys++;
      else if (maxRankBefore < rank[q]) usable.push({ dtsPos: q, rank: rank[q] });
    }
    if (rank[q] > maxRankBefore) maxRankBefore = rank[q];
  }
  const origin = times.length && times[0] > 0 && times[0] < frameDur * 1.5 ? times[0] : 0;
  keyRanks.sort((a, b) => a - b);
  const cfr = diffs.length === 0 || diffs.every((d) => Math.abs(d - frameDur) <= 0.0015);
  return { times, rank, packets, usable, keyRanks, keys, openKeys, frameDur, cfr, origin };
}

export interface SmartPart {
  kind: 'head' | 'copy' | 'tail' | 'all';
  /** 显示序号 [from, to) */
  from: number;
  to: number;
  start: number;
  end: number;
  frames: number;
  /** copy 段在 dts 顺序里的起止包序号 */
  dtsFrom?: number;
  dtsTo?: number;
  /** copy 段传给 -ss 的位置（ffmpeg 时间轴）：关键帧之后至多 0.5 秒、不超过下一个关键帧间隔的一半，容器的 seek 时间基准和帧表差几十毫秒也不会退回上一个关键帧 */
  seek?: number;
}

export interface SmartSegment {
  reqStart: number;
  reqEnd: number;
  /** 帧精确的实际入点 / 出点（出点不含） */
  start: number;
  end: number;
  frames: number;
  parts: SmartPart[];
}

/** 把一段 [S, E) 换成帧序号区间，再拆成 头 / 中 / 尾 */
export function planSmartSegment(t: FrameTable, reqStart: number, reqEnd: number): SmartSegment | null {
  const n = t.times.length;
  if (!n) return null;
  const eps = 0.001;
  // 入点：包含 S 的那一帧（时间 ≤ S 的最后一帧）；出点：第一个 ≥ E 的帧（不含）
  let iS = 0;
  for (let i = 0; i < n; i++) {
    if (t.times[i] - t.origin <= reqStart + eps) iS = i;
    else break;
  }
  let iE = n;
  for (let i = iS; i < n; i++) {
    if (t.times[i] - t.origin >= reqEnd - eps) {
      iE = i;
      break;
    }
  }
  if (iE <= iS) return null;
  const timeAt = (i: number) => (i < n ? t.times[i] : t.times[n - 1] + t.frameDur) - t.origin;
  const mk = (kind: SmartPart['kind'], from: number, to: number, extra: Partial<SmartPart> = {}): SmartPart => ({ kind, from, to, start: timeAt(from), end: timeAt(to), frames: to - from, ...extra });
  const k1 = t.usable.find((u) => u.rank >= iS);
  const k2 = [...t.usable].reverse().find((u) => u.rank <= iE);
  const parts: SmartPart[] = [];
  if (!k1 || !k2 || k2.rank <= k1.rank) {
    parts.push(mk('all', iS, iE));
  } else {
    if (k1.rank > iS) parts.push(mk('head', iS, k1.rank));
    const nk = t.keyRanks.find((r) => r > k1.rank);
    const gap = nk === undefined ? 2 : t.times[nk] - t.times[k1.rank];
    parts.push(mk('copy', k1.rank, k2.rank, { dtsFrom: k1.dtsPos, dtsTo: k2.dtsPos, seek: t.times[k1.rank] + Math.min(0.5, gap / 2) }));
    if (iE > k2.rank) parts.push(mk('tail', k2.rank, iE));
  }
  return { reqStart, reqEnd, start: timeAt(iS), end: timeAt(iE), frames: iE - iS, parts };
}

/* ---------------- 源流参数 ---------------- */

export interface SmartVideoParams {
  codec: 'h264' | 'hevc';
  profile: string;
  /** level_idc / 10（H.264）或 general_level_idc / 30（HEVC），如 3.1 */
  level: number;
  pixFmt: string;
  width: number;
  height: number;
  fps: number;
  bitrate: number;
  range?: string;
  space?: string;
  primaries?: string;
  trc?: string;
  refs: number;
  reorder: number;
  cabac: boolean;
  /** mp4 / mov 样本条目的 fourcc，如 avc1、hvc1 */
  tag?: string;
  /** 手机竖拍的显示旋转（逆时针度数，来自 displaymatrix；0 = 没有）。重编码段按存储方向编码，最后在封装时写回 */
  rotation: number;
}

export interface SmartAudioParams {
  codec: string;
  encoder: string;
  sampleRate: number;
  channels: number;
  bitrate: number;
  streams: number;
  /** 第一个音频包的时间（秒，容器时间轴）。有些手机的音频比视频晚几百毫秒才开始 */
  start: number;
}

const CHANNELS: Record<string, number> = { mono: 1, stereo: 2, '2.1': 3, '3.0': 3, '4.0': 4, quad: 4, '5.0': 5, '5.1': 6, '6.1': 7, '7.1': 8 };
const AUDIO_ENCODERS: Record<string, string> = { aac: 'aac', mp3: 'libmp3lame', opus: 'libopus', vorbis: 'libvorbis', ac3: 'ac3', eac3: 'eac3', flac: 'flac', pcm_s16le: 'pcm_s16le', pcm_s24le: 'pcm_s24le' };

export function parseAudioInfo(stderr: string): SmartAudioParams | null {
  const lines = stderr.split(/\r?\n/).filter((l) => /Stream #\d+:\d+.*: Audio:/.test(l));
  if (!lines.length) return null;
  const l = lines[0];
  const codec = /Audio:\s*([\w]+)/.exec(l)?.[1] ?? '';
  const sr = /(\d+) Hz/.exec(l);
  const ch = /Hz,\s*([^,]+),/.exec(l)?.[1].trim() ?? '';
  const br = /(\d+) kb\/s/.exec(l);
  const channels = CHANNELS[ch.replace(/\(.*\)/, '')] ?? (/(\d+) channels/.exec(ch)?.[1] ? Number(/(\d+) channels/.exec(ch)![1]) : 0);
  return { codec, encoder: AUDIO_ENCODERS[codec] ?? '', sampleRate: sr ? Number(sr[1]) : 0, channels, bitrate: br ? Number(br[1]) * 1000 : 0, streams: lines.length, start: 0 };
}

export function parseVideoInfo(stderr: string, sps: string): { params?: SmartVideoParams; reason?: string } {
  const line = stderr.split(/\r?\n/).find((l) => /Stream #\d+:\d+.*: Video:/.test(l) && !/attached pic/.test(l));
  if (!line) return { reason: '没有视频流' };
  const m = /Video:\s*(\w+)(?:\s*\(([^)]*)\))?()[^\n]*?,\s*((?:yuvj?|nv|gray|rgb|bgr|p0|gbr|argb|bgra|rgba|pal8)[a-z0-9]*)(?:\(([^)]*)\))?.*?,\s*(\d{2,5})x(\d{2,5})/.exec(line);
  if (!m) return { reason: '无法解析视频流参数' };
  const codec = m[1];
  if (codec !== 'h264' && codec !== 'hevc') return { reason: `智能模式暂只支持 H.264 / H.265，当前是 ${codec}` };
  const profileName = (m[2] || '').replace(/,.*$/, '').trim().toLowerCase();
  const pixFmt = m[4];
  if (pixFmt !== 'yuv420p' && pixFmt !== 'yuvj420p') return { reason: `像素格式 ${pixFmt}（非 8-bit 4:2:0）无法保证拼接处一致` };
  const allowed = codec === 'h264' ? ['baseline', 'constrained baseline', 'main', 'high'] : ['main'];
  if (!allowed.includes(profileName)) return { reason: `${codec === 'h264' ? 'H.264' : 'H.265'} ${m[2] || '未知'} profile 暂不支持智能模式` };
  const colorTokens = (m[5] || '').split(',').map((s) => s.trim());
  let range: string | undefined;
  let space: string | undefined;
  let primaries: string | undefined;
  let trc: string | undefined;
  for (const tk of colorTokens) {
    if (tk === 'tv' || tk === 'pc') range = tk;
    else if (/^[a-z0-9\-]+(\/[a-z0-9\-]+){0,2}$/i.test(tk) && !/progressive|top|bottom|left|right|topleft|center/.test(tk)) {
      const [a, b, c] = tk.split('/');
      space = a === 'unknown' ? undefined : a;
      primaries = b && b !== 'unknown' ? b : undefined;
      trc = c && c !== 'unknown' ? c : undefined;
    }
  }
  if (/smpte2084|arib-std-b67/.test(trc || '')) return { reason: 'HDR 素材暂不支持智能模式' };
  const fps = Number(/(\d+(?:\.\d+)?) fps/.exec(line)?.[1] ?? 0);
  const br = /(\d+) kb\/s/.exec(line);
  const num = (re: RegExp) => {
    const x = re.exec(sps);
    return x ? Number(x[1]) : NaN;
  };
  let level = NaN;
  let refs = 3;
  let reorder = 2;
  let cabac = true;
  if (codec === 'h264') {
    level = num(/level_idc\s+[01]+\s+=\s+(\d+)/) / 10;
    const r = num(/max_num_ref_frames\s+[01]+\s+=\s+(\d+)/);
    if (Number.isFinite(r)) refs = Math.max(1, Math.min(r, 6));
    const re = num(/max_num_reorder_frames\s+[01]+\s+=\s+(\d+)/);
    if (Number.isFinite(re)) reorder = re;
    const c = num(/entropy_coding_mode_flag\s+[01]+\s+=\s+(\d+)/);
    if (Number.isFinite(c)) cabac = c === 1;
  } else {
    level = num(/general_level_idc\s+[01]+\s+=\s+(\d+)/) / 30;
    const re = num(/sps_max_num_reorder_pics\[0\]\s+[01]+\s+=\s+(\d+)/);
    if (Number.isFinite(re)) reorder = re;
  }
  if (!Number.isFinite(level) || level <= 0) return { reason: '读不出源的 level' };
  const tag = /\(([\w]{4}) \/ 0x[0-9a-fA-F]+\)/.exec(line)?.[1];
  // displaymatrix 写在视频流下面（"displaymatrix: rotation of -90.00 degrees"），取视频流之后的第一条
  const after = stderr.slice(stderr.indexOf(line) + line.length);
  const nextStream = after.search(/\n\s*Stream #\d+:\d+/);
  const rotM = /displaymatrix: rotation of (-?\d+(?:\.\d+)?) degrees/.exec(nextStream >= 0 ? after.slice(0, nextStream) : after);
  const rotation = rotM ? Math.round(Number(rotM[1])) : 0;
  return {
    params: { codec, profile: profileName.replace('constrained baseline', 'baseline'), level: Math.round(level * 10) / 10, pixFmt: pixFmt === 'yuvj420p' ? 'yuvj420p' : 'yuv420p', width: Number(m[6]), height: Number(m[7]), fps, bitrate: br ? Number(br[1]) * 1000 : 0, range, space, primaries, trc, refs, reorder: Math.min(reorder, 3), cabac, tag, rotation },
  };
}

/** 头 / 尾重编码的 ffmpeg 参数（不含输入输出） */
export function videoEncodeArgs(p: SmartVideoParams): string[] {
  const levelStr = String(p.level);
  const color: string[] = [];
  if (p.range) color.push('-color_range', p.range);
  if (p.space) color.push('-colorspace', p.space);
  if (p.primaries) color.push('-color_primaries', p.primaries);
  if (p.trc) color.push('-color_trc', p.trc);
  const rate = p.bitrate > 0 ? ['-maxrate', String(Math.round(p.bitrate * 2)), '-bufsize', String(Math.round(p.bitrate * 4))] : [];
  if (p.codec === 'h264') {
    const bf = p.profile === 'baseline' ? 0 : p.reorder;
    return ['-c:v', 'libx264', '-preset', 'medium', '-crf', '15', '-profile:v', p.profile, '-level:v', levelStr, '-pix_fmt', p.pixFmt, '-refs', String(p.refs), '-bf', String(bf), '-coder', p.cabac ? '1' : '0', '-x264-params', 'keyint=infinite:min-keyint=1:scenecut=0:open-gop=0', ...rate, ...color];
  }
  return ['-c:v', 'libx265', '-preset', 'medium', '-crf', '17', '-profile:v', 'main', '-pix_fmt', p.pixFmt, '-x265-params', `keyint=-1:min-keyint=1:scenecut=0:open-gop=0:bframes=${p.reorder}:level-idc=${Math.round(p.level * 10)}:repeat-headers=1:log-level=error`, ...rate, ...color];
}

/* ---------------- 执行 ---------------- */

function capture(ffmpegPath: string, args: string[], stream: 'stdout' | 'stderr', timeoutMs = 10 * 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      p.kill('SIGKILL');
      reject(new Error('读取帧表超时'));
    }, timeoutMs);
    p.stdout!.on('data', (d) => (out += d));
    p.stderr!.on('data', (d) => {
      err += d;
      if (err.length > 8 * 1024 * 1024) err = err.slice(-4 * 1024 * 1024);
    });
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on('close', () => {
      clearTimeout(timer);
      resolve(stream === 'stdout' ? out : err);
    });
  });
}

const tableCache = new Map<string, FrameTable>();

export async function getFrameTable(ffmpegPath: string, file: string): Promise<FrameTable> {
  const st = fs.statSync(file);
  const key = `${file}|${st.mtimeMs}|${st.size}`;
  const hit = tableCache.get(key);
  if (hit) return hit;
  const out = await capture(ffmpegPath, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', file, '-map', '0:v:0', '-an', '-sn', '-dn', '-c', 'copy', '-f', 'framecrc', '-'], 'stdout');
  const t = buildFrameTable(parseFramecrc(out).packets);
  tableCache.set(key, t);
  if (tableCache.size > 8) tableCache.delete(tableCache.keys().next().value as string);
  return t;
}

let encoderCache: Map<string, Set<string>> = new Map();
async function hasEncoders(ffmpegPath: string): Promise<Set<string>> {
  const hit = encoderCache.get(ffmpegPath);
  if (hit) return hit;
  const out = await capture(ffmpegPath, ['-hide_banner', '-encoders'], 'stdout', 20_000);
  const set = new Set<string>();
  for (const l of out.split(/\r?\n/)) {
    const m = /^\s*[VAS][\w.]{5}\s+(\S+)/.exec(l);
    if (m) set.add(m[1]);
  }
  encoderCache.set(ffmpegPath, set);
  return set;
}

/** 两个大小序列是否同步变化（皮尔逊相关 ≥ 0.97；几乎没有起伏时无法区分错位，视为通过） */
export function sizesCorrelate(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  if (a.length < 3) return true;
  const mean = (x: number[]) => x.reduce((s, v) => s + v, 0) / x.length;
  const ma = mean(a);
  const mb = mean(b);
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < a.length; i++) {
    sab += (a[i] - ma) * (b[i] - mb);
    saa += (a[i] - ma) ** 2;
    sbb += (b[i] - mb) ** 2;
  }
  if (saa < (0.02 * ma) ** 2 * a.length || sbb < (0.02 * mb) ** 2 * b.length) return true;
  return sab / Math.sqrt(saa * sbb) >= 0.97;
}

/** 帧率写成分数：NTSC 的 29.97 等是 30000/1001，其余取两位小数 */
export function fpsRational(fps: number): [number, number] {
  for (const k of [24, 30, 48, 60, 120]) if (Math.abs(fps - (k * 1000) / 1001) < 0.012) return [k * 1000, 1001];
  if (Math.abs(fps - Math.round(fps)) < 0.005) return [Math.round(fps), 1];
  return [Math.round(fps * 100), 100];
}

/**
 * 头尾重编码的时间戳参数。
 * - 恒定帧率：不指定，ffmpeg 按帧率取编码时间基（和 v0.5.0 一样），时间戳落在整齐的网格上；
 * - 变帧率（手机拍的）：编码时间基 1/90000，保留每一帧原来的时间（否则会被吸附到 1/fps 网格，最多错 25 毫秒）。
 *   这样 libx264 会把 SPS 里的帧率写成 90000，所以用 h264_metadata 改回真实帧率（x265 不受影响）。
 */
export function retimingArgs(v: SmartVideoParams, cfr: boolean): { timing: string[]; timingBsf: string[] } {
  if (cfr) return { timing: [], timingBsf: [] };
  const timing = ['-enc_time_base:v', '1/90000'];
  if (v.codec !== 'h264' || !(v.fps > 0)) return { timing, timingBsf: [] };
  const [n, d] = fpsRational(v.fps);
  return { timing, timingBsf: ['-bsf:v', `h264_metadata=tick_rate=${2 * n}/${d}`] };
}

export interface SmartInfo {
  video: SmartVideoParams;
  audio: SmartAudioParams | null;
  table: FrameTable;
}

/** 能不能走智能模式；不能就给出原因（界面会原样显示） */
export async function probeSmart(ffmpegPath: string, inputPath: string): Promise<{ info?: SmartInfo; reason?: string }> {
  const ext = path.extname(inputPath).slice(1).toLowerCase();
  if (!SMART_EXT.includes(ext)) return { reason: `智能模式暂不支持 .${ext} 容器，已用普通无损（入点贴到前一个关键帧）。` };
  const head = await capture(ffmpegPath, ['-hide_banner', '-nostdin', '-i', inputPath], 'stderr', 30_000);
  const sps = await capture(ffmpegPath, ['-hide_banner', '-nostdin', '-v', 'verbose', '-i', inputPath, '-map', '0:v:0', '-c', 'copy', '-bsf:v', 'trace_headers', '-frames:v', '1', '-f', 'null', '-'], 'stderr', 30_000);
  const v = parseVideoInfo(head, sps);
  if (!v.params) return { reason: `${v.reason}，已用普通无损（入点贴到前一个关键帧）。` };
  const audio = parseAudioInfo(head);
  if (audio) {
    try {
      const a0 = parseFramecrc((await capture(ffmpegPath, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', inputPath, '-map', '0:a:0', '-c', 'copy', '-frames:a', '1', '-f', 'framecrc', '-'], 'stdout', 30_000)));
      if (a0.packets.length) audio.start = Math.max(0, a0.packets[0].pts);
    } catch {
      /* 读不到就按 0 算 */
    }
  }
  if (audio) {
    if (audio.streams > 1) return { reason: '源文件有多条音轨，智能模式只处理一条，已用普通无损（入点贴到前一个关键帧）。' };
    if (!audio.encoder) return { reason: `音频编码 ${audio.codec} 无法无缝重编，已用普通无损（入点贴到前一个关键帧）。` };
    if (!audio.sampleRate || !audio.channels) return { reason: '读不出音频参数，已用普通无损（入点贴到前一个关键帧）。' };
  }
  const enc = await hasEncoders(ffmpegPath);
  const need = v.params.codec === 'h264' ? 'libx264' : 'libx265';
  if (!enc.has(need)) return { reason: `这个 ffmpeg 没有 ${need} 编码器，已用普通无损（入点贴到前一个关键帧）。` };
  if (audio && !enc.has(audio.encoder)) return { reason: `这个 ffmpeg 没有 ${audio.encoder} 编码器，已用普通无损（入点贴到前一个关键帧）。` };
  const table = await getFrameTable(ffmpegPath, inputPath);
  if (table.times.length < 2) return { reason: '读不出视频帧表，已用普通无损（入点贴到前一个关键帧）。' };
  if (table.usable.length < 1) {
    return { reason: table.openKeys > 0 ? '源是 open-GOP（关键帧前有依赖上一组的帧），无法和重编码段拼接，已用普通无损（入点贴到前一个关键帧）。' : '源没有可用的关键帧，已用普通无损。' };
  }
  return { info: { video: v.params, audio, table } };
}

const f6 = (x: number) => x.toFixed(6);

export function audioFilter(segs: { start: number; end: number }[], ss0: number, audioStart = 0): string {
  // 区间起点早于音频的第一个包时（手机常见：音频晚几百毫秒才开始），asetpts 会把音频提前到 0，和视频错开；补一段静音把它推回原位
  const trims = segs.map((s, i) => {
    const late = audioStart - s.start;
    const delay = late > 0.0005 ? `,adelay=${Math.round(late * 1000)}:all=1` : '';
    return `[1:a:0]atrim=start=${f6(Math.max(0, s.start - ss0))}:end=${f6(Math.max(0, s.end - ss0))},asetpts=PTS-STARTPTS${delay}[a${i}]`;
  });
  if (segs.length === 1) return trims[0].replace(/\[a0\]$/, '[aout]');
  return trims.join(';') + ';' + segs.map((_, i) => `[a${i}]`).join('') + `concat=n=${segs.length}:v=0:a=1[aout]`;
}

export function smartConcatList(parts: { file: string; duration: number }[]): string {
  return parts.map((p) => `file '${p.file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'\nduration ${f6(p.duration)}`).join('\n') + '\n';
}

export interface SmartExportResult {
  filePath: string;
  bytes: number;
  ms: number;
  reencodedFrames: number;
  copiedFrames: number;
}

export async function exportSmart(
  ffmpegPath: string,
  inputPath: string,
  outputPath: string,
  ext: string,
  segments: SmartSegment[],
  info: SmartInfo,
  formatName: string,
  onProgress?: (pct: number) => void
): Promise<SmartExportResult> {
  const input = path.resolve(inputPath);
  const target = path.resolve(outputPath);
  if (input.toLowerCase() === target.toLowerCase()) throw new Error('导出位置与原片相同');
  const t0 = Date.now();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-smart-'));
  const partial = path.join(path.dirname(target), '.' + randomUUID() + '.' + ext);
  const base = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1'];
  const t = info.table;
  const enc = videoEncodeArgs(info.video);
  const { timing, timingBsf } = retimingArgs(info.video, t.cfr);
  const files: { file: string; duration: number }[] = [];
  const all = segments.flatMap((s, si) => s.parts.map((p) => ({ s, si, p })));
  const totalFrames = all.reduce((a, x) => a + x.p.frames, 0);
  let doneFrames = 0;
  let re = 0;
  let cp = 0;
  const half = t.frameDur / 2;
  const og = t.origin;
  const debug = !!process.env.CLIPSCRIBE_SMART_DEBUG;
  let lap = Date.now();
  const tick = (what: string) => {
    if (debug) console.error('[smartcut] ' + what + ' ' + (Date.now() - lap) + 'ms');
    lap = Date.now();
  };
  try {
    let idx = 0;
    for (const { p } of all) {
      const f = path.join(work, `p${String(idx++).padStart(4, '0')}_${p.kind}.ts`);
      const dur = Math.max(p.end - p.start, 0.001);
      const scale = (pct: number) => onProgress?.(Math.min(90, ((doneFrames + (p.frames * pct) / 100) / totalFrames) * 90));
      if (p.kind === 'copy') {
        // -ss 落在这个关键帧之后（见 SmartPart.seek），ffmpeg 会回退到这个关键帧本身；用包数而不是时间截断，避免 B 帧顺序影响
        const ss = p.seek ?? p.start + og + Math.min(half, 0.02);
        await runFfmpegWithProgress(ffmpegPath, [...base, '-ss', f6(ss), '-i', input, '-map', '0:v:0', '-an', '-sn', '-dn', '-c:v', 'copy', '-frames:v', String(p.frames), '-f', 'mpegts', f], work, dur, scale);
        const got = parseFramecrc(await capture(ffmpegPath, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', f, '-map', '0:v:0', '-c', 'copy', '-f', 'framecrc', '-'], 'stdout'));
        const want = t.packets.slice(p.dtsFrom!, p.dtsTo!);
        // TS 里是 Annex-B（每个包多了 AUD / 起始码，关键帧多了参数集），所以不比大小本身，而是核对：包数一致、首包是关键帧、
        // 逐包大小序列和源高度相关（从错误的关键帧开始的话，I / P / B 的大小规律会错位）
        const aligned = sizesCorrelate(got.packets.slice(1).map((g) => g.size), want.slice(1).map((w) => w.size));
        if (got.packets.length !== want.length || !got.packets[0]?.key || !aligned) {
          throw new Error(`无损段没有从预期的关键帧开始（包数 ${got.packets.length}/${want.length}，对齐 ${aligned}）`);
        }
        cp += p.frames;
      } else {
        await runFfmpegWithProgress(ffmpegPath, [...base, '-noautorotate', '-ss', f6(Math.max(0, p.start + og - half)), '-i', input, '-map', '0:v:0', '-an', '-sn', '-dn', '-fps_mode', 'passthrough', ...timing, '-frames:v', String(p.frames), ...enc, ...timingBsf, '-f', 'mpegts', f], work, dur, scale);
        re += p.frames;
      }
      doneFrames += p.frames;
      files.push({ file: f, duration: dur });
      tick(`part ${p.kind} ${p.frames} frames`);
    }
    const list = path.join(work, 'list.txt');
    fs.writeFileSync(list, smartConcatList(files), 'utf8');
    const a = info.audio;
    const ss0 = a ? Math.max(0, segments[0].start + og - 2) : 0;
    const audioArgs = a
      ? [
          '-ss', f6(ss0), '-i', input,
          '-filter_complex', audioFilter(segments.map((s) => ({ start: s.start + og, end: s.end + og })), ss0, a.start),
          '-map', '0:v:0', '-map', '[aout]',
          '-c:a', a.encoder, '-ar', String(a.sampleRate), '-ac', String(a.channels), ...(a.encoder.startsWith('pcm') || a.encoder === 'flac' ? [] : ['-b:a', String(Math.max(a.bitrate || 0, 96_000))]),
        ]
      : ['-map', '0:v:0'];
    const flags = ['mp4', 'm4v', 'mov'].includes(ext) ? ['-movflags', '+faststart'] : [];
    const tag = ['mp4', 'm4v', 'mov'].includes(ext) && info.video.tag ? ['-tag:v', info.video.tag] : [];
    const total = segments.reduce((s, x) => s + (x.end - x.start), 0);
    await runFfmpegWithProgress(
      ffmpegPath,
      [...base, ...(info.video.rotation ? ['-display_rotation:v:0', String(info.video.rotation)] : []), '-f', 'concat', '-safe', '0', '-i', list, ...audioArgs, '-c:v', 'copy', ...tag, '-sn', '-dn', ...flags, '-f', formatName, partial],
      work,
      total,
      (pct) => onProgress?.(Math.min(99, 90 + pct * 0.09))
    );
    tick('final mux (concat + audio)');
    const { size } = fs.statSync(partial);
    if (!size) throw new Error('FFmpeg 输出为空');
    await fs.promises.rename(partial, target);
    return { filePath: target, bytes: size, ms: Date.now() - t0, reencodedFrames: re, copiedFrames: cp };
  } finally {
    await fs.promises.rm(partial, { force: true });
    await fs.promises.rm(work, { recursive: true, force: true });
  }
}
