/**
 * 缩略图和单帧：用打包的 ffmpeg 低优先级抽帧（JPEG），缓存在 <缓存目录>，按「路径 + 修改时间 + 大小 + 参数」命名，
 * 总大小超过上限时按最近使用时间（LRU）清理。渲染进程通过自定义协议 media://thumb/<令牌> 取图：
 * 令牌只对应缓存目录里的文件，拿不到任意路径；CSP 的 img-src 已允许 media:。
 * 任何失败（文件不存在、没有视频流、ffmpeg 出错或超时）都返回 null。
 */
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface Thumbnails {
  /** 每张缩略图对应的时间（秒） */
  times: number[];
  /** 和 times 一一对应，形如 media://thumb/<令牌> */
  urls: string[];
}

export interface ThumbnailOptions {
  intervalSec: number;
  height: number;
}

export const MAX_THUMBS = 2000;
const DEFAULT_MAX_BYTES = 300 * 1024 * 1024;

export function clampInterval(v: unknown): number | null {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(600, Math.max(0.25, n));
}

export function clampHeight(v: unknown): number | null {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.min(1080, Math.max(16, Math.round(n)));
}

function dirSize(p: string): number {
  let total = 0;
  try {
    const st = fs.statSync(p);
    if (!st.isDirectory()) return st.size;
    for (const name of fs.readdirSync(p)) total += dirSize(path.join(p, name));
  } catch {
    /* 忽略 */
  }
  return total;
}

async function getFileStats(file: string): Promise<fs.Stats | null> {
  try {
    return await fs.promises.lstat(file);
  } catch {
    return null;
  }
}

const STAT_BATCH = 32;

async function dirSizeAsync(dir: string): Promise<number> {
  const entries = await fs.promises.readdir(dir, { withFileTypes: true });
  let total = 0;
  for (let first = 0; first < entries.length; first += STAT_BATCH) {
    const files: Promise<fs.Stats | null>[] = [];
    for (const entry of entries.slice(first, first + STAT_BATCH)) {
      const file = path.join(dir, entry.name);
      if (entry.isFile()) files.push(getFileStats(file));
      else if (entry.isDirectory()) total += await dirSizeAsync(file).catch(() => 0);
    }
    for (const st of await Promise.all(files)) if (st?.isFile()) total += st.size;
  }
  return total;
}

function run(ffmpegPath: string, args: string[], timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    let child: ReturnType<typeof spawn>;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    try {
      child = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] });
    } catch {
      resolve(false);
      return;
    }
    try {
      // 后台任务：不和转写、导出抢 CPU
      if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      /* 设置失败不影响抽帧 */
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      done(false);
    }, timeoutMs);
    child.on('error', () => done(false));
    child.on('close', (code) => done(code === 0));
  });
}

export class ThumbnailService {
  private readonly tokens = new Map<string, string>();
  private readonly tokenKey = randomBytes(32);
  private pruning: Promise<void> = Promise.resolve();
  private inflight = new Map<string, Promise<unknown>>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(public readonly cacheDir: string, private readonly opts: { maxBytes?: number; timeoutMs?: number } = {}) {}

  private get maxBytes(): number {
    return this.opts.maxBytes ?? DEFAULT_MAX_BYTES;
  }

  private key(file: string, st: fs.Stats, tag: string): string {
    return createHash('sha1').update(`${file}|${st.mtimeMs}|${st.size}|${tag}`).digest('hex').slice(0, 24);
  }

  private urlFor(file: string): string {
    const token = createHmac('sha256', this.tokenKey).update(file).digest('base64url');
    this.tokens.set(token, file);
    return 'media://thumb/' + token;
  }

  private async touch(p: string): Promise<void> {
    const now = new Date();
    try {
      await fs.promises.utimes(p, now, now);
    } catch {
      /* 忽略 */
    }
  }

