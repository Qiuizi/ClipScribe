/**
 * FFmpeg 探测与剪辑（MP4 视频 + MP3 / M4A / WAV 音频）
 *
 * 编辑模型（轻量剪辑，单素材）：
 *   - 裁剪区间 [start, end]，或按顺序拼接的多个片段 ranges
 *   - 画幅适配（竖屏 9:16 / 横屏 16:9 / 原始 / 1:1）+ 模糊背景填充
 *   - 变速（0.25x - 3x）
 *   - 音量调整 / 静音
 *   - 淡入淡出（视频）
 *   - 字幕烧录（ASS）
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { AudioExportPreset } from '../../shared/ipc.js';
import { mapCuesToRanges } from '../../shared/edit.js';
import { trimCues, toAss, DEFAULT_SUBTITLE_STYLE, type SubtitleCue, type SubtitleStyle } from './subtitle.js';

export interface MediaInfo {
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  videoCodec: string;
  audioCodec: string;
  bitrate: number;
}

export type AspectMode = 'origin' | 'vertical' | 'horizontal' | 'square';

export interface ClipOptions {
  /** 入点（秒） */
  start?: number;
  /** 出点（秒），缺省到片尾 */
  end?: number;
  /** 多片段：按顺序拼接的原片区间；有两段及以上时用 concat 拼接 */
  ranges?: { start: number; end: number }[];
  aspect: AspectMode;
  /** 竖屏/方图时是否用模糊背景填充而非裁切 */
  blurredBackground?: boolean;
  /** 播放速度倍率，1 = 原速 */
  speed?: number;
  /** 音量倍率，0 = 静音 */
  volume?: number;
  fadeIn?: number;
  fadeOut?: number;
  /** ASS 字幕文件绝对路径 */
  subtitlePath?: string;
  /** 内联字幕数据（优先于 subtitlePath，会按裁剪区间与倍速同步） */
  subtitles?: SubtitleCue[];
  subtitleStyle?: SubtitleStyle;
  /** 目标码率预设 */
  quality?: 'high' | 'medium' | 'low';
}

const QUALITY_PRESETS: Record<NonNullable<ClipOptions['quality']>, { crf: number; preset: string; abr: string }> = {
  high: { crf: 18, preset: 'slow', abr: '192k' },
  medium: { crf: 22, preset: 'medium', abr: '128k' },
  low: { crf: 26, preset: 'veryfast', abr: '96k' },
};

const AUDIO_CODEC_PRESETS: Record<AudioExportPreset, (abr: string) => string[]> = {
  mp3: (abr) => ['-c:a', 'libmp3lame', '-b:a', abr],
  m4a: (abr) => ['-c:a', 'aac', '-b:a', abr, '-movflags', '+faststart'],
  wav: () => ['-c:a', 'pcm_s16le'],
};

function run(cmd: string, args: string[], onLine?: (l: string) => void): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (d) => {
      const s = d.toString();
      stderr += s;
      if (onLine) for (const line of s.split(/\r?\n/)) if (line.trim()) onLine(line);
    });
    proc.on('error', reject);
    proc.on('close', (code) => resolve({ code: code ?? -1, stderr }));
  });
}

/** 用 ffmpeg -i 解析媒体信息（无需 ffprobe） */
export async function probeMedia(ffmpegPath: string, filePath: string): Promise<MediaInfo> {
  const { stderr } = await run(ffmpegPath, ['-hide_banner', '-i', filePath]);
  const lines = stderr.split(/\r?\n/);
  const dur = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);

  let videoMatch: RegExpMatchArray | null = null;
  let videoLineText = '';
  let audioMatch: RegExpMatchArray | null = null;
  for (const line of lines) {
    if (!videoMatch && !/\(attached pic\)/i.test(line)) {
      const vm = line.match(/Stream #\d+:\d+.*?: Video: (\w+).*?, (\d{2,5})x(\d{2,5})/);
      if (vm) {
        videoMatch = vm;
        videoLineText = line;
      }
    }
    if (!audioMatch) {
      const am = line.match(/Stream #\d+:\d+.*?: Audio: (\w+)/);
      if (am) audioMatch = am;
    }
  }

  const fpsM = (videoLineText || stderr).match(/(\d+(?:\.\d+)?) fps/);
  const brM = stderr.match(/bitrate: (\d+) kb\/s/);

  if (!videoMatch && !audioMatch) throw new Error('无法解码音视频文件');
  return {
    duration: dur ? Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]) : 0,
    width: videoMatch ? Number(videoMatch[2]) : 0,
    height: videoMatch ? Number(videoMatch[3]) : 0,
    fps: fpsM ? Number(fpsM[1]) : 0,
    hasAudio: !!audioMatch,
    videoCodec: videoMatch?.[1] || '',
    audioCodec: audioMatch?.[1] || '',
    bitrate: brM ? Number(brM[1]) * 1000 : 0,
  };
}

