import { create } from 'zustand';
import {
  TICKS_PER_SECOND,
  exportBounds,
  type AiStatus,
  type AiSkill,
  type AppDiagnostics,
  type AppErrorShape,
  type AppSettings,
  type ChatMessageUi,
  type ChatTurn,
  type EditOp,
  type PendingEdit,
  type ProjectSnapshot,
  type RecentProject,
  type RenderReport,
  type SessionReviewLite,
  type SetupProgress,
  type TaskInfo,
} from './types';
import { aiChat, aiStatus, gw, isDesktop, listenEvent, pickMediaFile, pickPath, setupCancelDownload, setupDownload } from './api';
import { DEMO_PATH } from './demo';

export type ViewMode = 'script' | 'stage' | 'media' | 'versions';
export type RightTab = 'preview' | 'ai' | 'changes';
export type SettingsTab = 'ai' | 'local' | 'mcp';

export type Toast = { id: number; kind: 'ok' | 'error' | 'info'; text: string };

type GatewaySnapshotLike = {
  project?: ProjectSnapshot['project'];
  dirty?: boolean;
  path?: string | null;
  revision?: number;
  history?: ProjectSnapshot['history'];
  projectId?: string;
};

function asSnapshot(raw: GatewaySnapshotLike): ProjectSnapshot | null {
  if (!raw?.project) return null;
  return {
    project: raw.project,
    dirty: Boolean(raw.dirty),
    path: raw.path ?? null,
    revision: raw.revision ?? raw.project.revision ?? 0,
    history:
      raw.history ?? { canUndo: false, canRedo: false, undoDepth: 0, redoDepth: 0, limit: 100 },
  };
}

function stripDraft(review: any): SessionReviewLite {
  if (!review || typeof review !== 'object') return review;
  const { draft: _draft, ...rest } = review;
  return rest as SessionReviewLite;
}