  /** 超过上限时，从最久没用的开始删，直到不超过上限；keep 是这次要用的，不删 */
  prune(keep: string[] = []): Promise<void> {
    const job = this.pruning.then(() => this.pruneCache(keep));
    // Startup calls do not await housekeeping; an unavailable cache is non-fatal.
    this.pruning = job.catch(() => undefined);
    return this.pruning;
  }

  private async pruneCache(keep: string[]): Promise<void> {
    let names: string[];
    try {
      names = await fs.promises.readdir(this.cacheDir);
    } catch {
      return;
    }
    const entries: { p: string; size: number; used: number }[] = [];
    names = names.filter((name) => !name.startsWith('.tmp-'));
    for (let first = 0; first < names.length; first += STAT_BATCH) {
      const paths = names.slice(first, first + STAT_BATCH).map((name) => path.join(this.cacheDir, name));
      const stats = await Promise.all(paths.map(getFileStats));
      for (let i = 0; i < paths.length; i++) {
        const p = paths[i];
        const st = stats[i];
        try {
          if (st?.isDirectory()) entries.push({ p, size: await dirSizeAsync(p), used: st.mtimeMs });
          else if (st?.isFile()) entries.push({ p, size: st.size, used: st.mtimeMs });
        } catch {
          // Keep scanning if another process removed a cache entry.
        }
      }
    }
    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    const protectedPaths = new Set(keep);
    for (const e of entries.sort((a, b) => a.used - b.used)) {
      if (total <= this.maxBytes) break;
      if (protectedPaths.has(e.p)) continue;
      try {
        await fs.promises.rm(e.p, { recursive: true, force: true });
      } catch {
        continue;
      }
      total -= e.size;
      for (const [t, f] of this.tokens) if (f === e.p || f.startsWith(e.p + path.sep)) this.tokens.delete(t);
    }
  }

  cacheBytes(): number {
    return dirSize(this.cacheDir);
  }

  /** 清掉上次异常退出留下的临时目录 */
  cleanTemp(): void {
    try {
      for (const n of fs.readdirSync(this.cacheDir)) if (n.startsWith('.tmp-')) fs.rmSync(path.join(this.cacheDir, n), { recursive: true, force: true });
    } catch {
      /* 目录还不存在 */
    }
  }

  async getThumbnails(ffmpegPath: string, filePath: unknown, options: unknown): Promise<Thumbnails | null> {
    const o = (options ?? {}) as Partial<ThumbnailOptions>;
    const interval = clampInterval(o.intervalSec);
    const height = clampHeight(o.height);
    if (!interval || !height || !ffmpegPath || typeof filePath !== 'string' || !filePath) return null;
    let st: fs.Stats;
    try {
      st = await fs.promises.stat(filePath);
      if (!st.isFile()) return null;
    } catch {
      return null;
    }
    const key = this.key(filePath, st, `t|${interval}|${height}`);
    const dir = path.join(this.cacheDir, key);
    const hit = await this.readDir(dir, interval);
    if (hit) {
      await this.touch(dir);
      return hit;
    }
    const running = this.inflight.get(key) as Promise<Thumbnails | null> | undefined;
    if (running) return running;
    // 缩略图一次只跑一个 ffmpeg，排队执行
    const job = (this.queue = this.queue.catch(() => undefined).then(() => this.generate(ffmpegPath, filePath, dir, interval, height)));
    this.inflight.set(key, job);
    try {
      return await (job as Promise<Thumbnails | null>);
    } finally {
      this.inflight.delete(key);
    }
  }

  private async readDir(dir: string, interval: number): Promise<Thumbnails | null> {
    try {
      const entries = await fs.promises.readdir(dir);
      if (!entries.includes('.done')) return null;
      const frames = entries.filter((n) => /^f\d{5}\.jpg$/.test(n)).sort();
      if (!frames.length) return null;
      return { times: frames.map((_, i) => Math.round(i * interval * 1000) / 1000), urls: frames.map((n) => this.urlFor(path.join(dir, n))) };
    } catch {
      return null;
    }
  }