function parseOutTimeSeconds(record: Record<string, string>): number | null {
  for (const key of ['out_time_us', 'out_time_ms'] as const) {
    const raw = record[key];
    if (raw && raw !== 'N/A') {
      const us = Number(raw);
      if (Number.isFinite(us) && us >= 0) return us / 1_000_000;
    }
  }
  const timeStr = record.out_time;
  if (timeStr && timeStr !== 'N/A' && !timeStr.startsWith('-')) {
    const m = timeStr.match(/^(\d+):(\d+):(\d+(?:\.\d+)?)$/);
    if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  }
  return null;
}

/**
 * 按完整记录读取 FFmpeg `-progress pipe:1` 输出，容忍任意位置的分块边界。
 */
export function createFfmpegProgressParser(
  expectedDuration: number,
  onProgress?: (pct: number, outSeconds: number) => void
) {
  let buffer = '';
  let record: Record<string, string> = {};

  const consumeLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line) return;
    const eq = line.indexOf('=');
    if (eq <= 0) return;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    record[key] = val;
    if (key === 'progress') {
      const outSeconds = parseOutTimeSeconds(record);
      if (outSeconds !== null && expectedDuration > 0) {
        const pct = Math.min(99, Math.max(0, (outSeconds / expectedDuration) * 100));
        onProgress?.(pct, outSeconds);
      }
      record = {};
    }
  };

  return {
    push(chunk: string | Buffer) {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      const parts = buffer.split(/\r?\n/);
      buffer = parts.pop() ?? '';
      for (const line of parts) consumeLine(line);
    },
    flush() {
      if (buffer.trim()) {
        consumeLine(buffer);
        buffer = '';
      }
    },
  };
}

function buildAudioFilters(speed: number, volume?: number): string[] {
  const af: string[] = [];
  if (volume !== undefined && volume !== 1) af.push('volume=' + volume);
  if (speed !== 1) {
    if (speed < 0.5) af.push('atempo=0.5', 'atempo=' + speed * 2);
    else if (speed > 2) af.push('atempo=2', 'atempo=' + speed / 2);
    else af.push('atempo=' + speed);
  }
  return af;
}

async function prepareClip(ffmpegPath: string, inputPath: string, outputPath: string, opts: ClipOptions) {
  const input = path.resolve(inputPath);
  const target = path.resolve(outputPath);
  if (input.toLowerCase() === target.toLowerCase()) throw new Error('导出位置与原片相同');
  const info = await probeMedia(ffmpegPath, input);
  const ranges = normalizeRanges(opts.ranges, info.duration);
  const start = ranges ? ranges[0].start : Math.max(0, opts.start ?? 0);
  const end = ranges ? ranges[ranges.length - 1].end : Math.min(opts.end ?? info.duration, info.duration);
  const speed = opts.speed ?? 1;
  const volume = opts.volume ?? 1;
  if (!(end > start || ranges) || !(speed >= 0.25 && speed <= 3) || !Number.isFinite(volume) || volume < 0) {
    throw new Error('裁剪区间、播放速度或音量无效');
  }
  const total = ranges ? ranges.reduce((sum, r) => sum + r.end - r.start, 0) : end - start;
  const duration = total / speed;
  const q = QUALITY_PRESETS[opts.quality ?? 'medium'];
  // 只有一段时退回单区间的快速路径
  const multi = ranges && ranges.length > 1 ? ranges : null;
  return { input, target, info, start: multi ? 0 : start, end: multi ? info.duration : end, ranges: multi, speed, volume, duration, q };
}

/** 校验并裁到素材时长内；没有或无效返回 null。单段时也返回（调用方据此取 start/end） */
export function normalizeRanges(ranges: ClipOptions['ranges'], duration: number): { start: number; end: number }[] | null {
  if (!Array.isArray(ranges) || !ranges.length) return null;
  if (ranges.length > 200) throw new Error('片段太多（最多 200 段）');
  const out: { start: number; end: number }[] = [];
  for (const r of ranges) {
    if (!r || !Number.isFinite(r.start) || !Number.isFinite(r.end)) throw new Error('片段区间无效');
    const a = Math.max(0, r.start);
    const b = Math.min(duration, r.end);
    if (b - a >= 0.05) out.push({ start: a, end: b });
  }
  if (!out.length) throw new Error('没有可导出的片段');
  return out;
}

