import type { LinkPlatform } from './mediaLink.js';
import type { UpdateInfo } from './update.js';
/**
 * IPC 契约 —— 主进程与渲染进程共享的类型定义
 */

export interface VideoCandidateDto {
  quality: string;
  bitrate: number;
  url: string;
  width: number;
  height: number;
  codec: string;
}

export interface VideoDetailDto {
  awemeId: string;
  desc: string;
  author: string;
  authorId: string;
  duration: number;
  cover: string;
  candidates: VideoCandidateDto[];
  isImage: boolean;
  images: string[];
  stats: { likes: number; comments: number; shares: number; collects: number };
}

export interface ClipOptionsDto {
  start?: number;
  end?: number;
  /** 多片段：按顺序拼接的原片区间（已和入点/出点求交）。有值时优先于 start/end */
  ranges?: { start: number; end: number }[];
  aspect: 'origin' | 'vertical' | 'horizontal' | 'square';
  blurredBackground?: boolean;
  speed?: number;
  volume?: number;
  fadeIn?: number;
  fadeOut?: number;
  quality?: 'high' | 'medium' | 'low';
  /** 无损导出的「智能模式」：切点精确到帧，只重编码入点到下一个关键帧、上一个关键帧到出点 */
  smart?: boolean;
  /** 内联字幕（毫秒转秒由主进程处理） */
  subtitles?: { index: number; start: number; end: number; text: string }[];
  subtitleStyle?: {
    fontFamily: string;
    fontSize: number;
    primaryColor: string;
    outlineColor: string;
    outlineWidth: number;
    shadow: number;
    alignment: 'bottom' | 'top' | 'middle';
    marginV: number;
    bold: boolean;
  };
}

export interface MediaInfoDto {
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  videoCodec: string;
  audioCodec: string;
  bitrate: number;
}

export type TranscriptFormat = 'txt' | 'srt' | 'markdown' | 'aiMarkdown';
export type ExportCategory = 'video' | 'audio' | 'text';
export type VideoExportPreset = 'mp4';
export type AudioExportPreset = 'mp3' | 'm4a' | 'wav';
export type MediaExportPreset = VideoExportPreset | AudioExportPreset;
export type TextExportScope = 'full' | 'clip';
export type AsrLanguage = 'auto' | 'en' | 'zh';
export interface AppSettings {
  asrEngine: 'cpp' | 'faster';
  pythonPath: string;
  modelPath: string;
  /** AI 模型（OpenAI 兼容接口）。apiKey 发给渲染进程时只是占位符 */
  ai: {
    apiKey: string;
    baseUrl: string;
    model: string;
    temperature: number;
    maxTokens: number;
  };
  outputDir: string;
  ffmpegPath: string;
  /** 浏览器通道：auto = 优先 Electron 内置 Chromium，失败降级系统 Chrome */
  browserEngine: 'auto' | 'electron' | 'chrome';
  /** 链接导入遇到需要登录的视频时，给 yt-dlp 的 cookies 来源 */
  linkCookies: LinkCookiesSettings;
  /** 启动时查 GitHub Releases 有没有新版（只提示，不下载安装） */
  checkUpdates: boolean;
}

export interface LinkCookiesSettings {
  mode: 'none' | 'browser' | 'file';
  browser: 'edge' | 'chrome' | 'firefox';
  /** cookies.txt（Netscape 格式）的路径 */
  file: string;
}

export interface LinkImportDto {
  filePath: string;
  bytes: number;
  media: MediaInfoDto;
  title: string;
  platform: LinkPlatform;
  /** 实际走的下载通道 */
  via: 'yt-dlp' | 'douyin' | 'kuaishou';
  /** 走内置抖音通路时附带作品信息 */
  detail: VideoDetailDto | null;
}

export interface TaskState {
  id: string;
  kind: 'parse' | 'download' | 'render' | 'ai' | 'asr';
  status: 'pending' | 'running' | 'success' | 'failed' | 'cancelled';
  progress: number;
  progressKnown?: boolean;
  stage?: string;
  message: string;
  startedAt: number;
  endedAt?: number;
}

