/**
 * yt-dlp 下载通道：哔哩哔哩、YouTube、抖音等网站的链接都交给随包的 yt-dlp.exe，
 * 用应用自带的 ffmpeg 合并音视频。yt-dlp 以独立子进程运行，不链接进 ClipScribe。
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { classifyYtDlpError, parseYtDlpProgress, type LinkErrorKind, type LinkPlatform } from '../../shared/mediaLink.js';
import type { LinkCookiesSettings } from '../../shared/ipc.js';

export class LinkDownloadError extends Error {
  constructor(public kind: LinkErrorKind | 'cancelled' | 'missing', message: string, public detail = '') {
    super(message);
    this.name = 'LinkDownloadError';
  }
}

export function detectYtDlp(): string | null {
  const name = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const candidates = [
    process.env.CLIPSCRIBE_YTDLP || '',
    path.join(process.resourcesPath || '', 'yt-dlp', name),
    path.join(app.getAppPath(), 'resources', 'yt-dlp', name),
  ];
  for (const c of candidates) {
    try {
      if (c && fs.statSync(c).isFile()) return c;
    } catch {
      /* 下一个 */
    }
  }
  return null;
}

export interface LinkProgress {
  stage: string;
  percent: number | null;
  downloaded?: number;
  total?: number;
  speed?: number | null;
}

export interface YtDlpJob {
  url: string;
  /** 成品放这里 */
  outDir: string;
  ffmpegPath: string;
  cookies?: LinkCookiesSettings;
  /** 用于给出带平台名的中文错误提示 */
  platform?: LinkPlatform;
  signal?: AbortSignal;
  onProgress?: (p: LinkProgress) => void;
}

export interface YtDlpResult {
  filePath: string;
  bytes: number;
  title: string;
  extractor: string;
  id: string;
}

function killTree(pid: number | undefined) {
  if (!pid) return;
  if (process.platform === 'win32') {
    // yt-dlp 会再起 ffmpeg 子进程，必须连子进程一起结束
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => undefined);
  } else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* 已退出 */
    }
  }
}

/** 组装 yt-dlp 参数；导出供单测检查（链接一定在 -- 之后，避免被当成选项） */
export function buildYtDlpArgs(job: { url: string; outDir: string; tempDir: string; ffmpegPath: string; cookieArgs: string[]; jsRuntime?: string }): string[] {
  return [
    '--ignore-config',
    '--no-playlist',
    '--newline',
    '--no-colors',
    '--progress',
    '--encoding', 'utf-8',
    '--socket-timeout', '30',
    '--extractor-retries', '2',
    '--retries', '3',
    '--fragment-retries', '3',
    '--ffmpeg-location', job.ffmpegPath,
    '--paths', 'home:' + job.outDir,
    '--paths', 'temp:' + job.tempDir,
    '--output', '%(title).60s [%(id)s].%(ext)s',
    '--windows-filenames',
    '--no-mtime',
    // 最高 1080p；同一清晰度优先 H.264 + AAC，导出和预览兼容性最好
    '--format', 'bv*+ba/b',
    '--format-sort', 'res:1080,vcodec:h264,acodec:aac',
    '--merge-output-format', 'mp4',
    '--progress-template', 'download:CSPROG %(progress.downloaded_bytes)s/%(progress.total_bytes)s/%(progress.total_bytes_estimate)s/%(progress.speed)s',
    '--progress-template', 'postprocess:CSPOST %(progress.postprocessor)s',
    '--print', 'before_dl:CSMETA %(extractor_key)s\t%(id)s\t%(title)s',
    '--print', 'after_move:CSFILE %(filepath)s',
    ...(job.jsRuntime ? ['--js-runtimes', 'node:' + job.jsRuntime] : []),
    ...job.cookieArgs,
    '--',
    job.url,
  ];
}

