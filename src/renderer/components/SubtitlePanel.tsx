/**
 * 字幕编辑面板 —— 导入 / 编辑 / 样式 / 烧录
 */
import { useState } from 'react';
import { Captions, Download, FileUp, Mic, Save, Sparkles, Trash2, Wand2 } from 'lucide-react';
import { Button, Field, Select, Textarea, Toggle } from './ui';
import type { SubtitleCueDto, AsrLanguage, TranscriptFormat } from '@shared/ipc';

export interface SubtitleStyleDto {
  fontFamily: string;
  fontSize: number;
  primaryColor: string;
  outlineColor: string;
  outlineWidth: number;
  shadow: number;
  alignment: 'bottom' | 'top' | 'middle';
  marginV: number;
  bold: boolean;
}

export const DEFAULT_STYLE: SubtitleStyleDto = {
  fontFamily: 'Microsoft YaHei',
  fontSize: 64,
  primaryColor: '#FFFFFF',
  outlineColor: '#000000',
  outlineWidth: 4,
  shadow: 1,
  alignment: 'bottom',
  marginV: 220,
  bold: true,
};

export function SubtitlePanel({
  cues,
  onCues,
  style,
  onStyle,
  onPickFile,
  onOpenExport,
  onCopy,
  language,
  setLanguage,
  onCancel,
  onGenerate,
  generating,
  canGenerate,
  onTranscribe,
  transcribing,
  asrReady,
  hasVideo,
  onPolish,
  polishing,
  canPolish,
  asrModels,
  asrModelName,
  onDownloadModel,
  downloadingModel,
}: {
  cues: SubtitleCueDto[];
  onCues: (c: SubtitleCueDto[]) => void;
  style: SubtitleStyleDto;
  onStyle: (p: Partial<SubtitleStyleDto>) => void;
  onPickFile: () => void;
  onOpenExport: (format: TranscriptFormat) => void;
  onCopy: (format: 'copy' | 'copyAi') => void;
  language: AsrLanguage;
  setLanguage: (value: AsrLanguage) => void;
  onCancel: () => void;
  onGenerate: () => void;
  generating: boolean;
  canGenerate: boolean;
  onTranscribe: () => void;
  transcribing: boolean;
  asrReady: boolean;
  hasVideo: boolean;
  onPolish: () => void;
  polishing: boolean;
  canPolish: boolean;
  asrModels: { name: string; label: string; size: number; note: string }[];
  asrModelName: string | null;
  onDownloadModel: (name: string) => void;
  downloadingModel: string | null;
}) {
  const [editing, setEditing] = useState<number | null>(null);

  const [format, setFormat] = useState<TranscriptFormat>('srt');
  const total = cues.length;

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
        <Field label="识别语言"><Select value={language} onChange={setLanguage} options={[
          { value: 'auto', label: '自动检测' }, { value: 'zh', label: '中文' }, { value: 'en', label: '英文' }]} /></Field>
        <div className="flex gap-1.5">
          <Button size="sm" variant="secondary" icon={<FileUp size={13} />} onClick={onPickFile}>
            导入 SRT
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<Mic size={13} />}
            onClick={onTranscribe}
            loading={transcribing}
            disabled={!asrReady || !hasVideo}
            title={asrReady ? '本地语音转写' : '未安装 ASR 引擎或模型'}
          >
            语音转写
          </Button>
          {transcribing && <Button size="sm" onClick={onCancel}>取消转写</Button>}
        </div>

        <div className="flex gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            icon={<Wand2 size={13} />}
            onClick={onGenerate}
            loading={generating}
            disabled={!canGenerate}
          >
            AI 断句
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<Sparkles size={13} />}
            onClick={onPolish}
            loading={polishing}
            disabled={!canPolish}
            title={canPolish ? '用大模型校正识别错别字' : '需要已有字幕且配置了 DeepSeek'}
          >
            AI 校对
          </Button>
        </div>
        <div className="flex items-center gap-1.5">
          <Select value={format} onChange={setFormat} options={[
            { value: 'srt', label: 'SRT' }, { value: 'txt', label: 'TXT' },
            { value: 'markdown', label: 'Markdown' }, { value: 'aiMarkdown', label: 'AI Markdown' }]} />
          <Button size="sm" icon={<Save size={13} />} onClick={() => onOpenExport(format)} disabled={!total}>导出…</Button>
          <Button size="sm" onClick={() => onCopy(format === 'aiMarkdown' ? 'copyAi' : 'copy')} disabled={!total}>{format === 'aiMarkdown' ? '复制 AI 稿' : '复制'}</Button>
        </div>

        {!asrReady && asrModels.length === 0 && <p className="text-xs text-warn">请在设置中检查转写引擎与模型路径。</p>}
        {!asrReady && asrModels.length > 0 && (
          <div className="space-y-2 rounded-lg border border-warn/25 bg-warn/6 p-2.5">
            <p className="text-[11px] leading-relaxed text-warn">
              语音转写需要本地 ASR 引擎与模型。引擎已内置，还需下载一个识别模型：
            </p>
            <div className="space-y-1">
              {asrModels.map((m) => (
                <button
                  key={m.name}
                  type="button"
                  disabled={downloadingModel !== null}
                  onClick={() => onDownloadModel(m.name)}
                  className="flex w-full items-center gap-2 rounded-md border border-border bg-surface-2 px-2 py-1.5 text-left transition-colors hover:border-brand/40 disabled:opacity-50"
                >
                  <Download size={12} className="shrink-0 text-fg-subtle" />
                  <span className="flex-1">
                    <span className="block text-[11px] text-fg">{m.label}</span>
                    <span className="block text-[10px] text-fg-subtle">
                      {(m.size / 1048576).toFixed(0)} MB · {m.note}
                    </span>
                  </span>
                  {downloadingModel === m.name && (
                    <span className="font-mono text-[10px] text-brand">下载中…</span>
                  )}
                </button>
              ))}
            </div>
            {asrModels.length === 0 && (
              <p className="text-[10px] text-fg-subtle">未获取到模型列表</p>
            )}
          </div>
        )}

        {asrReady && (
          <p className="rounded-md border border-border bg-surface-2 px-2 py-1 text-[10px] text-fg-subtle">
            ASR 已就绪 · {asrModelName}
          </p>
        )}

        {total === 0 ? (
          <p className="py-6 text-center text-[11px] leading-relaxed text-fg-subtle">
            导入 SRT 字幕，或用本地语音转写生成
          </p>
        ) : (
          <>
            <div className="text-[11px] text-fg-subtle">
              共 <span className="font-mono text-fg-muted">{total}</span> 条字幕
            </div>
            <div className="space-y-1">
              {cues.map((c, i) => (
                <div
                  key={i}
                  className="group rounded-lg border border-border bg-surface-2 px-2.5 py-1.5 transition-colors hover:border-border-strong"
                >
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[10px] text-fg-subtle">
                      {fmt(c.start)} → {fmt(c.end)}
                    </span>
                    <button
                      type="button"
                      onClick={() => setEditing(editing === i ? null : i)}
                      className="flex-1 truncate text-left text-[12px] text-fg-muted hover:text-fg"
                    >
                      {c.text}
                    </button>
                    <button
                      type="button"
                      onClick={() => onCues(cues.filter((_, j) => j !== i))}
                      className="rounded p-1 text-fg-subtle opacity-0 transition-opacity hover:text-danger group-hover:opacity-100"
                      title="删除"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                  {editing === i && (
                    <div className="mt-1.5 space-y-1.5">
                      <div className="grid grid-cols-2 gap-1.5">
                        <input
                          type="number"
                          step={0.1}
                          value={Number(c.start.toFixed(2))}
                          onChange={(e) => {
                            const next = [...cues];
                            next[i] = { ...c, start: Number(e.target.value) };
                            onCues(next);
                          }}
                          className="h-7 rounded border border-border bg-bg/60 px-1.5 font-mono text-[11px] focus:border-brand focus:outline-none"
                        />
                        <input
                          type="number"
                          step={0.1}
                          value={Number(c.end.toFixed(2))}
                          onChange={(e) => {
                            const next = [...cues];
                            next[i] = { ...c, end: Number(e.target.value) };
                            onCues(next);
                          }}
                          className="h-7 rounded border border-border bg-bg/60 px-1.5 font-mono text-[11px] focus:border-brand focus:outline-none"
                        />
                      </div>
                      <Textarea
                        value={c.text}
                        rows={2}
                        onChange={(v) => {
                          const next = [...cues];
                          next[i] = { ...c, text: v };
                          onCues(next);
                        }}
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}

        {total > 0 && (
          <section className="space-y-2 border-t border-border pt-3">
            <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-fg-subtle">
              <Captions size={11} />
              字幕样式
            </div>
            <Field label="字号">
              <input
                type="range"
                min={28}
                max={96}
                step={2}
                value={style.fontSize}
                onChange={(e) => onStyle({ fontSize: Number(e.target.value) })}
                className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-surface-3 accent-brand"
              />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="文字色">
                <input
                  type="color"
                  value={style.primaryColor}
                  onChange={(e) => onStyle({ primaryColor: e.target.value })}
                  className="h-8 w-full cursor-pointer rounded-lg border border-border bg-bg/60"
                />
              </Field>
              <Field label="描边色">
                <input
                  type="color"
                  value={style.outlineColor}
                  onChange={(e) => onStyle({ outlineColor: e.target.value })}
                  className="h-8 w-full cursor-pointer rounded-lg border border-border bg-bg/60"
                />
              </Field>
            </div>
            <Field label="位置">
              <Select
                value={style.alignment}
                onChange={(v) => onStyle({ alignment: v })}
                options={[
                  { value: 'bottom', label: '底部' },
                  { value: 'middle', label: '居中' },
                  { value: 'top', label: '顶部' },
                ]}
              />
            </Field>
            <Toggle checked={style.bold} onChange={(v) => onStyle({ bold: v })} label="加粗" />
          </section>
        )}
      </div>
    </div>
  );
}

function fmt(s: number): string {
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${sec.toFixed(1).padStart(4, '0')}`;
}