export interface ApiError {
  ok: false;
  error: string;
}
export interface ApiOk<T> {
  ok: true;
  data: T;
}
export type ApiResult<T> = ApiOk<T> | ApiError;

/** 波形峰值，见 src/main/core/waveform.ts */
export interface WaveformDto {
  /** 0..1，长度等于请求的桶数 */
  peaks: number[];
  /** 秒 */
  duration: number;
}

export interface ThumbnailsDto {
  /** 每张缩略图的时间（秒） */
  times: number[];
  /** 和 times 一一对应的 media://thumb/<令牌> 地址，可直接放进 <img src> */
  urls: string[];
}

/** 无损导出的一段：reqStart/reqEnd 是用户选的，start/end 是贴到关键帧后的实际切点 */
export interface LosslessSegmentDto {
  reqStart: number;
  reqEnd: number;
  start: number;
  end: number;
  /** 入点往前移了多少秒 */
  shift: number;
  snapped: boolean;
  seek?: number;
  /** 智能模式：头 / 中 / 尾（头尾重编码，中间原样拷贝） */
  parts?: { kind: 'head' | 'copy' | 'tail' | 'all'; from: number; to: number; start: number; end: number; frames: number }[];
}
export interface LosslessPlanDto {
  supported: boolean;
  reason?: string;
  /** 输出容器 = 原片容器 */
  ext: string;
  hasVideo: boolean;
  segments: LosslessSegmentDto[];
  /** 实际成片时长（秒） */
  duration: number;
  keyframes: number;
  maxShift: number;
  /** 智能模式：requested = 用户勾选；active = 实际使用；reason = 没能使用时的原因（界面直接显示） */
  smart?: {
    requested: boolean;
    active: boolean;
    reason?: string;
    codec?: string;
    profile?: string;
    level?: number;
    reencodedFrames: number;
    copiedFrames: number;
    /** 一帧的时长（秒），也是切点误差上限 */
    frameDur: number;
  };
  /** 导出时智能模式失败、已回退到普通无损的原因 */
  smartFallback?: string;
}
export interface LosslessExportDto {
  filePath: string;
  bytes: number;
  ms: number;
  plan: LosslessPlanDto;
  /** 有字幕时顺带写出的、按实际切点重映射的 SRT */
  srtPath?: string;
}

