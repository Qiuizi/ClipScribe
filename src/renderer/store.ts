import { create } from 'zustand';
import type {
  AppSettings,
  ClipOptionsDto,
  ExportCategory,
  MediaInfoDto,
  TaskState,
  TranscriptFormat,
  VideoDetailDto,
} from '@shared/ipc';

export type Stage = 'input' | 'ready' | 'downloaded' | 'edited';
export type PreviewMode = 'source' | 'output';

export const MIN_CLIP_SPAN = 0.1;

function roundTime(v: number): number {
  return Math.round(v * 100) / 100;
}

export function clampClipRange(
  start: number | undefined,
  end: number | undefined,
  duration: number
): { start: number; end: number } {
  if (!(duration > 0) || !Number.isFinite(duration)) {
    const s = Number.isFinite(start) ? Math.max(0, start!) : 0;
    const e = Number.isFinite(end) ? Math.max(s, end!) : s;
    return { start: roundTime(s), end: roundTime(e) };
  }
  const minSpan = Math.min(MIN_CLIP_SPAN, duration / 2);
  const rawS = Number.isFinite(start) ? start! : 0;
  const rawE = Number.isFinite(end) ? end! : duration;
  const clampedS = Math.max(0, Math.min(duration - minSpan, rawS));
  const clampedE = Math.max(clampedS + minSpan, Math.min(duration, rawE));
  return { start: roundTime(clampedS), end: roundTime(clampedE) };
}

export function computeMarkIn(time: number, currentEnd: number, duration: number): { start: number; end: number } {
  if (!(duration > 0) || !Number.isFinite(duration)) return { start: 0, end: 0 };
  const minSpan = Math.min(MIN_CLIP_SPAN, duration / 2);
  const t = Math.max(0, Math.min(duration - minSpan, Number.isFinite(time) ? time : 0));
  const safeEnd = Number.isFinite(currentEnd) && currentEnd > 0 ? Math.min(duration, currentEnd) : duration;
  if (t <= safeEnd - minSpan) {
    return { start: roundTime(t), end: roundTime(safeEnd) };
  }
  return { start: roundTime(t), end: roundTime(duration) };
}

export function computeMarkOut(time: number, currentStart: number, duration: number): { start: number; end: number } {
  if (!(duration > 0) || !Number.isFinite(duration)) return { start: 0, end: 0 };
  const minSpan = Math.min(MIN_CLIP_SPAN, duration / 2);
  const t = Math.max(minSpan, Math.min(duration, Number.isFinite(time) ? time : duration));
  const safeStart = Number.isFinite(currentStart) ? Math.max(0, currentStart) : 0;
  if (t >= safeStart + minSpan) {
    return { start: roundTime(safeStart), end: roundTime(t) };
  }
  return { start: 0, end: roundTime(t) };
}

interface AppState {
  /** 输入框内容 */
  input: string;
  setInput: (v: string) => void;

  busy: boolean;
  setBusy: (v: boolean) => void;

  error: string | null;
  setError: (v: string | null) => void;

  detail: VideoDetailDto | null;
  sourceRevision: number;

  replaceSource: (detail: VideoDetailDto | null, path?: string, url?: string, media?: MediaInfoDto | null) => void;

  /** 当前素材 */
  sourcePath: string | null;
  sourceUrl: string | null;
  media: MediaInfoDto | null;

  /** 预览模式：原片 / 上次导出 */
  previewMode: PreviewMode;
  setPreviewMode: (mode: PreviewMode) => void;

  /** 剪辑参数 */
  clip: ClipOptionsDto;
  setClip: (patch: Partial<ClipOptionsDto> | ((c: ClipOptionsDto) => ClipOptionsDto)) => void;

  /** 字幕 */
  subtitles: { index: number; start: number; end: number; text: string }[];
  setSubtitles: (v: { index: number; start: number; end: number; text: string }[]) => void;

