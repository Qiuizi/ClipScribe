/**
 * 抖音视频多源分块下载
 *
 * 实测（2026-12）：同一作品有多个清晰度 × 多个 CDN 地址，各地址速度差异极大
 * （有的 10 秒连不上，有的 16KB/s，有的 1MB/s），单连接下载经常在某处停住。
 * 做法：先对每个地址发一个小 Range 请求测速，按清晰度挑预计最快完成的一组镜像，
 * 再用 4 路并发 Range 分块下载；单块 20 秒无新字节就换下一个镜像重试（只重下这一块），
 * 整体 60 秒没有任何新字节就中止并给出中文提示。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DownloadStalledError, type DownloadProgress } from './downloader.js';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

export interface SourceCandidate {
  quality: string;
  bitrate: number;
  url: string;
}

export interface MultiDownloadOptions {
  signal?: AbortSignal;
  onProgress?: (p: DownloadProgress) => void;
  onStage?: (msg: string) => void;
  /** 整体多少毫秒没有新字节就放弃，默认 60 秒 */
  stallMs?: number;
  /** 单块多少毫秒没有新字节就换镜像，默认 20 秒 */
  chunkStallMs?: number;
  chunkSize?: number;
  concurrency?: number;
  /** 测速单个地址的最长时间，默认 8 秒 */
  probeMs?: number;
  /** 请求带的 Referer，默认抖音；其他平台的 CDN 要用自己的站点 */
  referer?: string;
  /** 出错提示里的平台名，默认抖音 */
  label?: string;
}

interface Probe {
  url: string;
  key: string;
  bitrate: number;
  total: number;
  /** 字节/秒 */
  speed: number;
}

function headers(range?: string, referer = 'https://www.douyin.com/'): Record<string, string> {
  const h: Record<string, string> = {
    'User-Agent': UA,
    Referer: referer,
    Accept: '*/*',
    'Accept-Encoding': 'identity',
  };
  if (range) h.Range = range;
  return h;
}

function linked(signal: AbortSignal | undefined, ctl: AbortController): AbortSignal {
  return signal ? AbortSignal.any([signal, ctl.signal]) : ctl.signal;
}

const PROBE_BYTES = 256 * 1024;

async function probe(c: SourceCandidate, key: string, ms: number, signal?: AbortSignal, referer?: string): Promise<Probe | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  const t0 = Date.now();
  let got = 0;
  let total = 0;
  try {
    const res = await fetch(c.url, { headers: headers('bytes=0-' + (PROBE_BYTES - 1), referer), signal: linked(signal, ctl) });
    if (res.status !== 206 || !res.body) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const m = /\/(\d+)$/.exec(res.headers.get('content-range') || '');
    total = m ? Number(m[1]) : 0;
    if (!total) {
      await res.body.cancel().catch(() => {});
      return null;
    }
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
    }
  } catch {
    signal?.throwIfAborted();
  } finally {
    clearTimeout(timer);
  }
  if (!got || !total) return null;
  const secs = Math.max(0.05, (Date.now() - t0) / 1000);
  return { url: c.url, key, bitrate: c.bitrate, total, speed: got / secs };
}

/** 测速并挑选：同一清晰度（同样字节数）的地址互为镜像，按预计完成时间最短选一组 */
export async function chooseSources(cands: SourceCandidate[], opts: MultiDownloadOptions = {}): Promise<Probe[]> {
  const seen = new Set<string>();
  const list = cands.filter((c) => c.url && !seen.has(c.url) && seen.add(c.url));
  const probes = (
    await Promise.all(list.map((c) => probe(c, c.quality + ':' + c.bitrate, opts.probeMs ?? 8000, opts.signal, opts.referer)))
  ).filter((p): p is Probe => !!p);
  if (!probes.length) return [];
  const groups = new Map<number, Probe[]>();
  for (const p of probes) {
    const g = groups.get(p.total) ?? [];
    g.push(p);
    groups.set(p.total, g);
  }
  const conc = opts.concurrency ?? 4;
  const ranked = [...groups.values()].map((g) => {
    g.sort((a, b) => b.speed - a.speed);
    // 多路并发：每路轮流用组内镜像，按前 conc 个镜像的平均速度 × conc 估算
    const top = g.slice(0, conc);
    const avg = top.reduce((s, p) => s + p.speed, 0) / top.length;
    return { g, eta: g[0].total / (avg * conc), bitrate: Math.max(...g.map((p) => p.bitrate)) };
  });
  // 预计 3 分钟内能下完的里面取码率最高的，否则取预计最快的
  const fast = ranked.filter((r) => r.eta <= 180).sort((a, b) => b.bitrate - a.bitrate || a.eta - b.eta);
  const pick = fast[0] ?? ranked.sort((a, b) => a.eta - b.eta)[0];
  const best = pick.g;
  return best;
}

