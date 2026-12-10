/**
 * 主进程入口
 */
import { app, BrowserWindow, Menu, ipcMain, dialog, protocol, shell, type IpcMainInvokeEvent } from 'electron';
import { MediaLibrary, mediaTypes } from './core/media-library.js';
import { FasterWorker } from './core/faster-worker.js';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  IPC,
  type AppSettings,
  type AsrStatusDto,
  type AudioExportPreset,
  type ClipOptionsDto,
  type MediaExportPreset,
  type SubtitleCueDto,
  type VideoDetailDto,
  type TranscriptFormat,
  type LinkImportDto,
} from '../shared/ipc.js';
import { loadSettings, saveSettings, settingsForEditor, detectFfmpeg } from './core/settings.js';
import { taskManager } from './core/tasks.js';
import { extractLink, resolveShortLink } from './core/douyin-link.js';
import { DETAIL_FN, DOUYIN_BASE_PARAMS, HOT_LIST_FN, HOTWORD_FN } from './core/browser-session.js';
import { ElectronBrowserSession } from './core/electron-session.js';
import { ChromeBrowserSession } from './core/chrome-session.js';
import { DownloadStalledError, pickBestCandidate } from './core/downloader.js';
import { downloadMultiSource } from './core/multi-download.js';
import { probeMedia, renderAudio, renderClip } from './core/ffmpeg.js';
import { parseSrt } from './core/subtitle.js';
import { exportLossless, getKeyframes, planLossless, remapCuesToSegments } from './core/lossless.js';
import { makeSrt } from '../shared/exportFormat.js';
import { chat, testConnection, DEFAULT_AI_CONFIG } from './core/llm.js';
import { runAiTask, suggestCuts } from './core/ai.js';
import { autosaveFile, isProjectPath, listRecent, rememberRecent } from './core/projects.js';
import { isProjectText, ProjectDiskQueue, readProjectFile, writeAtomic } from './core/project-disk.js';
import { PROJECT_EXT } from '../shared/project.js';
import { extractMediaLink, platformLabel } from '../shared/mediaLink.js';
import { LinkDownloadError, ytDlpDownload } from './core/ytdlp.js';
import { KuaishouError, resolveKuaishou } from './core/kuaishou.js';
import { getWaveform } from './core/waveform.js';
import { detectSilence } from './core/silence.js';
import { checkForUpdate } from './core/update.js';
import { isReleaseUrl } from '../shared/update.js';
import { ThumbnailService } from './core/thumbnails.js';
import { ProxyService, needsPreviewProxy } from './core/proxy.js';
import { detectAsr, extractAudio, transcribe, downloadModel, modelsDir, ASR_MODELS } from './core/asr.js';

// 注意：CommonJS 已内置 __dirname，此处不可重复声明
const appDir = path.dirname(typeof __filename !== 'undefined' ? __filename : process.cwd());
const mediaLibrary = new MediaLibrary();
const projectDisk = new ProjectDiskQueue();
const faster = new FasterWorker();
let recognition: AbortController | undefined;
let approvedSubtitle: string | undefined;
let videoTarget: string | undefined;
let linkJob: AbortController | undefined;
const resolvedDetails = new Map<string, VideoDetailDto>();

function formatBytes(bytes: number): string {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

const EXPORT_PRESETS: Record<
  'video' | 'audio',
  Record<string, { title: string; filterName: string; ext: string }>
> = {
  video: {
    mp4: { title: '导出视频 (MP4)', filterName: 'MP4 视频', ext: 'mp4' },
  },
  audio: {
    mp3: { title: '导出音频 (MP3)', filterName: 'MP3 音频', ext: 'mp3' },
    m4a: { title: '导出音频 (M4A / AAC)', filterName: 'M4A 音频', ext: 'm4a' },
    wav: { title: '导出音频 (WAV / 16位 PCM)', filterName: 'WAV 音频', ext: 'wav' },
  },
};
function cancelRecognition() {
  recognition?.abort();
  faster.close();
}

// 本地媒体协议：file:// 受限，改用自定义协议安全地暴露视频文件
protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { stream: true, supportFetchAPI: true, standard: true, secure: true } },
]);

let mainWindow: BrowserWindow | null = null;

/** 预览代理缓存：userData/cache/proxy，上限 2 GB，LRU 清理 */
let proxyService: ProxyService | undefined;
function proxies(): ProxyService {
  if (!proxyService) {
    proxyService = new ProxyService(path.join(app.getPath('userData'), 'cache', 'proxy'));
    proxyService.cleanTemp();
    proxyService.prune();
  }
  return proxyService;
}

/** 缩略图和单帧缓存：userData/cache/thumbs，上限 300 MB，LRU 清理 */
let thumbService: ThumbnailService | undefined;
function thumbs(): ThumbnailService {
  if (!thumbService) {
    thumbService = new ThumbnailService(path.join(app.getPath('userData'), 'cache', 'thumbs'));
    fs.mkdirSync(thumbService.cacheDir, { recursive: true });
    thumbService.cleanTemp();
    void thumbService.prune();
  }
  return thumbService;
}

/** 浏览器会话（懒加载，按需在 Electron 内置 Chromium 与系统 Chrome 之间选择） */
let sessionPromise: Promise<ElectronBrowserSession | ChromeBrowserSession> | null = null;

function getBrowserSession(): Promise<ElectronBrowserSession | ChromeBrowserSession> {
  if (sessionPromise) return sessionPromise;
  const engine = loadSettings().browserEngine;
  sessionPromise = (async () => {
    if (engine === 'chrome') return new ChromeBrowserSession(false);
    let s: ElectronBrowserSession | undefined;
    try {
      s = new ElectronBrowserSession();
      // 探测内置 Chromium 是否真的可用（返回值必须是有效数字）
      const probe = await s.evaluateInDouyin('() => 1 + 1', null);
      if (probe !== 2) throw new Error('内置 Chromium 探测异常');
      return s;
    } catch (e) {
      console.warn('[session] Electron Chromium 不可用，降级到系统 Chrome:', e);
      try {
        await s?.close();
      } catch {
        /* ignore */
      }
      return new ChromeBrowserSession(false);
    }
  })();
  return sessionPromise;
}

