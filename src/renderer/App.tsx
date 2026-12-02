import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Captions,
  CheckCircle2,
  FolderOpen,
  Minus,
  Settings as SettingsIcon,
  Square,
  X,
  XCircle,
} from 'lucide-react';
import { extractDropLinkCandidate, extractLink } from '@shared/douyinLink';
import {
  makeAiReadableMarkdown,
  makeMarkdownTranscript,
  makeSrt,
  makeTranscriptText,
  mapSegmentsToClip,
} from '@shared/exportFormat';
import type {
  AppSettings,
  AsrLanguage,
  ExportCategory,
  MediaExportPreset,
  SubtitleCueDto,
  TextExportScope,
  TranscriptFormat,
} from '@shared/ipc';
import { UrlBar } from './components/UrlBar';
import { VideoInfoCard } from './components/VideoInfoCard';
import { VideoPlayer } from './components/VideoPlayer';
import { ClipPanel } from './components/ClipPanel';
import { AiPanel, type AiSuggestion } from './components/AiPanel';
import { SubtitlePanel } from './components/SubtitlePanel';
import { TaskLog } from './components/TaskLog';
import { SettingsDialog } from './components/SettingsDialog';
import { ExportDialog } from './components/ExportDialog';
import { Badge, BrandMark, Button } from './components/ui';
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

  const toastTimer = useRef<number | null>(null);
  const openingLocalRef = useRef(false);
  const sourceSeqRef = useRef(0);
  const activeImportRef = useRef<{ seq: number; key: string } | null>(null);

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

  async function openLocal(dropped?: string) {
    if (openingLocalRef.current || exporting || transcribing) return;
    openingLocalRef.current = true;
    try {
      const file = dropped ?? (await window.api.media.pickLocal());
      if (!file) return;

      const seq = ++sourceSeqRef.current;
      activeImportRef.current = null;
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

  const importDouyin = useCallback(
    async (rawInput?: string) => {
      const text = (rawInput ?? s.input).trim();
      if (!text) {
        const msg = '请输入抖音分享链接或整段分享文案，或打开本地音视频文件';
        s.setError(msg);
        toast('err', msg);
        return;
      }
      const parsed = extractLink(text);
      if (!parsed) {
        const msg = '未识别到有效的抖音分享链接（仅支持 douyin.com / v.douyin.com 地址），可改用本地文件导入';
        s.setError(msg);
        toast('err', msg);
        return;
      }

      // 重复点击同一链接只产生一个导入任务
      if (activeImportRef.current?.key === parsed.normalized) return;

      const seq = ++sourceSeqRef.current;
      activeImportRef.current = { seq, key: parsed.normalized };
      s.setBusy(true);
      s.setError(null);
      setImportStage('正在解析');

      try {
        const res = await window.api.douyin.resolve(text);
        if (seq !== sourceSeqRef.current) return;
        if (!res.ok) throw new Error(res.error);
        if (res.data.isImage || !res.data.candidates?.length) {
          throw new Error('该作品为图文作品或无可用视频流，请选择视频作品或打开本地文件');
        }

        setImportStage('正在下载');
        setDownloading(true);
        const dl = await window.api.media.download(res.data.awemeId);
        if (seq !== sourceSeqRef.current) return;
        if (!dl.ok) throw new Error(dl.error);

        setImportStage('准备预览');
        const url = await window.api.media.toPlayableUrl(dl.data.filePath);
        if (seq !== sourceSeqRef.current) return;

        let media = dl.data.media;
        if (!media) {
          const probed = await window.api.media.probe(dl.data.filePath);
          if (seq !== sourceSeqRef.current) return;
          if (!probed.ok) throw new Error(probed.error);
          media = probed.data;
        }

        s.replaceSource(res.data, dl.data.filePath, url, media);
        clearContext();
        setFallbackDuration(media.duration || res.data.duration / 1000);
        toast('ok', `导入完成 ${(dl.data.bytes / 1048576).toFixed(1)} MB`);
      } catch (e) {
        if (seq !== sourceSeqRef.current) return;
        const msg = e instanceof Error ? e.message : String(e);
        s.setError(msg);
        toast('err', msg);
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
    [s.sourcePath, s.clip, s.subtitles, s.subtitleStyle, exporting]
  );

  const handleExportText = useCallback(
    async (format: TranscriptFormat, scope: TextExportScope, copyOnly = false) => {
      try {
        const source = s.sourcePath ? path2name(s.sourcePath) : '转写';
        const { start, end } = clampClipRange(s.clip.start, s.clip.end, sourceDuration);
        const speed = s.clip.speed ?? 1;
        const cues = scope === 'clip' ? mapSegmentsToClip(s.subtitles, start, end, speed) : s.subtitles;
        const scopedDuration = scope === 'clip' ? (speed > 0 ? (end - start) / speed : end - start) : sourceDuration;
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
    [s.sourcePath, s.clip, s.subtitles, sourceDuration, transcriptInfo]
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
        void importDouyin(candidate);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [importDouyin]
  );

  const latestTask = useMemo(
    () => s.tasks.find((t) => t.status === 'running') ?? s.tasks[0] ?? null,
    [s.tasks]
  );

  const usingFaster = s.settings?.asrEngine === 'faster';
  const hasKey = !!s.settings?.deepseek.apiKey;
  const activeUrl = s.previewMode === 'output' && s.outputUrl ? s.outputUrl : s.sourceUrl;
  const activeMedia = s.previewMode === 'output' ? s.outputMedia : s.media;
  const canExport = !!s.sourcePath || s.subtitles.length > 0;
  const modalOpen = s.settingsOpen || s.exportDialog.open;

  const showInspector = !!s.sourcePath || !!s.detail;
  const fileName = s.sourcePath ? path2name(s.sourcePath) : null;

  return (
    <div
      className="flex h-full flex-col bg-bg"
      onDragEnter={(event) => {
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
        handleDrop(event);
      }}
    >
      <header
        className="flex h-10 shrink-0 items-center gap-3 border-b border-border bg-surface px-3"
        style={{ WebkitAppRegion: 'drag', paddingRight: windowsOverlay ? 148 : 8 } as React.CSSProperties}
      >
        <div className="flex min-w-0 items-center gap-2" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
          <BrandMark size={22} />
          <span className="text-[13px] font-semibold tracking-tight">ClipScribe</span>
          {fileName && (
            <span className="truncate font-mono text-[12px] text-fg-muted" title={s.sourcePath ?? fileName}>
              {fileName}
            </span>
          )}
          {s.detail?.author && <Badge tone="brand">{s.detail.author}</Badge>}
        </div>
        <div className="flex-1" />
        <div className="flex items-center gap-1.5" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
          <Button size="sm" variant="secondary" disabled={exporting || transcribing} onClick={() => void openLocal()}>
            打开音视频
          </Button>
          <Button size="sm" variant="ghost" icon={<SettingsIcon size={14} />} onClick={() => s.toggleSettings()}>
            设置
          </Button>
          <Button size="sm" variant="primary" disabled={!canExport || exporting} loading={exporting} onClick={() => openDefaultExportDialog()}>
            导出
          </Button>
          {!windowsOverlay && (
            <div className="ml-1 flex items-center">
              <button type="button" className="rounded-md p-1.5 text-fg-subtle hover:bg-surface-3 hover:text-fg" aria-label="最小化" onClick={() => void window.api.window.minimize()}>
                <Minus size={14} />
              </button>
              <button type="button" className="rounded-md p-1.5 text-fg-subtle hover:bg-surface-3 hover:text-fg" aria-label="最大化" onClick={() => void window.api.window.toggleMaximize()}>
                <Square size={12} />
              </button>
              <button type="button" className="rounded-md p-1.5 text-fg-subtle hover:bg-danger/20 hover:text-danger" aria-label="关闭" onClick={() => void window.api.window.close()}>
                <X size={14} />
              </button>
            </div>
          )}
        </div>
      </header>

      <div className="shrink-0 border-b border-border bg-surface/50 px-3 py-2">
        <UrlBar
          value={s.input}
          onChange={s.setInput}
          onSubmit={() => void importDouyin()}
          loading={s.busy && !!importStage}
          stageLabel={importStage}
          onPasteFromClipboard={pasteFromClipboard}
        />
      </div>

      {s.error && (
        <div
          className="mx-3 mt-3 flex shrink-0 items-center justify-between gap-3 rounded-xl border border-danger/35 bg-danger/10 px-3.5 py-2 text-[12px] text-fg"
          role="alert"
        >
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle size={15} className="shrink-0 text-danger" />
            <span className="truncate text-danger" title={s.error}>
              {s.error}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button size="sm" variant="secondary" icon={<FolderOpen size={13} />} onClick={() => void openLocal()}>
              打开本地文件
            </Button>
            <button
              type="button"
              onClick={() => s.setError(null)}
              className="rounded p-1 text-fg-subtle hover:bg-surface-3 hover:text-fg"
              aria-label="关闭错误提示"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      <div
        className={`grid min-h-0 flex-1 ${showInspector ? 'grid-cols-[minmax(0,1fr)_380px]' : 'grid-cols-1'} grid-rows-[minmax(0,1fr)_auto]`}
      >
        <VideoPlayer
          url={activeUrl}
          poster={s.detail?.cover}
          mode={s.previewMode}
          canSwitchToOutput={!!s.outputUrl}
          onModeChange={s.setPreviewMode}
          media={activeMedia}
          sourceName={fileName}
          outputName={s.outputPath ? path2name(s.outputPath) : null}
          onDuration={(d) => {
            if (s.previewMode !== 'source') return;
            if (!s.media?.duration && d > 0) {
              setFallbackDuration(d);
              if (!s.clip.end) s.setClip({ start: 0, end: d });
            }
          }}
          trimStart={s.clip.start}
          trimEnd={s.clip.end ?? sourceDuration}
          speed={s.clip.speed ?? 1}
          onTrimChange={s.setClip}
          onOpenExport={() => openDefaultExportDialog()}
          canExport={canExport}
          latestTask={latestTask}
          modalOpen={modalOpen}
          emptyState={
            <div className="flex h-full flex-col items-center justify-center px-8 text-center">
              <BrandMark size={72} />
              <h1 className="mt-5 text-[28px] font-semibold tracking-tight text-fg">把素材拖到这里</h1>
              <p className="mt-2 max-w-xl text-[14px] leading-relaxed text-fg-muted">
                导入视频或音频，在底部时间轴上拖出入点和出点，再导出视频、音频或文字。本地剪辑，不需要账号。
              </p>
              <div className="mt-5">
                <Button variant="primary" disabled={exporting || transcribing} onClick={() => void openLocal()}>
                  打开音视频
                </Button>
              </div>
              <ol className="mt-8 grid w-full max-w-3xl grid-cols-3 gap-3 text-left">
                {[
                  ['1', '导入', '拖入文件，或点按钮选择。抖音链接粘贴到上方输入框后点导入。'],
                  ['2', '选段', '拖两端手柄，或把播放头移到位置后按 I / O。滚轮可以缩放时间轴。'],
                  ['3', '导出', '视频 MP4、音频 MP3 / M4A / WAV，或字幕与文本。'],
                ].map(([n, title, desc]) => (
                  <li key={n} className="rounded-xl border border-border bg-surface/80 px-3.5 py-3">
                    <div className="text-[11px] font-medium text-brand">步骤 {n}</div>
                    <div className="mt-0.5 text-[13px] font-medium text-fg">{title}</div>
                    <p className="mt-1 text-[12px] leading-relaxed text-fg-subtle">{desc}</p>
                  </li>
                ))}
              </ol>
              <p className="mt-4 text-[11px] leading-relaxed text-fg-subtle">
                视频 MP4、MOV、M4V、WebM、MKV、AVI
                <span className="px-2 text-border-strong">·</span>
                音频 MP3、M4A、WAV、FLAC、OGG、Opus、AAC、WMA、AIFF
                <span className="px-2 text-border-strong">·</span>
                字幕 SRT
              </p>
            </div>
          }
        />

        {showInspector && (
          <aside className="col-start-2 row-start-1 flex min-h-0 flex-col overflow-hidden border-l border-border bg-surface/50">
            {s.detail && (
              <div className="shrink-0 border-b border-border p-2">
                <VideoInfoCard
                  detail={s.detail}
                  onDownload={handleDownload}
                  downloading={downloading}
                  downloaded={!!s.sourcePath}
                />
              </div>
            )}
            <div className="h-[42%] min-h-0 shrink-0 overflow-hidden border-b border-border">
              <div className="flex h-9 items-center gap-2 border-b border-border px-3.5">
                <span className="text-[12px] font-medium">剪辑</span>
                {s.sourcePath && <Badge tone="success">就绪</Badge>}
              </div>
              <div className="h-[calc(100%-36px)]">
                <ClipPanel
                  clip={s.clip}
                  onChange={s.setClip}
                  duration={sourceDuration}
                  hasMedia={!!s.sourcePath && !s.busy}
                  hasVideoTrack={!!s.media?.videoCodec}
                />
              </div>
            </div>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3.5">
                <Captions size={13} className="text-brand" />
                <span className="text-[12px] font-medium">字幕</span>
                {s.subtitles.length > 0 && (
                  <span className="font-mono text-[10px] text-fg-subtle">{s.subtitles.length}</span>
                )}
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto">
                <SubtitlePanel
                  cues={s.subtitles}
                  onCues={s.setSubtitles}
                  style={s.subtitleStyle}
                  onStyle={s.setSubtitleStyle}
                  onPickFile={handlePickSubtitle}
                  onOpenExport={(format) => openDefaultExportDialog('text', format)}
                  onCopy={handleQuickCopy}
                  language={language}
                  setLanguage={setLanguage}
                  onCancel={() => void window.api.asr.cancel()}
                  onGenerate={handleGenerateSubtitles}
                  generating={generating}
                  canGenerate={hasKey && !!s.detail}
                  onTranscribe={handleTranscribe}
                  transcribing={transcribing}
                  asrReady={usingFaster ? !!s.settings?.pythonPath && !!s.settings.modelPath : asrReady}
                  hasVideo={!!s.media?.hasAudio && !s.busy}
                  onPolish={handlePolish}
                  polishing={polishing}
                  canPolish={hasKey && s.subtitles.length > 0}
                  asrModels={usingFaster ? [] : asrModels}
                  asrModelName={usingFaster ? 'Faster-Whisper' : asrModelName}
                  onDownloadModel={handleDownloadModel}
                  downloadingModel={downloadingModel}
                />
              </div>
            </div>
            <details className="shrink-0 border-t border-border">
              <summary className="cursor-pointer px-3.5 py-2 text-[12px] text-fg-muted">任务</summary>
              <div className="max-h-40 overflow-y-auto">
                <TaskLog />
              </div>
            </details>
            <details className="shrink-0 border-t border-border">
              <summary className="cursor-pointer px-3.5 py-2 text-[12px] text-fg-muted">AI 助手</summary>
              <div className="max-h-72 overflow-y-auto">
                <AiPanel
                  detail={s.detail ? { desc: s.detail.desc, author: s.detail.author, awemeId: s.detail.awemeId } : null}
                  desc={s.detail?.desc ?? ''}
                  duration={s.detail?.duration ?? 0}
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
            </details>
          </aside>
        )}
      </div>

      {dropActive && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-black/55">
          <div className="rounded-2xl border border-brand/50 bg-surface px-8 py-6 text-center shadow-2xl">
            <div className="text-[16px] font-semibold">松开即可导入</div>
            <p className="mt-1 text-[12px] text-fg-subtle">本地视频、音频，或抖音分享链接</p>
          </div>
        </div>
      )}

      {s.toast && (
        <div className="pointer-events-none fixed bottom-5 left-1/2 z-50 -translate-x-1/2">
          <div
            className={`fade-up flex items-center gap-2 rounded-lg border px-3.5 py-2 text-[13px] shadow-lg ${
              s.toast.kind === 'ok'
                ? 'border-success/30 bg-[#12261f] text-success'
                : 'border-danger/30 bg-[#2a1618] text-danger'
            }`}
          >
            {s.toast.kind === 'ok' ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
            {s.toast.text}
          </div>
        </div>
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
