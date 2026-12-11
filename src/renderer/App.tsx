import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  FolderOpen,
  Link2,
  Minus,
  Redo2,
  Settings as SettingsIcon,
  Square,
  Undo2,
  X,
  XCircle,
} from 'lucide-react';
import { extractDropLinkCandidate } from '@shared/douyinLink';
import { extractMediaLink } from '@shared/mediaLink';
import { matches } from '@shared/shortcuts';
import type { UpdateInfo } from '@shared/update';
import {
  makeAiReadableMarkdown,
  makeMarkdownTranscript,
  makeSrt,
  makeTranscriptText,
  mapSegmentsToClip,
} from '@shared/exportFormat';
import {
  effectiveRanges,
  initialSegments,
  isUntouched,
  mapCuesToRanges,
  rangesDuration,
  removedRegions,
  type Segment,
} from '@shared/edit';
import { parseProject, PROJECT_EXT, serializeProject } from '@shared/project';
import type {
  AiCutSuggestionDto,
  RecentProjectDto,
  AppSettings,
  LinkCookiesSettings,
  AsrLanguage,
  AsrTranscribeDto,
  ExportCategory,
  MediaExportPreset,
  SubtitleCueDto,
  TextExportScope,
  TranscriptFormat,
} from '@shared/ipc';
import { LinkField } from './components/UrlBar';
import { VideoInfoCard } from './components/VideoInfoCard';
import { VideoPlayer } from './components/VideoPlayer';
import { ClipPanel } from './components/ClipPanel';
import { AiPanel, type AiSuggestion } from './components/AiPanel';
import { SubtitlePanel, SubtitleStylePanel } from './components/SubtitlePanel';
import { CutSuggestionsDialog } from './components/CutSuggestionsDialog';
import { TASK_STATUS_LABEL, TaskLog } from './components/TaskLog';
import { SettingsDialog } from './components/SettingsDialog';
import { ShortcutsDialog } from './components/ShortcutsDialog';
import { ExportPanel } from './components/ExportDialog';
import { SidePanel } from './components/SidePanel';
import { Inspector } from './components/Inspector';
import { BrandMark, Button } from './components/ui';
import { clampClipRange, useApp } from './store';
import { rustDesktop, chooseRustModel, listenRustDrop } from './lib/rust-bridge';
import { createPlaybackClock } from './lib/transcript-review';

declare global {
  interface Window {
    api: import('@shared/ipc').DyVideoApi;
    /** 和 api.media 上的可选方法同一套实现；预览桩里可能没有 */
    clipscribe?: import('@shared/ipc').ClipscribeGlobal;
  }
}

