import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Captions,
  CheckCircle2,
  ClipboardList,
  Download,
  Film,
  Settings as SettingsIcon,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { makeSrt, makeTranscriptText, makeMarkdownTranscript, makeAiReadableMarkdown } from '@shared/exportFormat';
import type { TranscriptFormat, AsrLanguage } from '@shared/ipc';
import { UrlBar } from './components/UrlBar';
import { VideoInfoCard } from './components/VideoInfoCard';
import { VideoPlayer } from './components/VideoPlayer';
import { ClipPanel } from './components/ClipPanel';
import { AiPanel, type AiSuggestion } from './components/AiPanel';
import { SubtitlePanel } from './components/SubtitlePanel';
import { TaskLog } from './components/TaskLog';
import { SettingsDialog } from './components/SettingsDialog';
import { Badge, Button, EmptyState } from './components/ui';
import { useApp } from './store';
import type { AppSettings, ClipOptionsDto, SubtitleCueDto } from '@shared/ipc';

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
  const [rendering, setRendering] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatMessages, setChatMessages] = useState<{ role: string; content: string }[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [aiResult, setAiResult] = useState<AiSuggestion | null>(null);
  const [duration, setDuration] = useState(0);
  const [sideTab, setSideTab] = useState<'ai' | 'subs' | 'tasks'>('ai');
  const [transcribing, setTranscribing] = useState(false);
  const [polishing, setPolishing] = useState(false);
  const [asrReady, setAsrReady] = useState(false);
  const [asrModels, setAsrModels] = useState<{ name: string; label: string; size: number; note: string }[]>([]);
  const [asrModelName, setAsrModelName] = useState<string | null>(null);
  const [downloadingModel, setDownloadingModel] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  // 初始化设置
  useEffect(() => {
    void window.api.settings.get().then((cfg) => s.setSettings(cfg));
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

  const changing = useRef(false);
  const working = s.busy || downloading || rendering || transcribing || generating || polishing || chatLoading;
  const clearContext = () => {
    setAiResult(null);
    setChatMessages([]);
    setChatInput('');
    setTranscriptInfo({});
  };
  async function openLocal(dropped?: string) {
    if (working || changing.current) return;
    changing.current = true;
    s.setBusy(true);
    try {
      const file = dropped ?? await window.api.media.pickLocal();
      if (!file) return;
      const probe = await window.api.media.probe(file);
      if (!probe.ok) throw new Error(probe.error);
      const url = await window.api.media.toPlayableUrl(file);
      s.replaceSource(null, file, url, probe.data);
      clearContext();
      setDuration(probe.data.duration);
      setSideTab('subs');
    } catch (error) {
      toast('err', error instanceof Error ? error.message : String(error));
    } finally {
      changing.current = false;
      s.setBusy(false);
    }
  }

  const handleResolve = async () => {
    if (working || changing.current) return;
    const input = s.input.trim();
    if (!input) return toast('err', '请输入抖音链接');
    s.setBusy(true);
    s.setError(null);
    try {
      const res = await window.api.douyin.resolve(input);
      if (!res.ok) throw new Error(res.error);
      s.replaceSource(res.data);
      setDuration(res.data.duration / 1000);
      clearContext();
      toast('ok', '解析成功');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      s.setError(msg);
      toast('err', msg);
    } finally {
      s.setBusy(false);
    }
  };

  const handleDownload = useCallback(async () => {
    if (!s.detail || working) return;
    setDownloading(true);
    try {
      const res = await window.api.media.download(s.detail.awemeId);
      if (!res.ok) throw new Error(res.error);
      const url = await window.api.media.toPlayableUrl(res.data.filePath);
      s.replaceSource(s.detail, res.data.filePath, url, res.data.media);
      setDuration(res.data.media?.duration ?? s.detail.duration / 1000);
      clearContext();
      toast('ok', `下载完成 ${(res.data.bytes / 1048576).toFixed(1)} MB`);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setDownloading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.detail, working]);

  const handleRender = useCallback(async () => {
    if (!s.sourcePath) return;
    setRendering(true);
    try {
      const out = await window.api.media.chooseVideoOutput(s.sourcePath);
      if (!out) return;
      const res = await window.api.media.render(s.sourcePath, out, {
        ...s.clip,
        subtitles: s.subtitles.length ? s.subtitles : undefined,
        subtitleStyle: s.subtitles.length ? s.subtitleStyle : undefined,
      });
      if (!res.ok) throw new Error(res.error);
      const url = await window.api.media.toPlayableUrl(res.data.filePath);
      s.setOutput(res.data.filePath, url);
      toast('ok', `渲染完成 ${(res.data.bytes / 1048576).toFixed(1)} MB`);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setRendering(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.sourcePath, s.clip, s.subtitles, s.subtitleStyle]);

  const handlePickSubtitle = useCallback(async () => {
    const before = useApp.getState();
    try {
      const res = await window.api.media.openSubtitleFile();
      if (!res) return;
      const parsed = await window.api.media.parseSubtitle(res);
      if (!parsed.ok) throw new Error(parsed.error);
      const current = useApp.getState();
      if (before.sourcePath !== current.sourcePath || before.detail !== current.detail) return;
      setTranscriptInfo({});
      s.setSubtitles(parsed.data);
      toast('ok', `导入 ${parsed.data.length} 条字幕`);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function exportTranscript(format: TranscriptFormat | 'copy' | 'copyAi') {
    try {
      const source = s.sourcePath ? path2name(s.sourcePath) : '转写';
      const metadata = { ...transcriptInfo, source, durationSeconds: duration };
      const content = format === 'srt' ? makeSrt(s.subtitles)
        : format === 'markdown' ? makeMarkdownTranscript(s.subtitles, metadata)
        : (format === 'aiMarkdown' || format === 'copyAi') ? makeAiReadableMarkdown(s.subtitles, metadata)
        : makeTranscriptText(s.subtitles);
      if (format === 'copy' || format === 'copyAi') {
        await navigator.clipboard.writeText(content);
        toast('ok', '转写稿已复制');
        return;
      }
      const result = await window.api.media.exportText(format, source, content);
      if (!result.ok) throw new Error(result.error);
      if (result.data) toast('ok', '已导出至 ' + result.data);
    } catch (error) {
      toast('err', error instanceof Error ? error.message : String(error));
    }
  }

  const handleGenerateSubtitles = useCallback(async () => {
    if (!s.detail) return;
    setGenerating(true);
    try {
      const res = await window.api.ai.generate('subtitle_split', {
        title: s.detail.desc.slice(0, 40),
        desc: s.detail.desc,
        duration: s.detail.duration,
      });
      if (!res.ok) throw new Error(res.error);
      const json = JSON.parse(res.data.content.replace(/```(?:json)?\s*([\s\S]*?)```/i, '$1'));
      const lines: SubtitleCueDto[] = (json.lines ?? []).map((l: any, i: number) => ({
        index: i + 1,
        start: Number(l.start) || 0,
        end: Number(l.end) || 0,
        text: String(l.text ?? ''),
      }));
      s.setSubtitles(lines);
      setSideTab('subs');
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
    setTranscribing(true);
    try {
      const res = await window.api.asr.transcribe(s.sourcePath, { language });
      if (!res.ok) throw new Error(res.error);
      setTranscriptInfo({ language: res.data.language, model: s.settings?.asrEngine === 'faster' ? path2name(s.settings.modelPath) : asrModelName ?? undefined });
      s.setSubtitles(res.data.segments);
      setSideTab('subs');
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
    [refreshAsr]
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
      const lines = s.subtitles.map(c => ({ ...c }));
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
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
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
        toast('ok', '已粘贴');
      }
    } catch {
      toast('err', '无法读取剪贴板，请手动粘贴');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const usingFaster = s.settings?.asrEngine === 'faster';
  const hasKey = !!s.settings?.deepseek.apiKey;

  return (
    <div className="flex h-full flex-col bg-bg" onDragOver={event => event.preventDefault()}
      onDrop={event => { event.preventDefault(); const file = event.dataTransfer.files[0];
        if (file) void openLocal(window.api.media.droppedPath(file)); }}>
      {/* 顶栏 */}
      <header
        className="flex h-10 shrink-0 items-center gap-3 border-b border-border bg-surface/60 px-4"
        style={{ WebkitAppRegion: 'drag', paddingRight: 150 } as React.CSSProperties}
      >
        <div className="flex items-center gap-2" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
          <div className="flex h-6 w-6 items-center justify-center rounded-md bg-brand">
            <Film size={13} className="text-white" />
          </div>
          <span className="text-[13px] font-semibold tracking-tight">ClipScribe</span>
        </div>

        <div className="flex-1" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties} />

        <div className="flex items-center gap-1.5" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
          {s.detail && <Badge tone="brand">{s.detail.author || '未知作者'}</Badge>}
          <Button
            size="sm"
            variant="ghost"
            icon={<SettingsIcon size={14} />}
            onClick={() => s.toggleSettings()}
          >
            设置
          </Button>
        </div>
      </header>

      {/* 主区 */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-3">
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="secondary" disabled={working} onClick={() => void openLocal()}>打开音视频</Button>
          <div className="min-w-0 flex-1"><UrlBar
            value={s.input}
            onChange={s.setInput}
            onSubmit={handleResolve}
            loading={s.busy}
            onPasteFromClipboard={pasteFromClipboard}
          /></div>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-[1fr_320px_360px] gap-3">
          {/* 预览区 */}
          <section className="flex min-h-0 flex-col gap-3">
            <div className="min-h-0 flex-1">
              <VideoPlayer
                url={s.outputUrl ?? s.sourceUrl}
                poster={s.detail?.cover}
                onDuration={(d) => {
                  if (!s.media) setDuration(d);
                }}
                trimStart={s.clip.start}
                trimEnd={s.clip.end}
                trimActive={!!s.sourcePath && !s.outputUrl}
              />
            </div>

            {s.detail && (
              <div className="shrink-0">
                <VideoInfoCard
                  detail={s.detail}
                  onDownload={handleDownload}
                  downloading={downloading}
                  downloaded={!!s.sourcePath}
                />
              </div>
            )}

            {s.sourcePath && <p className="truncate px-1 text-xs text-fg-muted" title={s.sourcePath}>{path2name(s.sourcePath)}</p>}
            {!s.detail && !s.sourcePath && !s.error && (
              <div className="panel shrink-0">
                <EmptyState
                  icon={<ClipboardList size={26} />}
                  title="打开音视频或粘贴抖音链接"
                  desc="可将本地文件拖入窗口，开始转写或剪辑"
                />
              </div>
            )}
          </section>

          {/* 剪辑面板 */}
          <section className="panel min-h-0 overflow-hidden">
            <div className="flex h-9 items-center gap-2 border-b border-border px-3.5">
              <Sparkles size={13} className="text-brand" />
              <span className="text-[12px] font-medium">剪辑</span>
              {s.sourcePath && <Badge tone="success">就绪</Badge>}
            </div>
            <div className="h-[calc(100%-36px)]">
              <ClipPanel
                clip={s.clip}
                onChange={s.setClip}
                duration={duration || (s.clip.end ?? 0)}
                onRender={handleRender}
                rendering={rendering}
                hasSource={!!s.sourcePath && !!s.media?.videoCodec && !s.busy}
                sourcePath={s.outputPath ?? s.sourcePath}
              />
            </div>
          </section>

          {/* 右侧面板：AI / 字幕 */}
          <section className="panel flex min-h-0 flex-col overflow-hidden">
            <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-2">
              {[
                { key: 'ai' as const, label: 'AI 助手', icon: <Sparkles size={13} /> },
                { key: 'subs' as const, label: '字幕', icon: <Captions size={13} /> },
                { key: 'tasks' as const, label: '任务', icon: <Activity size={13} /> },
              ].map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setSideTab(t.key)}
                  className={`btn-base h-7 flex-1 text-xs ${
                    sideTab === t.key ? 'bg-surface-3 text-fg' : 'text-fg-subtle hover:text-fg-muted'
                  }`}
                >
                  {t.icon}
                  {t.label}
                  {t.key === 'ai' && !hasKey && <Badge tone="warn">未配置</Badge>}
                  {t.key === 'subs' && s.subtitles.length > 0 && (
                    <span className="font-mono text-[10px] text-fg-subtle">{s.subtitles.length}</span>
                  )}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {sideTab === 'ai' ? (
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
              ) : sideTab === 'subs' ? (
                <SubtitlePanel
                  cues={s.subtitles}
                  onCues={s.setSubtitles}
                  style={s.subtitleStyle}
                  onStyle={s.setSubtitleStyle}
                  onPickFile={handlePickSubtitle}
                  onExport={exportTranscript}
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
              ) : (
                <TaskLog />
              )}
            </div>
          </section>
        </div>
      </div>

      {/* Toast */}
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

      {/* 设置弹窗 */}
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

/** 从模型路径中取文件名 */
function path2name(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] ?? p;
}