function resetBrowserSession(): void {
  const p = sessionPromise;
  sessionPromise = null;
  p?.then((s) => s.close()).catch(() => undefined);
}

function windowIcon(): string | undefined {
  // 安装包里的窗口图标来自 exe。这里只给未打包的开发运行使用，避免把 asar 内路径交给原生图标加载。
  if (app.isPackaged) return undefined;
  const candidate = path.join(app.getAppPath(), 'resources', 'icon.png');
  try {
    if (fs.existsSync(candidate)) return candidate;
  } catch {
    /* ignore */
  }
  return undefined;
}

function createWindow(): void {
  const windowsChrome = process.platform === 'win32';
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1120,
    minHeight: 720,
    show: false,
    backgroundColor: '#181715',
    icon: windowIcon(),
    frame: windowsChrome,
    autoHideMenuBar: true,
    titleBarStyle: windowsChrome ? 'hidden' : 'default',
    ...(windowsChrome
      ? {
          titleBarOverlay: {
            // 与暗色令牌 --surface / --fg-subtle 一致。亮色主题还没对用户开放。
            color: '#181715',
            symbolColor: '#9a9894',
            height: 44,
          },
        }
      : {}),
    webPreferences: {
      preload: path.join(appDir, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', event => event.preventDefault());
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
    resetBrowserSession();
    if (process.platform !== 'darwin') app.quit();
  });

  const localFile = path.join(appDir, '../renderer/index.html');
  void mainWindow.loadFile(localFile);
}

// Only the application's top-level editor frame can use desktop services.
function handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('未授权的窗口');
    }
    return listener(event, ...args);
  });
}

// ---------------- 业务逻辑 ----------------
function outputDir(): string {
  const s = loadSettings();
  if (s.outputDir) return s.outputDir;
  return path.join(app.getPath('downloads'), 'ClipScribe');
}

async function resolveVideo(input: string): Promise<VideoDetailDto> {
  const parsed = extractLink(input);
  if (!parsed) throw new Error('无法识别抖音链接，请粘贴 v.douyin.com 或 douyin.com/video/ 开头的地址');

  let awemeId = parsed.awemeId;
  if (!awemeId) {
    if (parsed.kind !== 'short') throw new Error('链接中未找到作品 ID');
    // 短链：先试纯 HTTP 302（快），失败再走浏览器导航（部分网络会返回 JS 挑战页）
    awemeId = (await resolveShortLink(parsed.normalized)) ?? '';
    if (!awemeId) {
      const session = await getBrowserSession();
      awemeId = (await session.resolveShortLink(parsed.normalized)) ?? '';
    }
    if (!awemeId) throw new Error('短链解析失败，请确认链接有效或改用完整链接');
  }

  const session = await getBrowserSession();
  const res = await session.evaluateInDouyin<any>(DETAIL_FN, { id: awemeId, base: DOUYIN_BASE_PARAMS });
  if (!res?.ok) throw new Error(`抖音接口未返回作品：${res?.error ?? '未知原因'}`);
  const detail = res as VideoDetailDto;
  if (detail.isImage || !pickBestCandidate(detail.candidates)) {
    throw new Error('该作品没有可下载的视频流（可能是图文作品）');
  }
  if (resolvedDetails.size > 20) {
    const firstKey = resolvedDetails.keys().next().value;
    if (firstKey) resolvedDetails.delete(firstKey);
  }
  resolvedDetails.set(detail.awemeId, detail);
  return detail;
}

async function downloadVideo(awemeId: string, signal?: AbortSignal) {
  let detail = resolvedDetails.get(awemeId);
  if (!detail) {
    const session = await getBrowserSession();
    const res = await session.evaluateInDouyin<any>(DETAIL_FN, { id: awemeId, base: DOUYIN_BASE_PARAMS });
    if (!res?.ok) throw new Error(`抖音接口未返回作品：${res?.error ?? '未知原因'}`);
    detail = res as VideoDetailDto;
  }

  const best = pickBestCandidate(detail.candidates);
  if (!best) throw new Error('该作品没有可下载的视频流（可能是图文作品）');

  const dir = path.join(outputDir(), awemeId);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `${awemeId}.mp4`);

  const task = taskManager.create('download', '正在下载', { progressKnown: false, stage: '正在下载' });
  try {
    // 抖音同一作品有多个清晰度、多个 CDN 地址，速度差异很大：先测速挑最快的一组镜像，再 4 路分块下载；
    // 单块 20 秒无新字节换镜像重下这一块，整体 60 秒无新字节中止
    const r = await downloadMultiSource(detail.candidates, filePath, {
      signal,
      stallMs: 60_000,
      onStage: (msg) => taskManager.progress(task.id, 0, msg, { progressKnown: false, stage: '正在下载' }),
      onProgress: (p) => {
        const pct = Math.min(99, p.percent);
        taskManager.progress(
          task.id,
          pct,
          `正在下载 ${pct.toFixed(0)}% · ${formatBytes(p.received)} / ${formatBytes(p.total)}`,
          { progressKnown: true, stage: '正在下载' }
        );
      },
    });
    taskManager.progress(task.id, 0, '准备预览', { progressKnown: false, stage: '准备预览' });
    const ff = detectFfmpeg(loadSettings().ffmpegPath);
    if (!ff) throw new Error('未找到 ffmpeg，请在设置中指定路径');
    mediaLibrary.add(r.filePath);
    const media = await probeMedia(ff.path, r.filePath);
    taskManager.succeed(task.id, `下载完成 ${formatBytes(r.bytes)}`);
    return { ...r, media };
  } catch (e) {
    taskManager.fail(task.id, e instanceof Error ? e.message : String(e));
    throw e;
  }
}

