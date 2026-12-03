/**
 * 预览代理：Chromium 播不了的素材（AVI / FLV / H.265 / MPEG-4 Part 2 …）先转成 360p H.264 + AAC 的小文件给 <video> 预览。
 * 只用于预览。转写、导出、无损导出全部仍然用原文件。
 * 缓存在 userData/cache/proxy，按「路径 + 修改时间 + 大小」命名，超过上限从最久没用的开始删。
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runFfmpegWithProgress } from './ffmpeg.js';

/** 这些容器 Chromium 直接播不了（实测见 src/shared/formats.json） */
const PROXY_CONTAINERS = new Set(['avi', 'flv', 'wmv', 'asf', 'wma', 'aiff', 'aif', 'ts', 'mts', 'm2ts', 'mpg', 'mpeg', '3gp', 'rm', 'rmvb']);
/** Chromium 能直接播的视频编码；其余（包括 H.265：要看用户电脑有没有硬解）一律走代理 */
const NATIVE_VIDEO = new Set(['h264', 'vp8', 'vp9', 'av1']);
const NATIVE_AUDIO_EXT = new Set(['mp3', 'wav', 'm4a', 'flac', 'ogg', 'opus', 'aac']);

export function needsPreviewProxy(filePath: string, videoCodec: string): boolean {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  if (PROXY_CONTAINERS.has(ext)) return true;
  if (videoCodec) return !NATIVE_VIDEO.has(videoCodec.toLowerCase());
  return !NATIVE_AUDIO_EXT.has(ext);
}

const VERSION = 'v1';
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024 * 1024;

export class ProxyService {
  private inflight = new Map<string, Promise<string>>();
  constructor(public readonly cacheDir: string, private readonly opts: { maxBytes?: number } = {}) {}

  private keyOf(file: string, hasVideo: boolean): string {
    const st = fs.statSync(file);
    return createHash('sha1').update(`${VERSION}|${hasVideo ? 'v' : 'a'}|${path.resolve(file).toLowerCase()}|${st.mtimeMs}|${st.size}`).digest('hex').slice(0, 24);
  }

  cleanTemp(): void {
    try {
      for (const n of fs.readdirSync(this.cacheDir)) if (n.startsWith('.tmp-')) fs.rmSync(path.join(this.cacheDir, n), { force: true });
    } catch {
      /* 目录还不存在 */
    }
  }

  /** 返回代理文件路径；已有缓存时直接返回 */
  ensure(ffmpegPath: string, file: string, info: { duration: number; videoCodec: string }, onProgress?: (pct: number) => void): Promise<string> {
    const hasVideo = !!info.videoCodec;
    const key = this.keyOf(file, hasVideo);
    const out = path.join(this.cacheDir, key + (hasVideo ? '.mp4' : '.m4a'));
    if (fs.existsSync(out)) {
      const now = new Date();
      try { fs.utimesSync(out, now, now); } catch { /* 只读也没关系 */ }
      return Promise.resolve(out);
    }
    const running = this.inflight.get(key);
    if (running) return running;
    const job = (async () => {
      fs.mkdirSync(this.cacheDir, { recursive: true });
      const tmp = path.join(this.cacheDir, `.tmp-${key}${path.extname(out)}`);
      const args = hasVideo
        ? ['-hide_banner', '-nostdin', '-y', '-i', file, '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn',
          '-vf', "scale=-2:'min(360,ih)',format=yuv420p", '-fps_mode', 'vfr', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30', '-g', '30',
          '-c:a', 'aac', '-b:a', '64k', '-ac', '2', '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', tmp]
        : ['-hide_banner', '-nostdin', '-y', '-i', file, '-map', '0:a:0', '-vn', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', tmp];
      try {
        await runFfmpegWithProgress(ffmpegPath, args, this.cacheDir, info.duration, onProgress);
        fs.renameSync(tmp, out);
      } catch (e) {
        fs.rmSync(tmp, { force: true });
        throw e;
      }
      this.prune([out]);
      return out;
    })().finally(() => this.inflight.delete(key));
    this.inflight.set(key, job);
    return job;
  }

  prune(keep: string[] = []): void {
    const max = this.opts.maxBytes ?? DEFAULT_MAX_BYTES;
    let entries: { p: string; size: number; used: number }[];
    try {
      entries = fs.readdirSync(this.cacheDir).filter((n) => !n.startsWith('.tmp-')).map((n) => {
        const p = path.join(this.cacheDir, n);
        const st = fs.statSync(p);
        return { p, size: st.size, used: st.mtimeMs };
      });
    } catch {
      return;
    }
    let total = entries.reduce((s, e) => s + e.size, 0);
    for (const e of entries.sort((a, b) => a.used - b.used)) {
      if (total <= max) break;
      if (keep.includes(e.p)) continue;
      fs.rmSync(e.p, { force: true });
      total -= e.size;
    }
  }

  cacheBytes(): number {
    try {
      return fs.readdirSync(this.cacheDir).reduce((s, n) => s + fs.statSync(path.join(this.cacheDir, n)).size, 0);
    } catch {
      return 0;
    }
  }
}