const uid = () => `m_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
let toastSeq = 0;

type Store = {
  booted: boolean;
  loading: boolean;
  snapshot: ProjectSnapshot | null;
  view: ViewMode;
  rightTab: RightTab;
  currentTick: number;
  playing: boolean;
  selectedCaptionId: string | null;
  selectedClipId: string | null;
  pendingEdits: PendingEdit[];
  chatMessages: ChatMessageUi[];
  chatBusy: boolean;
  tasks: TaskInfo[];
  recent: RecentProject[];
  aiStatus: AiStatus | null;
  diagnostics: AppDiagnostics | null;
  diagnosticsLoading: boolean;
  toast: Toast | null;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  exportOpen: boolean;
  shortcutsOpen: boolean;
  exportTaskId: string | null;
  lastExportPath: string | null;
  leftRailOpen: boolean;
  highlightOpen: boolean;
  skills: AiSkill[];
  selectedSkillId: string | null;
  setupProgress: SetupProgress | null;

  boot: () => Promise<void>;
  setView: (view: ViewMode) => void;
  setRightTab: (tab: RightTab) => void;
  toggleLeftRail: () => void;
  setSettingsOpen: (open: boolean, tab?: SettingsTab) => void;
  setSettingsTab: (tab: SettingsTab) => void;
  setExportOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  dismissToast: () => void;
  notify: (kind: Toast['kind'], text: string) => void;
  refreshRecents: () => Promise<void>;
  refreshAiStatus: () => Promise<void>;
  refreshDiagnostics: () => Promise<AppDiagnostics | null>;
  chooseFfmpeg: () => Promise<void>;
  chooseModel: () => Promise<void>;
  refreshProject: (silent?: boolean) => Promise<void>;
  openProject: (path: string) => Promise<boolean>;
  importMedia: () => Promise<void>;
  importFromDrop: (path: string) => Promise<void>;
  createFromSource: (path: string) => Promise<boolean>;
  createBlank: () => Promise<void>;
  closeProject: () => Promise<void>;
  saveProject: (saveAs?: boolean) => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  seek: (tick: number, pause?: boolean) => void;
  selectCaption: (id: string) => void;
  selectClip: (id: string) => void;
  setTick: (tick: number) => void;
  setPlaying: (playing: boolean) => void;
  togglePlay: () => void;
  applyOps: (ops: EditOp[], successText?: string) => Promise<boolean>;
  sendChat: (text: string) => Promise<void>;
  updatePendingFromReview: (sessionId: string, review: any, origin: PendingEdit['origin'], silent?: boolean) => void;
  applyPending: (sessionId: string) => Promise<void>;
  discardPending: (sessionId: string) => Promise<void>;
  refreshPending: (sessionId: string) => Promise<void>;
  handleTaskEvent: (task: TaskInfo) => void;
  loadTasks: () => Promise<void>;
  handleProjectEvent: (payload: { projectId?: string; revision?: number; reason?: string }) => void;
  handleMcpSessionEvent: (payload: { sessionId?: string; projectId?: string; command?: string }) => Promise<void>;
  setExportTaskId: (id: string | null) => void;
  submitExport: (destinationPath: string, format: string) => Promise<string | null>;
  setHighlightOpen: (open: boolean) => void;
  loadSkills: () => Promise<void>;
  setSelectedSkill: (id: string | null) => void;
  handleSetupProgress: (progress: SetupProgress) => void;
  downloadSetup: (kind: 'ffmpeg' | 'model', options?: { mirror?: boolean; model?: 'tiny' | 'base' | 'small' }) => Promise<void>;
  cancelSetupDownload: () => Promise<void>;
  openSample: () => Promise<void>;
  createHighlight: (payload: {
    projectId: string;
    candidateId?: string;
    startTick?: number;
    endTick?: number;
    title?: string;
    coverText?: string;
    hook?: string;
    aspect: string;
    autoClean: boolean;
    phraseCaptions: boolean;
  }) => Promise<boolean>;
  addBroll: (overlay: boolean) => Promise<void>;
  addMusic: () => Promise<void>;
  convertReportToDraft: (report: RenderReport) => Promise<boolean>;
};

export const useEditor = create<Store>((set, get) => ({
  booted: false,
  loading: false,
  snapshot: null,
  view: 'script',
  rightTab: 'preview',
  currentTick: 0,
  playing: false,
  selectedCaptionId: null,
  selectedClipId: null,
  pendingEdits: [],
  chatMessages: [],
  chatBusy: false,
  tasks: [],
  recent: [],
  aiStatus: null,
  diagnostics: null,
  diagnosticsLoading: false,
  toast: null,
  settingsOpen: false,
  settingsTab: 'ai',
  exportOpen: false,
  shortcutsOpen: false,
  exportTaskId: null,
  lastExportPath: null,
  leftRailOpen: false,
  highlightOpen: false,
  skills: [],
  selectedSkillId: null,
  setupProgress: null,

  boot: async () => {
    if (get().booted || get().loading) return;
    set({ loading: true });
    await get().refreshRecents();
    await get().refreshAiStatus();
    await get().refreshDiagnostics();
    await get().loadTasks();
    await get().loadSkills();
    if (!isDesktop) {
      // 浏览器演示模式：默认打开演示工程，方便直接查看完整界面；?welcome=1 可只看欢迎页与开剪前准备。
      const recent = get().recent;
      const showWelcome = new URLSearchParams(window.location.search).has('welcome');
      if (!showWelcome && recent.some((r) => r.path === DEMO_PATH)) {
        await get().openProject(DEMO_PATH);
      }
    }
    set({ booted: true, loading: false });
  },

  setView: (view) =>
    set((s) => ({
      view,
      leftRailOpen: false,
      playing: false,
      rightTab: view === 'stage' && s.rightTab === 'preview' ? 'ai' : s.rightTab,
    })),
  setRightTab: (rightTab) => set({ rightTab }),
  toggleLeftRail: () => set((s) => ({ leftRailOpen: !s.leftRailOpen })),
  setSettingsOpen: (settingsOpen, tab) => set((s) => ({ settingsOpen, ...(tab ? { settingsTab: tab } : { settingsTab: s.settingsTab }) })),
  setSettingsTab: (settingsTab) => set({ settingsTab }),
  setExportOpen: (exportOpen) => set({ exportOpen }),
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  dismissToast: () => set({ toast: null }),
  notify: (kind, text) => {
    const toast = { id: ++toastSeq, kind, text };
    set({ toast });
    window.setTimeout(() => {
      if (get().toast?.id === toast.id) set({ toast: null });
    }, 4200);
  },

  refreshRecents: async () => {
    const res = await gw<{ projects: RecentProject[] }>('project.recent');
    if (res.ok) set({ recent: res.data.projects ?? [] });
  },

  refreshAiStatus: async () => {
    const res = await aiStatus();
    if (res.ok) set({ aiStatus: res.data });
  },

  refreshDiagnostics: async () => {
    set({ diagnosticsLoading: true });
    const res = await gw<AppDiagnostics>('app.diagnostics');
    set({ diagnosticsLoading: false });
    if (res.ok) {
      set({ diagnostics: res.data });
      return res.data;
    }
    return null;
  },

  chooseFfmpeg: async () => {
    const diag = get().diagnostics;
    const picked = await pickPath('pickFfmpeg', diag?.settings?.ffmpegPath || diag?.ffmpeg.path || '');
    if (!picked) return;
    const res = await gw<AppSettings>('settings.update', { patch: { ffmpegPath: picked } });
    if (!res.ok) {
      get().notify('error', `保存 FFmpeg 路径失败：${res.error.message}${res.error.hint ? ` · ${res.error.hint}` : ''}`);
      return;
    }
    const next = await get().refreshDiagnostics();
    if (next?.ffmpeg.ok) {
      get().notify('ok', `FFmpeg 已就绪${next.ffmpeg.version ? ` · ${next.ffmpeg.version}` : ''}`);
    } else {
      get().notify('info', '已保存路径，但这个文件暂时不可用，请确认选择了可执行的 ffmpeg.exe');
    }
  },

  chooseModel: async () => {
    const diag = get().diagnostics;
    const picked = await pickPath('pickModel', diag?.settings?.modelPath || diag?.whisperModel.path || '');
    if (!picked) return;
    const res = await gw<AppSettings>('settings.update', { patch: { modelPath: picked } });
    if (!res.ok) {
      get().notify('error', `保存模型路径失败：${res.error.message}${res.error.hint ? ` · ${res.error.hint}` : ''}`);
      return;
    }
    const next = await get().refreshDiagnostics();
    if (next?.whisperModel.ok) {
      get().notify('ok', `Whisper 模型已就绪 · ${picked.split(/[\\/]/).pop()}`);
    } else {
      get().notify('info', '已保存路径，但这个模型不可用，请重新选择 ggml 模型（.bin）');
    }
  },

  refreshProject: async (silent = false) => {
    const snap = get().snapshot;
    if (!snap) return;
    const res = await gw<GatewaySnapshotLike>('project.view', { projectId: snap.project.projectId });
    if (res.ok) {
      const next = asSnapshot(res.data);
      if (next) {
        const duration = next.project.timelineDurationTick;
        const currentTick = Math.max(0, Math.min(get().currentTick, duration));
        const captions = next.project.captions;
        const selectedCaptionId =
          get().selectedCaptionId && captions.some((c) => c.id === get().selectedCaptionId)
            ? get().selectedCaptionId
            : null;
        const allClipIds = new Set(next.project.tracks.flatMap((t) => t.clips.map((c) => c.id)));
        const selectedClip = get().selectedClipId;
        const selectedClipId = selectedClip && allClipIds.has(selectedClip) ? selectedClip : null;
        set({ snapshot: next, currentTick, selectedCaptionId, selectedClipId });
      }
    } else if (!silent) {
      get().notify('error', res.error.hint ? `${res.error.message}（${res.error.hint}）` : res.error.message);
    }
  },

  openProject: async (path) => {
    set({ loading: true });
    const res = await gw<GatewaySnapshotLike>('project.open', { path });
    set({ loading: false });
    if (!res.ok) {
      get().notify('error', `打开工程失败：${res.error.message}`);
      return false;
    }
    const snap = asSnapshot(res.data);
    if (!snap) {
      get().notify('error', '工程文件为空或格式不正确');
      return false;
    }
    set({
      snapshot: snap,
      view: 'script',
      rightTab: 'preview',
      currentTick: 0,
      playing: false,
      selectedCaptionId: snap.project.captions[0]?.id ?? null,
      selectedClipId: snap.project.tracks.flatMap((t) => t.clips)[0]?.id ?? null,
      pendingEdits: [],
      chatMessages: [],
      exportTaskId: null,
      lastExportPath: null,
    });
    await get().refreshRecents();
    get().notify('ok', `已打开《${snap.project.name}》`);
    return true;
  },

  createFromSource: async (path) => {
    set({ loading: true });
    const res = await gw<GatewaySnapshotLike>('project.create', { sourcePath: path });
    set({ loading: false });
    if (!res.ok) {
      get().notify('error', `导入失败：${res.error.message}${res.error.hint ? ` · ${res.error.hint}` : ''}`);
      return false;
    }
    const snap = asSnapshot(res.data);
    if (!snap) return false;
    set({
      snapshot: snap,
      view: 'script',
      rightTab: 'preview',
      currentTick: 0,
      playing: false,
      selectedCaptionId: snap.project.captions[0]?.id ?? null,
      selectedClipId: snap.project.tracks.flatMap((t) => t.clips)[0]?.id ?? null,
      pendingEdits: [],
      chatMessages: [],
      exportTaskId: null,
      lastExportPath: null,
    });
    get().notify('ok', `已导入《${snap.project.name}》，可以开始转写或精剪`);
    return true;
  },

  importMedia: async () => {
    const path = await pickMediaFile();
    if (path) await get().createFromSource(path);
  },

  importFromDrop: async (path) => {
    if (!path) return;
    if (/\.json$|\.clipscribe$/i.test(path)) await get().openProject(path);
    else await get().createFromSource(path);
  },

  createBlank: async () => {
    const res = await gw<GatewaySnapshotLike>('project.create', { name: '未命名项目' });
    if (!res.ok) {
      get().notify('error', res.error.message);
      return;
    }
    const snap = asSnapshot(res.data);
    if (snap) {
      set({
        snapshot: snap,
        view: 'script',
        rightTab: 'preview',
        currentTick: 0,
        playing: false,
        pendingEdits: [],
        chatMessages: [],
      });
      get().notify('info', '已创建空工程，可从素材面板导入素材');
    }
  },

  closeProject: async () => {
    const snap = get().snapshot;
    if (!snap) return;
    await gw('project.close', { projectId: snap.project.projectId });
    set({
      snapshot: null,
      currentTick: 0,
      playing: false,
      pendingEdits: [],
      chatMessages: [],
      lastExportPath: null,
      selectedCaptionId: null,
      selectedClipId: null,
      view: 'script',
      rightTab: 'preview',
    });
    await get().refreshRecents();
  },

  saveProject: async (saveAs = false) => {
    const snap = get().snapshot;
    if (!snap) return;
    const projectId = snap.project.projectId;
    let targetPath = snap.path;
    let command = 'project.save';
    if (saveAs || !targetPath) {
      const suggested = `${snap.project.name.replace(/[\\/:*?"<>|]/g, '') || 'project'}.clipscribe.json`;
      const picked = await pickPath('saveProject', suggested);
      if (!picked) return;
      targetPath = /\.json$/i.test(picked) ? picked : `${picked}.json`;
      command = 'project.save_as';
    }
    const res = await gw<GatewaySnapshotLike>(command, { projectId, path: targetPath });
    if (!res.ok) {
      get().notify('error', `保存失败：${res.error.message}`);
      return;
    }
    const next = asSnapshot(res.data);
    if (next) set({ snapshot: next });
    else await get().refreshProject(true);
    await get().refreshRecents();
    get().notify('ok', `已保存到 ${targetPath.split(/[\\/]/).pop()}`);
  },

  undo: async () => {
    const snap = get().snapshot;
    if (!snap) return;
    const res = await gw<GatewaySnapshotLike>('history.undo', { projectId: snap.project.projectId });
    if (!res.ok) {
      get().notify('info', res.error.message);
      return;
    }
    const next = asSnapshot(res.data);
    if (next) set({ snapshot: next });
    else await get().refreshProject(true);
    get().notify('ok', '已撤销上一步');
  },

  redo: async () => {
    const snap = get().snapshot;
    if (!snap) return;
    const res = await gw<GatewaySnapshotLike>('history.redo', { projectId: snap.project.projectId });
    if (!res.ok) {
      get().notify('info', res.error.message);
      return;
    }
    const next = asSnapshot(res.data);
    if (next) set({ snapshot: next });
    else await get().refreshProject(true);
    get().notify('ok', '已重做');
  },

  seek: (tick, pause = true) => {
    const snap = get().snapshot;
    const max = snap?.project.timelineDurationTick ?? 0;
    set({ currentTick: Math.max(0, Math.min(Math.round(tick), max)), ...(pause ? { playing: false } : {}) });
  },

  selectCaption: (id) => {
    const snap = get().snapshot;
    const cap = snap?.project.captions.find((c) => c.id === id);
    if (!cap) return;
    set({ selectedCaptionId: id, currentTick: cap.startTick, playing: false });
  },

  selectClip: (id) => {
    const snap = get().snapshot;
    if (!snap) return;
    for (const track of snap.project.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (clip) {
        set({ selectedClipId: id, currentTick: clip.timelineStartTick, playing: false });
        return;
      }
    }
  },

  setTick: (tick) => set({ currentTick: Math.max(0, Math.round(tick)) }),
  setPlaying: (playing) => set({ playing }),
  togglePlay: () => {
    const s = get();
    if (!s.snapshot) return;
    if (!s.playing) {
      const { outTick } = exportBounds(s.snapshot.project);
      const start = s.currentTick >= outTick - 1000 ? 0 : s.currentTick;
      set({ currentTick: start, playing: true });
    } else {
      set({ playing: false });
    }
  },

  applyOps: async (ops, successText) => {
    const snap = get().snapshot;
    if (!snap) return false;
    const projectId = snap.project.projectId;
    const begin = await gw<{ sessionId: string }>('edit.begin', { projectId });
    if (!begin.ok) {
      get().notify('error', `无法开始编辑：${begin.error.message}`);
      return false;
    }
    const sessionId = begin.data.sessionId;
    const applied = await gw<any>('edit.apply_ops', { sessionId, ops });
    if (!applied.ok) {
      await gw('edit.discard', { sessionId });
      get().notify('error', `${applied.error.message}${applied.error.hint ? ` · ${applied.error.hint}` : ''}`);
      return false;
    }
    const committed = await gw<any>('edit.apply', { sessionId });
    if (!committed.ok) {
      await gw('edit.discard', { sessionId });
      get().notify('error', `应用失败：${committed.error.message}`);
      await get().refreshProject(true);
      return false;
    }
    const next = asSnapshot(committed.data);
    if (next) set({ snapshot: next });
    else await get().refreshProject(true);
    // 其他待确认草稿可能因 revision 变化而失效，刷新它们的状态
    for (const pending of get().pendingEdits) {
      void get().refreshPending(pending.sessionId);
    }
    get().notify('ok', successText ?? applied.data?.effects?.[0]?.summary ?? '已更新');
    return true;
  },

  sendChat: async (text) => {
    const message = text.trim();
    const snap = get().snapshot;
    if (!message || !snap || get().chatBusy) return;
    const userMsg: ChatMessageUi = { id: uid(), role: 'user', content: message };
    const history: ChatTurn[] = get()
      .chatMessages.filter((m) => !m.error && (m.role === 'user' || m.role === 'assistant'))
      .slice(-12)
      .map((m) => ({ role: m.role, content: m.content }));
    set((s) => ({ chatMessages: [...s.chatMessages, userMsg], chatBusy: true }));
    const skillId = get().selectedSkillId;
    const res = await aiChat({ projectId: snap.project.projectId, message, history, skillId });
    if (!res.ok) {
      const aiMsg: ChatMessageUi = {
        id: uid(),
        role: 'assistant',
        content: '',
        error: res.error,
      };
      set((s) => ({ chatMessages: [...s.chatMessages, aiMsg], chatBusy: false }));
      return;
    }
    const result = res.data;
    let addedPending = 0;
    for (const item of result.pendingEdits ?? []) {
      if (!item?.sessionId || !item.review) continue;
      const review = { ...item.review, sessionId: item.sessionId, projectId: item.projectId };
      const origin: PendingEdit['origin'] = 'ai';
      get().updatePendingFromReview(item.sessionId, review, origin, true);
      addedPending += 1;
    }
    const aiMsg: ChatMessageUi = {
      id: uid(),
      role: 'assistant',
      content: result.reply,
      toolCalls: result.toolCalls,
      pendingCount: addedPending,
    };
    set((s) => ({ chatMessages: [...s.chatMessages, aiMsg], chatBusy: false }));
    if (addedPending > 0) {
      set({ rightTab: 'changes' });
      get().notify('ok', `AI 已起草 ${addedPending} 张变更单，请在右侧确认`);
    }
  },

  updatePendingFromReview: (sessionId, review, origin, silent = false) => {
    const snapshot = get().snapshot;
    const lite = stripDraft(review);
    const projectId = lite.projectId ?? snapshot?.project.projectId ?? '';
    set((s) => {
      const exists = s.pendingEdits.some((p) => p.sessionId === sessionId);
      const next: PendingEdit[] = exists
        ? s.pendingEdits.map((p) => (p.sessionId === sessionId ? { ...p, review: lite, origin: p.origin } : p))
        : [...s.pendingEdits, { sessionId, projectId, review: lite, origin }];
      return { pendingEdits: next };
    });
    if (!silent) {
      get().notify('info', origin === 'mcp' ? '外部 Agent 更新了草稿，等待你确认' : '草稿状态已刷新');
    }
  },

  applyPending: async (sessionId) => {
    const res = await gw<any>('edit.apply', { sessionId });
    if (!res.ok) {
      get().notify('error', `${res.error.message}${res.error.hint ? ` · ${res.error.hint}` : ''}`);
      if (res.error.code === 'SESSION_NOT_FOUND' || res.error.code === 'SESSION_NOT_EDITABLE') {
        set((s) => ({ pendingEdits: s.pendingEdits.filter((p) => p.sessionId !== sessionId) }));
      } else {
        await get().refreshPending(sessionId);
      }
      return;
    }
    set((s) => ({ pendingEdits: s.pendingEdits.filter((p) => p.sessionId !== sessionId) }));
    const next = asSnapshot(res.data);
    if (next) set({ snapshot: next });
    else await get().refreshProject(true);
    for (const p of get().pendingEdits) void get().refreshPending(p.sessionId);
    get().notify('ok', '变更已应用到工程（可用撤销回退）');
  },

  discardPending: async (sessionId) => {
    const res = await gw<any>('edit.discard', { sessionId });
    set((s) => ({ pendingEdits: s.pendingEdits.filter((p) => p.sessionId !== sessionId) }));
    if (!res.ok && res.error.code !== 'SESSION_NOT_FOUND') {
      get().notify('error', `丢弃失败：${res.error.message}`);
      return;
    }
    get().notify('info', '已丢弃变更单，工程保持原样');
  },

  refreshPending: async (sessionId) => {
    const res = await gw<any>('edit.review', { sessionId });
    if (!res.ok) {
      if (res.error.code === 'SESSION_NOT_FOUND') {
        set((s) => ({ pendingEdits: s.pendingEdits.filter((p) => p.sessionId !== sessionId) }));
      }
      return;
    }
    const existing = get().pendingEdits.find((p) => p.sessionId === sessionId);
    const origin = existing?.origin ?? 'ai';
    const review = { ...stripDraft(res.data), sessionId: res.data.sessionId ?? sessionId };
    const hasChanges =
      Boolean(review.changes?.hasChanges) || (review.summary?.length ?? 0) > 0;
    if (!hasChanges) {
      set((s) => ({ pendingEdits: s.pendingEdits.filter((p) => p.sessionId !== sessionId) }));
      return;
    }
    set((s) => ({
      pendingEdits: s.pendingEdits.map((p) => (p.sessionId === sessionId ? { ...p, review } : p)),
    }));
    void origin;
  },

  handleTaskEvent: (task) => {
    const previous = get().tasks.find((t) => t.id === task.id);
    set((s) => {
      const exists = s.tasks.some((t) => t.id === task.id);
      const next = exists ? s.tasks.map((t) => (t.id === task.id ? task : t)) : [...s.tasks, task];
      next.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
      return { tasks: next };
    });
    if (previous?.status === task.status) return;
    if (task.kind === 'asr') {
      if (task.status === 'succeeded') {
        void get().refreshProject(true).then(() => {
          const count = (task.result as any)?.segmentCount;
          get().notify('ok', `本地转写完成${count ? `，${count} 句已写入字幕` : ''}`);
        });
      } else if (task.status === 'failed') {
        get().notify('error', `转写失败：${task.error?.message ?? '未知错误'}${task.error?.hint ? ` · ${task.error.hint}` : ''}`);
      } else if (task.status === 'cancelled') {
        get().notify('info', '已取消转写');
      }
    } else if (task.kind === 'export') {
      if (task.status === 'succeeded') {
        const out = (task.result as any)?.path as string | undefined;
        if (out) set({ lastExportPath: out });
        get().notify('ok', `成片导出完成${out ? `：${out}` : ''}`);
      } else if (task.status === 'failed') {
        get().notify('error', `导出失败：${task.error?.message ?? '未知错误'}`);
      } else if (task.status === 'cancelled') {
        get().notify('info', '已取消导出');
      }
    }
  },

  loadTasks: async () => {
    const res = await gw<{ tasks: TaskInfo[] }>('task.list');
    if (!res.ok) return;
    const tasks = (res.data.tasks ?? []).slice().sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    const hadSucceededAsr = tasks.some((t) => t.kind === 'asr' && t.status === 'succeeded');
    set({ tasks });
    if (hadSucceededAsr) void get().refreshProject(true);
  },

  handleProjectEvent: (payload) => {
    const snap = get().snapshot;
    if (!snap || !payload?.projectId) return;
    if (payload.projectId !== snap.project.projectId) return;
    if (payload.revision !== undefined && payload.revision <= snap.revision) return;
    void get().refreshProject(true);
  },

  handleMcpSessionEvent: async (payload) => {
    const sessionId = payload?.sessionId;
    if (!sessionId) return;
    const snap = get().snapshot;
    if (snap && payload.projectId && payload.projectId !== snap.project.projectId) return;
    const res = await gw<any>('edit.review', { sessionId });
    if (!res.ok) return;
    const review = { ...stripDraft(res.data), sessionId: res.data.sessionId ?? sessionId };
    const hasChanges = Boolean(review.changes?.hasChanges) || (review.summary?.length ?? 0) > 0;
    if (hasChanges) {
      get().updatePendingFromReview(sessionId, review, 'mcp', false);
    }
  },

  setExportTaskId: (exportTaskId) => set({ exportTaskId }),

  submitExport: async (destinationPath, format) => {
    const snap = get().snapshot;
    if (!snap) return null;
    const res = await gw<{ taskId: string }>('export.submit', {
      projectId: snap.project.projectId,
      destinationPath,
      format,
    });
    if (!res.ok) {
      get().notify('error', `无法开始导出：${res.error.message}${res.error.hint ? ` · ${res.error.hint}` : ''}`);
      return null;
    }
    set({ exportTaskId: res.data.taskId });
    return res.data.taskId;
  },

  setHighlightOpen: (highlightOpen) => set({ highlightOpen }),

  loadSkills: async () => {
    const res = await gw<{ skills: AiSkill[]; count: number }>('ai.skills');
    if (res.ok) set({ skills: res.data.skills ?? [] });
  },

  setSelectedSkill: (selectedSkillId) => set({ selectedSkillId }),

  handleSetupProgress: (progress) => {
    set({ setupProgress: progress });
    if (progress.status === 'done') {
      void get().refreshDiagnostics();
      get().notify('ok', progress.message || '下载完成');
    } else if (progress.status === 'error') {
      get().notify('error', progress.message || '下载失败');
    } else if (progress.status === 'cancelled') {
      get().notify('info', progress.message || '已取消下载');
    }
  },

  downloadSetup: async (kind, options) => {
    const mirror = options?.mirror ?? false;
    const model = options?.model ?? 'base';
    if (!isDesktop) {
      const label = kind === 'ffmpeg' ? 'FFmpeg' : `Whisper ${model} 模型`;
      set({
        setupProgress: {
          kind,
          status: 'downloading',
          received: 0,
          total: 100,
          percent: 0,
          message: `正在下载 ${label}（浏览器演示，不会访问网络）…`,
        },
      });
      for (const percent of [18, 46, 73, 94]) {
        await new Promise((resolve) => window.setTimeout(resolve, 180));
        set({
          setupProgress: {
            kind,
            status: 'downloading',
            received: percent,
            total: 100,
            percent,
            message: `正在下载 ${label}… ${percent}%`,
          },
        });
      }
      await new Promise((resolve) => window.setTimeout(resolve, 180));
      const path = kind === 'ffmpeg' ? 'D:/ClipScribe/tools/ffmpeg/ffmpeg.exe' : `D:/ClipScribe/models/ggml-${model}.bin`;
      await gw('settings.update', { patch: kind === 'ffmpeg' ? { ffmpegPath: path } : { modelPath: path } });
      await get().refreshDiagnostics();
      const done: SetupProgress = {
        kind,
        status: 'done',
        received: 100,
        total: 100,
        percent: 100,
        message: kind === 'ffmpeg' ? 'FFmpeg 下载完成并已自动配置（演示）' : `${label} 下载完成并已自动配置（演示）`,
      };
      set({ setupProgress: done });
      get().notify('ok', done.message);
      return;
    }
    const res = await setupDownload({ kind, mirror, model });
    if (!res.ok) {
      const progress: SetupProgress = {
        kind,
        status: 'error',
        received: 0,
        total: null,
        percent: 0,
        message: `${res.error.message}${res.error.hint ? ` · ${res.error.hint}` : ''}`,
      };
      set({ setupProgress: progress });
      get().notify('error', progress.message);
      return;
    }
    await get().refreshDiagnostics();
    if (get().setupProgress?.status !== 'done') {
      const message = res.data.message || (kind === 'ffmpeg' ? 'FFmpeg 下载完成' : '模型下载完成');
      set({
        setupProgress: {
          kind,
          status: (res.data as { cancelled?: boolean }).cancelled ? 'cancelled' : 'done',
          received: res.data.bytes ?? 1,
          total: res.data.bytes ?? 1,
          percent: 100,
          message,
        },
      });
      get().notify('ok', message);
    }
  },

  cancelSetupDownload: async () => {
    if (isDesktop) {
      await setupCancelDownload();
    } else if (get().setupProgress && ['downloading', 'extracting'].includes(get().setupProgress!.status)) {
      const current = get().setupProgress!;
      set({
        setupProgress: {
          ...current,
          status: 'cancelled',
          message: '已取消下载（演示）',
        },
      });
    }
  },

  openSample: async () => {
    set({ loading: true });
    const res = await gw<GatewaySnapshotLike & { filePath?: string; summary?: string; reused?: boolean }>('app.sample_project', {});
    set({ loading: false });
    if (!res.ok) {
      get().notify('error', `生成示例失败：${res.error.message}${res.error.hint ? ` · ${res.error.hint}` : ''}`);
      return;
    }
    const snap = asSnapshot({ ...res.data, path: res.data.path ?? res.data.filePath ?? 'sample.clipscribe' });
    if (!snap) {
      get().notify('error', '示例工程数据为空');
      return;
    }
    set({
      snapshot: snap,
      view: 'script',
      rightTab: 'preview',
      currentTick: 0,
      playing: false,
      selectedCaptionId: snap.project.captions[0]?.id ?? null,
      selectedClipId: snap.project.tracks.flatMap((t) => t.clips)[0]?.id ?? null,
      pendingEdits: [],
      chatMessages: [],
      exportTaskId: null,
      lastExportPath: null,
    });
    await get().refreshRecents();
    get().notify('ok', res.data.summary || `已打开示例工程《${snap.project.name}》`);
  },

  createHighlight: async (payload) => {
    const res = await gw<GatewaySnapshotLike & { filePath?: string; summary?: string }>('highlights.create', payload);
    if (!res.ok) {
      get().notify('error', `生成高光失败：${res.error.message}${res.error.hint ? ` · ${res.error.hint}` : ''}`);
      return false;
    }
    const snap = asSnapshot({ ...res.data, path: res.data.path ?? res.data.filePath ?? null });
    if (!snap) {
      get().notify('error', '高光工程数据为空');
      return false;
    }
    set({
      snapshot: snap,
      view: 'script',
      rightTab: 'preview',
      currentTick: 0,
      playing: false,
      selectedCaptionId: snap.project.captions[0]?.id ?? null,
      selectedClipId: snap.project.tracks.flatMap((t) => t.clips)[0]?.id ?? null,
      pendingEdits: [],
      chatMessages: [],
      exportTaskId: null,
      lastExportPath: null,
      highlightOpen: false,
    });
    await get().refreshRecents();
    get().notify('ok', res.data.summary || `已生成高光成片《${snap.project.name}》`);
    return true;
  },

  addBroll: async (overlay) => {
    const snap = get().snapshot;
    if (!snap) return;
    const path = await pickPath('pickBroll');
    if (!path) return;
    const atTick = Math.max(0, Math.min(get().currentTick, snap.project.timelineDurationTick));
    const res = await gw<GatewaySnapshotLike & { summary?: string; added?: { clipId: string; trackId: string; sourceId: string } }>(
      'timeline.add_broll',
      {
        projectId: snap.project.projectId,
        path,
        atTick,
        overlay: overlay ? { x: 0.62, y: 0.06, width: 0.32, height: 0.28, opacity: 1, fit: 'cover' } : null,
      },
    );
    if (!res.ok) {
      get().notify('error', `${overlay ? '添加画中画' : '添加 B-roll'}失败：${res.error.message}${res.error.hint ? ` · ${res.error.hint}` : ''}`);
      return;
    }
    const next = asSnapshot(res.data);
    if (next) set({ snapshot: next, selectedClipId: res.data.added?.clipId ?? get().selectedClipId });
    else await get().refreshProject(true);
    get().notify('ok', res.data.summary || (overlay ? '已添加画中画' : '已添加 B-roll'));
  },

  addMusic: async () => {
    const snap = get().snapshot;
    if (!snap) return;
    const path = await pickPath('pickMusic');
    if (!path) return;
    const res = await gw<GatewaySnapshotLike & { summary?: string; added?: { clipId: string } }>('timeline.add_music', {
      projectId: snap.project.projectId,
      path,
      atTick: 0,
      volume: 0.25,
      fadeInTick: TICKS_PER_SECOND,
      fadeOutTick: TICKS_PER_SECOND,
    });
    if (!res.ok) {
      get().notify('error', `添加音乐失败：${res.error.message}${res.error.hint ? ` · ${res.error.hint}` : ''}`);
      return;
    }
    const next = asSnapshot(res.data);
    if (next) set({ snapshot: next, selectedClipId: res.data.added?.clipId ?? get().selectedClipId });
    else await get().refreshProject(true);
    get().notify('ok', res.data.summary || '已添加背景音乐');
  },

  convertReportToDraft: async (report) => {
    const snap = get().snapshot;
    if (!snap) return false;
    const project = snap.project;
    const ops: EditOp[] = [];
    const hasAudioIssue = report.issues.some(
      (i) => (i.kind === 'audio_clipping' || i.kind === 'loudness_deviation') && i.severity !== 'info',
    );
    if (hasAudioIssue && !project.settings.loudnessNormalize) {
      ops.push({ op: 'project.set_audio_processing', loudnessNormalize: true } as EditOp);
    }
    if (ops.length === 0) {
      get().notify('info', '这份审片报告没有可自动生成的操作，请按建议手动调整');
      return false;
    }
    const begin = await gw<{ sessionId: string }>('edit.begin', { projectId: project.projectId });
    if (!begin.ok) {
      get().notify('error', `无法创建变更单：${begin.error.message}`);
      return false;
    }
    const sessionId = begin.data.sessionId;
    const applied = await gw<any>('edit.apply_ops', { sessionId, ops });
    if (!applied.ok) {
      await gw('edit.discard', { sessionId });
      get().notify('error', `${applied.error.message}${applied.error.hint ? ` · ${applied.error.hint}` : ''}`);
      return false;
    }
    const review = { ...applied.data.review, sessionId, projectId: project.projectId };
    get().updatePendingFromReview(sessionId, review, 'ai', true);
    set({ rightTab: 'changes' });
    get().notify('ok', '审片建议已转为变更单，请在右侧确认');
    return true;
  },
}));

export function useProject() {
  return useEditor((s) => s.snapshot?.project ?? null);
}

/** 在线性时间轴上找一个片段所属的联动片段 id（包含自身）。 */
export function linkedClipIds(project: ProjectSnapshot['project'], clipId: string): string[] {
  let group: string | null | undefined;
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      if (clip.id === clipId) group = clip.linkGroup;
    }
  }
  if (!group) return [clipId];
  const ids = new Set<string>([clipId]);
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      if (clip.linkGroup === group) ids.add(clip.id);
    }
  }
  return [...ids];
}

export function ticksPerSecond() {
  return TICKS_PER_SECOND;
}