export function App() {
  const s = useApp();
  const [language, setLanguage] = useState<AsrLanguage>('auto');
  const [transcriptInfo, setTranscriptInfo] = useState<{ language?: string; model?: string }>({});
  const [downloading, setDownloading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [textExporting, setTextExporting] = useState(false);
  const textExportingRef = useRef(false);
  const [generating, setGenerating] = useState(false);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatMessages, setChatMessages] = useState<{ role: string; content: string }[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [aiResult, setAiResult] = useState<AiSuggestion | null>(null);
  const [fallbackDuration, setFallbackDuration] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const transcribingRef = useRef(false);
  const [pendingTranscript, setPendingTranscript] = useState<{ source: number; result: AsrTranscribeDto; model?: string } | null>(null);
  const activeAsrTask = transcribing ? s.tasks.find((task) => task.kind === 'asr' && task.status === 'running') : undefined;
  const [polishing, setPolishing] = useState(false);
  const [asrReady, setAsrReady] = useState(false);
  const [asrModels, setAsrModels] = useState<{ name: string; label: string; size: number; note: string }[]>([]);
  const [asrModelName, setAsrModelName] = useState<string | null>(null);
  const [downloadingModel, setDownloadingModel] = useState<string | null>(null);
  const [importStage, setImportStage] = useState<string | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const dragDepth = useRef(0);
  const windowsOverlay = typeof navigator !== 'undefined' && /Windows/.test(navigator.userAgent);
  const [taskOpen, setTaskOpen] = useState(false);
  const [sideTab, setSideTab] = useState<'media' | 'sub' | 'link'>('media');
  const [transcriptFocus, setTranscriptFocus] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<'clip' | 'style' | 'ai' | 'export'>('clip');
  const [savedRevision, setSavedRevision] = useState(0);
  const [settingsFocus, setSettingsFocus] = useState<'ai' | null>(null);
  const [pickedCues, setPickedCues] = useState<number[]>([]);
  const [transcriptRevision, setTranscriptRevision] = useState(0);
  const linkInputRef = useRef<HTMLInputElement>(null);
  const projectMenuRef = useRef<HTMLDivElement>(null);

  const toastTimer = useRef<number | null>(null);
  const openingLocalRef = useRef(false);
  const sourceSeqRef = useRef(0);
  const activeImportRef = useRef<{ seq: number; key: string } | null>(null);
  const timeRef = useRef(0);
  const [playbackClock] = useState(createPlaybackClock);
  const handleTimeUpdate = useCallback((t: number) => {
    timeRef.current = t;
    playbackClock.update(t);
  }, [playbackClock]);
  useEffect(() => { playbackClock.update(0); }, [s.sourceRevision, playbackClock]);
  const transcriptFocused = sideTab === 'sub' && transcriptFocus && !s.exportDialog.open;
  const availableTranscript = pendingTranscript?.source === s.sourceRevision ? pendingTranscript : null;
  const [seekReq, setSeekReq] = useState<{ time: number; nonce: number } | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [cutSuggestions, setCutSuggestions] = useState<AiCutSuggestionDto[] | null>(null);
  const [recentProjects, setRecentProjects] = useState<RecentProjectDto[]>([]);
  const [autosaved, setAutosaved] = useState<{ text: string; savedAt: number } | null>(null);
  const [projectMenu, setProjectMenu] = useState(false);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);

  // 静音列表等子组件请求跳转播放头
  useEffect(() => {
    const onSeek = (e: Event) => {
      const t = Number((e as CustomEvent).detail);
      if (Number.isFinite(t)) setSeekReq({ time: t, nonce: Date.now() });
    };
    window.addEventListener('clipscribe:seek', onSeek);
    return () => window.removeEventListener('clipscribe:seek', onSeek);
  }, []);

  // 启动后查一次新版本（设置里可关；失败静默；只提示，不下载安装）
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void window.api.app
        .checkUpdate()
        .then((info) => {
          if (!info?.newer) return;
          let dismissed: string | null = null;
          try {
            dismissed = window.localStorage.getItem('clipscribe.update.dismissed');
          } catch {
            /* 没有 localStorage 就每次都提示 */
          }
          if (dismissed !== info.latest) setUpdate(info);
        })
        .catch(() => undefined);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, []);
  const dismissUpdate = useCallback((info: UpdateInfo) => {
    try {
      window.localStorage.setItem('clipscribe.update.dismissed', info.latest);
    } catch {
      /* 忽略 */
    }
    setUpdate(null);
  }, []);

  // 初始化设置与实时任务订阅
  useEffect(() => {
    void window.api.settings.get().then((cfg) => s.setSettings(cfg));
    void window.api.tasks.list().then((list) => s.setTasks(list));
    const unsub = window.api.tasks.onUpdate((task) => s.upsertTask(task));
    return () => unsub();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toast = useCallback(
    (kind: 'ok' | 'err', text: string) => {
      s.pushToast(kind, text);
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
      toastTimer.current = window.setTimeout(() => s.clearToast(), 4200);
    },
    [s]
  );

  const clearContext = () => {
    setPendingTranscript(null);
    setAiResult(null);
    setChatMessages([]);
    setChatInput('');
    setTranscriptInfo({});
  };

  const sourceDuration = s.media?.duration || fallbackDuration || (s.detail ? s.detail.duration / 1000 : 0);
  const editRange = clampClipRange(s.clip.start, s.clip.end, sourceDuration);
  // 片段没动过时完全走原来的单选区导出；动过就按片段顺序拼接
  const multiSegment = s.segments.length > 0 && sourceDuration > 0 && !isUntouched(s.segments, sourceDuration);
  const editRanges = useMemo(
    () => effectiveRanges(s.segments, editRange.start, editRange.end),
    [s.segments, editRange.start, editRange.end]
  );
  const removed = useMemo(() => (multiSegment ? removedRegions(s.segments, sourceDuration) : []), [multiSegment, s.segments, sourceDuration]);
  const splitPoints = useMemo(() => {
    const pts = new Set<number>();
    const sorted = [...s.segments].sort((a, b) => a.start - b.start);
    for (let i = 1; i < sorted.length; i++) if (Math.abs(sorted[i].start - sorted[i - 1].end) < 0.01) pts.add(sorted[i].start);
    return [...pts];
  }, [s.segments]);
  const outputSeconds = multiSegment ? rangesDuration(editRanges) / (s.clip.speed || 1) : undefined;

  async function openLocal(dropped?: string) {
    if (openingLocalRef.current || exporting || transcribing) return;
    openingLocalRef.current = true;
    try {
      const file = dropped ?? (await window.api.media.pickLocal());
      if (!file) return;

      const seq = ++sourceSeqRef.current;
      // 链接还在下载时改开本地文件：取消下载，界面也退出下载状态
      if (activeImportRef.current) void window.api.link.cancel();
      activeImportRef.current = null;
      setDownloading(false);
      s.setBusy(true);
      s.setError(null);
      setImportStage('准备预览');

      const probe = await window.api.media.probe(file);
      if (seq !== sourceSeqRef.current) return;
      if (!probe.ok) throw new Error(probe.error);

      const url = await window.api.media.toPlayableUrl(file);
      if (seq !== sourceSeqRef.current) return;

      s.replaceSource(null, file, url, probe.data);
      clearContext();
      setFallbackDuration(probe.data.duration);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      s.setError(msg);
      toast('err', msg);
    } finally {
      openingLocalRef.current = false;
      s.setBusy(false);
      setImportStage(null);
    }
  }

  // ---------------- 多片段编辑 ----------------
  const requestSeek = (time: number) => setSeekReq({ time, nonce: Date.now() + Math.random() });

  const handleSplit = () => {
    if (!s.sourcePath || s.previewMode !== 'source') return;
    if (!s.splitAtTime(timeRef.current)) toast('err', '播放头要在片段中间（离两端至少 0.05 秒）才能分割');
  };

  const handleSelectSegment = (seg: Segment) => {
    s.selectSegment(seg.id);
    requestSeek(seg.start);
  };

  const handleCutCues = (indexes: number[]) => {
    const ranges = indexes
      .map((i) => s.subtitles[i])
      .filter(Boolean)
      .map((c) => ({ start: c.start, end: c.end }));
    if (!ranges.length) return;
    s.cutSourceRanges(ranges);
    toast('ok', `已剪掉 ${ranges.length} 句（Ctrl+Z 撤销）`);
  };

  const handleSuggestCuts = async () => {
    if (suggesting || !s.subtitles.length) return;
    setSuggesting(true);
    try {
      const res = await window.api.ai.suggestCuts(s.subtitles.map((c, i) => ({ index: i + 1, text: c.text })));
      if (!res.ok) throw new Error(res.error);
      if (!res.data.length) {
        toast('ok', 'AI 没有找到可以删的句子');
        return;
      }
      setCutSuggestions(res.data);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setSuggesting(false);
    }
  };

  // ---------------- 项目文件 ----------------
  const projectJson = () => {
    const st = useApp.getState();
    if (!st.sourcePath) return null;
    const duration = st.media?.duration ?? 0;
    const { subtitles: _subs, subtitleStyle: _style, ...clip } = st.clip;
    return serializeProject({
      source: { path: st.sourcePath, duration },
      segments: st.segments,
      clip,
      subtitles: st.subtitles,
      subtitleStyle: st.subtitleStyle,
      detail: st.detail,
    });
  };

  const refreshRecent = () => void window.api.project.recent().then(setRecentProjects).catch(() => undefined);

  const saveProject = async (saveAs = false) => {
    setProjectMenu(false);
    const json = projectJson();
    if (!json) {
      toast('err', '先导入素材再保存项目');
      return;
    }
    const res = await window.api.project.save(saveAs ? null : useApp.getState().projectPath, json);
    if (!res.ok) {
      toast('err', res.error);
      return;
    }
    if (!res.data) return;
    s.setProjectPath(res.data);
    setSavedRevision(useApp.getState().editRevision);
    void window.api.project.autosave('');
    setAutosaved(null);
    refreshRecent();
    toast('ok', '项目已保存：' + path2name(res.data));
  };

  const loadProjectText = async (text: string, filePath: string | null) => {
    const p = parseProject(text);
    const seq = ++sourceSeqRef.current;
    activeImportRef.current = null;
    s.setBusy(true);
    s.setError(null);
    setImportStage('正在打开项目');
    try {
      const probe = await window.api.media.probe(p.source.path);
      if (seq !== sourceSeqRef.current) return;
      if (!probe.ok) throw new Error('找不到项目里的原片：' + p.source.path + '（' + probe.error + '）');
      const url = await window.api.media.toPlayableUrl(p.source.path);
      if (seq !== sourceSeqRef.current) return;
      s.replaceSource(p.detail ?? null, p.source.path, url, probe.data);
      clearContext();
      setFallbackDuration(probe.data.duration);
      const duration = probe.data.duration;
      const segments = p.segments.length ? p.segments : initialSegments(duration);
      s.restoreEdit({ segments, clip: { ...useApp.getState().clip, ...p.clip }, subtitles: p.subtitles });
      if (p.subtitleStyle) s.setSubtitleStyle(p.subtitleStyle);
      s.setProjectPath(filePath);
      setSavedRevision(useApp.getState().editRevision);
      toast('ok', filePath ? '已打开项目：' + path2name(filePath) : '已恢复上次的编辑');
    } finally {
      if (seq === sourceSeqRef.current) {
        s.setBusy(false);
        setImportStage(null);
      }
    }
  };

  const openProject = async (filePath?: string) => {
    setProjectMenu(false);
    if (exporting || transcribing) return;
    try {
      const res = await window.api.project.open(filePath ?? null);
      if (!res.ok) throw new Error(res.error);
      if (!res.data) return;
      await loadProjectText(res.data.text, res.data.filePath);
      refreshRecent();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      s.setError(msg);
      toast('err', msg);
    }
  };

  const restoreAutosave = async () => {
    if (!autosaved) return;
    try {
      await loadProjectText(autosaved.text, null);
      setAutosaved(null);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    refreshRecent();
    void window.api.project.readAutosave().then((a) => {
      if (!a) return;
      try {
        parseProject(a.text);
        setAutosaved(a);
      } catch {
        /* 坏的自动保存直接忽略 */
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 自动保存：改动停下 1.5 秒后写盘。已保存过的项目写回项目文件，否则写到用户目录
  useEffect(() => {
    if (!s.sourcePath || s.editRevision === 0) return;
    // 刚导入、什么都没改时不写自动保存
    if (!s.projectPath && s.history.past.length === 0) return;
    const timer = window.setTimeout(() => {
      const json = projectJson();
      if (!json) return;
      const target = useApp.getState().projectPath;
      if (target) void window.api.project.save(target, json);
      else void window.api.project.autosave(json);
    }, 1500);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.editRevision, s.sourcePath, s.projectPath]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useApp.getState();
      if (st.settingsOpen || st.exportDialog.open || cutSuggestions) return;
      const t = e.target as HTMLElement | null;
      const editable = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (matches('saveAs', e) || matches('save', e)) {
        e.preventDefault();
        void saveProject(matches('saveAs', e));
        return;
      }
      if (matches('open', e)) {
        e.preventDefault();
        void openProject();
        return;
      }
      if (editable) return;
      if (matches('help', e)) {
        e.preventDefault();
        st.toggleShortcuts();
        return;
      }
      if (matches('redo', e)) {
        e.preventDefault();
        if (!st.redo()) toast('err', '没有可以重做的操作');
        return;
      }
      if (matches('undo', e)) {
        e.preventDefault();
        if (!st.undo()) toast('err', '没有可以撤销的操作');
        return;
      }
      if (!st.sourcePath) return;
      if (matches('split', e)) {
        e.preventDefault();
        handleSplit();
      } else if (matches('deleteSegment', e) && st.selectedSegmentId && st.segments.length > 1) {
        e.preventDefault();
        st.deleteSegment(st.selectedSegmentId);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const importLink = useCallback(
    async (rawInput?: string) => {
      const text = (rawInput ?? s.input).trim();
      if (!text) {
        const msg = '请粘贴视频链接或分享文案，或打开本地音视频文件';
        s.setError(msg);
        toast('err', msg);
        return;
      }
      const parsed = extractMediaLink(text);
      if (!parsed) {
        const msg = '没有在这段文字里找到视频链接。请粘贴 http(s) 开头的视频页地址或 App 里的分享文案';
        s.setError(msg);
        toast('err', msg);
        return;
      }

      // 重复点击同一链接只产生一个导入任务
      if (activeImportRef.current) return;

      const seq = ++sourceSeqRef.current;
      activeImportRef.current = { seq, key: parsed.url };
      s.setBusy(true);
      s.setError(null);
      setImportStage('正在解析');
      setDownloading(true);

      try {
        const res = await window.api.link.import(text);
        if (seq !== sourceSeqRef.current) return;
        if (!res.ok) throw new Error(res.error);

        setImportStage('准备预览');
        const url = await window.api.media.toPlayableUrl(res.data.filePath);
        if (seq !== sourceSeqRef.current) return;

        const media = res.data.media;
        s.replaceSource(res.data.detail, res.data.filePath, url, media);
        clearContext();
        setFallbackDuration(media.duration);
        s.setInput('');
        toast('ok', `导入完成 ${(res.data.bytes / 1048576).toFixed(1)} MB`);
      } catch (e) {
        if (seq !== sourceSeqRef.current) return;
        const msg = e instanceof Error ? e.message : String(e);
        if (msg === '已取消下载') {
          toast('ok', msg);
        } else {
          s.setError(msg);
          toast('err', msg);
        }
      } finally {
        if (activeImportRef.current?.seq === seq) activeImportRef.current = null;
        if (seq === sourceSeqRef.current) {
          s.setBusy(false);
          setDownloading(false);
          setImportStage(null);
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [s.input, toast]
  );

  const saveLinkCookies = useCallback(
    async (next: LinkCookiesSettings) => {
      const saved = await window.api.settings.set({ linkCookies: next });
      s.setSettings(saved);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const pickCookiesFile = useCallback(async () => {
    const file = await window.api.link.pickCookiesFile();
    if (file) {
      s.setSettings(await window.api.settings.get());
      toast('ok', '已选择 cookies.txt');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toast]);

  const handleDownload = useCallback(async () => {
    if (!s.detail || downloading) return;
    const seq = ++sourceSeqRef.current;
    setDownloading(true);
    setImportStage('正在下载');
    s.setError(null);
    try {
      const res = await window.api.media.download(s.detail.awemeId);
      if (seq !== sourceSeqRef.current) return;
      if (!res.ok) throw new Error(res.error);
      setImportStage('准备预览');
      const url = await window.api.media.toPlayableUrl(res.data.filePath);
      if (seq !== sourceSeqRef.current) return;
      s.replaceSource(s.detail, res.data.filePath, url, res.data.media);
      setFallbackDuration(res.data.media?.duration ?? s.detail.duration / 1000);
      clearContext();
      toast('ok', `下载完成 ${(res.data.bytes / 1048576).toFixed(1)} MB`);
    } catch (e) {
      if (seq !== sourceSeqRef.current) return;
      const msg = e instanceof Error ? e.message : String(e);
      s.setError(msg);
      toast('err', msg);
    } finally {
      if (seq === sourceSeqRef.current) {
        setDownloading(false);
        setImportStage(null);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.detail, downloading]);

  const openDefaultExportDialog = useCallback(
    (preferredTab?: ExportCategory, textFormat?: TranscriptFormat) => {
      if (preferredTab) {
        s.openExportDialog(preferredTab, textFormat);
        return;
      }
      if (s.sourcePath) {
        const defaultTab: ExportCategory = s.media?.videoCodec ? 'video' : s.media?.hasAudio ? 'audio' : 'text';
        s.openExportDialog(defaultTab, textFormat);
        return;
      }
      s.openExportDialog('text', textFormat);
    },
    [s]
  );

  const handleExportMedia = useCallback(
    async (category: 'video' | 'audio', preset: MediaExportPreset, lossless = false, smart = false) => {
      if (!s.sourcePath || exporting) return;
      const rev = useApp.getState().sourceRevision;
      setExporting(true);
      try {
        const clipOpts = {
          ...s.clip,
          ranges: multiSegment ? editRanges : undefined,
          subtitles: s.subtitles.length ? s.subtitles : undefined,
          subtitleStyle: s.subtitles.length ? s.subtitleStyle : undefined,
          smart: lossless && smart ? true : undefined,
        };
        const res =
          lossless && window.api.media.exportLossless
            ? await window.api.media.exportLossless(s.sourcePath, clipOpts)
            : await window.api.media.exportMedia(s.sourcePath, category, preset, clipOpts);
        if (!res.ok) throw new Error(res.error);
        if (!res.data) return; // 用户取消保存对话框
        if (rev !== useApp.getState().sourceRevision) return;

        const [url, probed] = await Promise.all([
          window.api.media.toPlayableUrl(res.data.filePath),
          window.api.media.probe(res.data.filePath),
        ]);
        if (rev !== useApp.getState().sourceRevision) return;

        s.setOutput(res.data.filePath, url, probed.ok ? probed.data : null);
        s.closeExportDialog();
        setInspectorTab('clip');
        const sizeStr =
          res.data.bytes >= 1048576
            ? `${(res.data.bytes / 1048576).toFixed(1)} MB`
            : `${Math.max(1, Math.round(res.data.bytes / 1024))} KB`;
        const lossInfo = res.data as { plan?: { segments: { start: number; end: number }[]; smart?: { active: boolean; reencodedFrames: number; copiedFrames: number }; smartFallback?: string }; srtPath?: string };
        const plan = lossInfo.plan ?? null;
        toast(
          'ok',
          plan
            ? `${plan.smart?.active ? `智能无损导出完成（精确到帧，重编码 ${plan.smart.reencodedFrames} 帧、原样拷贝 ${plan.smart.copiedFrames} 帧）` : plan.smartFallback ? '智能模式失败，已回退到普通无损' : '无损导出完成'} ${sizeStr} · 实际 ${plan.segments.map((g) => g.start.toFixed(2) + '–' + g.end.toFixed(2) + 's').join('、')}${lossInfo.srtPath ? '（已附带对齐后的 SRT）' : ''}`
            : `导出完成 ${sizeStr}`
        );
      } catch (e) {
        toast('err', e instanceof Error ? e.message : String(e));
      } finally {
        setExporting(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [s.sourcePath, s.clip, s.subtitles, s.subtitleStyle, exporting, multiSegment, editRanges]
  );

  const handleExportText = useCallback(
    async (format: TranscriptFormat, scope: TextExportScope, copyOnly = false, keepEditor = false) => {
      if (textExportingRef.current || !s.subtitles.length) return;
      textExportingRef.current = true;
      setTextExporting(true);
      try {
        const source = s.sourcePath ? path2name(s.sourcePath) : '转写';
        const { start, end } = clampClipRange(s.clip.start, s.clip.end, sourceDuration);
        const speed = s.clip.speed ?? 1;
        const cues =
          scope === 'clip'
            ? multiSegment
              ? mapCuesToRanges(s.subtitles, editRanges, speed)
              : mapSegmentsToClip(s.subtitles, start, end, speed)
            : s.subtitles;
        const span = multiSegment ? rangesDuration(editRanges) : end - start;
        const scopedDuration = scope === 'clip' ? (speed > 0 ? span / speed : span) : sourceDuration;
        const metadata = { ...transcriptInfo, source, durationSeconds: scopedDuration };
        const content =
          format === 'srt'
            ? makeSrt(cues)
            : format === 'markdown'
              ? makeMarkdownTranscript(cues, metadata)
              : format === 'aiMarkdown'
                ? makeAiReadableMarkdown(cues, metadata)
                : makeTranscriptText(cues);

        if (copyOnly) {
          await navigator.clipboard.writeText(content);
          toast('ok', '转写稿已复制');
          return;
        }
        const result = await window.api.media.exportText(format, source, content);
        if (!result.ok) throw new Error(result.error);
        if (result.data) {
          if (!keepEditor) {
            s.closeExportDialog();
            setInspectorTab('clip');
          }
          toast('ok', '已导出至 ' + result.data);
        }
      } catch (error) {
        toast('err', error instanceof Error ? error.message : String(error));
      } finally {
        textExportingRef.current = false;
        setTextExporting(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [s.sourcePath, s.clip, s.subtitles, sourceDuration, transcriptInfo, multiSegment, editRanges]
  );

  const handleQuickCopy = useCallback(
    (kind: 'copy' | 'copyAi') => {
      void handleExportText(kind === 'copyAi' ? 'aiMarkdown' : 'txt', 'full', true);
    },
    [handleExportText]
  );

  const handlePickSubtitle = useCallback(async () => {
    const rev = useApp.getState().sourceRevision;
    try {
      const res = await window.api.media.openSubtitleFile();
      if (!res) return;
      const parsed = await window.api.media.parseSubtitle(res);
      if (!parsed.ok) throw new Error(parsed.error);
      if (rev !== useApp.getState().sourceRevision) return;
      setTranscriptInfo({});
      s.setSubtitles(parsed.data);
      setTranscriptRevision((v) => v + 1);
      toast('ok', `导入 ${parsed.data.length} 条字幕`);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleGenerateSubtitles = useCallback(async () => {
    if (!s.detail) return;
    const rev = useApp.getState().sourceRevision;
    setGenerating(true);
    try {
      const res = await window.api.ai.generate('subtitle_split', {
        title: s.detail.desc.slice(0, 40),
        desc: s.detail.desc,
        duration: s.detail.duration,
      });
      if (!res.ok) throw new Error(res.error);
      if (rev !== useApp.getState().sourceRevision) return;
      const json = JSON.parse(res.data.content.replace(/```(?:json)?\s*([\s\S]*?)```/i, '$1'));
      const lines: SubtitleCueDto[] = (json.lines ?? []).map((l: any, i: number) => ({
        index: i + 1,
        start: Number(l.start) || 0,
        end: Number(l.end) || 0,
        text: String(l.text ?? ''),
      }));
      s.setSubtitles(lines);
      setTranscriptRevision((v) => v + 1);
      toast('ok', `生成 ${lines.length} 条字幕`);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setGenerating(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.detail]);

  const acceptTranscript = (result: AsrTranscribeDto, model?: string) => {
    if (!result.segments.length) return;
    const st = useApp.getState();
    st.setSubtitles(result.segments, true, false);
    setTranscriptInfo({ language: result.language, model });
    setTranscriptRevision((v) => v + 1);
  };

  const handleTranscribe = useCallback(async () => {
    if (!s.sourcePath) return toast('err', '请先打开音视频');
    if (transcribingRef.current) return;
    const rev = useApp.getState().sourceRevision;
    transcribingRef.current = true;
    setTranscribing(true);
    try {
      const res = await window.api.asr.transcribe(s.sourcePath, { language });
      if (!res.ok) throw new Error(res.error);
      if (rev !== useApp.getState().sourceRevision) return;
      if (!res.data.segments.length) return toast('ok', '没有识别到语音，当前字幕未改动');
      const model = s.settings?.asrEngine === 'faster' ? path2name(s.settings.modelPath) : (asrModelName ?? undefined);
      if (useApp.getState().subtitles.length) {
        setPendingTranscript({ source: rev, result: res.data, model });
      } else {
        acceptTranscript(res.data, model);
        toast('ok', `转写完成 ${res.data.segments.length} 条字幕（语言 ${res.data.language}）`);
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      toast(message === '转写已取消' ? 'ok' : 'err', message);
    } finally {
      transcribingRef.current = false;
      setTranscribing(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.sourcePath, language, s.settings, asrModelName]);

  // ASR 引擎状态
  const refreshAsr = useCallback(() => {
    void window.api.asr.status().then((st) => {
      setAsrReady(st.cliReady && st.modelReady);
      setAsrModels(st.available ?? []);
      setAsrModelName(st.modelPath ? path2name(st.modelPath) : null);
    });
  }, []);
  useEffect(refreshAsr, [refreshAsr]);
  useEffect(() => listenRustDrop((path) => void openLocal(path)), [exporting, transcribing]);
  const pickLocalModel = async () => {
    try {
      const model = await chooseRustModel();
      if (model) refreshAsr();
    } catch (error) {
      toast('err', error instanceof Error ? error.message : String(error));
    }
  };

  const handleDownloadModel = useCallback(
    async (name: string) => {
      setDownloadingModel(name);
      try {
        const res = await window.api.asr.downloadModel(name);
        if (!res.ok) throw new Error(res.error);
        toast('ok', `模型下载完成 ${(res.data.bytes / 1048576).toFixed(0)} MB`);
        refreshAsr();
      } catch (e) {
        toast('err', e instanceof Error ? e.message : String(e));
      } finally {
        setDownloadingModel(null);
      }
    },
    [refreshAsr, toast]
  );

  const handlePolish = useCallback(async () => {
    if (s.subtitles.length === 0) return;
    setPolishing(true);
    try {
      const res = await window.api.ai.generate('subtitle_polish', {
        title: s.detail?.desc.slice(0, 40) ?? '',
        desc: s.detail?.desc ?? '',
        subtitleLines: s.subtitles.map((c, i) => ({ index: i + 1, text: c.text })),
      });
      if (!res.ok) throw new Error(res.error);
      const json = JSON.parse(res.data.content.replace(/```(?:json)?\s*([\s\S]*?)```/i, '$1'));
      const lines = s.subtitles.map((c) => ({ ...c }));
      const seen = new Set<number>();
      for (const item of json.lines ?? []) {
        const idx = Number(item.index) - 1;
        if (!Number.isInteger(idx) || !lines[idx] || seen.has(idx) || typeof item.text !== 'string' || !item.text.trim()) {
          throw new Error('校对稿的字幕编号或文本无效');
        }
        seen.add(idx);
        lines[idx].text = item.text;
      }
      if (!seen.size) throw new Error('模型未返回校对结果');
      if (useApp.getState().subtitles !== s.subtitles) throw new Error('字幕已被编辑，请重新校对');
      s.setSubtitles(lines);
      toast('ok', `已校对 ${seen.size} 条字幕`);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setPolishing(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.subtitles, s.detail]);

  const handleGenerate = useCallback(
    async (task: string) => {
      if (!s.detail) return;
      setGenerating(true);
      try {
        const res = await window.api.ai.generate(task, {
          title: s.detail.desc.slice(0, 40),
          author: s.detail.author,
          desc: s.detail.desc,
          duration: s.detail.duration,
        });
        if (!res.ok) throw new Error(res.error);
        try {
          setAiResult(JSON.parse(res.data.content.replace(/```(?:json)?\s*([\s\S]*?)```/i, '$1')));
        } catch {
          setAiResult({ summary: res.data.content });
        }
      } catch (e) {
        toast('err', e instanceof Error ? e.message : String(e));
      } finally {
        setGenerating(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [s.detail]
  );

  const handleChat = useCallback(async () => {
    const text = chatInput.trim();
    if (!text) return;
    const next = [...chatMessages, { role: 'user', content: text }];
    setChatMessages(next);
    setChatInput('');
    setChatLoading(true);
    try {
      const res = await window.api.ai.chat([
        {
          role: 'system',
          content: `你是抖音内容创作助手。当前视频信息：${s.detail ? `${s.detail.author}：${s.detail.desc}` : '（无）'}。请用中文回答，直接给结论。`,
        },
        ...(next as { role: 'system' | 'user' | 'assistant'; content: string }[]),
      ]);
      if (!res.ok) throw new Error(res.error);
      setChatMessages([...next, { role: 'assistant', content: res.data.content }]);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setChatLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatInput, chatMessages, s.detail]);

  const pasteFromClipboard = useCallback(async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) {
        s.setInput(text.trim());
        toast('ok', '已粘贴分享内容');
      }
    } catch {
      toast('err', '无法读取剪贴板，请手动粘贴');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      const file = event.dataTransfer.files?.[0];
      if (file) {
        const p = window.api.media.droppedPath(file);
        if (p) void openLocal(p);
        return;
      }
      if (event.target instanceof HTMLElement && event.target.closest('textarea')) {
        return;
      }
      const candidate = extractDropLinkCandidate(
        event.dataTransfer.getData('text/uri-list'),
        event.dataTransfer.getData('text/plain')
      );
      if (candidate) {
        s.setInput(candidate);
        void importLink(candidate);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [importLink]
  );

  const latestTask = useMemo(
    () => s.tasks.find((t) => t.status === 'running') ?? s.tasks[0] ?? null,
    [s.tasks]
  );

  const usingFaster = s.settings?.asrEngine === 'faster';
  const hasKey = !!s.settings?.ai.apiKey || /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(s.settings?.ai.baseUrl ?? '');
  const activeUrl = s.previewMode === 'output' && s.outputUrl ? s.outputUrl : s.sourceUrl;
  const activeMedia = s.previewMode === 'output' ? s.outputMedia : s.media;
  const canExport = !!s.sourcePath || s.subtitles.length > 0;
  const modalOpen = s.settingsOpen || s.exportDialog.open || !!cutSuggestions;
  const clipRange = clampClipRange(s.clip.start, s.clip.end, sourceDuration);
  const noDrag = { WebkitAppRegion: 'no-drag' } as React.CSSProperties;
  const linkTask = downloading ? s.tasks.find((t) => t.kind === 'download' && t.status === 'running') : undefined;
  const linkFieldProps = {
    value: s.input,
    onChange: s.setInput,
    onSubmit: () => void importLink(),
    onCancel: () => void window.api.link.cancel(),
    loading: downloading || (s.busy && !!importStage),
    stageLabel: linkTask?.message || importStage,
    progress: linkTask?.progressKnown ? linkTask.progress : null,
    onPasteFromClipboard: () => void pasteFromClipboard(),
    cookies: s.settings?.linkCookies,
    onCookiesChange: (next: LinkCookiesSettings) => void saveLinkCookies(next),
    onPickCookiesFile: () => void pickCookiesFile(),
    importError: s.error,
  };

  useEffect(() => {
    if (!projectMenu) return;
    const onDown = (event: MouseEvent) => {
      if (projectMenuRef.current && !projectMenuRef.current.contains(event.target as Node)) setProjectMenu(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [projectMenu]);

  const dirty = !!s.sourcePath && (!s.projectPath || s.editRevision !== savedRevision);
  const aiName = (() => {
    const url = s.settings?.ai.baseUrl ?? '';
    if (!s.settings) return '未配置';
    if (/deepseek/i.test(url)) return 'DeepSeek';
    if (/openai/i.test(url)) return 'OpenAI';
    if (/dashscope|aliyuncs/i.test(url)) return '通义千问';
    if (/moonshot/i.test(url)) return 'Moonshot';
    if (/11434|ollama/i.test(url)) return 'Ollama';
    return '自定义';
  })();
  const focusLink = () => {
    if (rustDesktop) return;
    setSideTab('link');
    window.setTimeout(() => linkInputRef.current?.focus(), 0);
  };
  const openExport = () => {
    setInspectorTab('export');
    openDefaultExportDialog();
  };
  const closeExport = () => {
    s.closeExportDialog();
    setInspectorTab('clip');
  };
  const projectLabel = s.projectPath ? path2name(s.projectPath).replace(/\.clipscribe$/i, '') : '未命名';

  return (
    <div
      data-testid="app-root"
      className="flex h-full flex-col bg-bg"
      onDragEnter={(event) => {
        if (event.dataTransfer.types.includes('application/x-clipscribe-segment')) return;
        event.preventDefault();
        dragDepth.current += 1;
        setDropActive(true);
      }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDropActive(false);
      }}
      onDrop={(event) => {
        dragDepth.current = 0;
        setDropActive(false);
        if (event.dataTransfer.types.includes('application/x-clipscribe-segment')) return;
        handleDrop(event);
      }}
    >
      <header
        className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-surface pl-3"
        style={{ WebkitAppRegion: 'drag', paddingRight: windowsOverlay && !rustDesktop ? 138 : 8 } as React.CSSProperties}
      >
        <div className="flex shrink-0 items-center gap-2" style={noDrag}>
          <BrandMark size={20} />
          <span className="text-[13px] font-semibold">ClipScribe</span>
          <span className="mx-1 h-4 w-px bg-line-strong" />
          <button type="button" className="grid h-7 w-7 place-items-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40" disabled={s.history.past.length === 0} onClick={() => void s.undo()} aria-label="撤销" title="撤销 (Ctrl+Z)">
            <Undo2 size={15} aria-hidden />
          </button>
          <button type="button" className="grid h-7 w-7 place-items-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40" disabled={s.history.future.length === 0} onClick={() => void s.redo()} aria-label="重做" title="重做 (Ctrl+Shift+Z)">
            <Redo2 size={15} aria-hidden />
          </button>
        </div>
        <div className="flex min-w-0 flex-1 justify-center" style={noDrag}>
          <div className="relative" ref={projectMenuRef}>
            <button
              type="button"
              className="inline-flex h-7 max-w-[280px] items-center gap-1.5 rounded-md px-2 text-[15px] whitespace-nowrap hover:bg-surface-2"
              aria-expanded={projectMenu}
              aria-haspopup="menu"
              data-testid={s.projectPath ? 'project-name' : undefined}
              onClick={() => setProjectMenu((v) => !v)}
            >
              <b className="truncate font-semibold">{projectLabel}</b>
              <span className="shrink-0 text-[13px] font-normal text-fg-subtle">.clipscribe</span>
              {dirty && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-fg-subtle" title="有未保存的修改" />}
              <ChevronDown size={14} className="shrink-0 text-fg-subtle" aria-hidden />
            </button>
            {projectMenu && (
              <div role="menu" className="pop-menu top-full left-1/2 mt-1 w-[280px] -translate-x-1/2">
                {[
                  ['打开项目…', 'Ctrl+O', () => void openProject(), false],
                  ['保存项目', 'Ctrl+S', () => void saveProject(false), !s.sourcePath],
                  ['另存为…', 'Ctrl+Shift+S', () => void saveProject(true), !s.sourcePath],
                ].map(([label, kbd, fn, dis]) => (
                  <button
                    key={label as string}
                    type="button"
                    role="menuitem"
                    disabled={dis as boolean}
                    onClick={fn as () => void}
                    className="flex h-[30px] w-full items-center gap-2 rounded-md px-2.5 text-left text-[13px] whitespace-nowrap hover:bg-surface-2 disabled:opacity-40"
                  >
                    {label as string}
                    <span className="tnum ml-auto text-[12px] text-fg-subtle">{kbd as string}</span>
                  </button>
                ))}
                <div className="mx-1.5 my-1 h-px bg-line" />
                <div className="px-2.5 pt-1 pb-0.5 text-[12px] text-fg-subtle">最近项目</div>
                <div data-testid="recent-projects-menu">
                  {recentProjects.map((r) => (
                    <button
                      key={r.path}
                      type="button"
                      role="menuitem"
                      className="flex h-[30px] w-full items-center truncate rounded-md px-2.5 text-left text-[13px] hover:bg-surface-2"
                      onClick={() => void openProject(r.path)}
                    >
                      {r.name}.{PROJECT_EXT}
                    </button>
                  ))}
                </div>
                {autosaved && (
                  <button type="button" role="menuitem" className="flex h-[30px] w-full items-center rounded-md px-2.5 text-left text-[13px] whitespace-nowrap hover:bg-surface-2" onClick={() => void restoreAutosave()}>
                    恢复上次未保存的编辑
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1" style={noDrag}>
          <Button variant="ghost" disabled={exporting || transcribing} onClick={() => void openLocal()} icon={<FolderOpen size={15} aria-hidden />}>
            打开
          </Button>
          {!rustDesktop && (<button
            type="button"
            className="inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-md px-3 text-[13px] whitespace-nowrap text-fg-muted hover:bg-surface-2 hover:text-fg"
            aria-expanded={sideTab === 'link'}
            onClick={focusLink}
          >
            <Link2 size={15} aria-hidden />
            粘贴链接
          </button>)}
          <button
            type="button"
            className="grid h-7 w-7 place-items-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg"
            aria-label={rustDesktop ? "选择本地转写模型" : "设置"}
            title={rustDesktop ? "选择本地转写模型" : "设置"}
            onClick={() => {
              if (rustDesktop) { void pickLocalModel(); return; }
              setSettingsFocus(null);
              s.toggleSettings();
            }}
          >
            <SettingsIcon size={16} aria-hidden />
          </button>
          <Button variant="primary" disabled={!canExport || exporting} loading={exporting} onClick={openExport} title={canExport ? '导出视频、音频或文字' : '先导入素材或字幕'}>
            导出
          </Button>
          {!windowsOverlay && (
            <div className="ml-1 flex items-center">
              <button type="button" className="rounded-md p-1.5 text-fg-subtle hover:bg-surface-2 hover:text-fg" aria-label="最小化" onClick={() => void window.api.window.minimize()}>
                <Minus size={14} />
              </button>
              <button type="button" className="rounded-md p-1.5 text-fg-subtle hover:bg-surface-2 hover:text-fg" aria-label="最大化" onClick={() => void window.api.window.toggleMaximize()}>
                <Square size={12} />
              </button>
              <button type="button" className="rounded-md p-1.5 text-fg-subtle hover:bg-danger/15 hover:text-danger" aria-label="关闭" onClick={() => void window.api.window.close()}>
                <X size={14} />
              </button>
            </div>
          )}
        </div>
      </header>

      {s.error && (
        <div className="mx-3 mt-2 flex shrink-0 items-center justify-between gap-3 rounded-lg border border-danger/35 bg-danger/10 px-3.5 py-2 text-[13px]" role="alert">
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle size={15} className="shrink-0 text-danger" aria-hidden />
            <span className="truncate text-danger" title={s.error}>
              {s.error}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button size="sm" variant="ghost" icon={<FolderOpen size={13} aria-hidden />} onClick={() => void openLocal()}>
              打开本地文件
            </Button>
            <button type="button" onClick={() => s.setError(null)} className="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg" aria-label="关闭错误提示">
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      <div data-transcript-focus={transcriptFocused || undefined} className="editor-workspace grid min-h-0 flex-1 grid-cols-[var(--cs-side-w)_minmax(0,1fr)_var(--cs-inspector-w)]">
        <SidePanel
          localOnly={rustDesktop}
          tab={sideTab}
          onTab={setSideTab}
          subtitleCount={s.subtitles.length}
          onOpenFile={() => void openLocal()}
          recentProjects={recentProjects}
          autosaved={autosaved}
          onOpenProject={(path) => void openProject(path)}
          onRestore={() => void restoreAutosave()}
          subtitles={
            <SubtitlePanel
              key={s.sourceRevision + ':' + transcriptRevision}
              cues={s.subtitles}
              onCues={s.setSubtitles}
              onReplace={(cues) => s.setSubtitles(cues, true, false)}
              onExportSrt={() => void handleExportText('srt', 'full', false, true)}
              clock={playbackClock}
              visible={sideTab === 'sub'}
              focused={transcriptFocused}
              onFocus={() => setTranscriptFocus((value) => !value)}
              asrTask={activeAsrTask}
              pendingTranscription={availableTranscript?.result.segments.length ?? null}
              onAdopt={() => {
                if (!availableTranscript) return;
                acceptTranscript(availableTranscript.result, availableTranscript.model);
                setPendingTranscript(null);
                toast('ok', '已替换为新转写，可撤销');
              }}
              onDismissTranscription={() => setPendingTranscript(null)}
              style={s.subtitleStyle}
              onStyle={s.setSubtitleStyle}
              onPickFile={handlePickSubtitle}
              onCopy={handleQuickCopy}
              onExportTxt={() => void handleExportText('txt', 'full', false, true)}
              textExporting={textExporting}
              language={language}
              setLanguage={setLanguage}
              onCancel={() => void window.api.asr.cancel()}
              onGenerate={handleGenerateSubtitles}
              generating={generating}
              canGenerate={hasKey && !!s.detail}
              douyinSource={!!s.detail}
              hasKey={hasKey}
              onTranscribe={handleTranscribe}
              transcribing={transcribing}
              asrReady={usingFaster ? !!s.settings?.pythonPath && !!s.settings.modelPath : asrReady}
              hasAudio={!!s.media?.hasAudio && !s.busy}
              onPolish={handlePolish}
              polishing={polishing}
              canPolish={hasKey && s.subtitles.length > 0}
              asrModels={usingFaster ? [] : asrModels}
              asrModelName={usingFaster ? 'Faster-Whisper' : asrModelName}
              onDownloadModel={handleDownloadModel}
              downloadingModel={downloadingModel}
              clipStart={clipRange.start}
              clipEnd={clipRange.end}
              usingFaster={usingFaster}
              onPickLocalModel={rustDesktop ? () => void pickLocalModel() : undefined}
              localOnly={rustDesktop}
              removed={removed}
              onCutCues={s.sourcePath ? handleCutCues : undefined}
              onSuggestCuts={() => void handleSuggestCuts()}
              suggesting={suggesting}
              canSuggest={hasKey && s.subtitles.length > 0}
              onPickedChange={setPickedCues}
              onSeekCue={s.sourcePath && s.previewMode === 'source'
                ? (time) => setSeekReq({ time, nonce: performance.now() })
                : undefined}
            />
          }
          link={
            <>
              <LinkField {...linkFieldProps} inputRef={linkInputRef} />
              {s.detail && (
                <div className="mt-3">
                  <VideoInfoCard detail={s.detail} onDownload={handleDownload} downloading={downloading} downloaded={!!s.sourcePath} />
                </div>
              )}
            </>
          }
        />
        <VideoPlayer
          url={activeUrl}
          poster={s.detail?.cover}
          mode={s.previewMode}
          canSwitchToOutput={!!s.outputUrl}
          onModeChange={s.setPreviewMode}
          media={activeMedia}
          filePath={s.previewMode === 'output' ? s.outputPath : s.sourcePath}
          onDuration={(d) => {
            if (s.previewMode !== 'source') return;
            if (!s.media?.duration && d > 0) {
              setFallbackDuration(d);
              if (!s.clip.end) s.setClip({ start: 0, end: d }, false);
              if (!useApp.getState().segments.length) s.restoreEdit({ segments: initialSegments(d), clip: { ...useApp.getState().clip, start: 0, end: d }, subtitles: useApp.getState().subtitles });
            }
          }}
          trimStart={s.clip.start}
          trimEnd={s.clip.end ?? sourceDuration}
          speed={s.clip.speed ?? 1}
          onTrimChange={s.setClip}
          modalOpen={modalOpen}
          onTimeUpdate={handleTimeUpdate}
          seekRequest={seekReq}
          playRanges={multiSegment ? editRanges : undefined}
          removed={removed}
          splits={splitPoints}
          outputSeconds={outputSeconds}
          segmentCount={multiSegment ? editRanges.length : undefined}
          segments={s.segments}
          selectedSegmentId={s.selectedSegmentId}
          onSelectSegment={handleSelectSegment}
          onSplit={handleSplit}
          onDeleteSegment={s.deleteSegment}
          onMoveSegment={s.moveSegment}
          subtitles={s.subtitles}
          pickedCueIndexes={pickedCues}
          editDisabled={exporting}
          emptyState={
            <div className="flex h-full flex-col items-center justify-center px-8 text-center">
              <h1 className="text-[28px] leading-tight font-semibold tracking-tight">把视频或音频拖进来</h1>
              <p className="mt-3 max-w-[36em] text-[15px] leading-relaxed text-fg-muted">选出要留下的一段，导出成视频、音频或文字。剪辑和语音转写都在这台电脑上完成。</p>
            </div>
          }
        />
        <Inspector
          localOnly={rustDesktop}
          tab={inspectorTab}
          onTab={(tab) => {
            setInspectorTab(tab);
            if (tab === 'export') openDefaultExportDialog();
            else s.closeExportDialog();
          }}
          clip={
            <ClipPanel
              localOnly={rustDesktop}
              clip={s.clip}
              onChange={s.setClip}
              duration={sourceDuration}
              hasMedia={!!s.sourcePath && !s.busy}
              hasVideoTrack={!!s.media?.videoCodec}
              hasAudioTrack={!!s.media?.hasAudio}
              segments={s.segments}
              selectedId={s.selectedSegmentId}
              onMove={s.moveSegment}
              onDelete={s.deleteSegment}
            />
          }
          style={<SubtitleStylePanel style={s.subtitleStyle} onStyle={s.setSubtitleStyle} />}
          ai={
            <AiPanel
              detail={s.detail ? { desc: s.detail.desc, author: s.detail.author, awemeId: s.detail.awemeId } : null}
              onGenerate={handleGenerate}
              generating={generating}
              result={aiResult}
              onChat={handleChat}
              chatMessages={chatMessages}
              chatInput={chatInput}
              onChatInput={setChatInput}
              chatLoading={chatLoading}
              hasKey={hasKey}
              onOpenSettings={() => {
                setSettingsFocus('ai');
                if (!s.settingsOpen) s.toggleSettings();
              }}
            />
          }
          exportPanel={
            <ExportPanel
              open={s.exportDialog.open && inspectorTab === 'export'}
              initialTab={s.exportDialog.tab}
              initialTextFormat={s.exportDialog.textFormat}
              onClose={closeExport}
              sourcePath={s.sourcePath}
              media={s.media}
              duration={sourceDuration}
              clip={s.clip}
              ranges={multiSegment ? editRanges : undefined}
              subtitles={s.subtitles}
              exporting={exporting || textExporting}
              speech={{
                ready: usingFaster ? !!s.settings?.pythonPath && !!s.settings.modelPath : asrReady,
                running: transcribing,
                sourceBusy: s.busy,
                task: activeAsrTask,
                open: () => void openLocal(),
                configure: () => {
                  if (rustDesktop) { void pickLocalModel(); return; }
                  closeExport();
                  setSideTab('sub');
                },
                transcribe: () => void handleTranscribe(),
                cancel: () => void window.api.asr.cancel(),
              }}
              onImportSubtitle={handlePickSubtitle}
              outputDir={s.settings?.outputDir}
              onChangeDir={() => {
                void (async () => {
                  const dir = await window.api.settings.pickOutputDir();
                  if (!dir) return;
                  s.setSettings(await window.api.settings.set({ outputDir: dir }));
                })();
              }}
              onExportMedia={handleExportMedia}
              onExportText={handleExportText}
            />
          }
        />
      </div>
      <div id="timeline-slot" className="h-[312px] shrink-0" />

      <footer className="flex h-7 shrink-0 items-center gap-4 border-t border-line bg-surface px-3 text-[12px] text-fg-subtle">
        <div data-testid="bottom-task-bar" className="flex min-w-0 flex-1 items-center gap-2">
          {latestTask ? (
            <>
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  latestTask.status === 'failed' || latestTask.status === 'cancelled' ? 'bg-danger' : latestTask.status === 'success' ? 'bg-ok' : 'bg-accent'
                }`}
              />
              <span className="truncate" title={latestTask.message}>
                {latestTask.message || latestTask.stage || TASK_STATUS_LABEL[latestTask.status]}
              </span>
              {latestTask.status === 'running' && latestTask.progressKnown && (
                <>
                  <span className="h-1 w-24 shrink-0 overflow-hidden rounded-full bg-surface-2">
                    <span className="block h-full bg-accent" style={{ width: `${Math.max(0, Math.min(100, latestTask.progress))}%` }} />
                  </span>
                  <span className="tnum shrink-0">{Math.round(latestTask.progress)}%</span>
                </>
              )}
            </>
          ) : (
            <span>就绪</span>
          )}
        </div>
        {!rustDesktop && (<button
          type="button"
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-fg-muted hover:text-fg"
          onClick={() => {
            setSettingsFocus('ai');
            if (!s.settingsOpen) s.toggleSettings();
          }}
        >
          AI 模型 {aiName}（{s.settings?.ai.model || '未命名'}）
        </button>)}
        <div className="relative shrink-0">
          <button type="button" className="whitespace-nowrap text-fg-muted" onClick={() => setTaskOpen((v) => !v)} aria-expanded={taskOpen}>
            任务 <span className="tnum">{s.tasks.length}</span>
          </button>
          {taskOpen && (
            <div className="pop-menu right-0 bottom-full mb-2 max-h-80 w-80 overflow-y-auto">
              <TaskLog />
            </div>
          )}
        </div>
      </footer>

      {dropActive && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-black/55">
          <div className="rounded-lg bg-surface px-16 py-8 text-center shadow-[inset_0_0_0_1px_var(--line)]">
            <div className="text-[16px] font-semibold">松开即可导入</div>
            <p className="mt-1 text-[13px] text-fg-subtle">{rustDesktop ? '本地视频、音频' : '本地视频、音频，或视频链接'}</p>
          </div>
        </div>
      )}

      {s.toast && (
        <div className="pointer-events-none fixed top-16 left-1/2 z-50 -translate-x-1/2">
          <div className={`fade-up flex items-center gap-2 rounded-lg border px-3.5 py-2 text-[13px] ${s.toast.kind === 'ok' ? 'border-ok/30 bg-ok/10 text-ok' : 'border-danger/30 bg-danger/10 text-danger'}`}>
            {s.toast.kind === 'ok' ? <CheckCircle2 size={15} aria-hidden /> : <XCircle size={15} aria-hidden />}
            {s.toast.text}
          </div>
        </div>
      )}

      {update && (
        <div className="fixed bottom-14 left-4 z-40 max-w-[360px] fade-up" role="status" data-testid="update-banner">
          <div className="rounded-lg border border-line-strong bg-surface px-4 py-3 text-[13px] shadow-[0_12px_40px_rgba(0,0,0,.45)]">
            <div className="font-medium text-fg">发现新版本 {update.latest}</div>
            <div className="mt-0.5 text-fg-subtle">当前是 {update.current}。到 Release 页下载安装包，不会自动安装。</div>
            <div className="mt-2.5 flex items-center gap-2">
              <Button
                variant="secondary"
                onClick={() => {
                  void window.api.app.openRelease(update.url);
                  dismissUpdate(update);
                }}
              >
                打开 Release 页
              </Button>
              <Button variant="ghost" onClick={() => dismissUpdate(update)}>
                忽略此版本
              </Button>
            </div>
          </div>
        </div>
      )}

      {s.shortcutsOpen && <ShortcutsDialog onClose={s.closeShortcuts} />}

      {cutSuggestions && (
        <CutSuggestionsDialog
          suggestions={cutSuggestions}
          cues={s.subtitles}
          onClose={() => setCutSuggestions(null)}
          onConfirm={(indexes) => {
            setCutSuggestions(null);
            handleCutCues(indexes.map((n) => n - 1));
          }}
        />
      )}

      {!rustDesktop && s.settingsOpen && s.settings && (
        <SettingsDialog
          settings={s.settings}
          focusSection={settingsFocus}
          onClose={() => s.toggleSettings()}
          onSave={async (patch: Partial<AppSettings>) => {
            const next = await window.api.settings.set(patch);
            s.setSettings(next);
            toast('ok', '设置已保存');
          }}
          onPickDir={() => window.api.settings.pickOutputDir()}
          onDetectFfmpeg={() => window.api.settings.detectFfmpeg()}
          onTestAi={async () => {
            const r = await window.api.ai.test();
            return r.ok ? { ok: true, message: r.data.message } : { ok: false, message: r.error };
          }}
        />
      )}
    </div>
  );
}


function path2name(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] ?? p;
}
