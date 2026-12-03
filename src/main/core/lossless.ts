/**
 * 无损快速导出：ffmpeg -c copy，不重新编码。
 *
 * 视频只能在关键帧处开始，所以入点会吸附到「前一个关键帧」（成片会比你选的入点早一点点开始）；出点保持不变。
 * 关键帧表由 ffmpeg 自己给出（-skip_frame nokey + showinfo，只解关键帧，不需要 ffprobe）。
 * 多片段：每段先 copy 成临时文件，再用 concat demuxer 拼接。容器保持和原片一致。
 * 导出前先 planLossless() 告诉用户实际切点；字幕时间轴按对齐后的实际区间重映射。
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mapCuesToRanges } from '../../shared/edit.js';
import { runFfmpegWithProgress } from './ffmpeg.js';

export interface LosslessRange {
  start: number;
  end: number;
}

export interface LosslessSegment {
  reqStart: number;
  reqEnd: number;
  /** 对齐后的实际入点（关键帧） */
  start: number;
  end: number;
  /** 入点往前移了多少秒 */
  shift: number;
  snapped: boolean;
  /**
   * 传给 -ss 的位置：关键帧之后一点点（至多半个关键帧间隔，最多 0.5s）。
   * 各容器的时间基准和 showinfo 差几十毫秒（B 帧延迟、起始偏移），正好踩在关键帧上会退回到更早的一个关键帧。
   */
  seek: number;
}

export interface LosslessPlan {
  supported: boolean;
  reason?: string;
  /** 输出扩展名，和原片一致 */
  ext: string;
  hasVideo: boolean;
  segments: LosslessSegment[];
  /** 成片时长（秒） */
  duration: number;
  keyframes: number;
  maxShift: number;
}

/** 可以无损导出的容器（实测通过的见 src/shared/formats.json） */
export const LOSSLESS_VIDEO_EXT = ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'flv'];
export const LOSSLESS_AUDIO_EXT = ['mp3', 'm4a', 'wav', 'flac', 'ogg', 'opus', 'aac'];

const KEY_EPS = 0.002;

export function losslessExt(inputPath: string): string {
  return path.extname(inputPath).slice(1).toLowerCase();
}

/** 取不晚于 t 的最近一个关键帧；没有关键帧表或 t 之前没有关键帧时取 0 */
export function snapToKeyframe(t: number, keyframes: number[]): number {
  let best = 0;
  for (const k of keyframes) {
    if (k <= t + KEY_EPS) best = k;
    else break;
  }
  return Math.max(0, best);
}

/** 把用户选的区间换成对齐后的实际区间 */
export function planSegments(ranges: LosslessRange[], keyframes: number[], hasVideo: boolean, duration: number): LosslessSegment[] {
  const out: LosslessSegment[] = [];
  for (const r of ranges) {
    const reqStart = Math.max(0, r.start);
    const reqEnd = Math.min(duration > 0 ? duration : r.end, r.end);
    if (!(reqEnd - reqStart >= 0.05)) continue;
    const start = hasVideo && keyframes.length ? snapToKeyframe(reqStart, keyframes) : reqStart;
    const shift = Math.max(0, reqStart - start);
    let seek = start;
    if (hasVideo) {
      const next = keyframes.find((k) => k > start + 0.01);
      const gap = next === undefined ? 2 : next - start;
      seek = start + Math.min(0.5, gap / 2);
      seek = Math.min(seek, start + Math.max(0.001, (reqEnd - start) / 2));
    }
    out.push({ reqStart, reqEnd, start, end: reqEnd, shift, snapped: shift > 0.001, seek });
  }
  return out;
}

