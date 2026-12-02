import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  FileClock,
  FolderOpen,
  Link2,
  Minus,
  Settings as SettingsIcon,
  Square,
  X,
  XCircle,
} from 'lucide-react';
import { extractDropLinkCandidate } from '@shared/douyinLink';
import { extractMediaLink } from '@shared/mediaLink';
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
  ExportCategory,
  MediaExportPreset,
  SubtitleCueDto,
  TextExportScope,
  TranscriptFormat,
} from '@shared/ipc';
import { LinkField } from './components/UrlBar';
import { VideoInfoCard } from './components/VideoInfoCard';
import { fmtTimeDec, VideoPlayer } from './components/VideoPlayer';
import { ClipPanel } from './components/ClipPanel';
import { AiPanel, type AiSuggestion } from './components/AiPanel';
import { SubtitlePanel } from './components/SubtitlePanel';
import { SegmentStrip } from './components/SegmentStrip';
import { CutSuggestionsDialog } from './components/CutSuggestionsDialog';
import { TASK_STATUS_LABEL, TaskLog } from './components/TaskLog';
import { SettingsDialog } from './components/SettingsDialog';
import { ExportDialog } from './components/ExportDialog';
import { BrandMark, Button, Tabs } from './components/ui';
import { clampClipRange, useApp } from './store';

declare global {
  interface Window {
    api: import('@shared/ipc').DyVideoApi;
  }
}

