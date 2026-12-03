/**
 * 静音检测：ffmpeg silencedetect 只解码音频，不写文件。
 */
import { spawn } from 'node:child_process';
import type { TimeRange } from '../../shared/edit.js';
import { clampSilenceOptions, parseSilenceDetect, silenceFilter, type SilenceOptions } from '../../shared/silence.js';

export interface SilenceResult {
  ranges: TimeRange[];
  options: SilenceOptions;
  hasAudio: boolean;
}

export function detectSilence(ffmpegPath: string, file: string, duration: number, opts: Partial<SilenceOptions>, signal?: AbortSignal): Promise<SilenceResult> {
  const options = clampSilenceOptions(opts);
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-nostdin', '-i', file, '-map', '0:a:0?', '-vn', '-af', silenceFilter(options), '-f', 'null', '-'];
    const p = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d.toString()));
    const timer = setTimeout(() => {
      p.kill();
      reject(new Error('静音检测超时'));
    }, 10 * 60_000);
    signal?.addEventListener('abort', () => p.kill(), { once: true });
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      const hasAudio = /Stream #\d+:\d+.*: Audio:/.test(err);
      if (!hasAudio) return resolve({ ranges: [], options, hasAudio: false });
      if (code !== 0) return reject(new Error('静音检测失败：' + (err.trim().split(/\r?\n/).slice(-2).join(' ') || `ffmpeg 退出码 ${code}`)));
      resolve({ ranges: parseSilenceDetect(err, duration), options, hasAudio: true });
    });
  });
}