/** concat demuxer 的列表文件内容 */
export function concatListText(files: string[]): string {
  return files.map((f) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n';
}

/** 字幕按对齐后的实际区间重映射到成片时间轴（无损导出没有倍速） */
export function remapCuesToSegments<T extends { start: number; end: number }>(cues: T[], segments: Pick<LosslessSegment, 'start' | 'end'>[]): T[] {
  return mapCuesToRanges(cues, segments.map((s) => ({ start: s.start, end: s.end })), 1);
}

/** 解析 showinfo 输出：关键帧时间、文件起始时间 */
export function parseKeyframeLog(stderr: string): { keyframes: number[]; startTime: number } {
  const start = /Duration:[^\n]*?start:\s*(-?\d+(?:\.\d+)?)/.exec(stderr);
  const startTime = start ? Number(start[1]) : 0;
  const keys: number[] = [];
  // 有的解码器（如 VP9）不理会 -skip_frame，所以只认 iskey:1 的行
  for (const line of stderr.split('\n')) {
    if (!/iskey:\s*1/.test(line)) continue;
    const m = /pts_time:\s*(-?\d+(?:\.\d+)?)/.exec(line);
    if (m) keys.push(Number(m[1]));
  }
  const uniq = [...new Set(keys.map((k) => Math.round(Math.max(0, k) * 1e6) / 1e6))].sort((a, b) => a - b);
  return { keyframes: uniq, startTime };
}

const kfCache = new Map<string, number[]>();

function runCapture(ffmpegPath: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    const timer = setTimeout(() => {
      p.kill('SIGKILL');
      reject(new Error('读取关键帧超时'));
    }, timeoutMs);
    p.stderr!.on('data', (d) => {
      err += d;
      if (err.length > 64 * 1024 * 1024) err = err.slice(-32 * 1024 * 1024);
    });
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on('close', () => {
      clearTimeout(timer);
      resolve(err);
    });
  });
}

export async function getKeyframes(ffmpegPath: string, file: string): Promise<number[]> {
  const st = fs.statSync(file);
  const key = `${file}|${st.mtimeMs}|${st.size}`;
  const hit = kfCache.get(key);
  if (hit) return hit;
  const err = await runCapture(ffmpegPath, ['-hide_banner', '-nostdin', '-skip_frame', 'nokey', '-i', file, '-map', '0:v:0', '-an', '-sn', '-vf', 'showinfo', '-f', 'null', '-'], 10 * 60_000);
  const { keyframes } = parseKeyframeLog(err);
  kfCache.set(key, keyframes);
  if (kfCache.size > 16) kfCache.delete(kfCache.keys().next().value as string);
  return keyframes;
}

export interface LosslessInput {
  /** 多片段；不给则用 start/end 单段 */
  ranges?: LosslessRange[];
  start?: number;
  end?: number;
}

function rangesOf(opts: LosslessInput, duration: number): LosslessRange[] {
  if (Array.isArray(opts.ranges) && opts.ranges.length) {
    if (opts.ranges.length > 200) throw new Error('片段太多（最多 200 段）');
    for (const r of opts.ranges) if (!r || !Number.isFinite(r.start) || !Number.isFinite(r.end)) throw new Error('片段区间无效');
    return opts.ranges;
  }
  return [{ start: Math.max(0, opts.start ?? 0), end: Math.min(opts.end ?? duration, duration) }];
}

export async function planLossless(
  ffmpegPath: string,
  inputPath: string,
  info: { duration: number; videoCodec: string; hasAudio: boolean },
  opts: LosslessInput
): Promise<LosslessPlan> {
  const ext = losslessExt(inputPath);
  const hasVideo = !!info.videoCodec;
  const base: LosslessPlan = { supported: true, ext, hasVideo, segments: [], duration: 0, keyframes: 0, maxShift: 0 };
  if (!(hasVideo ? LOSSLESS_VIDEO_EXT : LOSSLESS_AUDIO_EXT).includes(ext)) {
    return { ...base, supported: false, reason: `暂不支持 .${ext} 的无损导出，请用普通导出。` };
  }
  const ranges = rangesOf(opts, info.duration);
  const keyframes = hasVideo ? await getKeyframes(ffmpegPath, inputPath) : [];
  const segments = planSegments(ranges, keyframes, hasVideo, info.duration);
  if (!segments.length) return { ...base, supported: false, reason: '没有可导出的片段。' };
  return {
    ...base,
    segments,
    keyframes: keyframes.length,
    duration: segments.reduce((s, x) => s + (x.end - x.start), 0),
    maxShift: Math.max(...segments.map((s) => s.shift)),
  };
}