export interface DyVideoApi {
  settings: {
    get(): Promise<AppSettings>;
    set(patch: Partial<AppSettings>): Promise<AppSettings>;
    /** 系统默认输出目录 */
    pickOutputDir(): Promise<string | null>;
    /** 定位可用的 ffmpeg */
    detectFfmpeg(): Promise<{ path: string; source: string } | null>;
  };
  douyin: {
    /** 解析链接 -> 作品详情 */
    resolve(input: string): Promise<ApiResult<VideoDetailDto>>;
    /** 热门搜索，用于无链接时找素材 */
    hotWords(): Promise<ApiResult<string[]>>;
    hotVideos(word: string): Promise<ApiResult<HotVideoDto[]>>;
  };
  link: {
    /** 从链接或分享文案下载视频，完成后返回可直接导入的本地文件 */
    import(input: string): Promise<ApiResult<LinkImportDto>>;
    /** 取消正在进行的链接下载 */
    cancel(): Promise<void>;
    /** 选择 cookies.txt，选中后写入设置 */
    pickCookiesFile(): Promise<string | null>;
  };
  media: {
    pickLocal(): Promise<string | null>;
    droppedPath(file: File): string;
    exportText(format: TranscriptFormat, sourceName: string, content: string): Promise<ApiResult<string | null>>;
    chooseVideoOutput(source: string): Promise<string | null>;
    /** 下载作品到本地 */
    download(
      awemeId: string,
      opts?: { qualityIndex?: number }
    ): Promise<ApiResult<{ filePath: string; bytes: number; media: MediaInfoDto }>>;
    probe(filePath: string): Promise<ApiResult<MediaInfoDto>>;
    /** 同 window.clipscribe.getWaveform */
    getWaveform?(filePath: string, buckets: number): Promise<WaveformDto | null>;
    getThumbnails?(filePath: string, opts: { intervalSec: number; height: number }): Promise<ThumbnailsDto | null>;
    getFrameAt?(filePath: string, timeSec: number, height: number): Promise<string | null>;
    /** 关键帧时间（升序，秒）；没有视频或失败返回 null */
    getKeyframes?(filePath: string): Promise<number[] | null>;
    /** 静音检测（ffmpeg silencedetect，不写文件） */
    detectSilence?(filePath: string, opts: { noiseDb: number; minDur: number }): Promise<ApiResult<{ ranges: { start: number; end: number }[]; options: { noiseDb: number; minDur: number }; hasAudio: boolean }>>;
    /** 无损快速导出：先算出贴到关键帧后的实际切点（不写文件） */
    losslessPlan?(inputPath: string, opts: Pick<ClipOptionsDto, 'start' | 'end' | 'ranges' | 'smart'>): Promise<ApiResult<LosslessPlanDto>>;
    /** 无损快速导出（ffmpeg -c copy，保持原容器；取消返回 null） */
    exportLossless?(inputPath: string, opts: ClipOptionsDto): Promise<ApiResult<LosslessExportDto | null>>;
    /** 执行剪辑渲染 */
    render(
      inputPath: string,
      outputPath: string,
      opts: ClipOptionsDto
    ): Promise<ApiResult<{ filePath: string; bytes: number }>>;
    /** 统一媒体导出（选择输出文件 + 预设编码 + 原子提交；取消返回 null） */
    exportMedia(
      inputPath: string,
      category: 'video' | 'audio',
      preset: MediaExportPreset,
      opts: ClipOptionsDto
    ): Promise<ApiResult<{ filePath: string; bytes: number } | null>>;
    /** 本地文件 -> 可播放 URL（供 <video> 预览） */
    toPlayableUrl(filePath: string): Promise<string>;
    /** 解析字幕文件 */
    parseSubtitle(filePath: string): Promise<ApiResult<SubtitleCueDto[]>>;
    /** 弹出文件选择框选择 SRT */
    openSubtitleFile(): Promise<string | null>;
  };
  project: {
    /** 保存项目；filePath 为空时弹出另存为。取消返回 null */
    save(filePath: string | null, json: string): Promise<ApiResult<string | null>>;
    /** 打开项目；filePath 为空时弹出选择框。取消返回 null */
    open(filePath?: string | null): Promise<ApiResult<{ filePath: string; text: string } | null>>;
    recent(): Promise<RecentProjectDto[]>;
    /** 自动保存（没有项目路径时写到用户目录） */
    autosave(json: string): Promise<void>;
    /** 上次自动保存的内容（没有返回 null） */
    readAutosave(): Promise<{ text: string; savedAt: number } | null>;
  };
  ai: {
    /** 让模型挑出可以删掉的字幕句（废话、重复），只返回建议，不改任何东西 */
    suggestCuts(cues: { index: number; text: string }[]): Promise<ApiResult<AiCutSuggestionDto[]>>;
    test(): Promise<ApiResult<{ message: string; latencyMs: number }>>;
    chat(messages: { role: 'system' | 'user' | 'assistant'; content: string }[]): Promise<ApiResult<{ content: string }>>;
    /** 预置能力：生成标题/话题、字幕断句、视频摘要 */
    generate(task: string, payload: Record<string, unknown>): Promise<ApiResult<{ content: string }>>;
  };
  tasks: {
    list(): Promise<TaskState[]>;
    onUpdate(listener: (task: TaskState) => void): () => void;
  };
  app: {
    /** 查 GitHub Releases latest；设置里关掉或失败返回 null（force 忽略设置，给「检查更新」按钮用） */
    checkUpdate(force?: boolean): Promise<UpdateInfo | null>;
    /** 在系统浏览器打开本仓库的 Release 页（其它地址会被拒绝） */
    openRelease(url: string): Promise<boolean>;
  };
  window: {
    minimize(): Promise<void>;
    toggleMaximize(): Promise<void>;
    close(): Promise<void>;
  };
  asr: {
    cancel(): Promise<void>;
    /** ASR 引擎与模型状态 */
    status(): Promise<AsrStatusDto>;
    /** 对本地视频转写，产出字幕分段 */
    transcribe(
      videoPath: string,
      opts?: { language?: string; threads?: number }
    ): Promise<ApiResult<AsrTranscribeDto>>;
    /** 下载 ASR 模型到用户数据目录 */
    downloadModel(
      name: string
    ): Promise<ApiResult<{ filePath: string; bytes: number }>>;
  };
}

