import { useEffect, useMemo, useState } from 'react';
import { CircleAlert, CircleCheck, LoaderCircle, RefreshCw, Scissors, Sparkles, Wand2 } from 'lucide-react';
import { gw } from '../api';
import { useEditor } from '../store';
import { fmtTime, tickToSec, type Aspect, type HighlightCandidate, type HighlightsSuggestResult, type ProjectView } from '../types';
import { Modal, Toggle } from './ui';

const ASPECT_OPTIONS: Array<{ value: Aspect; label: string; hint: string }> = [
  { value: 'vertical', label: '9:16 竖屏', hint: '短视频主战场，自动放大字幕与模糊背景' },
  { value: 'square', label: '1:1 方屏', hint: '适合信息流与小红书封面' },
  { value: 'horizontal', label: '16:9 横屏', hint: 'B 站 / YouTube 横版片段' },
  { value: 'origin', label: '原画幅', hint: '保持素材原始比例' },
];

export function HighlightBanner({ project }: { project: ProjectView }) {
  const info = project.settings.highlight;
  const openSample = useEditor((s) => s.openSample);
  if (!info) return null;
  const removed = info.removedPauses + info.removedFillers + info.removedRetakes;
  return (
    <div className="cs-highlight-banner" id="cs-highlight-banner">
      <span className="cs-highlight-banner-icon"><Scissors size={16} /></span>
      <div className="cs-highlight-banner-main">
        <strong>高光成片 · {info.title}</strong>
        <p>
          来自父工程 <code>{info.sourceProjectId}</code> · 封面「{info.coverText || info.title}」
          {removed > 0
            ? ` · 已自动清理 ${removed} 处（停顿 ${info.removedPauses} / 口癖 ${info.removedFillers} / 重录 ${info.removedRetakes}）`
            : ' · 未触发自动清理'}
        </p>
      </div>
      <button type="button" className="cs-mini-btn" onClick={() => void openSample()}>
        打开示例短片
      </button>
    </div>
  );
}