function copyArgs(ext: string, hasVideo: boolean): string[] {
  const maps = hasVideo ? ['-map', '0:v:0', '-map', '0:a?'] : ['-map', '0:a:0'];
  const flags = ['mp4', 'm4v', 'mov', 'm4a'].includes(ext) ? ['-movflags', '+faststart'] : [];
  // FLAC 本身就是无损编码：-c copy 会保留旧的 STREAMINFO（时长不对），所以重新封装为 FLAC，样本逐位一致
  const codec = ext === 'flac' && !hasVideo ? ['-c:a', 'flac'] : ['-c', 'copy'];
  return [...maps, '-sn', '-dn', ...codec, ...flags];
}

export async function exportLossless(
  ffmpegPath: string,
  inputPath: string,
  outputPath: string,
  plan: LosslessPlan,
  onProgress?: (pct: number) => void
): Promise<{ filePath: string; bytes: number; ms: number }> {
  if (!plan.supported || !plan.segments.length) throw new Error(plan.reason || '没有可导出的片段');
  const input = path.resolve(inputPath);
  const target = path.resolve(outputPath);
  if (input.toLowerCase() === target.toLowerCase()) throw new Error('导出位置与原片相同');
  const t0 = Date.now();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-lossless-'));
  const partial = path.join(path.dirname(target), '.' + randomUUID() + '.' + plan.ext);
  const base = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1'];
  const n = plan.segments.length;
  try {
    const cut = async (seg: LosslessSegment, out: string, scale: (p: number) => void) => {
      // +1 毫秒：保证 -ss 落在这个关键帧上而不是更早的一个
      const ss = seg.seek ?? seg.start;
      const dur = Math.max(0.05, seg.end - ss);
      await runFfmpegWithProgress(
        ffmpegPath,
        [...base, '-ss', ss.toFixed(6), '-i', input, '-t', dur.toFixed(6), ...copyArgs(plan.ext, plan.hasVideo), '-avoid_negative_ts', 'make_zero', '-f', formatFor(plan.ext), out],
        work,
        dur,
        scale
      );
    };
    if (n === 1) {
      await cut(plan.segments[0], partial, (p) => onProgress?.(Math.min(99, p)));
    } else {
      const parts: string[] = [];
      for (let i = 0; i < n; i++) {
        const f = path.join(work, `seg${String(i).padStart(3, '0')}.${plan.ext}`);
        await cut(plan.segments[i], f, (p) => onProgress?.(Math.min(95, ((i + p / 100) / n) * 95)));
        parts.push(f);
      }
      const list = path.join(work, 'list.txt');
      fs.writeFileSync(list, concatListText(parts), 'utf8');
      const total = plan.duration;
      await runFfmpegWithProgress(
        ffmpegPath,
        [...base, '-f', 'concat', '-safe', '0', '-i', list, ...copyArgs(plan.ext, plan.hasVideo).filter((a) => a !== '-sn' && a !== '-dn'), '-f', formatFor(plan.ext), partial],
        work,
        total,
        (p) => onProgress?.(Math.min(99, 95 + p * 0.04))
      );
    }
    const { size } = fs.statSync(partial);
    if (!size) throw new Error('FFmpeg 输出为空');
    await fs.promises.rename(partial, target);
    return { filePath: target, bytes: size, ms: Date.now() - t0 };
  } finally {
    await fs.promises.rm(partial, { force: true });
    await fs.promises.rm(work, { recursive: true, force: true });
  }
}

/** ffmpeg 的 -f 名；输出到隐藏的临时文件名，扩展名也和目标一致，但显式指定更稳 */
export function formatFor(ext: string): string {
  const map: Record<string, string> = { mp4: 'mp4', m4v: 'mp4', mov: 'mov', mkv: 'matroska', webm: 'webm', avi: 'avi', flv: 'flv', mp3: 'mp3', m4a: 'ipod', wav: 'wav', flac: 'flac', ogg: 'ogg', opus: 'opus', aac: 'adts' };
  return map[ext] ?? ext;
}
