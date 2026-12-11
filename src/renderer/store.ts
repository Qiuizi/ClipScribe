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
import type { SubtitleCueDto } from '@shared/ipc';
import { splitBySilences } from '@shared/silence';
import {
  emptyHistory,
  initialSegments,
  moveSegment,
  pushHistory,
  redoHistory,
  removeSegment,
  removeSourceRange,
  splitAt,
  undoHistory,
  type History,
  type Segment,
  type TimeRange,
} from '@shared/edit';

/** 撤销栈里的一步：片段、剪辑参数和字幕 */
export interface EditSnapshot {
  segments: Segment[];
  clip: ClipOptionsDto;
  subtitles: SubtitleCueDto[];
}

/** 连续的小改动（拖手柄、连续打字）合并成一步撤销 */
const COALESCE_MS = 700;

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
  /** 多片段：成片按这个顺序拼接原片区间 */
  segments: Segment[];
  selectedSegmentId: string | null;
  selectSegment: (id: string | null) => void;
  /** 在原片时间 t 处分割；返回是否分割成功 */
  splitAtTime: (t: number) => boolean;
  deleteSegment: (id: string) => void;
  moveSegment: (from: number, to: number) => void;
  /** 按原片区间删除（按字幕删句） */
  cutSourceRanges: (ranges: TimeRange[]) => void;
  /** 最近一次静音检测的结果（原片时间）；时间轴上标出来，没被删的才显示 */
  silences: TimeRange[];
  /** 在每段静音的起止处分割（一步撤销），并记下静音区间；返回新增的片段数 */
  splitBySilence: (ranges: TimeRange[]) => number;
  clearSilences: () => void;
  shortcutsOpen: boolean;
  toggleShortcuts: () => void;
  closeShortcuts: () => void;
  history: History<EditSnapshot>;
  lastRecordAt: number;
  /** 记录改动前的状态；coalesce 为真时与上一步合并 */
  record: (coalesce?: boolean) => void;
  undo: () => boolean;
  redo: () => boolean;
  /** 打开项目时整体恢复 */
  restoreEdit: (snap: EditSnapshot) => void;
  /** 当前项目文件路径（没保存过为 null） */
  projectPath: string | null;
  setProjectPath: (p: string | null) => void;
  /** 片段、剪辑参数或字幕改过之后自增，用于自动保存 */
  editRevision: number;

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
  setClip: (patch: Partial<ClipOptionsDto> | ((c: ClipOptionsDto) => ClipOptionsDto), record?: boolean) => void;

  /** 字幕 */
  subtitles: { index: number; start: number; end: number; text: string }[];
  setSubtitles: (v: { index: number; start: number; end: number; text: string }[], record?: boolean, coalesce?: boolean) => void;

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

const snapshot = (s: AppState): EditSnapshot => ({ segments: s.segments, clip: s.clip, subtitles: s.subtitles });

export const useApp = create<AppState>((set, get) => ({
  segments: [],
  selectedSegmentId: null,
  selectSegment: (selectedSegmentId) => set({ selectedSegmentId }),
  splitAtTime: (t) => {
    const s = get();
    const next = splitAt(s.segments, t);
    if (next === s.segments) return false;
    s.record();
    const added = next.find((x) => !s.segments.some((y) => y.id === x.id));
    set((st) => ({ segments: next, selectedSegmentId: added?.id ?? st.selectedSegmentId, editRevision: st.editRevision + 1 }));
    return true;
  },
  deleteSegment: (id) => {
    const s = get();
    if (!s.segments.some((x) => x.id === id)) return;
    s.record();
    const idx = s.segments.findIndex((x) => x.id === id);
    const next = removeSegment(s.segments, id);
    set((st) => ({ segments: next, selectedSegmentId: next[Math.min(idx, next.length - 1)]?.id ?? null, editRevision: st.editRevision + 1 }));
  },
  moveSegment: (from, to) => {
    const s = get();
    const next = moveSegment(s.segments, from, to);
    if (next === s.segments) return;
    s.record();
    set((st) => ({ segments: next, editRevision: st.editRevision + 1 }));
  },
  cutSourceRanges: (ranges) => {
    const s = get();
    let next = s.segments;
    for (const r of ranges) next = removeSourceRange(next, r.start, r.end);
    if (next === s.segments) return;
    s.record();
    set((st) => ({ segments: next, selectedSegmentId: null, editRevision: st.editRevision + 1 }));
  },
  silences: [],
  splitBySilence: (ranges) => {
    const s = get();
    const next = splitBySilences(s.segments, ranges);
    if (next === s.segments) {
      set({ silences: ranges });
      return 0;
    }
    s.record();
    set((st) => ({ segments: next, silences: ranges, selectedSegmentId: null, editRevision: st.editRevision + 1 }));
    return next.length - s.segments.length;
  },
  clearSilences: () => set({ silences: [] }),
  shortcutsOpen: false,
  toggleShortcuts: () => set((st) => ({ shortcutsOpen: !st.shortcutsOpen })),
  closeShortcuts: () => set({ shortcutsOpen: false }),
  history: emptyHistory<EditSnapshot>(),
  lastRecordAt: 0,
  record: (coalesce = false) =>
    set((s) => {
      const now = Date.now();
      if (coalesce && now - s.lastRecordAt < COALESCE_MS) return { lastRecordAt: now };
      return { history: pushHistory(s.history, snapshot(s)), lastRecordAt: coalesce ? now : 0 };
    }),
  undo: () => {
    const s = get();
    const r = undoHistory(s.history, snapshot(s));
    if (!r) return false;
    set((st) => ({ history: r.history, ...r.state, lastRecordAt: 0, editRevision: st.editRevision + 1 }));
    return true;
  },
  redo: () => {
    const s = get();
    const r = redoHistory(s.history, snapshot(s));
    if (!r) return false;
    set((st) => ({ history: r.history, ...r.state, lastRecordAt: 0, editRevision: st.editRevision + 1 }));
    return true;
  },
  restoreEdit: (snap) =>
    set((st) => ({ ...snap, silences: [], history: emptyHistory<EditSnapshot>(), lastRecordAt: 0, selectedSegmentId: null, editRevision: st.editRevision + 1 })),
  projectPath: null,
  setProjectPath: (projectPath) => set({ projectPath }),
  editRevision: 0,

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
        segments: initialSegments(duration),
        silences: [],
        selectedSegmentId: null,
        history: emptyHistory<EditSnapshot>(),
        lastRecordAt: 0,
        projectPath: null,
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
  setClip: (patch, record = true) => {
    if (record && get().sourcePath) get().record(true);
    set((s) => {
      const next = typeof patch === 'function' ? patch(s.clip) : { ...s.clip, ...patch };
      const duration = s.media?.duration ?? (s.detail ? s.detail.duration / 1000 : 0);
      if (duration > 0 && ('start' in next || 'end' in next)) {
        const clamped = clampClipRange(next.start, next.end, duration);
        next.start = clamped.start;
        next.end = clamped.end;
      }
      return { clip: next, editRevision: s.editRevision + 1 };
    });
  },

  subtitles: [],
  setSubtitles: (subtitles, record = true, coalesce = true) => {
    const current = get();
    if (subtitles === current.subtitles) return;
    if (record) current.record(coalesce);
    set((s) => ({ subtitles, editRevision: s.editRevision + 1 }));
  },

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
