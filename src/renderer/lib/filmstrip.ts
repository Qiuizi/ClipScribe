/**
 * 波形、连续缩略图、悬停精确帧。
 * 主进程接口挂在 window.clipscribe 上（由别人实现）。这里只声明类型并调用；
 * 函数不存在、返回 null 或抛错时，缩略图和精确帧改由隐藏 video + canvas 抽帧，
 * 再失败就退回纯色块。波形没有抽帧替代，直接退回纯色块。
 */

export interface ClipScribeWaveform {
  peaks: number[];
  duration: number;
}

export interface ClipScribeThumbnailStrip {
  times: number[];
  urls: string[];
}

export interface ClipScribeBridge {
  getWaveform?: (filePath: string, buckets: number) => Promise<ClipScribeWaveform | null>;
  getThumbnails?: (
    filePath: string,
    options: { intervalSec: number; height: number },
  ) => Promise<ClipScribeThumbnailStrip | null>;
  getFrameAt?: (filePath: string, timeSec: number, height: number) => Promise<string | null>;
}

declare global {
  interface Window {
    clipscribe?: ClipScribeBridge;
  }
}

const INTERVALS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120];

/** 让一格缩略图大约 72px 宽，并收成稳定档，避免缩放时每像素都重新请求。 */
export function chooseThumbInterval(spanSec: number, trackPx: number): number {
  const raw = trackPx > 0 && spanSec > 0 ? (spanSec / trackPx) * 72 : 5;
  for (const step of INTERVALS) {
    if (step >= raw - 1e-6) return step;
  }
  return Math.max(120, Math.round(raw / 60) * 60);
}

export function chooseWaveBuckets(trackPx: number): number {
  const raw = Math.max(48, Math.min(1600, Math.round(trackPx || 48)));
  return Math.max(48, Math.round(raw / 40) * 40);
}

const waveCache = new Map<string, ClipScribeWaveform | null>();
const thumbCache = new Map<string, ClipScribeThumbnailStrip | null>();
const frameCache = new Map<string, string | null>();

function bridge(): ClipScribeBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.clipscribe;
}

export async function loadWaveform(filePath: string, buckets: number): Promise<ClipScribeWaveform | null> {
  const fn = bridge()?.getWaveform;
  if (!fn) return null;
  const key = `${filePath}|${buckets}`;
  if (waveCache.has(key)) return waveCache.get(key) ?? null;
  try {
    const res = await fn(filePath, buckets);
    const ok = !!res && Array.isArray(res.peaks) && res.peaks.length > 0;
    const value = ok ? { peaks: res!.peaks.map((n) => Math.max(0, Math.min(1, Number(n) || 0))), duration: res!.duration } : null;
    waveCache.set(key, value);
    return value;
  } catch {
    waveCache.set(key, null);
    return null;
  }
}

export async function loadThumbnailStrip(
  filePath: string,
  intervalSec: number,
  height: number,
): Promise<ClipScribeThumbnailStrip | null> {
  const fn = bridge()?.getThumbnails;
  if (!fn) return null;
  const key = `${filePath}|${intervalSec}|${height}`;
  if (thumbCache.has(key)) return thumbCache.get(key) ?? null;
  try {
    const res = await fn(filePath, { intervalSec, height });
    const ok = !!res && Array.isArray(res.times) && Array.isArray(res.urls) && res.times.length > 0 && res.urls.length > 0;
    const value = ok ? { times: res!.times, urls: res!.urls } : null;
    thumbCache.set(key, value);
    return value;
  } catch {
    thumbCache.set(key, null);
    return null;
  }
}

/** 隐藏 video 抽帧。串行队列，不挡界面；失败记入缓存，调用方改画纯色。 */
class FrameGrabber {
  private video: HTMLVideoElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private src = '';
  private ready: Promise<void> = Promise.resolve();
  private chain: Promise<void> = Promise.resolve();