function linkDir(): string {
  return path.join(outputDir(), '链接下载');
}

/**
 * 统一的链接导入：先交给 yt-dlp；抖音链接如果 yt-dlp 失败（常见原因是要新鲜 cookies），
 * 再走原来的内置抖音通路。
 */
/** 快手：yt-dlp 没有快手提取器，读分享页里的视频地址，再用分块下载 */
async function importKuaishou(url: string, ffPath: string, signal: AbortSignal): Promise<LinkImportDto> {
  const task = taskManager.create('download', '正在解析快手链接', { progressKnown: false, stage: '正在解析' });
  try {
    let video;
    try {
      video = await resolveKuaishou(url, signal);
    } catch (e) {
      signal.throwIfAborted();
      if (e instanceof KuaishouError) throw new Error('【快手】' + e.message);
      throw e;
    }
    const safe = video.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50) || '快手视频';
    const filePath = path.join(linkDir(), safe + ' [' + video.photoId + '].mp4');
    taskManager.progress(task.id, 0, '正在下载', { progressKnown: false, stage: '正在下载' });
    const r = await downloadMultiSource(video.candidates, filePath, {
      signal,
      label: '快手',
      referer: 'https://www.kuaishou.com/',
      stallMs: 60_000,
      onStage: (msg) => taskManager.progress(task.id, 0, msg, { progressKnown: false, stage: '正在下载' }),
      onProgress: (p) => {
        const pct = Math.min(99, p.percent);
        taskManager.progress(task.id, pct, `正在下载 ${pct.toFixed(0)}% · ${formatBytes(p.received)} / ${formatBytes(p.total)}`, { progressKnown: true, stage: '正在下载' });
      },
    });
    taskManager.progress(task.id, 0, '准备预览', { progressKnown: false, stage: '准备预览' });
    mediaLibrary.add(r.filePath);
    const media = await probeMedia(ffPath, r.filePath);
    taskManager.succeed(task.id, `下载完成 ${formatBytes(r.bytes)}`);
    return { filePath: r.filePath, bytes: r.bytes, media, title: video.title, platform: 'kuaishou', via: 'kuaishou', detail: null };
  } catch (e) {
    if (signal.aborted) {
      taskManager.update(task.id, { status: 'cancelled', progressKnown: false, message: '已取消下载', endedAt: Date.now() });
      throw new Error('已取消下载');
    }
    const msg = e instanceof DownloadStalledError
      ? '【快手】下载中断：' + Math.round(e.stallMs / 1000) + ' 秒没有收到新数据，请稍后重试。'
      : e instanceof Error ? e.message : String(e);
    taskManager.fail(task.id, msg);
    throw new Error(msg);
  }
}

async function importLink(input: string, signal: AbortSignal): Promise<LinkImportDto> {
  const link = extractMediaLink(input);
  if (!link) throw new Error('没有在这段文字里找到视频链接。请粘贴 http(s) 开头的视频页地址或 App 里的分享文案。');
  const ff = detectFfmpeg(loadSettings().ffmpegPath);
  if (!ff) throw new Error('未找到 ffmpeg，请在设置中指定路径');
  if (link.platform === 'kuaishou') return importKuaishou(link.url, ff.path, signal);
  const label = platformLabel(link.platform);
  const task = taskManager.create('download', `正在解析${label}链接`, { progressKnown: false, stage: '正在解析' });
  let ytError: LinkDownloadError | Error | undefined;
  try {
    const r = await ytDlpDownload({
      url: link.url,
      outDir: linkDir(),
      ffmpegPath: ff.path,
      cookies: loadSettings().linkCookies,
      platform: link.platform,
      signal,
      onProgress: (p) => {
        if (p.percent !== null) {
          const pct = Math.min(99, p.percent);
          const size = p.total ? ` · ${formatBytes(p.downloaded ?? 0)} / ${formatBytes(p.total)}` : '';
          taskManager.progress(task.id, pct, `${p.stage} ${pct.toFixed(0)}%${size}`, { progressKnown: true, stage: p.stage });
        } else {
          taskManager.progress(task.id, 0, p.stage, { progressKnown: false, stage: p.stage });
        }
      },
    });
    taskManager.progress(task.id, 0, '准备预览', { progressKnown: false, stage: '准备预览' });
    mediaLibrary.add(r.filePath);
    const media = await probeMedia(ff.path, r.filePath);
    taskManager.succeed(task.id, `下载完成 ${formatBytes(r.bytes)}`);
    return { filePath: r.filePath, bytes: r.bytes, media, title: r.title, platform: link.platform, via: 'yt-dlp', detail: null };
  } catch (e) {
    const cancelled = signal.aborted || (e instanceof LinkDownloadError && e.kind === 'cancelled');
    if (cancelled) {
      taskManager.update(task.id, { status: 'cancelled', progressKnown: false, message: '已取消下载', endedAt: Date.now() });
      throw new Error('已取消下载');
    }
    ytError = e instanceof Error ? e : new Error(String(e));
    const detail = ytError instanceof LinkDownloadError && ytError.detail ? `（${ytError.detail}）` : '';
    if (link.platform !== 'douyin') {
      taskManager.fail(task.id, ytError.message + detail);
      // 错误条上带一小段原始信息，方便用户判断或反馈
      throw new Error(ytError.message + (detail ? ' 原始信息：' + detail.slice(1, -1).slice(0, 160) : ''));
    }
    taskManager.fail(task.id, 'yt-dlp 没能下载这个抖音作品，改用内置抖音通路' + detail);
  }

  // 抖音后备通路
  const parseTask = taskManager.create('download', '正在解析抖音链接（较慢，通常 1–3 分钟，请耐心等待）', { progressKnown: false, stage: '正在解析抖音链接' });
  let parsed = false;
  try {
    const detail = await resolveVideo(link.url);
    taskManager.succeed(parseTask.id, '解析完成');
    parsed = true;
    signal.throwIfAborted();
    const r = await downloadVideo(detail.awemeId, signal);
    signal.throwIfAborted();
    return { filePath: r.filePath, bytes: r.bytes, media: r.media, title: detail.desc, platform: 'douyin', via: 'douyin', detail };
  } catch (e) {
    if (!parsed) taskManager.fail(parseTask.id, '解析失败');
    if (signal.aborted) throw new Error('已取消下载');
    const msg = e instanceof Error ? e.message : String(e);
    if (e instanceof DownloadStalledError) {
      throw new Error('抖音下载中断：' + Math.round(e.stallMs / 1000) + ' 秒没有收到新数据（已自动换线路、分块续传重试）。可能是网络不稳或抖音限速，请稍后重试；也可以在「粘贴链接」里导入浏览器 cookies.txt 后再试。');
    }
    throw new Error(`${ytError?.message ?? '下载失败'} 内置抖音通路也失败了：${msg}。抖音常常需要新鲜 cookies，可在「粘贴链接」里导入 cookies 后重试。`);
  }
}

