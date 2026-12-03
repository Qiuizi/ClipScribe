/**
 * 缩略图和单帧：用打包的 ffmpeg 低优先级抽帧（JPEG），缓存在 <缓存目录>，按「路径 + 修改时间 + 大小 + 参数」命名，
 * 总大小超过上限时按最近使用时间（LRU）清理。渲染进程通过自定义协议 media://thumb/<令牌> 取图：
 * 令牌只对应缓存目录里的文件，拿不到任意路径；CSP 的 img-src 已允许 media:。
 * 任何失败（文件不存在、没有视频流、ffmpeg 出错或超时）都返回 null。
 */
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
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
  private tokens = new Map<string, string>();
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
    const token = randomUUID();
    this.tokens.set(token, file);
    return 'media://thumb/' + token;
  }

  private touch(p: string): void {
    const now = new Date();
    try {
      fs.utimesSync(p, now, now);
    } catch {
      /* 忽略 */
    }
  }

  /** 超过上限时，从最久没用的开始删，直到不超过上限；keep 是这次要用的，不删 */
  prune(keep: string[] = []): void {
    let entries: { p: string; size: number; used: number }[];
    try {
      entries = fs.readdirSync(this.cacheDir)
        .filter((n) => !n.startsWith('.tmp-'))
        .map((n) => {
          const p = path.join(this.cacheDir, n);
          return { p, size: dirSize(p), used: fs.statSync(p).mtimeMs };
        });
    } catch {
      return;
    }
    let total = entries.reduce((s, e) => s + e.size, 0);
    for (const e of entries.sort((a, b) => a.used - b.used)) {
      if (total <= this.maxBytes) break;
      if (keep.includes(e.p)) continue;
      fs.rmSync(e.p, { recursive: true, force: true });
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
      st = fs.statSync(filePath);
      if (!st.isFile()) return null;
    } catch {
      return null;
    }
    const key = this.key(filePath, st, `t|${interval}|${height}`);
    const dir = path.join(this.cacheDir, key);
    const hit = this.readDir(dir, interval);
    if (hit) {
      this.touch(dir);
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

  private readDir(dir: string, interval: number): Thumbnails | null {
    try {
      const frames = fs.readdirSync(dir).filter((n) => /^f\d{5}\.jpg$/.test(n)).sort();
      if (!frames.length || !fs.existsSync(path.join(dir, '.done'))) return null;
      return { times: frames.map((_, i) => Math.round(i * interval * 1000) / 1000), urls: frames.map((n) => this.urlFor(path.join(dir, n))) };
    } catch {
      return null;
    }
  }

  private async generate(ffmpegPath: string, filePath: string, dir: string, interval: number, height: number): Promise<Thumbnails | null> {
    const tmp = path.join(this.cacheDir, '.tmp-' + randomUUID());
    try {
      fs.mkdirSync(tmp, { recursive: true });
      const ok = await run(
        ffmpegPath,
        ['-v', 'error', '-nostdin', '-threads', '2', '-i', filePath, '-an', '-sn', '-dn', '-vf', `fps=1/${interval},scale=-2:${height}`, '-frames:v', String(MAX_THUMBS), '-q:v', '5', '-f', 'image2', path.join(tmp, 'f%05d.jpg')],
        this.opts.timeoutMs ?? 30 * 60_000
      );
      if (!ok || !fs.readdirSync(tmp).some((n) => n.endsWith('.jpg'))) return null;
      fs.writeFileSync(path.join(tmp, '.done'), '');
      fs.rmSync(dir, { recursive: true, force: true });
      fs.renameSync(tmp, dir);
      this.prune([dir]);
      return this.readDir(dir, interval);
    } catch {
      return null;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  async getFrameAt(ffmpegPath: string, filePath: unknown, timeSec: unknown, heightArg: unknown): Promise<string | null> {
    const t = Number(timeSec);
    const height = clampHeight(heightArg);
    if (!Number.isFinite(t) || t < 0 || !height || !ffmpegPath || typeof filePath !== 'string' || !filePath) return null;
    let st: fs.Stats;
    try {
      st = fs.statSync(filePath);
      if (!st.isFile()) return null;
    } catch {
      return null;
    }
    const ms = Math.round(t * 1000);
    const key = this.key(filePath, st, `f|${ms}|${height}`);
    const out = path.join(this.cacheDir, key + '.jpg');
    if (fs.existsSync(out)) {
      this.touch(out);
      return this.urlFor(out);
    }
    const running = this.inflight.get(key) as Promise<string | null> | undefined;
    if (running) return running;
    const job = (async () => {
      const tmp = path.join(this.cacheDir, '.tmp-' + randomUUID() + '.jpg');
      try {
        fs.mkdirSync(this.cacheDir, { recursive: true });
        const ok = await run(
          ffmpegPath,
          ['-v', 'error', '-nostdin', '-ss', String(t), '-i', filePath, '-an', '-sn', '-frames:v', '1', '-vf', `scale=-2:${height}`, '-q:v', '3', '-f', 'image2', '-y', tmp],
          this.opts.timeoutMs ?? 60_000
        );
        if (!ok || !fs.existsSync(tmp) || fs.statSync(tmp).size === 0) return null;
        fs.renameSync(tmp, out);
        this.prune([out]);
        return this.urlFor(out);
      } catch {
        return null;
      } finally {
        fs.rmSync(tmp, { force: true });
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
      const buf = await fs.promises.readFile(file);
      return new Response(request.method === 'HEAD' ? null : buf, { status: 200, headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(buf.length) } });
    } catch {
      return new Response(null, { status: 404 });
    }
  }
}