/** 多片段：每段 trim / atrim 后 concat，输出 [vc] / [ac] */
export function concatGraph(ranges: { start: number; end: number }[], video: boolean, audio: boolean): string {
  const parts: string[] = [];
  const inputs: string[] = [];
  ranges.forEach((r, i) => {
    const a = r.start.toFixed(3);
    const b = r.end.toFixed(3);
    if (video) parts.push(`[0:v]trim=start=${a}:end=${b},setpts=PTS-STARTPTS[v${i}]`);
    if (audio) parts.push(`[0:a]atrim=start=${a}:end=${b},asetpts=PTS-STARTPTS[a${i}]`);
    inputs.push((video ? `[v${i}]` : '') + (audio ? `[a${i}]` : ''));
  });
  parts.push(`${inputs.join('')}concat=n=${ranges.length}:v=${video ? 1 : 0}:a=${audio ? 1 : 0}${video ? '[vc]' : ''}${audio ? '[ac]' : ''}`);
  return parts.join(';');
}

export function runFfmpegWithProgress(
  ffmpegPath: string,
  args: string[],
  cwd: string,
  duration: number,
  onProgress?: (pct: number) => void
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { cwd, windowsHide: true });
    let stderr = '';
    const parser = createFfmpegProgressParser(duration, (pct) => onProgress?.(pct));
    proc.stderr.on('data', (d) => {
      stderr = (stderr + d).slice(-1000);
    });
    proc.stdout.on('data', (d) => parser.push(d));
    proc.once('error', reject);
    proc.once('close', (code) => {
      parser.flush();
      if (code === 0) resolve();
      else reject(new Error('FFmpeg 渲染失败 ' + stderr));
    });
  });
}

function videoFilter(
  opts: ClipOptions,
  width: number,
  height: number,
  sourceWidth: number,
  sourceHeight: number,
  duration: number,
  subtitles: boolean
) {
  const filters: string[] = [];
  if (opts.aspect !== 'origin') {
    const dims = width + ':' + height;
    if (opts.blurredBackground) {
      filters.push(
        `split=2[bg][fg];[bg]scale=${dims}:force_original_aspect_ratio=increase,crop=${dims},gblur=sigma=28[blur];[fg]scale=${dims}:force_original_aspect_ratio=decrease[front];[blur][front]overlay=(W-w)/2:(H-h)/2`
      );
    } else {
      filters.push(
        opts.aspect === 'square'
          ? `scale=${dims}:force_original_aspect_ratio=decrease,pad=${dims}:(ow-iw)/2:(oh-ih)/2`
          : `scale=${dims}:force_original_aspect_ratio=increase,crop=${dims}`
      );
    }
    filters.push('setsar=1');
  } else if (sourceWidth % 2 !== 0 || sourceHeight % 2 !== 0) {
    filters.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
  }
  if (opts.speed && opts.speed !== 1) filters.push('setpts=(PTS-STARTPTS)/' + opts.speed);
  if (opts.fadeIn) filters.push('fade=t=in:st=0:d=' + Math.min(duration, opts.fadeIn));
  if (opts.fadeOut) filters.push(`fade=t=out:st=${Math.max(0, duration - opts.fadeOut)}:d=${Math.min(duration, opts.fadeOut)}`);
  if (subtitles) filters.push('subtitles=track.ass:charenc=UTF-8');
  return filters.join(',');
}

/**
 * 执行视频剪辑渲染（MP4: H.264，有声源附 AAC 音轨）
 * @param onProgress 0-99（写盘提交后由调用方置 100）
 */