// ---------------- IPC 注册 ----------------
function registerIpc(): void {
  handle(IPC.windowMinimize, () => {
    mainWindow?.minimize();
  });
  handle(IPC.windowToggleMaximize, () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  handle(IPC.windowClose, () => {
    mainWindow?.close();
  });
  handle(IPC.mediaPickLocal, async () => {
    const result = await dialog.showOpenDialog(mainWindow!, { properties: ['openFile'],
      filters: [{ name: '音视频素材', extensions: Object.keys(mediaTypes) }] });
    return result.canceled ? null : result.filePaths[0];
  });
  handle(IPC.mediaChooseVideoOutput, async (_e, source: string) => {
    mediaLibrary.url(source);
    const result = await dialog.showSaveDialog(mainWindow!, { title: '导出视频',
      defaultPath: path.join(loadSettings().outputDir || path.dirname(source), path.parse(source).name + '_edited.mp4'),
      filters: [{ name: 'MP4', extensions: ['mp4'] }] });
    videoTarget = result.canceled ? undefined : result.filePath;
    return videoTarget ?? null;
  });
  handle(IPC.mediaExportText, async (_e, format: TranscriptFormat, source: string, content: string) => {
    const suffixes: Record<TranscriptFormat, string> = { srt: '.srt', txt: '.txt', markdown: '.md', aiMarkdown: '.ai.md' };
    if (!Object.hasOwn(suffixes, format)) return { ok: false, error: '不支持的导出格式' };
    const base = path.parse(source).name || '转写';
    const suffix = suffixes[format];
    let partial: string | undefined;
    try {
      const result = await dialog.showSaveDialog(mainWindow!, {
        title: '导出转写稿',
        defaultPath: path.join(loadSettings().outputDir || app.getPath('documents'), base + suffix),
        filters: [{ name: format, extensions: [suffix.split('.').pop()!] }],
      });
      if (result.canceled || !result.filePath) return { ok: true, data: null };
      const target = path.resolve(result.filePath);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      partial = path.join(path.dirname(target), '.' + randomUUID() + suffix);
      await fs.promises.writeFile(partial, content, 'utf8');
      await fs.promises.rename(partial, target);
      return { ok: true, data: target };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (partial) await fs.promises.rm(partial, { force: true }).catch(() => undefined);
    }
  });
  handle(IPC.settingsGet, (): AppSettings => settingsForEditor());

  handle(IPC.settingsSet, (_e, patch: Partial<AppSettings>): AppSettings => {
    const next = saveSettings(patch);
    if (patch.browserEngine) resetBrowserSession();
    return settingsForEditor(next);
  });

  handle(IPC.settingsPickDir, async (): Promise<string | null> => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openDirectory', 'createDirectory'],
      title: '选择输出目录',
    });
    if (res.canceled || !res.filePaths[0]) return null;
    return res.filePaths[0];
  });

  handle(IPC.settingsDetectFfmpeg, () => {
    const s = loadSettings();
    return detectFfmpeg(s.ffmpegPath);
  });

  handle(IPC.douyinResolve, async (_e, input: string) => {
    const task = taskManager.create('parse', '正在解析', { progressKnown: false, stage: '正在解析' });
    try {
      const d = await resolveVideo(input);
      taskManager.succeed(task.id, '解析成功');
      return { ok: true as const, data: d };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      taskManager.fail(task.id, msg);
      return { ok: false as const, error: msg };
    }
  });

  handle(IPC.douyinHotWords, async () => {
    try {
      const session = await getBrowserSession();
      const res = await session.evaluateInDouyin<any>(HOT_LIST_FN, { base: DOUYIN_BASE_PARAMS });
      if (!res?.ok) throw new Error(res?.error ?? '获取热搜失败');
      return { ok: true as const, data: res.words as string[] };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  });

  handle(IPC.douyinHotVideos, async (_e, word: string) => {
    try {
      const session = await getBrowserSession();
      const res = await session.evaluateInDouyin<any>(HOTWORD_FN, { base: DOUYIN_BASE_PARAMS, word });
      if (!res?.ok) throw new Error(res?.error ?? '搜索失败');
      return { ok: true as const, data: res.items };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  });

  handle(IPC.mediaDownload, async (_e, awemeId: string) => {
    try {
      if (!/^\d{5,25}$/.test(awemeId)) throw new Error('作品编号无效');
      const r = await downloadVideo(awemeId);
      return { ok: true as const, data: r };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  });

  handle(IPC.linkImport, async (_e, input: string) => {
    if (linkJob) return { ok: false as const, error: '已有链接正在下载，请等它完成或先取消' };
    const controller = new AbortController();
    linkJob = controller;
    try {
      const data = await importLink(String(input ?? ''), controller.signal);
      return { ok: true as const, data };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    } finally {
      if (linkJob === controller) linkJob = undefined;
    }
  });

  handle(IPC.linkCancel, () => {
    linkJob?.abort();
  });

  handle(IPC.linkPickCookies, async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: '选择 cookies.txt',
      properties: ['openFile'],
      filters: [{ name: 'cookies.txt（Netscape 格式）', extensions: ['txt'] }],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    saveSettings({ linkCookies: { ...loadSettings().linkCookies, mode: 'file', file: res.filePaths[0] } });
    return res.filePaths[0];
  });

  handle(IPC.mediaWaveform, async (_e, filePath: string, buckets: number) => {
    try {
      const ff = detectFfmpeg(loadSettings().ffmpegPath);
      if (!ff || typeof filePath !== 'string' || !Object.hasOwn(mediaTypes, path.extname(filePath).slice(1).toLowerCase())) return null;
      return await getWaveform(ff.path, filePath, buckets);
    } catch {
      return null;
    }
  });

  handle(IPC.mediaKeyframes, async (_e, filePath: string) => {
    try {
      const ff = detectFfmpeg(loadSettings().ffmpegPath);
      if (!ff || typeof filePath !== 'string' || !Object.hasOwn(mediaTypes, path.extname(filePath).slice(1).toLowerCase())) return null;
      return await getKeyframes(ff.path, filePath);
    } catch {
      return null;
    }
  });

  handle(IPC.mediaSilence, async (_e, filePath: string, opts: { noiseDb?: number; minDur?: number }) => {
    try {
      const ff = detectFfmpeg(loadSettings().ffmpegPath);
      if (!ff) throw new Error('未找到 ffmpeg，请在设置中指定路径');
      if (typeof filePath !== 'string' || !Object.hasOwn(mediaTypes, path.extname(filePath).slice(1).toLowerCase())) throw new Error('文件格式不支持');
      const info = await probeMedia(ff.path, filePath);
      if (!info.hasAudio) return { ok: true as const, data: { ranges: [], options: { noiseDb: Number(opts?.noiseDb) || -35, minDur: Number(opts?.minDur) || 0.5 }, hasAudio: false } };
      return { ok: true as const, data: await detectSilence(ff.path, filePath, info.duration, opts ?? {}) };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  });

  handle(IPC.appCheckUpdate, async (_e, force: boolean) => {
    if (force !== true && loadSettings().checkUpdates === false) return null;
    return checkForUpdate(app.getVersion(), { url: process.env.CLIPSCRIBE_UPDATE_URL || undefined });
  });
  handle(IPC.appOpenRelease, async (_e, url: unknown) => {
    if (!isReleaseUrl(url)) return false;
    try {
      await shell.openExternal(url);
      return true;
    } catch {
      return false;
    }
  });

  const supportedMedia = (filePath: unknown): filePath is string => typeof filePath === 'string' && Object.hasOwn(mediaTypes, path.extname(filePath).slice(1).toLowerCase());
  handle(IPC.mediaThumbnails, async (_e, filePath: string, opts: unknown) => {
    try {
      const ff = detectFfmpeg(loadSettings().ffmpegPath);
      if (!ff || !supportedMedia(filePath)) return null;
      return await thumbs().getThumbnails(ff.path, filePath, opts);
    } catch {
      return null;
    }
  });
  handle(IPC.mediaFrameAt, async (_e, filePath: string, timeSec: number, height: number) => {
    try {
      const ff = detectFfmpeg(loadSettings().ffmpegPath);
      if (!ff || !supportedMedia(filePath)) return null;
      return await thumbs().getFrameAt(ff.path, filePath, timeSec, height);
    } catch {
      return null;
    }
  });

  handle(IPC.mediaProbe, async (_e, filePath: string) => {
    try {
      const ff = detectFfmpeg(loadSettings().ffmpegPath);
      if (!ff) throw new Error('未找到 ffmpeg，请在设置中指定路径');
      if (!Object.hasOwn(mediaTypes, path.extname(filePath).slice(1).toLowerCase())) throw new Error('文件格式不支持');
      const info = await probeMedia(ff.path, filePath);
      mediaLibrary.add(filePath);
      return { ok: true as const, data: info };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  });

  handle(IPC.mediaRender, async (_e, inputPath: string, outputPath: string, opts: ClipOptionsDto) => {
    const task = taskManager.create('render', '正在导出 MP4', { progressKnown: true, stage: '正在导出 MP4' });
    try {
      const ff = detectFfmpeg(loadSettings().ffmpegPath);
      if (!ff) throw new Error('未找到 ffmpeg，请在设置中指定路径');
      mediaLibrary.url(inputPath);
      if (!videoTarget || outputPath !== videoTarget) throw new Error('请先选择导出位置');
      videoTarget = undefined;
      const r = await renderClip(ff.path, inputPath, outputPath, opts, (pct) =>
        taskManager.progress(task.id, pct, `正在导出 MP4 ${pct.toFixed(0)}%`, { progressKnown: true, stage: '正在导出 MP4' })
      );
      mediaLibrary.add(r.filePath);
      taskManager.succeed(task.id, `导出完成 ${formatBytes(r.bytes)}`);
      return { ok: true as const, data: r };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      taskManager.fail(task.id, msg);
      return { ok: false as const, error: msg };
    }
  });

  handle(IPC.mediaExportMedia, async (_e, inputPath: string, category: 'video' | 'audio', preset: MediaExportPreset, opts: ClipOptionsDto) => {
    try {
      const categorySpecs = Object.hasOwn(EXPORT_PRESETS, category) ? EXPORT_PRESETS[category] : null;
      const spec = categorySpecs && Object.hasOwn(categorySpecs, preset) ? categorySpecs[preset] : null;
      if (!spec) throw new Error(`不支持的导出预设：${category}/${preset}`);

      const ff = detectFfmpeg(loadSettings().ffmpegPath);
      if (!ff) throw new Error('未找到 ffmpeg，请在设置中指定路径');
      mediaLibrary.url(inputPath);
      const info = await probeMedia(ff.path, inputPath);
      if (category === 'video' && !info.videoCodec) throw new Error('素材没有视频轨道');
      if (category === 'audio' && !info.hasAudio) throw new Error('素材没有音频轨道');

      const base = path.parse(inputPath).name || 'clip';
      const defaultDir = loadSettings().outputDir || path.dirname(inputPath);
      const result = await dialog.showSaveDialog(mainWindow!, {
        title: spec.title,
        defaultPath: path.join(defaultDir, `${base}_edited.${spec.ext}`),
        filters: [{ name: spec.filterName, extensions: [spec.ext] }],
      });
      if (result.canceled || !result.filePath) return { ok: true as const, data: null };
      if (path.resolve(inputPath).toLowerCase() === path.resolve(result.filePath).toLowerCase()) {
        throw new Error('导出位置与原片相同');
      }

      const label = preset.toUpperCase();
      const stage = `正在导出 ${label}`;
      const task = taskManager.create('render', `${stage} 0%`, { progressKnown: true, stage });
      try {
        const onProgress = (pct: number) =>
          taskManager.progress(task.id, pct, `${stage} ${pct.toFixed(0)}%`, { progressKnown: true, stage });
        const r =
          category === 'video'
            ? await renderClip(ff.path, inputPath, result.filePath, opts, onProgress)
            : await renderAudio(ff.path, inputPath, result.filePath, preset as AudioExportPreset, opts, onProgress);
        mediaLibrary.add(r.filePath);
        taskManager.succeed(task.id, `导出完成 ${formatBytes(r.bytes)}`);
        return { ok: true as const, data: r };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        taskManager.fail(task.id, msg);
        return { ok: false as const, error: msg };
      }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  });

  const losslessInput = (opts: ClipOptionsDto | undefined) => ({
    ranges: Array.isArray(opts?.ranges) ? opts!.ranges : undefined,
    start: typeof opts?.start === 'number' ? opts.start : undefined,
    end: typeof opts?.end === 'number' ? opts.end : undefined,
    smart: opts?.smart === true,
  });
  handle(IPC.mediaLosslessPlan, async (_e, inputPath: string, opts: ClipOptionsDto) => {
    try {
      const ff = detectFfmpeg(loadSettings().ffmpegPath);
      if (!ff) throw new Error('未找到 ffmpeg，请在设置中指定路径');
      if (!supportedMedia(inputPath)) throw new Error('文件格式不支持');
      const info = await probeMedia(ff.path, inputPath);
      return { ok: true as const, data: await planLossless(ff.path, inputPath, info, losslessInput(opts)) };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  });

  handle(IPC.mediaExportLossless, async (_e, inputPath: string, opts: ClipOptionsDto) => {
    try {
      const ff = detectFfmpeg(loadSettings().ffmpegPath);
      if (!ff) throw new Error('未找到 ffmpeg，请在设置中指定路径');
      if (!supportedMedia(inputPath)) throw new Error('文件格式不支持');
      mediaLibrary.url(inputPath);
      const info = await probeMedia(ff.path, inputPath);
      const planned = await planLossless(ff.path, inputPath, info, losslessInput(opts));
      if (!planned.supported) throw new Error(planned.reason || '这个文件不能无损导出');

      const parsed = path.parse(inputPath);
      const defaultDir = loadSettings().outputDir || parsed.dir;
      const result = await dialog.showSaveDialog(mainWindow!, {
        title: '无损快速导出',
        defaultPath: path.join(defaultDir, `${parsed.name || 'clip'}_cut.${planned.ext}`),
        filters: [{ name: planned.ext.toUpperCase(), extensions: [planned.ext] }],
      });
      if (result.canceled || !result.filePath) return { ok: true as const, data: null };
      const outPath = /\.[^\\/.]+$/.test(result.filePath) ? result.filePath : `${result.filePath}.${planned.ext}`;
      if (path.resolve(inputPath).toLowerCase() === path.resolve(outPath).toLowerCase()) throw new Error('导出位置与原片相同');

      const stage = planned.smart?.active ? '正在智能无损导出' : '正在无损导出';
      const task = taskManager.create('render', `${stage} 0%`, { progressKnown: true, stage });
      try {
        const r = await exportLossless(ff.path, inputPath, outPath, planned, (pct) =>
          taskManager.progress(task.id, pct, `${stage} ${pct.toFixed(0)}%`, { progressKnown: true, stage })
        );
        let srtPath: string | undefined;
        if (Array.isArray(opts?.subtitles) && opts.subtitles.length) {
          const plan = r.plan;
          const cues = remapCuesToSegments(opts.subtitles, plan.segments);
          if (cues.length) {
            srtPath = path.join(path.dirname(r.filePath), `${path.parse(r.filePath).name}.srt`);
            fs.writeFileSync(srtPath, makeSrt(cues), 'utf8');
          }
        }
        mediaLibrary.add(r.filePath);
        taskManager.succeed(task.id, `${r.plan.smart?.active ? '智能无损' : '无损'}导出完成 ${formatBytes(r.bytes)}`);
        return { ok: true as const, data: { ...r, srtPath } };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        taskManager.fail(task.id, msg);
        return { ok: false as const, error: msg };
      }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  });

  /**
   * 本地文件 -> 预览 URL。Chromium 播不了的格式（AVI / FLV / H.265 …）先在这里转成小的预览代理再返回；
   * 导出、转写、无损导出仍然用原文件。代理失败时退回原文件（预览会提示无法播放，其余功能不受影响）。
   */
  handle(IPC.mediaPlayableUrl, async (_e, file: string) => {
    const original = mediaLibrary.url(file);
    try {
      const ff = detectFfmpeg(loadSettings().ffmpegPath);
      if (!ff || !supportedMedia(file)) return original;
      const info = await probeMedia(ff.path, file);
      if (!needsPreviewProxy(file, info.videoCodec)) return original;
      const stage = '正在生成预览';
      const task = taskManager.create('render', `${stage} 0%`, { progressKnown: true, stage });
      try {
        const proxy = await proxies().ensure(ff.path, file, info, (pct) =>
          taskManager.progress(task.id, pct, `${stage} ${pct.toFixed(0)}%`, { progressKnown: true, stage })
        );
        taskManager.succeed(task.id, '预览已就绪');
        mediaLibrary.add(proxy);
        return mediaLibrary.url(proxy);
      } catch (err) {
        taskManager.fail(task.id, err instanceof Error ? err.message : String(err));
        return original;
      }
    } catch {
      return original;
    }
  });

  handle(IPC.mediaParseSubtitle, async (_e, filePath: string) => {
    try {
      if (filePath !== approvedSubtitle) throw new Error('请先选择字幕文件');
      const content = fs.readFileSync(filePath, 'utf8');
      return { ok: true as const, data: parseSrt(content) };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  });

  handle(IPC.mediaOpenSubtitleFile, async (): Promise<string | null> => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openFile'],
      title: '选择字幕文件',
      filters: [{ name: '字幕文件', extensions: ['srt'] }],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    approvedSubtitle = res.filePaths[0];
    return approvedSubtitle;
  });

  handle(IPC.aiTest, async () => {
    const s = loadSettings();
    try {
      const r = await testConnection({ ...DEFAULT_AI_CONFIG, ...s.ai });
      return r.ok
        ? { ok: true as const, data: { message: r.message, latencyMs: r.latencyMs } }
        : { ok: false as const, error: r.message };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  });

  handle(IPC.aiChat, async (_e, messages: { role: any; content: string }[]) => {
    try {
      const s = loadSettings();
      const r = await chat({ ...DEFAULT_AI_CONFIG, ...s.ai }, messages as any);
      return { ok: true as const, data: { content: r.content } };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  });

  handle(IPC.aiGenerate, async (_e, task: string, payload: Record<string, unknown>) => {
    const t = taskManager.create('ai', 'AI 生成中', { progressKnown: false, stage: 'AI 生成中' });
    try {
      const s = loadSettings();
      const r = await runAiTask({ ...DEFAULT_AI_CONFIG, ...s.ai }, task as any, payload as any);
      taskManager.succeed(t.id, 'AI 生成完成');
      return { ok: true as const, data: { content: r.content } };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      taskManager.fail(t.id, msg);
      return { ok: false as const, error: msg };
    }
  });

  handle(IPC.aiSuggestCuts, async (_e, cues: { index: number; text: string }[]) => {
    const t = taskManager.create('ai', 'AI 正在找可删的句子', { progressKnown: false, stage: 'AI 分析中' });
    try {
      if (!Array.isArray(cues) || !cues.length) throw new Error('还没有字幕，先转写或导入 SRT');
      const s = loadSettings();
      const list = await suggestCuts({ ...DEFAULT_AI_CONFIG, ...s.ai }, cues.slice(0, 1500));
      taskManager.succeed(t.id, `AI 建议删除 ${list.length} 句`);
      return { ok: true as const, data: list };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      taskManager.fail(t.id, msg);
      return { ok: false as const, error: msg };
    }
  });

  // ---------------- 项目文件 ----------------
  handle(IPC.projectSave, async (_e, filePath: string | null, json: string) => {
    try {
      let target = filePath;
      if (!target) {
        const res = await dialog.showSaveDialog(mainWindow!, {
          title: '保存项目',
          defaultPath: path.join(outputDir(), '未命名项目.' + PROJECT_EXT),
          filters: [{ name: 'ClipScribe 项目', extensions: [PROJECT_EXT] }],
        });
        if (res.canceled || !res.filePath) return { ok: true as const, data: null };
        target = res.filePath;
        if (path.extname(target).toLowerCase() !== '.' + PROJECT_EXT) target += '.' + PROJECT_EXT;
      }
      if (!isProjectPath(target)) throw new Error('项目文件必须以 .' + PROJECT_EXT + ' 结尾');
      if (!isProjectText(json)) throw new Error('项目内容无效或过大');
      const destination = target;
      await projectDisk.run(async () => {
        await writeAtomic(destination, json);
        await rememberRecent(destination);
      });
      return { ok: true as const, data: target };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  });

  handle(IPC.projectOpen, async (_e, filePath?: string | null) => {
    try {
      let target = filePath || null;
      if (!target) {
        const res = await dialog.showOpenDialog(mainWindow!, {
          title: '打开项目',
          properties: ['openFile'],
          filters: [{ name: 'ClipScribe 项目', extensions: [PROJECT_EXT] }],
        });
        if (res.canceled || !res.filePaths[0]) return { ok: true as const, data: null };
        target = res.filePaths[0];
      }
      if (!isProjectPath(target)) throw new Error('请选择 .' + PROJECT_EXT + ' 项目文件');
      const source = target;
      const { text } = await projectDisk.run(async () => {
        const project = await readProjectFile(source).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') throw new Error('项目文件不存在：' + source);
          throw error;
        });
        await rememberRecent(source);
        return project;
      });
      return { ok: true as const, data: { filePath: target, text } };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  });

  handle(IPC.projectRecent, () => projectDisk.run(listRecent));

  handle(IPC.projectAutosave, (_e, json: string) => {
    if (!isProjectText(json)) return;
    const file = autosaveFile();
    return projectDisk.run(() => json ? writeAtomic(file, json) : fs.promises.rm(file, { force: true }));
  });

  handle(IPC.projectReadAutosave, () =>
    projectDisk.run(() => readProjectFile(autosaveFile())).catch(() => null),
  );

  handle(IPC.tasksList, () => taskManager.list());

  // ---------------- ASR ----------------
  handle(IPC.asrStatus, (): AsrStatusDto => {
    const { cliPath, modelPath } = detectAsr();
    const models: { name: string; size: number }[] = [];
    for (const root of [modelsDir(), path.join(process.resourcesPath || '', 'app.asar.unpacked', 'resources', 'asr', 'models'), path.join(app.getAppPath(), 'resources', 'asr', 'models')]) {
      try {
        if (!fs.existsSync(root)) continue;
        for (const f of fs.readdirSync(root)) {
          if (!f.startsWith('ggml-') || !f.endsWith('.bin')) continue;
          models.push({ name: f, size: fs.statSync(path.join(root, f)).size });
        }
      } catch {
        /* ignore */
      }
    }
    models.sort((a, b) => b.size - a.size);
    return {
      cliReady: !!cliPath,
      modelReady: !!modelPath,
      cliPath,
      modelPath,
      models,
      available: ASR_MODELS.map((m) => ({ ...m })),
      modelsDir: modelsDir(),
    };
  });

  handle(IPC.asrDownloadModel, async (_e, name: string) => {
    const info = ASR_MODELS.find((m) => m.name === name);
    if (!info) return { ok: false as const, error: `未知模型：${name}` };
    const task = taskManager.create('ai', `下载模型 ${info.name}`, { progressKnown: true, stage: '下载模型' });
    try {
      const r = await downloadModel(info, (p) =>
        taskManager.progress(task.id, p.percent, `下载 ${info.name} ${p.percent.toFixed(0)}%`, {
          progressKnown: true,
          stage: '下载模型',
        })
      );
      taskManager.succeed(task.id, `模型下载完成 ${(r.bytes / 1048576).toFixed(0)} MB`);
      return { ok: true as const, data: r };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      taskManager.fail(task.id, msg);
      return { ok: false as const, error: msg };
    }
  });

  handle(IPC.asrCancel, cancelRecognition);
  handle(IPC.asrTranscribe, async (_event, file: string, opts?: { language?: string; threads?: number }) => {
    if (recognition) return { ok: false, error: '已有转写任务正在执行' };
    const controller = new AbortController();
    recognition = controller;
    const task = taskManager.create('asr', '准备转写', { progressKnown: false, stage: '准备转写' });
    let temp: string | undefined;
    try {
      mediaLibrary.url(file);
      const cfg = loadSettings();
      const language = opts?.language || 'auto';
      let result;
      if (cfg.asrEngine === 'faster') {
        const resources = app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked') : app.getAppPath();
        result = await faster.transcribe(path.join(resources, 'resources', 'python', 'worker.py'),
          cfg, file, language, message => taskManager.progress(task.id, 0, message, { progressKnown: false, stage: message }));
      } else {
        const { cliPath, modelPath } = detectAsr();
        const ff = detectFfmpeg(cfg.ffmpegPath);
        if (!cliPath || !modelPath || !ff) throw new Error('请检查 FFmpeg、whisper.cpp 和本地模型');
        temp = fs.mkdtempSync(path.join(app.getPath('temp'), 'clipscribe-asr-'));
        const wav = path.join(temp, 'audio.wav');
        taskManager.progress(task.id, 0, '提取音频中', { progressKnown: false, stage: '提取音频中' });
        await extractAudio(ff.path, file, wav, controller.signal);
        taskManager.progress(task.id, 0, '识别中', { progressKnown: false, stage: '识别中' });
        const r = await transcribe(wav, { cliPath, modelPath, language, threads: opts?.threads,
          signal: controller.signal, onProgress: sec => taskManager.progress(task.id, 0, '已识别 ' + sec.toFixed(1) + ' 秒', { progressKnown: false, stage: '识别中' }) });
        result = { language: r.language, segments: r.segments.map((s, i) =>
          ({ index: i + 1, start: s.start, end: s.end, text: s.text })) };
      }
      if (controller.signal.aborted) throw new Error('转写已取消');
      taskManager.succeed(task.id, '转写完成 ' + result.segments.length + ' 段');
      return { ok: true, data: result };
    } catch (e) {
      const message = controller.signal.aborted ? '转写已取消' : e instanceof Error ? e.message : String(e);
      if (controller.signal.aborted) taskManager.update(task.id, { status: 'cancelled', progressKnown: false, message, endedAt: Date.now() });
      else taskManager.fail(task.id, message);
      return { ok: false, error: message };
    } finally {
      recognition = undefined;
      if (temp) await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 3 }).catch(console.warn);
    }
  });
}

// ---------------- 生命周期 ----------------
app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  protocol.handle('media', (request) => (new URL(request.url).host === 'thumb' ? thumbs().serve(request) : mediaLibrary.serve(request)));
  taskManager.on('update', (task) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC.evtTaskUpdate, task);
    }
  });
  registerIpc();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  resetBrowserSession();
  if (process.platform !== 'darwin') app.quit();
});

let drainingProjectSaves = false;
let projectQuitReleased = false;
app.on('before-quit', (event) => {
  if (!projectQuitReleased && projectDisk.busy) {
    event.preventDefault();
    if (!drainingProjectSaves) {
      drainingProjectSaves = true;
      // A disconnected drive must not hold shutdown forever.
      const release = () => {
        if (projectQuitReleased) return;
        projectQuitReleased = true;
        app.quit();
      };
      const timeout = setTimeout(release, 3000);
      void projectDisk.drain().then(() => { clearTimeout(timeout); release(); });
    }
    return;
  }
  cancelRecognition();
  linkJob?.abort();
  resetBrowserSession();
});
