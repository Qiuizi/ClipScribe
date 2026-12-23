import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  ClipboardCheck,
  Copy,
  LoaderCircle,
  Plug,
  RefreshCw,
  Send,
  Settings2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { fmtTime, type ChatMessageUi, type PendingEdit, type SessionReviewLite } from '../types';
import { useEditor } from '../store';

const SUGGESTIONS = [
  '帮我粗剪开场，删掉重复和拖沓',
  '通读文稿，找出可以收紧的句子',
  '检查字幕里有没有明显的错别字',
  '把成片收紧到 1 分钟以内',
];

function ToolTrace({ message }: { message: ChatMessageUi }) {
  const [open, setOpen] = useState(false);
  const calls = message.toolCalls ?? [];
  if (calls.length === 0) return null;
  return (
    <div className="cs-tool-trace">
      <button type="button" className="cs-tool-toggle" onClick={() => setOpen((v) => !v)}>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <span>执行了 {calls.length} 个工具调用</span>
        <span className="cs-tool-ok">{calls.filter((c) => c.ok).length} 成功</span>
      </button>
      {open ? (
        <div className="cs-tool-list">
          {calls.map((call, index) => (
            <div key={`${call.name}_${index}`} className={`cs-tool-item ${call.ok ? 'is-ok' : 'is-fail'}`}>
              <div className="cs-tool-name">
                {call.ok ? <Check size={12} /> : <X size={12} />}
                <code>{call.name}</code>
              </div>
              <pre>{JSON.stringify(call.arguments, null, 2)}</pre>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function AiChatPanel() {
  const snapshot = useEditor((s) => s.snapshot);
  const chatMessages = useEditor((s) => s.chatMessages);
  const chatBusy = useEditor((s) => s.chatBusy);
  const sendChat = useEditor((s) => s.sendChat);
  const aiStatus = useEditor((s) => s.aiStatus);
  const setSettingsOpen = useEditor((s) => s.setSettingsOpen);
  const setRightTab = useEditor((s) => s.setRightTab);
  const pendingCount = useEditor((s) => s.pendingEdits.length);
  const skills = useEditor((s) => s.skills);
  const selectedSkillId = useEditor((s) => s.selectedSkillId);
  const setSelectedSkill = useEditor((s) => s.setSelectedSkill);
  const loadSkills = useEditor((s) => s.loadSkills);
  const [input, setInput] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (skills.length === 0) void loadSkills();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chatMessages, chatBusy]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(140, el.scrollHeight)}px`;
  }, [input]);

  if (!snapshot) return null;
  const project = snapshot.project;

  const submit = (text?: string) => {
    const value = (text ?? input).trim();
    if (!value || chatBusy) return;
    setInput('');
    void sendChat(value);
  };

  return (
    <div className="cs-ai-panel">
      <div className="cs-ai-head">
        <div className="cs-ai-head-title">
          <span className="cs-ai-avatar"><Sparkles size={14} /></span>
          <div>
            <strong>AI 剪辑搭档</strong>
            <small>
              {aiStatus?.ready
                ? `${aiStatus.model} · 只起草，不直接改工程`
                : '尚未配置模型接口'}
            </small>
          </div>
        </div>
        <button type="button" className="cs-icon-btn is-small" onClick={() => setSettingsOpen(true)} title="AI 设置" aria-label="AI 设置">
          <Settings2 size={15} />
        </button>
      </div>

      {!aiStatus?.ready ? (
        <div className="cs-ai-banner">
          <CircleAlert size={15} />
          <div>
            <strong>还差一步：配置大模型接口</strong>
            <p>支持任意 OpenAI 兼容接口（DeepSeek、通义、Kimi、本地 Ollama 等），密钥会存进系统凭据库。</p>
            <button type="button" className="cs-mini-btn" onClick={() => setSettingsOpen(true)}>去配置</button>
          </div>
        </div>
      ) : null}

      {pendingCount > 0 ? (
        <button type="button" className="cs-ai-pending-bar" onClick={() => setRightTab('changes')}>
          <ClipboardCheck size={14} />
          <span>{pendingCount} 张变更单等待确认</span>
          <ArrowUpRight size={14} />
        </button>
      ) : null}

      {skills.length > 0 ? (
        <div className="cs-ai-skills" id="cs-ai-skills">
          <div className="cs-ai-skills-head">
            <span>剪辑 Skills</span>
            {selectedSkillId ? (
              <button type="button" className="cs-link-btn" onClick={() => setSelectedSkill(null)}>清除当前 Skill</button>
            ) : (
              <small>选一个工作流，AI 会按对应方法剪</small>
            )}
          </div>
          <div className="cs-ai-skill-list">
            {skills.map((skill) => {
              const active = selectedSkillId === skill.id;
              return (
                <button
                  key={skill.id}
                  type="button"
                  className={`cs-ai-skill ${active ? 'is-active' : ''}`}
                  data-skill-id={skill.id}
                  aria-pressed={active}
                  title={skill.description}
                  onClick={() => setSelectedSkill(active ? null : skill.id)}
                >
                  <span className="cs-ai-skill-icon">{skill.icon}</span>
                  <span className="cs-ai-skill-name">{skill.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="cs-ai-messages" ref={listRef}>
        {chatMessages.length === 0 ? (
          <div className="cs-ai-intro">
            <p className="cs-ai-intro-hello">说说你想怎么剪。</p>
            <p>
              我可以读《{project.name}》的文稿、时间线和字幕，然后起草修改方案。
              你确认之前，工程本身不会发生任何变化。
            </p>
            <div className="cs-ai-suggestions">
              {SUGGESTIONS.map((text) => (
                <button key={text} type="button" onClick={() => submit(text)} disabled={chatBusy}>
                  {text}
                </button>
              ))}
            </div>
          </div>
        ) : (
          chatMessages.map((message) => (
            <div key={message.id} className={`cs-chat-msg is-${message.role} ${message.error ? 'has-error' : ''}`}>
              {message.role === 'assistant' ? (
                <div className="cs-chat-role">
                  <span className="cs-ai-avatar is-small"><Sparkles size={12} /></span>
                  <span>搭档</span>
                </div>
              ) : null}
              {message.error ? (
                <div className="cs-chat-error">
                  <CircleAlert size={15} />
                  <div>
                    <strong>这次没跑通：{message.error.message}</strong>
                    {message.error.hint ? <p>{message.error.hint}</p> : null}
                    {message.error.code === 'AI' ? (
                      <button type="button" className="cs-mini-btn" onClick={() => setSettingsOpen(true)}>检查 AI 设置</button>
                    ) : null}
                  </div>
                </div>
              ) : (
                <>
                  <div className="cs-chat-content">
                    {message.content.split(/\n+/).map((line, i) => (
                      <p key={i}>{line}</p>
                    ))}
                  </div>
                  <ToolTrace message={message} />
                  {message.pendingCount ? (
                    <button type="button" className="cs-chat-pending-link" onClick={() => setRightTab('changes')}>
                      <ClipboardCheck size={14} />
                      已起草 {message.pendingCount} 张变更单 · 去确认
                      <ArrowUpRight size={13} />
                    </button>
                  ) : null}
                </>
              )}
            </div>
          ))
        )}
        {chatBusy ? (
          <div className="cs-chat-msg is-assistant">
            <div className="cs-chat-role">
              <span className="cs-ai-avatar is-small"><Sparkles size={12} /></span>
              <span>搭档</span>
            </div>
            <div className="cs-typing">
              <span /><span /><span />
              <em>正在读文稿、查时间线并起草修改…</em>
            </div>
          </div>
        ) : null}
      </div>

      <div className="cs-ai-composer">
        <div className="cs-ai-input-wrap">
          <textarea
            ref={textareaRef}
            value={input}
            rows={1}
            maxLength={12000}
            placeholder={aiStatus?.ready ? '告诉 AI 你想怎么改，或问这段文稿哪里拖沓…' : '先配置模型接口，再开始对话'}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            disabled={chatBusy}
          />
          <button
            type="button"
            className="cs-send-btn"
            onClick={() => submit()}
            disabled={chatBusy || !input.trim()}
            aria-label="发送"
            title="发送 (Enter)"
          >
            {chatBusy ? <LoaderCircle size={16} className="cs-spin" /> : <Send size={16} />}
          </button>
        </div>
        <div className="cs-ai-composer-foot">
          <span>Enter 发送 · Shift+Enter 换行</span>
          <span>修改需在变更单里确认</span>
        </div>
      </div>
    </div>
  );
}

function deltaLabel(before: number, after: number): string {
  const delta = (after - before) / 254_016_000;
  if (Math.abs(delta) < 0.05) return '不变';
  return `${delta > 0 ? '+' : '−'}${Math.abs(delta).toFixed(1)}s`;
}

function ReviewSummary({ review }: { review: SessionReviewLite }) {
  const changes = review.changes;
  const items: Array<{ label: string; value: string; tone?: 'add' | 'del' | 'mod' }> = [];
  if (changes.clipsAdded) items.push({ label: '新增片段', value: `+${changes.clipsAdded}`, tone: 'add' });
  if (changes.clipsRemoved) items.push({ label: '删除片段', value: `−${changes.clipsRemoved}`, tone: 'del' });
  if (changes.clipsChanged) items.push({ label: '修改片段', value: `~${changes.clipsChanged}`, tone: 'mod' });
  if (changes.captionsAdded) items.push({ label: '新增字幕', value: `+${changes.captionsAdded}`, tone: 'add' });
  if (changes.captionsRemoved) items.push({ label: '删除字幕', value: `−${changes.captionsRemoved}`, tone: 'del' });
  if (changes.captionsChanged) items.push({ label: '修改字幕', value: `~${changes.captionsChanged}`, tone: 'mod' });
  if (changes.settingsChanged.length) items.push({ label: '设置变更', value: changes.settingsChanged.join('、'), tone: 'mod' });
  if (items.length === 0 && changes.timelineChanged) items.push({ label: '时间线', value: '已更新', tone: 'mod' });

  return (
    <>
      {review.summary.length > 0 ? (
        <ul className="cs-review-summary">
          {review.summary.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      ) : null}
      {items.length > 0 ? (
        <div className="cs-review-chips">
          {items.map((item, i) => (
            <span key={i} className={`cs-review-chip ${item.tone ? `is-${item.tone}` : ''}`}>
              {item.label} <b>{item.value}</b>
            </span>
          ))}
        </div>
      ) : null}
      <div className="cs-review-duration">
        <div>
          <span>时间线时长</span>
          <strong>
            {fmtTime(changes.durationBeforeTick, true)} → {fmtTime(changes.durationAfterTick, true)}
            <em>{deltaLabel(changes.durationBeforeTick, changes.durationAfterTick)}</em>
          </strong>
        </div>
        <div>
          <span>成片时长</span>
          <strong>
            {fmtTime(changes.exportDurationBeforeTick, true)} → {fmtTime(changes.exportDurationAfterTick, true)}
            <em>{deltaLabel(changes.exportDurationBeforeTick, changes.exportDurationAfterTick)}</em>
          </strong>
        </div>
      </div>
      {review.warnings.length > 0 ? (
        <div className="cs-review-warning">
          <CircleAlert size={13} />
          <span>{review.warnings[0]?.message}</span>
        </div>
      ) : null}
    </>
  );
}

function PendingCard({ item }: { item: PendingEdit }) {
  const applyPending = useEditor((s) => s.applyPending);
  const discardPending = useEditor((s) => s.discardPending);
  const refreshPending = useEditor((s) => s.refreshPending);
  const [busy, setBusy] = useState<'apply' | 'discard' | 'refresh' | null>(null);
  const { review } = item;
  const stale = Boolean(review.stale) || !review.canApply;
  const isMcp = item.origin === 'mcp';
  const label = isMcp ? '外部 Agent' : 'AI 搭档';

  const run = async (kind: 'apply' | 'discard' | 'refresh', fn: () => Promise<void>) => {
    setBusy(kind);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };

  return (
    <article className={`cs-change-card ${stale ? 'is-stale' : ''}`}>
      <header className="cs-change-head">
        <span className={`cs-origin-badge ${isMcp ? 'is-mcp' : ''}`}>
          {isMcp ? <Plug size={12} /> : <Bot size={12} />}
          {label}
        </span>
        <span className="cs-change-rev">
          基于 r{review.baseRevision}
          {review.draftRevision !== undefined ? ` → 草稿 r${review.draftRevision}` : ''}
        </span>
        <button
          type="button"
          className="cs-icon-btn is-small"
          title="重新检查草稿"
          aria-label="重新检查草稿"
          onClick={() => void run('refresh', () => refreshPending(item.sessionId))}
          disabled={busy !== null}
        >
          <RefreshCw size={13} className={busy === 'refresh' ? 'cs-spin' : ''} />
        </button>
      </header>

      <ReviewSummary review={review} />

      {stale ? (
        <div className="cs-review-stale">
          <CircleAlert size={14} />
          <span>
            工程在草稿生成后又有新改动，这张变更单已过期。请拒绝后重新让 {label} 起草，避免覆盖你刚做的修改。
          </span>
        </div>
      ) : null}

      <footer className="cs-change-actions">
        <button
          type="button"
          className="cs-mini-btn is-quiet"
          disabled={busy !== null}
          onClick={() => void run('discard', () => discardPending(item.sessionId))}
        >
          {busy === 'discard' ? <LoaderCircle size={13} className="cs-spin" /> : <Trash2 size={13} />}
          拒绝
        </button>
        <button
          type="button"
          className="cs-apply-btn"
          disabled={busy !== null || stale}
          onClick={() => void run('apply', () => applyPending(item.sessionId))}
        >
          {busy === 'apply' ? <LoaderCircle size={14} className="cs-spin" /> : <CircleCheck size={14} />}
          应用到工程
        </button>
      </footer>
    </article>
  );
}

export function ChangesPanel() {
  const pendingEdits = useEditor((s) => s.pendingEdits);
  const setRightTab = useEditor((s) => s.setRightTab);
  const setView = useEditor((s) => s.setView);
  const view = useEditor((s) => s.view);
  const tasks = useEditor((s) => s.tasks);

  return (
    <div className="cs-changes-panel">
      <div className="cs-changes-head">
        <div>
          <strong>变更单</strong>
          <small>AI 与外部 Agent 的修改先放在这里，由你确认后落笔</small>
        </div>
        <button type="button" className="cs-mini-btn is-quiet" onClick={() => setRightTab('ai')}>
          <Sparkles size={13} /> 找 AI 起草
        </button>
      </div>

      {pendingEdits.length === 0 ? (
        <div className="cs-changes-empty">
          <span className="cs-changes-empty-icon"><ClipboardCheck size={26} /></span>
          <h3>还没有待确认的变更</h3>
          <p>
            在「AI 搭档」里让它通读文稿、剪口播或改字幕；或者让外部 Agent 通过 MCP 接入。
            所有修改都会先变成一张可审阅、可撤销的变更单。
          </p>
          <button type="button" className="cs-ghost-btn is-small" onClick={() => setRightTab('ai')}>
            <Sparkles size={14} /> 打开 AI 搭档
          </button>
          {view !== 'stage' ? (
            <button type="button" className="cs-text-btn is-small" onClick={() => setView('stage')}>
              <Copy size={13} /> 去剪辑台手动精剪
            </button>
          ) : null}
          {tasks.length > 0 ? (
            <div className="cs-changes-tasks">
              {tasks.slice(-2).map((task) => (
                <div key={task.id} className="cs-task-row">
                  <span>{task.kind === 'asr' ? '本地转写' : '导出'}</span>
                  <b>{task.stage || task.status}</b>
                  {task.status === 'running' ? <em>{task.progress}%</em> : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="cs-change-list">
          {pendingEdits.map((item) => (
            <PendingCard key={item.sessionId} item={item} />
          ))}
        </div>
      )}
    </div>
  );
}