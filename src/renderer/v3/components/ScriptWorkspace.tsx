import { useEffect, useRef, useState } from 'react';
import {
  Captions,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Clock3,
  LoaderCircle,
  Mic,
  Plus,
  Scissors,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import {
  TICKS_PER_SECOND,
  exportDuration,
  fmtTime,
  tickToSec,
  type Caption,
  type ProjectView,
} from '../types';
import { useEditor } from '../store';
import { gw } from '../api';
import { HighlightBanner } from './HighlightsModal';
import {
  captionSourceRanges,
  countChars,
  isFillerCaption,
  isRunningTask,
} from '../helpers';

function SentenceCard({
  caption,
  index,
  total,
  project,
  isSelected,
  isCurrent,
  hasPending,
}: {
  caption: Caption;
  index: number;
  total: number;
  project: ProjectView;
  isSelected: boolean;
  isCurrent: boolean;
  hasPending: boolean;
}) {
  const selectCaption = useEditor((s) => s.selectCaption);
  const applyOps = useEditor((s) => s.applyOps);
  const pendingEdits = useEditor((s) => s.pendingEdits);
  const applyPending = useEditor((s) => s.applyPending);
  const discardPending = useEditor((s) => s.discardPending);
  const refreshPending = useEditor((s) => s.refreshPending);
  const setRightTab = useEditor((s) => s.setRightTab);
  const notify = useEditor((s) => s.notify);
  const [text, setText] = useState(caption.text);
  const [saving, setSaving] = useState(false);
  const [cutting, setCutting] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) setText(caption.text);
  }, [caption.text]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  const durationTick = caption.endTick - caption.startTick;
  const pending = pendingEdits[0];

  const commitText = async () => {
    const next = text.trim();
    if (!next) {
      setText(caption.text);
      notify('error', '字幕内容不能为空；如果不需要这句，可以点右侧的剪掉或删除');
      return;
    }
    if (next === caption.text) return;
    setSaving(true);
    const ok = await applyOps(
      [{ op: 'captions.update', captionId: caption.id, text: next, startTick: null, endTick: null }],
      '字幕文稿已修改',
    );
    setSaving(false);
    if (!ok) setText(caption.text);
  };

  const cutFromSource = async () => {
    const mapping = captionSourceRanges(project, caption);
    if (!mapping) {
      notify('error', '这句字幕不在任何素材片段范围内，无法从原片剪掉');
      return;
    }
    setCutting(true);
    await applyOps(
      [
        {
          op: 'timeline.remove_source_ranges',
          sourceId: mapping.sourceId,
          ranges: mapping.ranges,
          ripple: 'shift_following',
        },
      ],
      '已从原片剪掉这一句，后续内容与字幕自动前移',
    );
    setCutting(false);
  };

  const deleteCaptionOnly = async () => {
    await applyOps([{ op: 'captions.delete', captionIds: [caption.id] }], '已删除字幕，保留画面');
  };

  return (
    <article
      className={`cs-sentence ${isSelected ? 'is-selected' : ''} ${isCurrent ? 'is-current' : ''}`}
      onClick={() => selectCaption(caption.id)}
      aria-current={isCurrent ? 'true' : undefined}
    >
      <div className="cs-sentence-rail">
        <span className="cs-sentence-time">{fmtTime(caption.startTick)}</span>
        <span className="cs-sentence-dur">{tickToSec(durationTick).toFixed(1)}s</span>
        <span className="cs-sentence-line" />
      </div>

      <div className="cs-sentence-body">
        <div className="cs-sentence-top">
          <span className="cs-sentence-index">S{index + 1}</span>
          {caption.source === 'manual' ? <span className="cs-source-tag">手写</span> : null}
          {isCurrent ? <span className="cs-playing-tag"><i />正在播放</span> : null}
          <div className="cs-sentence-actions" onClick={(e) => e.stopPropagation()}>
            {saving ? <LoaderCircle size={13} className="cs-spin" /> : null}
            <button
              type="button"
              className="cs-inline-action"
              onClick={() => void deleteCaptionOnly()}
              title="只删除这条字幕，保留画面"
            >
              <Trash2 size={13} />
              <span>仅删字幕</span>
            </button>
            <button
              type="button"
              className="cs-inline-action is-cut"
              onClick={() => void cutFromSource()}
              disabled={cutting}
              title="从原片里剪掉这句对应的区间，并前移后续内容"
            >
              {cutting ? <LoaderCircle size={13} className="cs-spin" /> : <Scissors size={13} />}
              <span>剪掉这句</span>
            </button>
          </div>
        </div>

        <textarea
          ref={textareaRef}
          className="cs-sentence-text"
          value={text}
          rows={1}
          spellCheck={false}
          aria-label={`第 ${index + 1} 句字幕`}
          onClick={(e) => e.stopPropagation()}
          onFocus={() => {
            focusedRef.current = true;
            selectCaption(caption.id);
          }}
          onBlur={() => {
            focusedRef.current = false;
            void commitText();
          }}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              (e.target as HTMLTextAreaElement).blur();
            }
          }}
        />

        {isSelected && hasPending && pending ? (
          <div className="cs-inline-ai" onClick={(e) => e.stopPropagation()}>
            <div className="cs-inline-ai-head">
              <span className="cs-inline-ai-avatar"><Sparkles size={13} /></span>
              <strong>{pending.origin === 'mcp' ? '外部 Agent 建议' : 'AI 批注'}</strong>
              {pending.review.stale || !pending.review.canApply ? (
                <span className="cs-inline-stale"><CircleAlert size={12} /> 已过期</span>
              ) : null}
              <button
                type="button"
                className="cs-inline-ai-more"
                onClick={() => setRightTab('changes')}
              >
                变更单 <ChevronRight size={13} />
              </button>
            </div>
            <div className="cs-inline-ai-body">
              {(pending.review.summary.length > 0
                ? pending.review.summary.slice(0, 2)
                : [
                    `字幕 +${pending.review.changes.captionsAdded} / −${pending.review.changes.captionsRemoved} / ~${pending.review.changes.captionsChanged}，片段 +${pending.review.changes.clipsAdded} / −${pending.review.changes.clipsRemoved}`,
                  ]
              ).map((line, i) => (
                <p key={i}>{line}</p>
              ))}
              <div className="cs-inline-ai-duration">
                <Clock3 size={12} />
                时间线 {fmtTime(pending.review.changes.durationBeforeTick, true)} → {fmtTime(pending.review.changes.durationAfterTick, true)}
              </div>
            </div>
            <div className="cs-inline-ai-actions">
              <button type="button" className="cs-mini-btn is-quiet" onClick={() => void discardPending(pending.sessionId)}>
                <X size={13} /> 拒绝
              </button>
              <button
                type="button"
                className="cs-mini-btn is-quiet"
                onClick={() => void refreshPending(pending.sessionId)}
                title="刷新批注状态"
              >
                刷新
              </button>
              <button
                type="button"
                className="cs-inline-apply"
                disabled={Boolean(pending.review.stale) || !pending.review.canApply}
                onClick={() => void applyPending(pending.sessionId)}
              >
                <CircleCheck size={13} /> 应用变更
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </article>
  );
}

