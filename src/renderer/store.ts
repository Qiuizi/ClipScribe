import { create } from 'zustand';
import type { AppSettings, ClipOptionsDto, MediaInfoDto, VideoDetailDto } from '@shared/ipc';

export type Stage = 'input' | 'ready' | 'downloaded' | 'edited';

interface AppState {
  /** 输入框内容 */
  input: string;
  setInput: (v: string) => void;

  busy: boolean;
  setBusy: (v: boolean) => void;

  error: string | null;
  setError: (v: string | null) => void;

  detail: VideoDetailDto | null;

  replaceSource: (detail: VideoDetailDto | null, path?: string, url?: string, media?: MediaInfoDto | null) => void;

  /** 当前素材 */
  sourcePath: string | null;

  sourceUrl: string | null;

  media: MediaInfoDto | null;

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

  /** 成片 */
  outputPath: string | null;
  outputUrl: string | null;
  setOutput: (p: string | null, u: string | null) => void;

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

  replaceSource: (detail, file, url, media) => set({
    detail, sourcePath: file ?? null, sourceUrl: url ?? null, media: media ?? null,
    outputPath: null, outputUrl: null, error: null, subtitles: [],
    clip: { ...DEFAULT_CLIP, start: 0, end: media?.duration ?? (detail ? detail.duration / 1000 : undefined) },
  }),
  sourcePath: null,

  sourceUrl: null,

  media: null,

  clip: { ...DEFAULT_CLIP },
  setClip: (patch) =>
    set((s) => ({
      clip: typeof patch === 'function' ? patch(s.clip) : { ...s.clip, ...patch },
    })),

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
  setOutput: (outputPath, outputUrl) => set({ outputPath, outputUrl }),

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