export async function renderClip(
  ffmpegPath: string,
  inputPath: string,
  outputPath: string,
  opts: ClipOptions,
  onProgress?: (pct: number) => void
): Promise<{ filePath: string; bytes: number }> {
  const { input, target, info, start, end, ranges, speed, volume, duration, q } = await prepareClip(
    ffmpegPath,
    inputPath,
    outputPath,
    opts
  );
  if (!info.videoCodec) throw new Error('素材没有视频轨道');
  const [width, height] =
    opts.aspect === 'origin'
      ? [info.width - (info.width % 2), info.height - (info.height % 2)]
      : opts.aspect === 'square'
        ? [1080, 1080]
        : opts.aspect === 'vertical'
          ? [1080, 1920]
          : [1920, 1080];

  fs.mkdirSync(path.dirname(target), { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-render-'));
  const partial = path.join(path.dirname(target), '.' + randomUUID() + '.mp4');
  try {
    const assPath = path.join(work, 'track.ass');
    if (opts.subtitles?.length) {
      const cues = ranges ? mapCuesToRanges(opts.subtitles, ranges, speed) : trimCues(opts.subtitles, start, end, speed);
      fs.writeFileSync(assPath, toAss(cues, opts.subtitleStyle ?? DEFAULT_SUBTITLE_STYLE, width, height));
    } else if (opts.subtitlePath) {
      fs.copyFileSync(opts.subtitlePath, assPath);
    }
    const args = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1'];
    const vf = videoFilter(opts, width, height, info.width, info.height, duration, fs.existsSync(assPath));
    const af = buildAudioFilters(speed, volume);
    if (ranges) {
      args.push('-i', input);
      let graph = concatGraph(ranges, true, info.hasAudio);
      graph += `;[vc]${vf || 'null'}[vout]`;
      if (info.hasAudio) graph += `;[ac]${af.length ? af.join(',') : 'anull'}[aout]`;
      args.push('-filter_complex', graph, '-map', '[vout]');
      if (info.hasAudio) args.push('-map', '[aout]', '-c:a', 'aac', '-b:a', q.abr);
      else args.push('-an');
    } else {
      args.push('-ss', String(start), '-t', String(end - start), '-i', input);
      if (vf) args.push('-vf', vf);
      if (info.hasAudio) {
        if (af.length) args.push('-af', af.join(','));
        args.push('-c:a', 'aac', '-b:a', q.abr);
      } else {
        args.push('-an');
      }
    }
    args.push('-c:v', 'libx264', '-preset', q.preset, '-crf', String(q.crf), '-pix_fmt', 'yuv420p', '-movflags', '+faststart', partial);

    await runFfmpegWithProgress(ffmpegPath, args, work, duration, onProgress);
    const { size } = fs.statSync(partial);
    if (!size) throw new Error('FFmpeg 输出为空');
    await fs.promises.rename(partial, target);
    return { filePath: target, bytes: size };
  } finally {
    await fs.promises.rm(partial, { force: true });
    await fs.promises.rm(work, { recursive: true, force: true });
  }
}

/**
 * 执行纯音频剪辑导出（MP3 / M4A AAC / WAV PCM 16 位）
 */
export async function renderAudio(
  ffmpegPath: string,
  inputPath: string,
  outputPath: string,
  preset: AudioExportPreset,
  opts: ClipOptions,
  onProgress?: (pct: number) => void
): Promise<{ filePath: string; bytes: number }> {
  if (!Object.hasOwn(AUDIO_CODEC_PRESETS, preset)) throw new Error(`不支持的音频预设：${preset}`);
  const { input, target, info, start, end, ranges, speed, volume, duration, q } = await prepareClip(
    ffmpegPath,
    inputPath,
    outputPath,
    opts
  );
  if (!info.hasAudio) throw new Error('素材没有音频轨道');

  fs.mkdirSync(path.dirname(target), { recursive: true });
  const partial = path.join(path.dirname(target), '.' + randomUUID() + '.' + preset);
  try {
    const args = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1'];
    const af = buildAudioFilters(speed, volume);
    if (ranges) {
      args.push('-i', input, '-vn', '-sn', '-dn');
      args.push('-filter_complex', `${concatGraph(ranges, false, true)};[ac]${af.length ? af.join(',') : 'anull'}[aout]`, '-map', '[aout]');
    } else {
      args.push('-ss', String(start), '-t', String(end - start), '-i', input, '-vn', '-sn', '-dn');
      if (af.length) args.push('-af', af.join(','));
    }
    args.push(...AUDIO_CODEC_PRESETS[preset](q.abr), partial);

    await runFfmpegWithProgress(ffmpegPath, args, path.dirname(target), duration, onProgress);
    const { size } = fs.statSync(partial);
    if (!size) throw new Error('FFmpeg 输出为空');
    await fs.promises.rename(partial, target);
    return { filePath: target, bytes: size };
  } finally {
    await fs.promises.rm(partial, { force: true });
  }
}
