/**
 * 字幕页：本地转写、逐句编辑、选区内标记。文字导出走统一对话框。
 */
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Scissors, Search, Sparkles, Trash2 } from 'lucide-react';
import { Button, Select, Textarea, Toggle } from './ui';
import { fmtTimeDec } from './VideoPlayer';
import type { SubtitleCueDto, AsrLanguage } from '@shared/ipc';
import { cutLookup } from '../lib/cue-index';

const PAGE_SIZE = 80;
const NO_CUTS: { start: number; end: number }[] = [];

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
  onCopy,
  onExportTxt,
  textExporting,
  language,
  setLanguage,
  onCancel,
  onGenerate,
  generating,
  canGenerate,
  douyinSource,
  hasKey,
  onTranscribe,
  transcribing,
  asrReady,
  hasAudio,
  onPolish,
  polishing,
  canPolish,
  asrModels,
  asrModelName,
  onDownloadModel,
  downloadingModel,
  clipStart,
  clipEnd,
  usingFaster,
  removed = NO_CUTS,
  onCutCues,
  onSuggestCuts,
  suggesting = false,
  canSuggest = false,
  onPickedChange,
  onSeekCue,
}: {
  cues: SubtitleCueDto[];
  onCues: (c: SubtitleCueDto[]) => void;
  style: SubtitleStyleDto;
  onStyle: (p: Partial<SubtitleStyleDto>) => void;
  onPickFile: () => void;
  onCopy: (format: 'copy' | 'copyAi') => void;
  onExportTxt: () => void;
  textExporting: boolean;
  language: AsrLanguage;
  setLanguage: (value: AsrLanguage) => void;
  onCancel: () => void;
  onGenerate: () => void;
  generating: boolean;
  canGenerate: boolean;
  douyinSource: boolean;
  hasKey: boolean;
  onTranscribe: () => void;
  transcribing: boolean;
  asrReady: boolean;
  hasAudio: boolean;
  onPolish: () => void;
  polishing: boolean;
  canPolish: boolean;
  asrModels: { name: string; label: string; size: number; note: string }[];
  asrModelName: string | null;
  onDownloadModel: (name: string) => void;
  downloadingModel: string | null;
  clipStart: number;
  clipEnd: number;
  usingFaster: boolean;
  /** 已从成片里剪掉的原片区间：整句落在里面的字幕显示为删除线 */
  removed?: { start: number; end: number }[];
  /** 按文字剪：把这些字幕句对应的原片区间从成片里删掉 */
  onCutCues?: (indexes: number[]) => void;
  onSuggestCuts?: () => void;
  suggesting?: boolean;
  canSuggest?: boolean;
  /** 勾选的句子，时间轴字幕轨用来描边 */
  onPickedChange?: (indexes: number[]) => void;
  onSeekCue?: (time: number) => void;
}) {
  const [picked, setPicked] = useState<Set<number>>(new Set());
  useEffect(() => {
    onPickedChange?.([...picked]);
    // 只跟随勾选变化。父组件传入的回调常常是内联函数，放进依赖会来回 setState。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked]);
  const [editing, setEditing] = useState<number | null>(null);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const normalizedQuery = useDeferredValue(query.trim().toLocaleLowerCase());
  const total = cues.length;
  const isCut = useMemo(() => cutLookup(removed), [removed]);
  const pickedList = useMemo(() => [...picked].filter((i) => i < total && !isCut(cues[i])), [picked, cues, total, isCut]);
  const inCount = useMemo(() => {
    let count = 0;
    for (const c of cues) if (c.end > clipStart && c.start < clipEnd && !isCut(c)) count++;
    return count;
  }, [cues, clipStart, clipEnd, isCut]);
  const matches = useMemo(() => {
    if (!normalizedQuery) return null;
    const indexes: number[] = [];
    cues.forEach((cue, i) => {
      // Keep the open editor mounted even when its corrected text stops matching.
      if (i === editing || cue.text.toLocaleLowerCase().includes(normalizedQuery)) indexes.push(i);
    });
    return indexes;
  }, [cues, editing, normalizedQuery]);
  const resultCount = matches?.length ?? total;
  const pageCount = Math.max(1, Math.ceil(resultCount / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageStart = currentPage * PAGE_SIZE;
  const pageEnd = Math.min(resultCount, pageStart + PAGE_SIZE);
  const visibleIndexes = Array.from({ length: pageEnd - pageStart }, (_, offset) =>
    matches?.[pageStart + offset] ?? pageStart + offset,
  );
  const goToPage = (index: number) => {
    setEditing(null);
    setPage(index);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  };
  const deleteCue = (index: number) => {
    setEditing(null);
    setPicked((prev) => new Set([...prev].filter((i) => i !== index).map((i) => i > index ? i - 1 : i)));
    onCues(cues.filter((_, i) => i !== index));
  };

  const generateTitle = !douyinSource
    ? '仅抖音来源可用。这一步只把抖音作品的标题和描述发给 AI 模型 生成字幕，不读取音频。'
    : !hasKey
      ? '需要先在设置里配置 AI 模型。仅抖音来源可用，且不读取音频。'
      : '用这条抖音作品的标题和描述生成字幕，不读取音频。仅抖音来源可用。';

  const polishTitle = !hasKey
    ? '需要先在设置里配置 AI 模型。校对只发送已有字幕文字，不读取音频。'
    : cues.length === 0
      ? '需要已有字幕。校对只发送字幕文字，不读取音频。'
      : '把已有字幕文字发给 AI 模型 修正错别字，不读取音频。';

  const transcribeTitle = !asrReady
    ? usingFaster
      ? '请在设置中检查 Faster-Whisper 的 Python 路径和模型目录'
      : '模型还没下载，请先在下面选择一个'
    : !hasAudio
      ? '当前素材没有可转写的音轨'
      : cues.length > 0
        ? '重新做本地语音转写'
        : '本地语音转写';

  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 border-b border-line px-4 py-3.5">
        <div className="flex items-center gap-2">
          <label className="min-w-0 flex-1">
            <span className="sr-only">识别语言</span>
            <span className="flex h-8 items-center rounded-md bg-surface-2 px-2.5 text-[13px] shadow-[inset_0_0_0_1px_var(--line)]">
              <span className="shrink-0 text-fg-subtle">识别语言：</span>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value as AsrLanguage)}
                className="min-w-0 flex-1 bg-transparent"
              >
                <option value="auto" className="bg-surface">自动检测</option>
                <option value="zh" className="bg-surface">中文</option>
                <option value="en" className="bg-surface">英文</option>
              </select>
            </span>
          </label>
          <button
            type="button"
            onClick={onTranscribe}
            disabled={!asrReady || !hasAudio || transcribing}
            title={transcribeTitle}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-surface-2 px-2.5 text-[13px] text-fg shadow-[inset_0_0_0_1px_var(--line)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {cues.length > 0 ? '重新转写' : '语音转写'}
          </button>
          {transcribing && (
            <button type="button" onClick={onCancel} className="h-8 shrink-0 rounded-md px-2 text-[12.5px] text-fg-muted">
              取消转写
            </button>
          )}
        </div>

        <div className="mt-2.5 -ml-2 flex flex-wrap items-center">
          <button type="button" onClick={onPickFile} className="h-7 rounded px-2 text-[12.5px] text-fg-muted hover:bg-surface-2 hover:text-fg">
            导入 SRT
          </button>
          <button
            type="button"
            onClick={onGenerate}
            disabled={!canGenerate || generating}
            title={generateTitle}
            className="h-7 rounded px-2 text-[12.5px] text-fg-muted hover:bg-surface-2 hover:text-fg disabled:cursor-not-allowed disabled:opacity-45"
          >
            {generating ? '正在生成…' : '用标题生成字幕'}
          </button>
          <button
            type="button"
            onClick={onPolish}
            disabled={!canPolish || polishing}
            title={polishTitle}
            className="h-7 rounded px-2 text-[12.5px] text-fg-muted hover:bg-surface-2 hover:text-fg disabled:cursor-not-allowed disabled:opacity-45"
          >
            {polishing ? '正在校对…' : 'AI 校对'}
          </button>
          <Button variant="secondary" disabled={!total || textExporting} onClick={onExportTxt} title="直接保存全文为 TXT">
            导出 TXT
          </Button>
          <button
            type="button"
            onClick={() => onCopy('copy')}
            disabled={!total || textExporting}
            title="复制全部字幕的纯文本。带时间戳的稿件从右上角「导出」的文本页复制。"
            className="ml-auto h-7 rounded px-2 text-[12.5px] text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-45"
          >
            复制全文
          </button>
        </div>
        {!asrReady && !usingFaster && asrModels.length > 0 && (
          <div className="mt-3 space-y-1.5">
            <p className="text-[12.5px] leading-relaxed text-fg-muted">语音转写在这台电脑上完成。引擎已内置，还需下载一个模型：</p>
            {asrModels.map((m) => (
              <button
                key={m.name}
                type="button"
                disabled={downloadingModel !== null}
                onClick={() => onDownloadModel(m.name)}
                className="flex w-full items-center gap-2 rounded-md bg-surface-2 px-2.5 py-1.5 text-left shadow-[inset_0_0_0_1px_var(--line)] disabled:opacity-50"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] text-fg">{m.label}</span>
                  <span className="block text-[12px] text-fg-subtle">
                    {(m.size / 1048576).toFixed(0)} MB · {m.note}
                  </span>
                </span>
                {downloadingModel === m.name && <span className="tnum text-[12px] text-accent">下载中…</span>}
              </button>
            ))}
          </div>
        )}
        {!asrReady && (usingFaster || asrModels.length === 0) && (
          <p className="mt-3 text-[12.5px] text-fg-muted">请在设置中检查转写引擎与模型路径。</p>
        )}
        {asrReady && (
          <p className="mt-2.5 flex items-center gap-1.5 text-[12px] text-fg-subtle">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-ok" />
            本地转写 · {asrModelName ?? '已就绪'}
            {language === 'zh' ? ' · 中文' : language === 'en' ? ' · 英文' : ''}
          </p>
        )}
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        {total === 0 ? (
          <p className="px-4 py-8 text-center text-[12.5px] leading-relaxed text-fg-subtle">导入 SRT，或用本地语音转写生成</p>
        ) : (
          <>
            {onCutCues && (
              <div className="flex flex-wrap items-center gap-1.5 border-b border-line bg-accent-soft px-4 py-2.5" data-testid="text-cut-bar">
                <span className="mr-auto text-[13px] text-fg">
                  {pickedList.length ? (
                    <>
                      已选 <b className="tnum text-accent">{pickedList.length}</b> 句
                    </>
                  ) : (
                    '勾选句子后剪掉'
                  )}
                </span>
                <Button
                  size="sm"
                  variant="quiet"
                  icon={<Scissors size={12} aria-hidden />}
                  disabled={!pickedList.length}
                  onClick={() => {
                    onCutCues(pickedList);
                    setPicked(new Set());
                  }}
                  title="把勾选的句子对应的画面和声音从成片里剪掉（可撤销）"
                >
                  剪掉选中句
                </Button>
                {onSuggestCuts && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Sparkles size={12} aria-hidden />}
                    disabled={!canSuggest || suggesting}
                    loading={suggesting}
                    onClick={onSuggestCuts}
                    title={canSuggest ? '让 AI 模型挑出口头禅、重复和废话，确认后才会删' : '需要先在设置里配置 AI 模型'}
                  >
                    AI 建议删句
                  </Button>
                )}
              </div>
            )}
            <div className="flex items-center justify-between px-4 pt-2.5 pb-1 text-[12px] text-fg-subtle">
              <span>
                <span className="tnum">{total}</span> 条字幕
              </span>
              <span className="inline-flex items-center gap-1.5">
                <i className="inline-block h-3 w-0.5 bg-accent" />
                选区内 <span className="tnum">{inCount}</span> 条
              </span>
            </div>
            <div className="sticky top-0 z-10 space-y-1.5 border-b border-line bg-surface px-3 py-2">
              <label className="flex h-7 items-center gap-2 rounded-md bg-surface-2 px-2 text-fg-muted">
                <Search size={13} aria-hidden />
                <input
                  type="search"
                  aria-label="搜索字幕"
                  placeholder="搜索字幕"
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    goToPage(0);
                  }}
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none"
                />
              </label>
              {pageCount > 1 && (
                <nav aria-label="字幕分页" className="flex items-center justify-between gap-1.5 text-[12px] text-fg-muted">
                  <button type="button" className="grid h-6 w-7 place-items-center rounded hover:bg-surface-2 disabled:opacity-35" aria-label="上一页字幕" title="上一页" disabled={currentPage === 0} onClick={() => goToPage(currentPage - 1)}>
                    <ChevronLeft size={14} aria-hidden />
                  </button>
                  <span className="tnum" aria-live="polite">{pageStart + 1}–{pageEnd} / {resultCount}</span>
                  <button type="button" className="grid h-6 w-7 place-items-center rounded hover:bg-surface-2 disabled:opacity-35" aria-label="下一页字幕" title="下一页" disabled={currentPage + 1 >= pageCount} onClick={() => goToPage(currentPage + 1)}>
                    <ChevronRight size={14} aria-hidden />
                  </button>
                </nav>
              )}
            </div>
            {resultCount === 0 && <p role="status" className="px-4 py-6 text-center text-[13px] text-fg-muted">没有匹配的字幕</p>}
            <div>
              {visibleIndexes.map((i) => {
                const c = cues[i];
                const inside = c.end > clipStart && c.start < clipEnd;
                const open = editing === i;
                const cut = isCut(c);
                return (
                  <div key={i} className={open ? 'rounded-md bg-surface-2' : ''}>
                    <div className="cue-row grid grid-cols-[16px_52px_minmax(0,1fr)_auto] items-start gap-2 px-2 py-1.5">
                      {onCutCues ? (
                        <input
                          type="checkbox"
                          className="mt-0.5 accent-[var(--accent)]"
                          aria-label={`选中第 ${i + 1} 句`}
                          disabled={cut}
                          checked={picked.has(i) && !cut}
                          onChange={(e) =>
                            setPicked((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(i);
                              else next.delete(i);
                              return next;
                            })
                          }
                        />
                      ) : (
                        <span />
                      )}
                      {onSeekCue ? (
                        <button
                          type="button"
                          onClick={() => onSeekCue(c.start)}
                          title="跳到原片这一句"
                          aria-label={'定位第 ' + (i + 1) + ' 句'}
                          className="tnum min-w-0 truncate pt-0.5 text-left text-[12px] text-fg-muted hover:text-accent focus-visible:text-accent"
                        >{fmtTimeDec(c.start)}</button>
                      ) : (
                        <span className="tnum min-w-0 truncate pt-0.5 text-[12px] text-fg-subtle">{fmtTimeDec(c.start)}</span>
                      )}
                      <button
                        type="button"
                        data-testid="cue-text"
                        onClick={() => setEditing(open ? null : i)}
                        className={`truncate text-left text-[13px] leading-relaxed ${cut ? 'text-fg-off line-through' : inside || open ? 'text-fg' : 'text-fg-subtle'}`}
                        title={cut ? '这句已从成片里剪掉（Ctrl+Z 撤销）' : c.text}
                      >
                        {c.text}
                      </button>
                      <span className="cue-acts flex shrink-0 gap-0.5">
                        {cut ? (
                          <span className="text-[12px] text-fg-subtle">已剪</span>
                        ) : (
                          <>
                            {onCutCues && (
                              <button
                                type="button"
                                onClick={() => onCutCues([i])}
                                className="grid h-6 w-6 shrink-0 place-items-center rounded text-fg-subtle hover:text-accent"
                                title="从成片里剪掉这句"
                                aria-label="剪掉这句"
                              >
                                <Scissors size={13} aria-hidden />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => deleteCue(i)}
                              className="grid h-6 w-6 shrink-0 place-items-center rounded text-fg-subtle hover:text-danger"
                              title="只删字幕文字，不剪画面"
                              aria-label="删除这句字幕"
                            >
                              <Trash2 size={13} aria-hidden />
                            </button>
                          </>
                        )}
                      </span>
                    </div>
                    {open && (
                      <div className="px-2 pb-2">
                        <div className="mt-2">
                          <div className="mb-2 flex gap-1.5">
                            <input
                              type="number"
                              step={0.1}
                              value={Number(c.start.toFixed(2))}
                              onChange={(e) => {
                                const next = [...cues];
                                next[i] = { ...c, start: Number(e.target.value) };
                                onCues(next);
                              }}
                              className="tnum h-7 min-w-0 flex-1 rounded bg-bg px-2 text-[12px] shadow-[inset_0_0_0_1px_var(--line-strong)]"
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
                              className="tnum h-7 min-w-0 flex-1 rounded bg-bg px-2 text-[12px] shadow-[inset_0_0_0_1px_var(--line-strong)]"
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
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

    </div>
  );
}

/** 右栏「字幕样式」。控件和原来折叠块里的一样。 */
export function SubtitleStylePanel({
  style,
  onStyle,
}: {
  style: SubtitleStyleDto;
  onStyle: (p: Partial<SubtitleStyleDto>) => void;
}) {
  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
      <label className="block">
        <span className="mb-1.5 flex items-baseline justify-between text-[13px] text-fg-muted">
          字号
          <b className="tnum font-medium text-fg">{style.fontSize}</b>
        </span>
        <input
          type="range"
          min={28}
          max={96}
          step={2}
          value={style.fontSize}
          onChange={(e) => onStyle({ fontSize: Number(e.target.value) })}
          className="w-full"
        />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label>
          <span className="mb-1.5 block text-[12px] text-fg-subtle">文字色</span>
          <input
            type="color"
            value={style.primaryColor}
            onChange={(e) => onStyle({ primaryColor: e.target.value })}
            className="h-8 w-full cursor-pointer rounded-md bg-bg shadow-[inset_0_0_0_1px_var(--line)]"
          />
        </label>
        <label>
          <span className="mb-1.5 block text-[12px] text-fg-subtle">描边色</span>
          <input
            type="color"
            value={style.outlineColor}
            onChange={(e) => onStyle({ outlineColor: e.target.value })}
            className="h-8 w-full cursor-pointer rounded-md bg-bg shadow-[inset_0_0_0_1px_var(--line)]"
          />
        </label>
      </div>
      <label className="block">
        <span className="mb-1.5 block text-[12px] text-fg-subtle">位置</span>
        <Select
          value={style.alignment}
          onChange={(v) => onStyle({ alignment: v })}
          options={[
            { value: 'bottom', label: '底部' },
            { value: 'middle', label: '居中' },
            { value: 'top', label: '顶部' },
          ]}
        />
      </label>
      <Toggle checked={style.bold} onChange={(v) => onStyle({ bold: v })} label="加粗" />
      <p className="text-[12px] text-fg-subtle">
        字体 {style.fontFamily === 'Microsoft YaHei' ? '微软雅黑' : style.fontFamily}
        {style.bold ? ' · 加粗' : ''}
      </p>
    </div>
  );
}