export async function ytDlpDownload(job: YtDlpJob): Promise<YtDlpResult> {
  const exe = detectYtDlp();
  if (!exe) throw new LinkDownloadError('missing', '没有找到随包的 yt-dlp，无法下载链接。请重新安装 ClipScribe。');
  job.signal?.throwIfAborted();
  fs.mkdirSync(job.outDir, { recursive: true });
  const tempDir = path.join(job.outDir, '.clipscribe-' + randomUUID().slice(0, 8));
  fs.mkdirSync(tempDir, { recursive: true });

  const cookieArgs: string[] = [];
  const c = job.cookies;
  if (c?.mode === 'browser' && ['edge', 'chrome', 'firefox'].includes(c.browser)) cookieArgs.push('--cookies-from-browser', c.browser);
  if (c?.mode === 'file' && c.file) {
    if (!fs.existsSync(c.file)) throw new LinkDownloadError('login', '找不到设置里的 cookies.txt：' + c.file);
    // yt-dlp 会把 cookies 写回文件；复制一份，避免改动用户自己的文件
    const copy = path.join(tempDir, 'cookies.txt');
    fs.copyFileSync(c.file, copy);
    cookieArgs.push('--cookies', copy);
  }

  // 用 Electron 自带的 Node 给 yt-dlp 跑 YouTube 的签名脚本（不用另外装 deno）
  const jsRuntime = process.versions.electron ? process.execPath : undefined;
  const args = buildYtDlpArgs({ url: job.url, outDir: job.outDir, tempDir, ffmpegPath: job.ffmpegPath, cookieArgs, jsRuntime });

  let meta = { extractor: '', id: '', title: '' };
  let filePath = '';
  let stderr = '';
  let partIndex = 0;
  let lastPercent = -1;

  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(exe, args, {
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', PYTHONUNBUFFERED: '1', ELECTRON_RUN_AS_NODE: '1' },
      });
      const logFile = process.env.CLIPSCRIBE_YTDLP_LOG;
      const t0 = Date.now();
      const log = (tag: string, text: string) => {
        if (logFile) fs.appendFileSync(logFile, `${((Date.now() - t0) / 1000).toFixed(1)} ${tag} ${text}\n`);
      };
      log('ARGS', JSON.stringify(args));
      const onAbort = () => {
        killTree(child.pid);
        reject(new LinkDownloadError('cancelled', '已取消下载'));
      };
      if (job.signal) {
        if (job.signal.aborted) return onAbort();
        job.signal.addEventListener('abort', onAbort, { once: true });
      }
      // yt-dlp 在用了 --print 时把进度写到 stderr，其余情况写到 stdout；两路都按行解析
      const onLine = (raw: string) => {
        const line = raw.trim();
        if (!line) return true;
        if (line.startsWith('CSMETA ')) {
          const [extractor = '', id = '', ...title] = line.slice(7).split('\t');
          meta = { extractor, id, title: title.join('\t') };
          job.onProgress?.({ stage: '准备下载', percent: null });
        } else if (line.startsWith('CSFILE ')) {
          filePath = line.slice(7).trim();
        } else if (line.startsWith('CSPOST ')) {
          const pp = line.slice(7);
          job.onProgress?.({ stage: /Merger/i.test(pp) ? '合并音视频' : '整理文件', percent: null });
        } else {
          const p = parseYtDlpProgress(line);
          if (!p) return false;
          if (p.percent !== null && p.percent + 5 < lastPercent) partIndex += 1; // 视频流下完开始下音频流
          lastPercent = p.percent ?? lastPercent;
          job.onProgress?.({
            stage: partIndex > 0 ? '下载音频流' : '正在下载',
            percent: p.percent,
            downloaded: p.downloaded,
            total: p.total,
            speed: p.speed,
          });
        }
        return true;
      };
      const lineReader = (tag: string, keepStderr: boolean) => {
        let buf = '';
        return (chunk: string) => {
          buf += chunk;
          const lines = buf.split(/\r?\n/);
          buf = lines.pop() ?? '';
          for (const l of lines) {
            const handled = onLine(l);
            if (!/^CSPROG /.test(l.trim())) log(tag, l);
            if (keepStderr && !handled) stderr = (stderr + l + '\n').slice(-20000);
          }
        };
      };
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', lineReader('OUT', false));
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', lineReader('ERR', true));
      child.on('error', (err) => reject(new LinkDownloadError('missing', 'yt-dlp 启动失败：' + err.message)));
      let finished = false;
      const finish = (code: number | null) => {
        if (finished) return;
        finished = true;
        log('EXIT', String(code));
        job.signal?.removeEventListener('abort', onAbort);
        if (job.signal?.aborted) return;
        if (code === 0) return resolve();
        const e = classifyYtDlpError(stderr, job.platform);
        reject(new LinkDownloadError(e.kind, e.message, e.detail));
      };
      child.on('close', finish);
      // 'close' 要等所有继承了管道的孙进程退出；进程本身退出后最多再等 1.5 秒把输出读完
      child.on('exit', (code) => setTimeout(() => finish(code), 1500));
    });

    if (!filePath || !fs.existsSync(filePath)) {
      // 同一视频已下载过时 yt-dlp 可能不再移动文件，按 [id] 在目录里找
      const hit = meta.id
        ? fs.readdirSync(job.outDir).find((n) => n.includes('[' + meta.id + ']') && /\.(mp4|mkv|webm|m4a|mp3)$/i.test(n))
        : undefined;
      if (hit) filePath = path.join(job.outDir, hit);
    }
    if (!filePath || !fs.existsSync(filePath)) {
      throw new LinkDownloadError('unknown', '下载结束了，但没有找到生成的视频文件', lastLines(stderr));
    }
    // Windows 控制台编码可能把标题弄成乱码，标题以磁盘上的文件名为准
    const title = path.parse(filePath).name.replace(/\s*\[[^\]]+\]$/, '') || meta.title;
    return { filePath, bytes: fs.statSync(filePath).size, ...meta, title };
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => undefined);
  }
}

function lastLines(s: string): string {
  return s.split(/\r?\n/).filter(Boolean).slice(-3).join(' | ').slice(0, 300);
}