  private async ensure(src: string): Promise<void> {
    if (!this.video) {
      const video = document.createElement('video');
      video.muted = true;
      video.defaultMuted = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.setAttribute('aria-hidden', 'true');
      video.style.cssText = 'position:fixed;left:-9999px;width:8px;height:8px;opacity:0;pointer-events:none';
      document.body.appendChild(video);
      this.video = video;
      this.canvas = document.createElement('canvas');
    }
    if (this.src === src) return this.ready;
    this.src = src;
    const video = this.video;
    this.ready = new Promise<void>((resolve, reject) => {
      const ok = () => {
        cleanup();
        resolve();
      };
      const bad = () => {
        cleanup();
        reject(new Error('frame grabber cannot open media'));
      };
      const cleanup = () => {
        video.removeEventListener('loadeddata', ok);
        video.removeEventListener('error', bad);
      };
      video.addEventListener('loadeddata', ok);
      video.addEventListener('error', bad);
      video.src = src;
      video.load();
    });
    return this.ready;
  }

  grab(src: string, time: number, height: number): Promise<string | null> {
    const key = `${src}|${time.toFixed(2)}|${height}`;
    if (frameCache.has(key)) return Promise.resolve(frameCache.get(key) ?? null);
    const run = this.chain.then(async () => {
      if (frameCache.has(key)) return;
      try {
        await this.ensure(src);
        const video = this.video!;
        const canvas = this.canvas!;
        const dur = Number.isFinite(video.duration) ? video.duration : 0;
        const target = Math.max(0, dur > 0.08 ? Math.min(time, dur - 0.04) : time);
        await new Promise<void>((resolve) => {
          if (video.readyState >= 2 && Math.abs(video.currentTime - target) < 0.04) {
            resolve();
            return;
          }
          const done = () => {
            video.removeEventListener('seeked', done);
            resolve();
          };
          video.addEventListener('seeked', done);
          try {
            video.currentTime = target;
          } catch {
            video.removeEventListener('seeked', done);
            resolve();
          }
        });
        if (!video.videoWidth) {
          frameCache.set(key, null);
          return;
        }
        const ratio = video.videoWidth / video.videoHeight;
        const h = Math.max(16, Math.round(height));
        const w = Math.max(16, Math.round(h * ratio));
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) {
          frameCache.set(key, null);
          return;
        }
        ctx.drawImage(video, 0, 0, w, h);
        const url = canvas.toDataURL('image/jpeg', 0.72);
        frameCache.set(key, url);
      } catch {
        frameCache.set(key, null);
      }
    });
    this.chain = run.catch(() => undefined);
    return run.then(() => frameCache.get(key) ?? null);
  }
}

const grabber = new FrameGrabber();

export function grabFrame(playableUrl: string, time: number, height: number): Promise<string | null> {
  return grabber.grab(playableUrl, time, height);
}

export async function loadFrameAt(
  filePath: string | null,
  playableUrl: string | null,
  time: number,
  height: number,
): Promise<string | null> {
  const fn = bridge()?.getFrameAt;
  if (fn && filePath) {
    try {
      const url = await fn(filePath, time, height);
      if (url) return url;
    } catch {
      /* 落到本地抽帧 */
    }
  }
  if (!playableUrl) return null;
  const cached = frameCache.get(`${playableUrl}|${time.toFixed(2)}|${height}`);
  if (cached) return cached;
  return grabber.grab(playableUrl, time, height);
}

export function nearestThumb(times: number[], urls: (string | null)[], time: number): string | null {
  let best: string | null = null;
  let bestD = Infinity;
  for (let i = 0; i < times.length; i++) {
    const url = urls[i];
    if (!url) continue;
    const d = Math.abs(times[i] - time);
    if (d < bestD) {
      bestD = d;
      best = url;
    }
  }
  return best;
}

export function gridTimes(duration: number, interval: number, viewStart: number, viewEnd: number): number[] {
  if (!(duration > 0) || !(interval > 0)) return [];
  const pad = interval;
  const from = Math.max(0, Math.floor((viewStart - pad) / interval) * interval);
  const to = Math.min(duration, viewEnd + pad);
  const times: number[] = [];
  for (let t = from; t < to - 1e-4; t += interval) {
    times.push(Math.round(t * 1000) / 1000);
    if (times.length > 80) break;
  }
  return times;
}

export function yieldToUi(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(() => resolve(), { timeout: 80 });
    } else {
      window.setTimeout(resolve, 16);
    }
  });
}
