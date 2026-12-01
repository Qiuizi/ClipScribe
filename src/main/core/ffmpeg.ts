/**
 * FFmpeg 探测与剪辑
 *
 * 编辑模型（轻量剪辑，不做完整时间线）：
 *   - 裁剪区间 [start, end]
 *   - 画幅适配（竖屏 9:16 / 横屏 16:9 / 原始 / 1:1）+ 模糊背景填充
 *   - 变速
 *   - 音量调整 / 静音
 *   - 淡入淡出
 *   - 字幕烧录（ASS）
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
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
  /** 内联字幕数据（优先于 subtitlePath，会按裁剪区间同步） */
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
  const dur = stderr.match(/Duration:\s*(\d+):(\d+):(\d+\.\d+)/);
  const videoLine = stderr.match(/Stream #\d+:\d+.*?: Video: (\w+).*?, (\d{2,5})x(\d{2,5})/);
  const fpsM = stderr.match(/(\d+(?:\.\d+)?) fps/);
  const audioLine = stderr.match(/Stream #\d+:\d+.*?: Audio: (\w+)/);
  const brM = stderr.match(/bitrate: (\d+) kb\/s/);

  if (!videoLine && !audioLine) throw new Error('无法解码音视频文件');
  return {
    duration: dur ? Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]) : 0,
    width: videoLine ? Number(videoLine[2]) : 0,
    height: videoLine ? Number(videoLine[3]) : 0,
    fps: fpsM ? Number(fpsM[1]) : 0,
    hasAudio: !!audioLine,
    videoCodec: videoLine?.[1] || '',
    audioCodec: audioLine?.[1] || '',
    bitrate: brM ? Number(brM[1]) * 1000 : 0,
  };
}

function videoFilter(opts: ClipOptions, width: number, height: number, duration: number, subtitles: boolean) {
  const filters: string[] = [];
  if (opts.aspect !== 'origin') {
    const dims = width + ':' + height;
    if (opts.blurredBackground) {
      filters.push(`split=2[bg][fg];[bg]scale=${dims}:force_original_aspect_ratio=increase,crop=${dims},gblur=sigma=28[blur];[fg]scale=${dims}:force_original_aspect_ratio=decrease[front];[blur][front]overlay=(W-w)/2:(H-h)/2`);
    } else {
      filters.push(opts.aspect === 'square' ? `scale=${dims}:force_original_aspect_ratio=decrease,pad=${dims}:(ow-iw)/2:(oh-ih)/2`
        : `scale=${dims}:force_original_aspect_ratio=increase,crop=${dims}`);
    }
    filters.push('setsar=1');
  }
  if (opts.speed && opts.speed !== 1) filters.push('setpts=(PTS-STARTPTS)/' + opts.speed);
  if (opts.fadeIn) filters.push('fade=t=in:st=0:d=' + Math.min(duration, opts.fadeIn));
  if (opts.fadeOut) filters.push(`fade=t=out:st=${Math.max(0, duration - opts.fadeOut)}:d=${Math.min(duration, opts.fadeOut)}`);
  if (subtitles) filters.push("subtitles=track.ass:charenc=UTF-8");
  return filters.join(',');
}

/**
 * 执行剪辑渲染
 * @param onProgress 0-100
 */
export async function renderClip(
  ffmpegPath: string,
  inputPath: string,
  outputPath: string,
  opts: ClipOptions,
  onProgress?: (pct: number) => void
): Promise<{ filePath: string; bytes: number }> {
  const input = path.resolve(inputPath);
  const target = path.resolve(outputPath);
  if (input.toLowerCase() === target.toLowerCase()) throw new Error('导出位置与原片相同');
  const info = await probeMedia(ffmpegPath, input);
  if (!info.videoCodec) throw new Error('素材没有视频轨道');
  const start = Math.max(0, opts.start ?? 0);
  const end = Math.min(opts.end ?? info.duration, info.duration);
  const speed = opts.speed ?? 1;
  if (!(end > start) || !(speed >= 0.25 && speed <= 3)) throw new Error('裁剪区间或播放速度无效');
  const duration = (end - start) / speed;
  const [width, height] = opts.aspect === 'origin' ? [info.width, info.height]
    : opts.aspect === 'square' ? [1080, 1080] : opts.aspect === 'vertical' ? [1080, 1920] : [1920, 1080];
  const q = QUALITY_PRESETS[opts.quality ?? 'medium'];
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-render-'));
  const partial = path.join(path.dirname(target), '.' + randomUUID() + '.mp4');
  try {
    const assPath = path.join(work, 'track.ass');
    if (opts.subtitles?.length) {
      const cues = trimCues(opts.subtitles, start, end).map(c => ({ ...c, start: c.start / speed, end: c.end / speed }));
      fs.writeFileSync(assPath, toAss(cues, opts.subtitleStyle ?? DEFAULT_SUBTITLE_STYLE, width, height));
    } else if (opts.subtitlePath) {
      fs.copyFileSync(opts.subtitlePath, assPath);
    }
    const args = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1',
      '-ss', String(start), '-t', String(end - start), '-i', input];
    const vf = videoFilter(opts, width, height, duration, fs.existsSync(assPath));
    if (vf) args.push('-vf', vf);
    const af: string[] = [];
    if (opts.volume !== undefined && opts.volume !== 1) af.push('volume=' + opts.volume);
    if (speed !== 1) {
      if (speed < 0.5) af.push('atempo=0.5', 'atempo=' + speed * 2);
      else if (speed > 2) af.push('atempo=2', 'atempo=' + speed / 2);
      else af.push('atempo=' + speed);
    }
    if (info.hasAudio && af.length) args.push('-af', af.join(','));
    args.push('-c:v', 'libx264', '-preset', q.preset, '-crf', String(q.crf), '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', q.abr, '-movflags', '+faststart', partial);
    await new Promise<void>((resolve, reject) => {
      const proc = spawn(ffmpegPath, args, { cwd: work, windowsHide: true });
      let stderr = '';
      proc.stderr.on('data', d => { stderr = (stderr + d).slice(-1000); });
      proc.stdout.on('data', d => {
        const time = /out_time_us=(\d+)/.exec(d.toString());
        if (time) onProgress?.(Math.min(99, Number(time[1]) / (duration * 10000)));
      });
      proc.once('error', reject);
      proc.once('close', code => code === 0 ? resolve() : reject(new Error('FFmpeg 渲染失败 ' + stderr)));
    });
    const { size } = fs.statSync(partial);
    if (!size) throw new Error('FFmpeg 输出为空');
    await fs.promises.rename(partial, target);
    return { filePath: target, bytes: size };
  } finally {
    await fs.promises.rm(partial, { force: true });
    await fs.promises.rm(work, { recursive: true, force: true });
  }
}