export function App() {
  const s = useApp();
  const [language, setLanguage] = useState<AsrLanguage>('auto');
  const [transcriptInfo, setTranscriptInfo] = useState<{ language?: string; model?: string }>({});
  const [downloading, setDownloading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatMessages, setChatMessages] = useState<{ role: string; content: string }[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [aiResult, setAiResult] = useState<AiSuggestion | null>(null);
  const [fallbackDuration, setFallbackDuration] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [polishing, setPolishing] = useState(false);
  const [asrReady, setAsrReady] = useState(false);
  const [asrModels, setAsrModels] = useState<{ name: string; label: string; size: number; note: string }[]>([]);
  const [asrModelName, setAsrModelName] = useState<string | null>(null);
  const [downloadingModel, setDownloadingModel] = useState<string | null>(null);
  const [importStage, setImportStage] = useState<string | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const dragDepth = useRef(0);
  const windowsOverlay = typeof navigator !== 'undefined' && /Windows/.test(navigator.userAgent);
  const [linkOpen, setLinkOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<'clip' | 'sub' | 'ai'>('clip');

  const toastTimer = useRef<number | null>(null);
  const openingLocalRef = useRef(false);
  const sourceSeqRef = useRef(0);
  const activeImportRef = useRef<{ seq: number; key: string } | null>(null);
  const timeRef = useRef(0);
  const handleTimeUpdate = useCallback((t: number) => {
    timeRef.current = t;
  }, []);
  const [seekReq, setSeekReq] = useState<{ time: number; nonce: number } | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [cutSuggestions, setCutSuggestions] = useState<AiCutSuggestionDto[] | null>(null);
  const [recentProjects, setRecentProjects] = useState<RecentProjectDto[]>([]);
  const [autosaved, setAutosaved] = useState<{ text: string; savedAt: number } | null>(null);
  const [projectMenu, setProjectMenu] = useState(false);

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
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === 's') {
        e.preventDefault();
        void saveProject(e.shiftKey);
        return;
      }
      if (mod && key === 'o') {
        e.preventDefault();
        void openProject();
        return;
      }
      if (editable || !st.sourcePath) return;
      if (mod && ((key === 'z' && e.shiftKey) || key === 'y')) {
        e.preventDefault();
        if (!st.redo()) toast('err', '没有可以重做的操作');
        return;
      }
      if (mod && key === 'z') {
        e.preventDefault();
        if (!st.undo()) toast('err', '没有可以撤销的操作');
        return;
      }
      if (mod || e.altKey) return;
      if (key === 's') {
        e.preventDefault();
        handleSplit();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && st.selectedSegmentId && st.segments.length > 1) {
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
        setLinkOpen(false);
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
    async (category: 'video' | 'audio', preset: MediaExportPreset) => {
      if (!s.sourcePath || exporting) return;
      const rev = useApp.getState().sourceRevision;
      setExporting(true);
      try {
        const res = await window.api.media.exportMedia(s.sourcePath, category, preset, {
          ...s.clip,
          ranges: multiSegment ? editRanges : undefined,
          subtitles: s.subtitles.length ? s.subtitles : undefined,
          subtitleStyle: s.subtitles.length ? s.subtitleStyle : undefined,
        });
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
        const sizeStr =
          res.data.bytes >= 1048576
            ? `${(res.data.bytes / 1048576).toFixed(1)} MB`
            : `${Math.max(1, Math.round(res.data.bytes / 1024))} KB`;
        toast('ok', `导出完成 ${sizeStr}`);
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
    async (format: TranscriptFormat, scope: TextExportScope, copyOnly = false) => {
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
          s.closeExportDialog();
          toast('ok', '已导出至 ' + result.data);
        }
      } catch (error) {
        toast('err', error instanceof Error ? error.message : String(error));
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
      toast('ok', `生成 ${lines.length} 条字幕`);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setGenerating(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.detail]);

  const handleTranscribe = useCallback(async () => {
    if (!s.sourcePath) return toast('err', '请先打开音视频');
    const rev = useApp.getState().sourceRevision;
    setTranscribing(true);
    try {
      const res = await window.api.asr.transcribe(s.sourcePath, { language });
      if (!res.ok) throw new Error(res.error);
      if (rev !== useApp.getState().sourceRevision) return;
      setTranscriptInfo({
        language: res.data.language,
        model: s.settings?.asrEngine === 'faster' ? path2name(s.settings.modelPath) : (asrModelName ?? undefined),
      });
      s.setSubtitles(res.data.segments);
      toast('ok', `转写完成 ${res.data.segments.length} 条字幕（语言 ${res.data.language}）`);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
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
  const showInspector = !!s.sourcePath || !!s.detail;
  const fileName = s.sourcePath ? path2name(s.sourcePath) : null;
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
  };

  return (
    <div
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
        className="flex h-11 shrink-0 items-center gap-3 border-b border-line bg-surface pr-2 pl-3.5"
        style={{ WebkitAppRegion: 'drag', paddingRight: windowsOverlay ? 140 : 8 } as React.CSSProperties}
      >
        <div className="flex min-w-0 items-center gap-2.5" style={noDrag}>
          <BrandMark size={20} />
          <span className="text-[13.5px] font-semibold tracking-tight">ClipScribe</span>
          {fileName && (
            <>
              <span className="h-4 w-px bg-line-strong" />
              <span className="flex min-w-0 items-baseline gap-2 text-[13px] text-fg-muted">
                <b className="truncate font-medium text-fg" title={s.sourcePath ?? fileName}>
                  {fileName}
                </b>
                {sourceDuration > 0 && <span className="tnum shrink-0 text-[12px]">{fmtTimeDec(sourceDuration)}</span>}
              </span>
            </>
          )}
        </div>
        <div className="flex-1" />
        <div className="flex items-center gap-1.5" style={noDrag}>
          {s.projectPath && (
            <span className="max-w-[180px] truncate text-[12px] text-fg-subtle" title={s.projectPath} data-testid="project-name">
              项目 · {path2name(s.projectPath)}
            </span>
          )}
          <div className="relative">
            <button
              type="button"
              className="inline-flex h-[30px] items-center gap-1 rounded-md px-2.5 text-[13px] text-fg-muted hover:bg-surface-2 hover:text-fg"
              aria-expanded={projectMenu}
              aria-haspopup="menu"
              onClick={() => setProjectMenu((v) => !v)}
            >
              项目
              <ChevronDown size={13} aria-hidden />
            </button>
            {projectMenu && (
              <div role="menu" className="absolute top-full right-0 z-30 mt-2 w-[220px] rounded-lg border border-line bg-surface p-1 shadow-lg">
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
                    className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[13px] text-fg hover:bg-surface-2 disabled:opacity-40"
                  >
                    {label as string}
                    <span className="tnum text-[11.5px] text-fg-subtle">{kbd as string}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="relative">
            <button
              type="button"
              className="inline-flex h-[30px] items-center gap-1.5 rounded-md px-2.5 text-[13px] text-fg-muted hover:bg-surface-2 hover:text-fg"
              aria-expanded={linkOpen}
              onClick={() => setLinkOpen((v) => !v)}
            >
              <Link2 size={15} aria-hidden />
              粘贴链接
            </button>
            {linkOpen && (
              <div className="absolute top-full right-0 z-30 mt-2 w-[460px] rounded-lg border border-line bg-surface p-3 shadow-lg">
                <LinkField {...linkFieldProps} autoFocus />
              </div>
            )}
          </div>
          <Button variant="quiet" disabled={exporting || transcribing} onClick={() => void openLocal()}>
            打开
          </Button>
          <button
            type="button"
            className="grid h-[30px] w-[30px] place-items-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg"
            aria-label="设置"
            onClick={() => s.toggleSettings()}
          >
            <SettingsIcon size={16} aria-hidden />
          </button>
          <Button
            variant="primary"
            disabled={!canExport || exporting}
            loading={exporting}
            onClick={() => openDefaultExportDialog()}
            title={canExport ? '导出视频、音频或文字' : '先导入素材或字幕'}
          >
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
        <div className="mx-3 mt-3 flex shrink-0 items-center justify-between gap-3 rounded-lg border border-danger/35 bg-danger/10 px-3.5 py-2 text-[12.5px]" role="alert">
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle size={15} className="shrink-0 text-danger" aria-hidden />
            <span className="truncate text-danger" title={s.error}>
              {s.error}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button size="sm" variant="quiet" icon={<FolderOpen size={13} aria-hidden />} onClick={() => void openLocal()}>
              打开本地文件
            </Button>
            <button type="button" onClick={() => s.setError(null)} className="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg" aria-label="关闭错误提示">
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      <div className={`grid min-h-0 flex-1 ${showInspector ? 'grid-cols-[minmax(0,1fr)_360px]' : 'grid-cols-1'}`}>
        <VideoPlayer
          url={activeUrl}
          poster={s.detail?.cover}
          mode={s.previewMode}
          canSwitchToOutput={!!s.outputUrl}
          onModeChange={s.setPreviewMode}
          media={activeMedia}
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
          editBar={
            s.sourcePath && s.previewMode === 'source' ? (
              <SegmentStrip
                segments={s.segments}
                selectedId={s.selectedSegmentId}
                onSelect={handleSelectSegment}
                onSplit={handleSplit}
                onDelete={s.deleteSegment}
                onMove={s.moveSegment}
                onUndo={() => void s.undo()}
                onRedo={() => void s.redo()}
                canUndo={s.history.past.length > 0}
                canRedo={s.history.future.length > 0}
                disabled={exporting}
              />
            ) : null
          }
          emptyState={
            <div className="flex h-full flex-col items-center justify-center px-8 py-6">
              <div className="quote-frame w-full max-w-[860px] px-16 py-14 text-center">
                <h1 className="text-[30px] leading-tight font-semibold tracking-tight">把视频或音频拖进来</h1>
                <p className="mx-auto mt-3 max-w-[40em] text-[15px] leading-relaxed text-fg-muted">
                  选出要留下的一段，导出成视频、音频或文字。剪辑和语音转写都在这台电脑上完成。
                </p>
                <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
                  <Button variant="primary" className="h-10 px-4 text-[14px]" disabled={exporting || transcribing} onClick={() => void openLocal()}>
                    打开音视频文件
                  </Button>
                  <span className="text-[13px] text-fg-subtle">或</span>
                  <div className="w-[440px] max-w-full text-left">
                    <LinkField {...linkFieldProps} />
                  </div>
                </div>
              </div>
              <ol className="mt-8 grid w-full max-w-[860px] grid-cols-3 border-t border-line text-left">
                {[
                  ['1', '导入', '拖进窗口、打开文件，或粘贴 B站、YouTube、抖音等视频链接'],
                  ['2', '选段', '在下方时间轴拖动两端手柄，或在播放头处按 I / O'],
                  ['3', '导出', '点右上角「导出」，选视频、音频或文字'],
                ].map(([n, title, desc], index) => (
                  <li key={n} className={`pt-4 pr-6 ${index > 0 ? 'border-l border-line pl-6' : ''}`}>
                    <span className="tnum text-[13px] font-semibold text-accent">{n}</span>
                    <h3 className="ml-2 inline text-[15px] font-semibold">{title}</h3>
                    <p className="mt-1.5 text-[13px] leading-relaxed text-fg-muted">{desc}</p>
                  </li>
                ))}
              </ol>
              {(recentProjects.length > 0 || autosaved) && (
                <div className="mt-6 w-full max-w-[860px] text-left" data-testid="recent-projects">
                  <div className="mb-2 flex items-center gap-1.5 text-[12px] text-fg-subtle">
                    <FileClock size={13} aria-hidden />
                    最近项目
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {autosaved && (
                      <button
                        type="button"
                        className="rounded-md border border-accent-line px-3 py-1.5 text-[12.5px] text-fg hover:bg-surface-2"
                        onClick={() => void restoreAutosave()}
                        title={'自动保存于 ' + new Date(autosaved.savedAt).toLocaleString()}
                      >
                        恢复上次未保存的编辑
                      </button>
                    )}
                    {recentProjects.map((r) => (
                      <button
                        key={r.path}
                        type="button"
                        className="max-w-[260px] truncate rounded-md border border-line px-3 py-1.5 text-[12.5px] text-fg-muted hover:bg-surface-2 hover:text-fg"
                        title={r.path}
                        onClick={() => void openProject(r.path)}
                      >
                        {r.name}.{PROJECT_EXT}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <p className="mt-7 text-[12px] text-fg-subtle">
                <span>
                  <b className="mr-1.5 font-medium text-fg-muted">视频</b>MP4 MOV M4V WebM MKV AVI
                </span>
                <span className="ml-4">
                  <b className="mr-1.5 font-medium text-fg-muted">音频</b>MP3 M4A WAV FLAC OGG Opus AAC WMA AIFF
                </span>
                <span className="ml-4">
                  <b className="mr-1.5 font-medium text-fg-muted">字幕</b>SRT
                </span>
              </p>
            </div>
          }
        />

        {showInspector && (
          <aside className="flex min-h-0 flex-col border-l border-line bg-surface">
            <Tabs
              label="侧栏"
              value={inspectorTab}
              onChange={setInspectorTab}
              tabs={[
                { value: 'clip', label: '剪辑' },
                { value: 'sub', label: '字幕', count: s.subtitles.length },
                { value: 'ai', label: 'AI 助手' },
              ]}
            />
            <div className={inspectorTab === 'clip' ? 'min-h-0 flex-1 overflow-hidden' : 'hidden'}>
              <ClipPanel
                clip={s.clip}
                onChange={s.setClip}
                duration={sourceDuration}
                hasMedia={!!s.sourcePath && !s.busy}
                hasVideoTrack={!!s.media?.videoCodec}
              />
            </div>
            <div className={inspectorTab === 'sub' ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : 'hidden'}>
              <SubtitlePanel
                cues={s.subtitles}
                onCues={s.setSubtitles}
                style={s.subtitleStyle}
                onStyle={s.setSubtitleStyle}
                onPickFile={handlePickSubtitle}
                onCopy={handleQuickCopy}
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
                removed={removed}
                onCutCues={s.sourcePath ? handleCutCues : undefined}
                onSuggestCuts={() => void handleSuggestCuts()}
                suggesting={suggesting}
                canSuggest={hasKey && s.subtitles.length > 0}
              />
            </div>
            <div className={inspectorTab === 'ai' ? 'min-h-0 flex-1 overflow-y-auto' : 'hidden'}>
              {s.detail && (
                <VideoInfoCard detail={s.detail} onDownload={handleDownload} downloading={downloading} downloaded={!!s.sourcePath} />
              )}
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
                onOpenSettings={() => s.toggleSettings()}
              />
            </div>
          </aside>
        )}
      </div>

      <footer className="flex h-7 shrink-0 items-center gap-4 border-t border-line bg-bg px-3.5 text-[12px] text-fg-subtle">
        <div data-testid="bottom-task-bar" className="flex min-w-0 flex-1 items-center gap-2">
          {latestTask ? (
            <>
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  latestTask.status === 'failed' || latestTask.status === 'cancelled'
                    ? 'bg-danger'
                    : latestTask.status === 'success'
                      ? 'bg-ok'
                      : 'bg-accent'
                }`}
              />
              <span className="truncate" title={latestTask.message}>
                {latestTask.message || latestTask.stage || TASK_STATUS_LABEL[latestTask.status]}
              </span>
              {latestTask.status === 'running' && latestTask.progressKnown && (
                <>
                  <span className="h-1 w-24 overflow-hidden rounded-full bg-surface-3">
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
        {!showInspector && !usingFaster && !asrReady && <span>本地转写模型未下载，载入素材后可在「字幕」页下载</span>}
        <div className="relative shrink-0">
          <button type="button" className="text-fg-muted" onClick={() => setTaskOpen((v) => !v)} aria-expanded={taskOpen}>
            任务 <span className="tnum">{s.tasks.length}</span>
          </button>
          {taskOpen && (
            <div className="absolute right-0 bottom-full z-30 mb-2 max-h-80 w-80 overflow-y-auto rounded-lg border border-line bg-surface shadow-lg">
              <TaskLog />
            </div>
          )}
        </div>
      </footer>

      {dropActive && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-black/55">
          <div className="quote-frame bg-surface px-16 py-8 text-center">
            <div className="text-[16px] font-semibold">松开即可导入</div>
            <p className="mt-1 text-[12.5px] text-fg-subtle">本地视频、音频，或视频链接</p>
          </div>
        </div>
      )}

      {s.toast && (
        <div className="pointer-events-none fixed top-16 left-1/2 z-50 -translate-x-1/2">
          <div
            className={`fade-up flex items-center gap-2 rounded-lg border px-3.5 py-2 text-[13px] ${
              s.toast.kind === 'ok' ? 'border-ok/30 bg-ok/10 text-ok' : 'border-danger/30 bg-danger/10 text-danger'
            }`}
          >
            {s.toast.kind === 'ok' ? <CheckCircle2 size={15} aria-hidden /> : <XCircle size={15} aria-hidden />}
            {s.toast.text}
          </div>
        </div>
      )}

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

      <ExportDialog
        open={s.exportDialog.open}
        initialTab={s.exportDialog.tab}
        initialTextFormat={s.exportDialog.textFormat}
        onClose={() => s.closeExportDialog()}
        sourcePath={s.sourcePath}
        media={s.media}
        duration={sourceDuration}
        clip={s.clip}
        ranges={multiSegment ? editRanges : undefined}
        subtitles={s.subtitles}
        exporting={exporting}
        onExportMedia={handleExportMedia}
        onExportText={handleExportText}
      />

      {s.settingsOpen && s.settings && (
        <SettingsDialog
          settings={s.settings}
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

/** 从路径中取文件名 */
function path2name(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] ?? p;
}