export function ScriptWorkspace() {
  const snapshot = useEditor((s) => s.snapshot);
  const currentTick = useEditor((s) => s.currentTick);
  const selectedCaptionId = useEditor((s) => s.selectedCaptionId);
  const selectCaption = useEditor((s) => s.selectCaption);
  const applyOps = useEditor((s) => s.applyOps);
  const notify = useEditor((s) => s.notify);
  const setRightTab = useEditor((s) => s.setRightTab);
  const setSettingsOpen = useEditor((s) => s.setSettingsOpen);
  const setHighlightOpen = useEditor((s) => s.setHighlightOpen);
  const setView = useEditor((s) => s.setView);
  const tasks = useEditor((s) => s.tasks);
  const loadTasks = useEditor((s) => s.loadTasks);
  const pendingCount = useEditor((s) => s.pendingEdits.length);
  const [asrStarting, setAsrStarting] = useState(false);
  const [trimming, setTrimming] = useState(false);
  const stripRef = useRef<HTMLDivElement | null>(null);

  if (!snapshot) return null;
  const project = snapshot.project;
  const captions = project.captions;
  const total = project.timelineDurationTick;
  const asrTask = [...tasks].reverse().find((t) => t.kind === 'asr' && isRunningTask(t));
  const latestAsrFailed = [...tasks].reverse().find((t) => t.kind === 'asr' && t.status === 'failed');
  const selectedIndex = captions.findIndex((c) => c.id === selectedCaptionId);

  const startAsr = async () => {
    if (asrTask || asrStarting) return;
    setAsrStarting(true);
    const res = await gw<{ taskId: string }>('asr.start', {
      projectId: project.projectId,
      language: 'zh',
    });
    setAsrStarting(false);
    if (!res.ok) {
      notify('error', `无法开始转写：${res.error.message}${res.error.hint ? ` · ${res.error.hint}` : ''}`);
      if (res.error.hint?.includes('ggml') || res.error.code === 'ASR') {
        setSettingsOpen(true);
      }
      return;
    }
    await loadTasks();
    notify('info', '本地转写已在后台开始，完成后字幕会自动写入文稿');
  };

  const cancelAsr = async () => {
    if (!asrTask) return;
    const res = await gw('asr.cancel', { taskId: asrTask.id });
    if (!res.ok) notify('error', res.error.message);
    await loadTasks();
  };

  const addSentence = async () => {
    if (total <= Math.round(0.3 * TICKS_PER_SECOND)) {
      notify('info', '时间线还没有内容，先导入素材再添加字幕');
      return;
    }
    const minLen = Math.round(0.4 * TICKS_PER_SECOND);
    const desired = Math.round(2.2 * TICKS_PER_SECOND);
    let start = Math.min(currentTick, total - minLen);
    if (start < 0) start = 0;
    if (total - start < minLen) start = Math.max(0, total - minLen);
    const end = Math.min(total, start + desired);
    const ok = await applyOps(
      [{ op: 'captions.add', startTick: start, endTick: end, text: '在这里输入新字幕', source: 'manual' }],
      `已在 ${fmtTime(start, true)} 添加一句字幕`,
    );
    if (ok) {
      const latest = useEditor.getState().snapshot;
      const added = latest?.project.captions.find((c) => c.text === '在这里输入新字幕');
      if (added) selectCaption(added.id);
    }
  };

  const trimSpeech = async () => {
    const fillers = captions.filter(isFillerCaption);
    if (fillers.length === 0) {
      notify('info', '没有发现单独成句的语气词或过短停顿；可以让 AI 搭档通读全文找重复表达');
      setRightTab('ai');
      return;
    }
    const grouped = new Map<string, Array<{ startTick: number; endTick: number }>>();
    for (const caption of fillers) {
      const mapping = captionSourceRanges(project, caption);
      if (!mapping) continue;
      const list = grouped.get(mapping.sourceId) ?? [];
      list.push(...mapping.ranges);
      grouped.set(mapping.sourceId, list);
    }
    if (grouped.size === 0) {
      notify('info', '没有可剪的口播区间');
      return;
    }
    const ops = [...grouped.entries()].map(([sourceId, ranges]) => ({
      op: 'timeline.remove_source_ranges' as const,
      sourceId,
      ranges,
      ripple: 'shift_following' as const,
    }));
    setTrimming(true);
    await applyOps(ops, `已剪掉 ${fillers.length} 处语气词 / 过长停顿`);
    setTrimming(false);
  };

  return (
    <div className="cs-script">
      <div className="cs-script-scroll">
        <div className="cs-script-doc">
          <header className="cs-script-head">
            <div className="cs-script-heading">
              <span className="cs-eyebrow">文稿剪辑室</span>
              <h1>全片文稿</h1>
              <div className="cs-script-meta">
                <span>{captions.length} 句</span>
                <i />
                <span>{countChars(project)} 字</span>
                <i />
                <span>成片 {fmtTime(exportDuration(project), true)}</span>
                {project.transcript ? (
                  <>
                    <i />
                    <span>
                      转写 {project.transcript.model || '本地模型'}
                      {project.transcript.edited ? ' · 已人工校对' : ''}
                    </span>
                  </>
                ) : null}
              </div>
            </div>

            <div className="cs-script-tools">
              {asrTask ? (
                <div className="cs-asr-running">
                  <div className="cs-asr-progress">
                    <span style={{ width: `${Math.max(4, asrTask.progress)}%` }} />
                  </div>
                  <div className="cs-asr-text">
                    <LoaderCircle size={13} className="cs-spin" />
                    <span>{asrTask.stage || '正在转写'} · {asrTask.progress}%</span>
                  </div>
                  <button type="button" className="cs-icon-btn is-small" onClick={() => void cancelAsr()} title="取消转写" aria-label="取消转写">
                    <X size={14} />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="cs-tool-btn"
                  onClick={() => void startAsr()}
                  disabled={asrStarting || project.sources.length === 0}
                  title={project.sources.length === 0 ? '先导入素材' : '用本地 Whisper 离线转写当前素材'}
                >
                  {asrStarting ? <LoaderCircle size={14} className="cs-spin" /> : <Mic size={14} />}
                  <span>{captions.length > 0 ? '重新转写' : '本地转写'}</span>
                </button>
              )}
              <button
                type="button"
                className="cs-tool-btn"
                onClick={() => void trimSpeech()}
                disabled={trimming || captions.length === 0}
                title="剪掉单独成句的语气词与极短停顿"
              >
                {trimming ? <LoaderCircle size={14} className="cs-spin" /> : <Wand2 size={14} />}
                <span>剪口播</span>
              </button>
              <button
                type="button"
                className="cs-tool-btn is-highlight"
                id="cs-open-highlights"
                onClick={() => setHighlightOpen(true)}
                disabled={captions.length === 0 && !project.transcript}
                title="从长视频里挑出完整高光片段，自动清理并生成竖屏成片"
              >
                <Scissors size={14} />
                <span>高光切片</span>
              </button>
              <button type="button" className="cs-tool-btn is-primary-soft" onClick={() => void addSentence()} title="在播放头位置添加一句字幕">
                <Plus size={14} />
                <span>添加句子</span>
              </button>
            </div>
          </header>

          <HighlightBanner project={project} />

          {latestAsrFailed && captions.length === 0 && !asrTask ? (
            <div className="cs-script-notice is-error">
              <CircleAlert size={15} />
              <div>
                <strong>上次转写没有完成：{latestAsrFailed.error?.message ?? '未知错误'}</strong>
                {latestAsrFailed.error?.hint ? <p>{latestAsrFailed.error.hint}</p> : null}
              </div>
              <button type="button" className="cs-mini-btn" onClick={() => setSettingsOpen(true)}>检查模型设置</button>
            </div>
          ) : null}

          {pendingCount > 0 ? (
            <div className="cs-script-notice is-ai">
              <Sparkles size={15} />
              <div>
                <strong>有 {pendingCount} 张变更单等待确认</strong>
                <p>点击任意句子卡片里的 AI 批注，或到右侧「变更单」里审阅后再应用；工程当前尚未变化。</p>
              </div>
              <button type="button" className="cs-mini-btn" onClick={() => setRightTab('changes')}>查看变更单</button>
            </div>
          ) : null}

          {captions.length === 0 ? (
            <div className="cs-script-empty">
              <span className="cs-empty-icon"><Captions size={30} /></span>
              <h2>还没有文稿</h2>
              <p>
                {project.sources.length > 0
                  ? '用本地 Whisper 把这段素材转成逐句文稿，之后改字就是剪片；也可以先手动添加一句。'
                  : '先在素材面板导入一段视频或音频，ClipScribe 会自动建好时间线与工程草稿。'}
              </p>
              <div className="cs-script-empty-actions">
                {project.sources.length > 0 ? (
                  <button type="button" className="cs-hero-btn is-primary is-small" onClick={() => void startAsr()} disabled={asrStarting}>
                    <Mic size={15} /> 本地转写（离线）
                  </button>
                ) : (
                  <button type="button" className="cs-hero-btn is-primary is-small" onClick={() => setView('media')}>
                    <Scissors size={15} /> 去导入素材
                  </button>
                )}
                <button type="button" className="cs-text-btn" onClick={() => void addSentence()}>
                  <Plus size={14} /> 手动添加一句
                </button>
                <button type="button" className="cs-text-btn" onClick={() => setRightTab('ai')}>
                  <Sparkles size={14} /> 让 AI 帮我写 / 改文稿
                </button>
              </div>
            </div>
          ) : (
            <div className="cs-sentence-list">
              {captions.map((caption, index) => (
                <SentenceCard
                  key={caption.id}
                  caption={caption}
                  index={index}
                  total={captions.length}
                  project={project}
                  isSelected={selectedCaptionId === caption.id || (selectedCaptionId === null && index === 0 && currentTick === 0 && false)}
                  isCurrent={currentTick >= caption.startTick && currentTick < caption.endTick}
                  hasPending={pendingCount > 0}
                />
              ))}
              {selectedIndex < 0 && pendingCount > 0 ? null : null}
              <button type="button" className="cs-add-sentence-row" onClick={() => void addSentence()}>
                <Plus size={15} /> 在末尾 / 播放头位置添加一句
              </button>
            </div>
          )}
        </div>
      </div>

      {captions.length > 0 ? (
        <div className="cs-sentence-strip" ref={stripRef} aria-label="句子带">
          <div className="cs-strip-label">
            <span>句子带</span>
            <small>点击跳转</small>
          </div>
          <div className="cs-strip-track">
            {captions.map((caption, index) => {
              const active = currentTick >= caption.startTick && currentTick < caption.endTick;
              return (
                <button
                  key={caption.id}
                  type="button"
                  className={`cs-strip-chip ${active ? 'is-active' : ''} ${selectedCaptionId === caption.id ? 'is-selected' : ''}`}
                  onClick={() => selectCaption(caption.id)}
                  title={caption.text}
                >
                  <span className="cs-strip-index">S{index + 1}</span>
                  <span className="cs-strip-text">{caption.text}</span>
                  <span className="cs-strip-time">{fmtTime(caption.startTick, true)}</span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}