export function HighlightsModal() {
  const open = useEditor((s) => s.highlightOpen);
  const setOpen = useEditor((s) => s.setHighlightOpen);
  const snapshot = useEditor((s) => s.snapshot);
  const createHighlight = useEditor((s) => s.createHighlight);
  const project = snapshot?.project ?? null;
  const projectId = project?.projectId ?? '';

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorHint, setErrorHint] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<HighlightCandidate[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [aspect, setAspect] = useState<Aspect>('vertical');
  const [autoClean, setAutoClean] = useState(true);
  const [phraseCaptions, setPhraseCaptions] = useState(true);
  const [titleDraft, setTitleDraft] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const load = async () => {
    if (!projectId) return;
    setLoading(true);
    setError(null);
    setErrorHint(null);
    const res = await gw<HighlightsSuggestResult>('highlights.suggest', { projectId, maxCandidates: 5 });
    setLoading(false);
    if (!res.ok) {
      setCandidates([]);
      setSelectedId(null);
      setError(res.error.message);
      setErrorHint(res.error.hint ?? null);
      return;
    }
    const list = res.data.candidates ?? [];
    setCandidates(list);
    const first = list[0] ?? null;
    setSelectedId(first?.candidateId ?? null);
    setTitleDraft(first?.title ?? '');
  };

  useEffect(() => {
    if (open && projectId) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, projectId]);

  const selected = useMemo(
    () => candidates.find((c) => c.candidateId === selectedId) ?? null,
    [candidates, selectedId],
  );

  if (!open || !project) return null;

  const pickCandidate = (candidate: HighlightCandidate) => {
    setSelectedId(candidate.candidateId);
    setTitleDraft(candidate.title);
  };

  const submit = async () => {
    if (!selected || submitting) return;
    setSubmitting(true);
    const ok = await createHighlight({
      projectId: project.projectId,
      candidateId: selected.candidateId,
      title: titleDraft.trim() || selected.title,
      coverText: selected.coverText,
      hook: selected.hook,
      aspect,
      autoClean,
      phraseCaptions,
    });
    setSubmitting(false);
    if (!ok) return;
  };

  const aspectHint = ASPECT_OPTIONS.find((o) => o.value === aspect)?.hint ?? '';

  const footer = (
    <div className="cs-highlight-foot">
      <span className="cs-highlight-foot-note">
        父工程保持不变；生成后会作为一个新工程保存在最近项目里，可随时回去再改。
      </span>
      <div className="cs-btn-row">
        <button type="button" className="cs-mini-btn" onClick={() => setOpen(false)} disabled={submitting}>
          取消
        </button>
        <button
          type="button"
          className="cs-primary-btn cs-highlight-generate"
          id="cs-highlight-generate"
          disabled={!selected || submitting || loading}
          onClick={() => void submit()}
        >
          {submitting ? <LoaderCircle size={15} className="cs-spin" /> : <Wand2 size={15} />}
          {submitting ? '正在生成成片…' : selected ? `生成竖屏成片 · ${fmtTime(selected.endTick - selected.startTick, true)}` : '生成成片'}
        </button>
      </div>
    </div>
  );

  return (
    <Modal
      title="高光切片 · 竖屏成片工作流"
      subtitle={`从《${project.name}》的 ${project.captions.length} 句字幕里挑出完整片段，自动清理停顿/口癖/重录并生成新工程`}
      onClose={() => { if (!submitting) setOpen(false); }}
      width={840}
      className="cs-highlights-modal"
      footer={footer}
    >
      {loading ? (
        <div className="cs-highlights-state">
          <LoaderCircle size={18} className="cs-spin" />
          <p>正在分析文稿节奏与钩子…</p>
        </div>
      ) : error ? (
        <div className="cs-highlights-state is-error">
          <CircleAlert size={20} />
          <strong>{error}</strong>
          {errorHint ? <p>{errorHint}</p> : null}
          <div className="cs-btn-row">
            <button type="button" className="cs-mini-btn" onClick={() => void load()}>
              <RefreshCw size={13} /> 重新分析
            </button>
            <button type="button" className="cs-mini-btn" onClick={() => setOpen(false)}>去文稿补字幕</button>
          </div>
        </div>
      ) : candidates.length === 0 ? (
        <div className="cs-highlights-state">
          <Sparkles size={20} />
          <strong>还没有找到合适的高光片段</strong>
          <p>先到文稿里补几句字幕或做一次本地转写，再回来试试。</p>
        </div>
      ) : (
        <div className="cs-highlights-layout">
          <div className="cs-highlight-list" role="listbox" aria-label="高光候选">
            {candidates.map((candidate, index) => {
              const active = candidate.candidateId === selectedId;
              return (
                <button
                  key={candidate.candidateId}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={`cs-highlight-card ${active ? 'is-active' : ''}`}
                  data-candidate-id={candidate.candidateId}
                  onClick={() => pickCandidate(candidate)}
                >
                  <div className="cs-highlight-card-top">
                    <span className="cs-highlight-rank">#{index + 1}</span>
                    <span className="cs-highlight-score">{Math.round(candidate.score)} 分</span>
                    <span className="cs-highlight-duration">{fmtTime(candidate.durationTick, true)} · {tickToSec(candidate.durationTick).toFixed(1)}s</span>
                    {active ? <CircleCheck size={15} className="cs-highlight-picked" /> : null}
                  </div>
                  <strong className="cs-highlight-title">{candidate.title}</strong>
                  <p className="cs-highlight-hook">“{candidate.hook}”</p>
                  <div className="cs-highlight-meta">
                    <span>封面：{candidate.coverText}</span>
                    <span>{candidate.captionCount} 句</span>
                    <span>{fmtTime(candidate.startTick, true)} – {fmtTime(candidate.endTick, true)}</span>
                  </div>
                  <div className="cs-highlight-reasons">
                    {candidate.reasons.map((reason) => <em key={reason}>{reason}</em>)}
                  </div>
                </button>
              );
            })}
          </div>

          <aside className="cs-highlight-options">
            <div className="cs-highlight-opt-block">
              <h4>成片画幅</h4>
              <div className="cs-highlight-aspects">
                {ASPECT_OPTIONS.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    className={`cs-highlight-aspect ${aspect === item.value ? 'is-active' : ''}`}
                    onClick={() => setAspect(item.value)}
                  >
                    <span className={`cs-aspect-shape is-${item.value}`} />
                    {item.label}
                  </button>
                ))}
              </div>
              <p className="cs-highlight-opt-hint">{aspectHint}</p>
            </div>

            <div className="cs-highlight-opt-block">
              <label className="cs-highlight-title-field">
                <span>成片标题</span>
                <input
                  type="text"
                  value={titleDraft}
                  maxLength={30}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  placeholder="给这条高光起个标题"
                />
              </label>
            </div>

            <div className="cs-highlight-opt-row">
              <div>
                <strong>自动清理</strong>
                <p>删除首尾长静音、句中停顿、纯口癖句和重录句</p>
              </div>
              <Toggle checked={autoClean} label="自动清理" onChange={setAutoClean} />
            </div>
            <div className="cs-highlight-opt-row">
              <div>
                <strong>短语字幕</strong>
                <p>把长句拆成每屏不超过 12 字，按字数重配时间</p>
              </div>
              <Toggle checked={phraseCaptions} label="短语字幕" onChange={setPhraseCaptions} />
            </div>

            {selected ? (
              <div className="cs-highlight-preview">
                <span className="cs-eyebrow">候选预览</span>
                <p>{selected.previewText}</p>
                <small>{fmtTime(selected.startTick)} → {fmtTime(selected.endTick)}</small>
              </div>
            ) : null}
          </aside>
        </div>
      )}
    </Modal>
  );
}