export interface RecentProjectDto {
  path: string;
  name: string;
  savedAt: number;
}

export interface AiCutSuggestionDto {
  /** 字幕序号（从 1 开始，对应传入的 index） */
  index: number;
  reason: string;
}

export interface HotVideoDto {
  awemeId: string;
  desc: string;
  author: string;
  duration: number;
  cover: string;
  playUrl: string;
}

export interface SubtitleCueDto {
  index: number;
  start: number;
  end: number;
  text: string;
}

export interface AsrModelInfoDto {
  name: string;
  label: string;
  size: number;
  url: string;
  note: string;
}

export interface AsrStatusDto {
  /** whisper-cli 是否就绪 */
  cliReady: boolean;
  /** 模型是否就绪 */
  modelReady: boolean;
  cliPath: string | null;
  modelPath: string | null;
  /** 已安装的模型列表 */
  models: { name: string; size: number }[];
  /** 可下载的模型清单 */
  available: AsrModelInfoDto[];
  /** 模型存放目录 */
  modelsDir: string;
}

export interface AsrTranscribeDto {
  language: string;
  segments: SubtitleCueDto[];
}

export const IPC = {
  mediaPickLocal: 'media:pickLocal',
  mediaExportText: 'media:exportText',
  mediaChooseVideoOutput: 'media:chooseVideoOutput',
  asrCancel: 'asr:cancel',
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  settingsPickDir: 'settings:pickDir',
  settingsDetectFfmpeg: 'settings:detectFfmpeg',
  douyinResolve: 'douyin:resolve',
  douyinHotWords: 'douyin:hotWords',
  douyinHotVideos: 'douyin:hotVideos',
  mediaDownload: 'media:download',
  linkImport: 'link:import',
  linkCancel: 'link:cancel',
  linkPickCookies: 'link:pickCookies',
  mediaProbe: 'media:probe',
  mediaWaveform: 'media:waveform',
  mediaKeyframes: 'media:keyframes',
  mediaSilence: 'media:silence',
  appCheckUpdate: 'app:checkUpdate',
  appOpenRelease: 'app:openRelease',
  mediaThumbnails: 'media:thumbnails',
  mediaFrameAt: 'media:frameAt',
  mediaRender: 'media:render',
  mediaExportMedia: 'media:exportMedia',
  mediaLosslessPlan: 'media:losslessPlan',
  mediaExportLossless: 'media:exportLossless',
  mediaPlayableUrl: 'media:playableUrl',
  mediaParseSubtitle: 'media:parseSubtitle',
  mediaOpenSubtitleFile: 'media:openSubtitleFile',
  aiTest: 'ai:test',
  aiSuggestCuts: 'ai:suggestCuts',
  projectSave: 'project:save',
  projectOpen: 'project:open',
  projectRecent: 'project:recent',
  projectAutosave: 'project:autosave',
  projectReadAutosave: 'project:readAutosave',
  aiChat: 'ai:chat',
  aiGenerate: 'ai:generate',
  tasksList: 'tasks:list',
  asrStatus: 'asr:status',
  asrTranscribe: 'asr:transcribe',
  asrDownloadModel: 'asr:downloadModel',
  windowMinimize: 'window:minimize',
  windowToggleMaximize: 'window:toggleMaximize',
  windowClose: 'window:close',
  /** 主进程 -> 渲染进程 推送 */
  evtTaskUpdate: 'evt:taskUpdate',
  evtDownloadProgress: 'evt:downloadProgress',
  evtRenderProgress: 'evt:renderProgress',
} as const;

/** window.clipscribe：给渲染进程用的小工具集，失败一律返回 null，不抛错 */
export interface ClipscribeGlobal {
  getWaveform(filePath: string, buckets: number): Promise<WaveformDto | null>;
  getThumbnails(filePath: string, opts: { intervalSec: number; height: number }): Promise<ThumbnailsDto | null>;
  getFrameAt(filePath: string, timeSec: number, height: number): Promise<string | null>;
}