  subtitleStyle: {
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
  setSubtitleStyle: (patch: Partial<{
    fontFamily: string;
    fontSize: number;
    primaryColor: string;
    outlineColor: string;
    outlineWidth: number;
    shadow: number;
    alignment: 'bottom' | 'top' | 'middle';
    marginV: number;
    bold: boolean;
  }>) => void;

  /** 上次导出的成片 */
  outputPath: string | null;
  outputUrl: string | null;
  outputMedia: MediaInfoDto | null;
  setOutput: (p: string | null, u: string | null, m?: MediaInfoDto | null) => void;

  /** 主进程任务流（底栏与任务页共用） */
  tasks: TaskState[];
  setTasks: (tasks: TaskState[]) => void;
  upsertTask: (task: TaskState) => void;

  /** 统一导出对话框 */
  exportDialog: { open: boolean; tab: ExportCategory; textFormat?: TranscriptFormat };
  openExportDialog: (tab?: ExportCategory, textFormat?: TranscriptFormat) => void;
  closeExportDialog: () => void;

  settings: AppSettings | null;
  setSettings: (v: AppSettings) => void;

  /** AI 面板 */
  aiPanelOpen: boolean;
  toggleAiPanel: () => void;

  settingsOpen: boolean;
  toggleSettings: () => void;

  toast: { kind: 'ok' | 'err'; text: string } | null;
  pushToast: (kind: 'ok' | 'err', text: string) => void;
  clearToast: () => void;
}

const DEFAULT_CLIP: ClipOptionsDto = {
  aspect: 'origin',
  blurredBackground: true,
  speed: 1,
  volume: 1,
  fadeIn: 0.3,
  fadeOut: 0.3,
  quality: 'medium',
};

export const useApp = create<AppState>((set) => ({
  input: '',
  setInput: (input) => set({ input }),

  busy: false,
  setBusy: (busy) => set({ busy }),

  error: null,
  setError: (error) => set({ error }),

  detail: null,
  sourceRevision: 0,

  replaceSource: (detail, file, url, media) =>
    set((s) => {
      const duration = media?.duration ?? (detail ? detail.duration / 1000 : 0);
      const range = duration > 0 ? clampClipRange(0, duration, duration) : { start: 0, end: undefined };
      return {
        detail,
        sourceRevision: s.sourceRevision + 1,
        sourcePath: file ?? null,
        sourceUrl: url ?? null,
        media: media ?? null,
        previewMode: 'source',
        outputPath: null,
        outputUrl: null,
        outputMedia: null,
        error: null,
        subtitles: [],
        clip: { ...DEFAULT_CLIP, start: range.start, end: range.end },
      };
    }),
  sourcePath: null,
  sourceUrl: null,
  media: null,

  previewMode: 'source',
  setPreviewMode: (previewMode) =>
    set((s) => ({
      previewMode: previewMode === 'output' && !s.outputUrl ? 'source' : previewMode,
    })),

  clip: { ...DEFAULT_CLIP },
  setClip: (patch) =>
    set((s) => {
      const next = typeof patch === 'function' ? patch(s.clip) : { ...s.clip, ...patch };
      const duration = s.media?.duration ?? (s.detail ? s.detail.duration / 1000 : 0);
      if (duration > 0 && ('start' in next || 'end' in next)) {
        const clamped = clampClipRange(next.start, next.end, duration);
        next.start = clamped.start;
        next.end = clamped.end;
      }
      return { clip: next };
    }),

  subtitles: [],
  setSubtitles: (subtitles) => set({ subtitles }),

  subtitleStyle: {
    fontFamily: 'Microsoft YaHei',
    fontSize: 64,
    primaryColor: '#FFFFFF',
    outlineColor: '#000000',
    outlineWidth: 4,
    shadow: 1,
    alignment: 'bottom',
    marginV: 220,
    bold: true,
  },
  setSubtitleStyle: (patch) => set((s) => ({ subtitleStyle: { ...s.subtitleStyle, ...patch } })),

  outputPath: null,
  outputUrl: null,
  outputMedia: null,
  setOutput: (outputPath, outputUrl, outputMedia = null) =>
    set({
      outputPath,
      outputUrl,
      outputMedia: outputPath ? outputMedia : null,
      previewMode: outputPath && outputUrl ? 'output' : 'source',
    }),

  tasks: [],
  setTasks: (tasks) => set({ tasks }),
  upsertTask: (task) =>
    set((s) => {
      const rest = s.tasks.filter((t) => t.id !== task.id);
      return { tasks: [task, ...rest].sort((a, b) => b.startedAt - a.startedAt).slice(0, 50) };
    }),

  exportDialog: { open: false, tab: 'video' },
  openExportDialog: (tab = 'video', textFormat) => set({ exportDialog: { open: true, tab, textFormat } }),
  closeExportDialog: () => set((s) => ({ exportDialog: { ...s.exportDialog, open: false } })),

  settings: null,
  setSettings: (settings) => set({ settings }),

  aiPanelOpen: true,
  toggleAiPanel: () => set((s) => ({ aiPanelOpen: !s.aiPanelOpen })),

  settingsOpen: false,
  toggleSettings: () => set((s) => ({ settingsOpen: !s.settingsOpen })),

  toast: null,
  pushToast: (kind, text) => set({ toast: { kind, text } }),
  clearToast: () => set({ toast: null }),
}));
