/** Media downloads use conditional caching, validated ranges, and atomic publication. */
import { createHash, randomUUID } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import fs from 'node:fs';
import path from 'node:path';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

export interface DownloadProgress {
  received: number;
  total: number;
  percent: number;
}

export interface DownloadResult {
  filePath: string;
  bytes: number;
  /** 本次是否复用了已完成的本地文件 */
  skipped?: boolean;
}

export interface DownloadOptions {
  maxRetries?: number;
  /** 单次请求超时（毫秒），0 表示不限 */
  timeoutMs?: number;
  /** 忽略本地已有文件，强制重下 */
  force?: boolean;
  /** 连续这么多毫秒没有收到新字节就中止本次尝试（并按重试次数断点续传），0 表示不检测 */
  stallMs?: number;
  onProgress?: (p: DownloadProgress) => void;
  signal?: AbortSignal;
}

const DEFAULTS: Required<Omit<DownloadOptions, 'onProgress' | 'signal' | 'force'>> = {
  maxRetries: 6,
  timeoutMs: 0,
  stallMs: 0,
};

/** 下载连续一段时间没有新增字节。重试用尽后抛出。 */
export class DownloadStalledError extends Error {
  constructor(public readonly stallMs: number, public readonly received: number) {
    super('下载停滞：' + Math.round(stallMs / 1000) + ' 秒没有收到新数据');
    this.name = 'DownloadStalledError';
  }
}

function isRetryable(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string }; name?: string; message?: string };
  const code = e?.code ?? e?.cause?.code ?? '';
  const msg = e?.message ?? '';
  return (
    code === 'UND_ERR_SOCKET' ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'EPIPE' ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    /terminated|socket hang up|fetch failed|network/i.test(msg)
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function baseHeaders(): Record<string, string> {
  return {
    'User-Agent': UA,
    Referer: 'https://www.douyin.com/',
    Accept: '*/*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
  };
}

type Identity = { urlHash: string; validator: string; size: number };

function validator(headers: Headers): string {
  const etag = headers.get('etag');
  return etag && !etag.startsWith('W/') ? etag : headers.get('last-modified') || '';
}

function identity(file: string): Identity | undefined {
  try { return JSON.parse(fs.readFileSync(file + '.meta.json', 'utf8')); }
  catch { return undefined; }
}

function retrySignal(signal: AbortSignal | undefined, timeout: number) {
  if (!timeout) return signal;
  const deadline = AbortSignal.timeout(timeout);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

/** A failed attempt may resume only the same representation. Publish verified bytes by rename. */
export async function downloadFile(url: string, destPath: string, opts: DownloadOptions = {}): Promise<DownloadResult> {
  const dest = path.resolve(destPath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const partial = dest + '.' + randomUUID() + '.part';
  const urlHash = createHash('sha256').update(url).digest('hex');
  const previous = opts.force ? undefined : identity(dest);
  let tag = '';
  let expected = 0;
  const retries = opts.maxRetries ?? DEFAULTS.maxRetries;
  const timeout = opts.timeoutMs ?? DEFAULTS.timeoutMs;
  const stallMs = opts.stallMs ?? DEFAULTS.stallMs;
  try {
    for (let attempt = 0; ; attempt++) {
      opts.signal?.throwIfAborted();
      const attemptCtl = new AbortController();
      const base = retrySignal(opts.signal, timeout);
      const signal = base ? AbortSignal.any([base, attemptCtl.signal]) : attemptCtl.signal;
      let stalled = false;
      let watchdog: NodeJS.Timeout | undefined;
      const kick = () => {
        if (!stallMs) return;
        clearTimeout(watchdog);
        watchdog = setTimeout(() => { stalled = true; attemptCtl.abort(); }, stallMs);
      };
      kick();
      let offset = tag && fs.existsSync(partial) ? fs.statSync(partial).size : 0;
      const headers = baseHeaders();
      headers['Accept-Encoding'] = 'identity';
      if (offset) {
        headers.Range = 'bytes=' + offset + '-';
        headers['If-Range'] = tag;
      } else if (previous?.urlHash === urlHash && previous.validator && previous.size > 0 &&
                 fs.existsSync(dest) && fs.statSync(dest).size === previous.size) {
        const conditional = previous.validator.startsWith('"') ? 'If-None-Match' : 'If-Modified-Since';
        headers[conditional] = previous.validator;
      }
      try {
        const res = await fetch(url, { headers, signal });
        if (res.status === 304 && previous && (headers['If-None-Match'] || headers['If-Modified-Since'])) {
          opts.onProgress?.({ received: previous.size, total: previous.size, percent: 100 });
          return { filePath: dest, bytes: previous.size, skipped: true };
        }
        if (!res.body || (res.status !== 200 && res.status !== 206)) {
          await res.body?.cancel();
          throw new Error('下载失败 HTTP ' + res.status);
        }
        const nextTag = validator(res.headers);
        if (res.status === 206) {
          const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('content-range') || '');
          if (!range || Number(range[1]) !== offset || Number(range[2]) !== Number(range[3]) - 1 ||
              (offset && (nextTag !== tag || (expected && expected !== Number(range[3]))))) {
            await res.body.cancel();
            throw new Error('下载区间与本地片段不一致');
          }
          expected = Number(range[3]);
        } else {
          offset = 0;
          expected = Number(res.headers.get('content-length') || 0);
        }
        tag = nextTag;
        let received = offset;
        let lastEmit = 0;
        const meter = new Transform({ transform(chunk, _enc, done) {
          received += chunk.length;
          kick();
          if (Date.now() - lastEmit > 200) {
            lastEmit = Date.now();
            opts.onProgress?.({ received, total: expected, percent: expected ? Math.min(99, received * 100 / expected) : 0 });
          }
          done(null, chunk);
        } });
        await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), meter,
          fs.createWriteStream(partial, { flags: offset ? 'a' : 'w' }), { signal });
        if (!received || (expected && received !== expected)) throw new Error('下载文件长度不完整');
        // Invalidate the previous identity before publishing another representation.
        fs.rmSync(dest + '.meta.json', { force: true });
        fs.renameSync(partial, dest);
        if (tag) fs.writeFileSync(dest + '.meta.json', JSON.stringify({ urlHash, validator: tag, size: received }));
        opts.onProgress?.({ received, total: received, percent: 100 });
        return { filePath: dest, bytes: received };
      } catch (err) {
        opts.signal?.throwIfAborted();
        if (stalled && attempt >= retries) throw new DownloadStalledError(stallMs, fs.existsSync(partial) ? fs.statSync(partial).size : 0);
        if (attempt >= retries || (!isRetryable(err) && !signal.aborted)) throw err;
        await sleep(Math.min(8000, 600 * 2 ** attempt));
      } finally {
        clearTimeout(watchdog);
      }
    }
  } finally {
    await fs.promises.rm(partial, { force: true });
  }
}

/** 从候选列表中挑选最佳清晰度 */
export function pickBestCandidate<T extends { bitrate: number; url: string }>(candidates: T[]): T | null {
  if (!candidates?.length) return null;
  return [...candidates].sort((a, b) => b.bitrate - a.bitrate)[0];
}