  private async generate(ffmpegPath: string, filePath: string, dir: string, interval: number, height: number): Promise<Thumbnails | null> {
    const tmp = path.join(this.cacheDir, '.tmp-' + randomUUID());
    try {
      await fs.promises.mkdir(tmp, { recursive: true });
      const ok = await run(
        ffmpegPath,
        ['-v', 'error', '-nostdin', '-threads', '2', '-i', filePath, '-an', '-sn', '-dn', '-vf', `fps=1/${interval},scale=-2:${height}`, '-frames:v', String(MAX_THUMBS), '-q:v', '5', '-f', 'image2', path.join(tmp, 'f%05d.jpg')],
        this.opts.timeoutMs ?? 30 * 60_000
      );
      if (!ok || !(await fs.promises.readdir(tmp)).some((n) => n.endsWith('.jpg'))) return null;
      await fs.promises.writeFile(path.join(tmp, '.done'), '');
      await fs.promises.rm(dir, { recursive: true, force: true });
      await fs.promises.rename(tmp, dir);
      await this.prune([dir]);
      return this.readDir(dir, interval);
    } catch {
      return null;
    } finally {
      await fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async getFrameAt(ffmpegPath: string, filePath: unknown, timeSec: unknown, heightArg: unknown): Promise<string | null> {
    const t = Number(timeSec);
    const height = clampHeight(heightArg);
    if (!Number.isFinite(t) || t < 0 || !height || !ffmpegPath || typeof filePath !== 'string' || !filePath) return null;
    let st: fs.Stats;
    try {
      st = await fs.promises.stat(filePath);
      if (!st.isFile()) return null;
    } catch {
      return null;
    }
    const ms = Math.round(t * 1000);
    const key = this.key(filePath, st, `f|${ms}|${height}`);
    const out = path.join(this.cacheDir, key + '.jpg');
    if ((await getFileStats(out))?.isFile()) {
      await this.touch(out);
      return this.urlFor(out);
    }
    const running = this.inflight.get(key) as Promise<string | null> | undefined;
    if (running) return running;
    const job = (async () => {
      const tmp = path.join(this.cacheDir, '.tmp-' + randomUUID() + '.jpg');
      try {
        await fs.promises.mkdir(this.cacheDir, { recursive: true });
        const ok = await run(
          ffmpegPath,
          ['-v', 'error', '-nostdin', '-ss', String(t), '-i', filePath, '-an', '-sn', '-frames:v', '1', '-vf', `scale=-2:${height}`, '-q:v', '3', '-f', 'image2', '-y', tmp],
          this.opts.timeoutMs ?? 60_000
        );
        if (!ok || !(await getFileStats(tmp))?.size) return null;
        await fs.promises.rename(tmp, out);
        await this.prune([out]);
        return this.urlFor(out);
      } catch {
        return null;
      } finally {
        await fs.promises.rm(tmp, { force: true }).catch(() => undefined);
      }
    })();
    this.inflight.set(key, job);
    try {
      return await job;
    } finally {
      this.inflight.delete(key);
    }
  }

  /** media://thumb/<令牌> 的响应；只认自己发出的令牌，文件必须还在缓存目录里 */
  async serve(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const file = this.tokens.get(url.pathname.slice(1));
      const root = path.resolve(this.cacheDir) + path.sep;
      if (url.host !== 'thumb' || !file || !path.resolve(file).startsWith(root)) return new Response(null, { status: 404 });
      if (request.method === 'HEAD') {
        const st = await fs.promises.stat(file);
        return new Response(null, { status: 200, headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(st.size) } });
      }
      const buf = await fs.promises.readFile(file);
      return new Response(buf, { status: 200, headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(buf.length) } });
    } catch {
      return new Response(null, { status: 404 });
    }
  }
}

