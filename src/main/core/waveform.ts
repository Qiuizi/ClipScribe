/**
 * 波形峰值：用 ffmpeg 把音轨解成单声道 8 kHz 的 16 位 PCM，流式计算峰值，不落地临时文件。
 * 结果按「路径 + 修改时间 + 大小 + 桶数」缓存在内存里；任何失败（没有音轨、文件打不开、ffmpeg 出错或超时）都返回 null。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

export interface Waveform {
  /** 0..1，长度等于桶数；按整段里最大的峰值归一化，全静音时全为 0 */
  peaks: number[];
  /** 秒，按解出的采样数算 */
  duration: number;
}

export const WAVEFORM_SAMPLE_RATE = 8000;
/** 先按每 100 个采样（12.5 毫秒）取一次绝对值最大，最后再合并成目标桶数 */
const BLOCK = 100;
export const MAX_BUCKETS = 4096;

/** 一边收 PCM 一边出峰值；不需要预先知道时长 */
export class PeakAccumulator {
  private blocks: number[] = [];
  private cur = 0;
  private inBlock = 0;
  private odd: number | null = null;
  samples = 0;

  /** 喂入 s16le 数据（任意切分，奇数字节会留到下一次） */
  push(chunk: Buffer): void {
    let buf = chunk;
    if (this.odd !== null) {
      buf = Buffer.concat([Buffer.from([this.odd]), chunk]);
      this.odd = null;
    }
    const n = buf.length >> 1;
    for (let i = 0; i < n; i++) {
      const v = Math.abs(buf.readInt16LE(i * 2));
      if (v > this.cur) this.cur = v;
      if (++this.inBlock === BLOCK) {
        this.blocks.push(this.cur);
        this.cur = 0;
        this.inBlock = 0;
      }
    }
    this.samples += n;
    if (buf.length & 1) this.odd = buf[buf.length - 1];
  }

  result(buckets: number): Waveform | null {
    if (this.inBlock > 0) {
      this.blocks.push(this.cur);
      this.cur = 0;
      this.inBlock = 0;
    }
    if (!this.blocks.length) return null;
    return { peaks: bucketize(this.blocks, buckets), duration: this.samples / WAVEFORM_SAMPLE_RATE };
  }
}

/** 把任意长度的块峰值合并成 buckets 个（每个桶取范围内最大值），再归一化到 0..1 */
export function bucketize(blocks: number[], buckets: number): number[] {
  const out = new Array<number>(buckets).fill(0);
  const n = blocks.length;
  for (let b = 0; b < buckets; b++) {
    const from = Math.floor((b * n) / buckets);
    const to = Math.max(from + 1, Math.floor(((b + 1) * n) / buckets));
    let m = 0;
    for (let i = from; i < Math.min(to, n); i++) if (blocks[i] > m) m = blocks[i];
    out[b] = m;
  }
  const max = Math.max(...out);
  if (max <= 0) return out.map(() => 0);
  return out.map((v) => Math.round((v / max) * 10000) / 10000);
}

export function normalizeBuckets(buckets: unknown): number | null {
  const n = typeof buckets === 'number' ? buckets : Number(buckets);
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.min(MAX_BUCKETS, Math.floor(n));
}

const cache = new Map<string, Waveform>();
const inflight = new Map<string, Promise<Waveform | null>>();
const CACHE_MAX = 32;

export function clearWaveformCache(): void {
  cache.clear();
}

export interface WaveformOptions {
  timeoutMs?: number;
  /** 测试用：不走缓存 */
  noCache?: boolean;
}

export async function getWaveform(ffmpegPath: string, filePath: string, buckets: unknown, opts: WaveformOptions = {}): Promise<Waveform | null> {
  const n = normalizeBuckets(buckets);
  if (!n || !ffmpegPath || typeof filePath !== 'string' || !filePath) return null;
  let st: fs.Stats;
  try {
    st = fs.statSync(filePath);
    if (!st.isFile()) return null;
  } catch {
    return null;
  }
  const key = `${filePath}|${st.mtimeMs}|${st.size}|${n}`;
  if (!opts.noCache) {
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    }
    const running = inflight.get(key);
    if (running) return running;
  }
  const job = decode(ffmpegPath, filePath, n, opts.timeoutMs ?? 180_000).then((w) => {
    if (w && !opts.noCache) {
      cache.set(key, w);
      while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
    }
    return w;
  });
  if (!opts.noCache) {
    inflight.set(key, job);
    job.finally(() => inflight.delete(key)).catch(() => undefined);
  }
  return job;
}

function decode(ffmpegPath: string, filePath: string, buckets: number, timeoutMs: number): Promise<Waveform | null> {
  return new Promise((resolve) => {
    const acc = new PeakAccumulator();
    let settled = false;
    const done = (w: Waveform | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(w);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(
        ffmpegPath,
        ['-v', 'error', '-nostdin', '-i', filePath, '-vn', '-map', '0:a:0', '-ac', '1', '-ar', String(WAVEFORM_SAMPLE_RATE), '-f', 's16le', '-acodec', 'pcm_s16le', 'pipe:1'],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
      );
    } catch {
      resolve(null);
      return;
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      done(null);
    }, timeoutMs);
    child.stdout!.on('data', (c: Buffer) => acc.push(c));
    child.on('error', () => done(null));
    child.on('close', (code) => done(code === 0 ? acc.result(buckets) : null));
  });
}
