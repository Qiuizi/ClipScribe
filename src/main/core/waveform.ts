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
  // Int16 magnitudes fit in an unsigned 16-bit slot, including abs(-32768).
  private readonly blocks: Uint16Array[] = [];
  private blockCount = 0;
  private cur = 0;
  private inBlock = 0;
  private odd: number | null = null;
  samples = 0;

  private append(value: number): void {
    const i = this.blockCount++;
    const page = i >>> 12;
    const slab = (this.blocks[page] ??= new Uint16Array(4096));
    slab[i & 4095] = value;
  }

  /** Feed s16le bytes; preserve a partially delivered sample across chunks. */
  push(chunk: Buffer): void {
    let offset = 0;
    let cur = this.cur;
    let count = this.inBlock;

    if (!chunk.length) return;

    if (this.odd !== null) {
      const unsigned = this.odd | (chunk[0] << 8);
      const value = unsigned < 32768 ? unsigned : 65536 - unsigned;
      if (value > cur) cur = value;
      if (++count === BLOCK) {
        this.append(cur);
        count = 0;
        cur = 0;
      }
      offset = 1;
      this.odd = null;
    }

    const carried = offset;
    const end = chunk.length - ((chunk.length - carried) & 1);
    for (; offset < end; offset += 2) {
      const unsigned = chunk[offset] | (chunk[offset + 1] << 8);
      const value = unsigned < 32768 ? unsigned : 65536 - unsigned;
      if (value > cur) cur = value;
      if (++count === BLOCK) {
        this.append(cur);
        count = 0;
        cur = 0;
      }
    }
    this.cur = cur;
    this.inBlock = count;
    this.samples += carried + (end - carried) / 2;
    if (offset < chunk.length) this.odd = chunk[offset];
  }

  result(buckets: number): Waveform | null {
    if (this.inBlock > 0) {
      this.append(this.cur);
      this.cur = 0;
      this.inBlock = 0;
    }
    if (!this.blockCount) return null;
    return {
      peaks: bucketizeFrom(this.blockCount, (i) => this.blocks[i >>> 12][i & 4095], buckets),
      duration: this.samples / WAVEFORM_SAMPLE_RATE,
    };
  }
}

/** 把任意长度的块峰值合并成 buckets 个（每个桶取范围内最大值），再归一化到 0..1 */
export function bucketize(blocks: number[], buckets: number): number[] {
  return bucketizeFrom(blocks.length, (i) => blocks[i], buckets);
}

function bucketizeFrom(n: number, at: (i: number) => number, buckets: number): number[] {
  const out = new Array<number>(buckets).fill(0);
  for (let b = 0; b < buckets; b++) {
    const from = Math.floor((b * n) / buckets);
    const to = Math.max(from + 1, Math.floor(((b + 1) * n) / buckets));
    let m = 0;
    const end = Math.min(to, n);
    for (let i = from; i < end; i++) {
      const value = at(i);
      if (value > m) m = value;
    }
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
    st = await fs.promises.stat(filePath);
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