/** 多源分块下载到 destPath，返回字节数 */
export async function downloadMultiSource(
  cands: SourceCandidate[],
  destPath: string,
  opts: MultiDownloadOptions = {}
): Promise<{ filePath: string; bytes: number; sources: number }> {
  const stallMs = opts.stallMs ?? 60_000;
  const chunkStallMs = opts.chunkStallMs ?? 20_000;
  const chunkSize = opts.chunkSize ?? 1024 * 1024;
  const concurrency = opts.concurrency ?? 4;
  opts.onStage?.('正在测速选择下载线路');
  const mirrors = await chooseSources(cands, opts);
  if (!mirrors.length) throw new Error((opts.label ?? '抖音') + '视频地址都连不上，请检查网络后重试');
  const total = mirrors[0].total;
  const dest = path.resolve(destPath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const partial = dest + '.' + randomUUID() + '.part';
  const fh = await fs.promises.open(partial, 'w');
  let closed = false;
  const closeFh = async () => { if (!closed) { closed = true; await fh.close(); } };
  const chunks: { start: number; end: number; done: boolean; tries: number }[] = [];
  for (let s = 0; s < total; s += chunkSize) chunks.push({ start: s, end: Math.min(total, s + chunkSize) - 1, done: false, tries: 0 });
  let received = 0;
  let lastByte = Date.now();
  let lastEmit = 0;
  const overall = new AbortController();
  const signal = linked(opts.signal, overall);
  let stalledOut = false;
  const watchdog = setInterval(() => {
    if (Date.now() - lastByte > stallMs) {
      stalledOut = true;
      overall.abort();
    }
  }, 1000);
  let next = 0;
  let mirrorTurn = 0;
  const emit = (force = false) => {
    if (!force && Date.now() - lastEmit < 200) return;
    lastEmit = Date.now();
    opts.onProgress?.({ received, total, percent: Math.min(99, (received * 100) / total) });
  };

  async function fetchChunk(c: (typeof chunks)[number]): Promise<void> {
    for (;;) {
      signal.throwIfAborted();
      const m = mirrors[(mirrorTurn++ + c.tries) % mirrors.length];
      const ctl = new AbortController();
      let timer: NodeJS.Timeout | undefined;
      const kick = () => {
        clearTimeout(timer);
        timer = setTimeout(() => ctl.abort(), chunkStallMs);
      };
      kick();
      let pos = c.start;
      try {
        const res = await fetch(m.url, { headers: headers('bytes=' + c.start + '-' + c.end, opts.referer), signal: linked(signal, ctl) });
        const cr = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('content-range') || '');
        if (res.status !== 206 || !res.body || !cr || Number(cr[1]) !== c.start || Number(cr[3]) !== total) {
          await res.body?.cancel().catch(() => {});
          throw new Error('bad range ' + res.status);
        }
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const take = Math.min(value.length, c.end + 1 - pos);
          if (take <= 0) break;
          await fh.write(value, 0, take, pos);
          pos += take;
          received += take;
          lastByte = Date.now();
          kick();
          emit();
        }
        if (pos !== c.end + 1) throw new Error('short chunk');
        c.done = true;
        return;
      } catch (e) {
        // 失败的这一块作废（已计入的字节扣回），换镜像重下
        received -= pos - c.start;
        signal.throwIfAborted();
        c.tries++;
        if (c.tries > 8) throw e instanceof Error ? e : new Error(String(e));
        await new Promise((r) => setTimeout(r, Math.min(3000, 300 * c.tries)));
      } finally {
        clearTimeout(timer);
      }
    }
  }

  try {
    await Promise.all(
      Array.from({ length: Math.min(concurrency, chunks.length) }, async () => {
        while (next < chunks.length) {
          const c = chunks[next++];
          await fetchChunk(c);
        }
      })
    );
    await closeFh();
    const size = fs.statSync(partial).size;
    if (size !== total || chunks.some((c) => !c.done)) throw new Error('下载文件长度不完整');
    fs.rmSync(dest, { force: true });
    fs.renameSync(partial, dest);
    emit(true);
    opts.onProgress?.({ received: total, total, percent: 100 });
    return { filePath: dest, bytes: total, sources: mirrors.length };
  } catch (e) {
    await closeFh().catch(() => {});
    if (stalledOut && !opts.signal?.aborted) throw new DownloadStalledError(stallMs, received);
    throw e;
  } finally {
    clearInterval(watchdog);
    await fs.promises.rm(partial, { force: true }).catch(() => {});
  }
}
