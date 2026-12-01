/**
 * AI 助手面板 —— DeepSeek 驱动的创作辅助
 */
import { useState } from 'react';
import { Hash, ListTree, Sparkles, Tag, Wand2, MessageSquare } from 'lucide-react';
import { Button, Textarea } from './ui';

export interface AiSuggestion {
  titles?: string[];
  hashtags?: string[];
  summary?: string;
  highlights?: string[];
  hook?: string;
  points?: string[];
  ending?: string;
  fullScript?: string;
}

const QUICK_ACTIONS = [
  { key: 'titles', label: '标题', icon: <Tag size={13} /> },
  { key: 'hashtags', label: '话题', icon: <Hash size={13} /> },
  { key: 'summary', label: '摘要', icon: <ListTree size={13} /> },
  { key: 'script', label: '脚本', icon: <Wand2 size={13} /> },
] as const;

export function AiPanel({
  detail,
  desc,
  duration,
  onGenerate,
  generating,
  result,
  onChat,
  chatMessages,
  chatInput,
  onChatInput,
  chatLoading,
  hasKey,
  onOpenSettings,
}: {
  detail: { desc: string; author: string; awemeId: string } | null;
  desc: string;
  duration: number;
  onGenerate: (task: string) => void;
  generating: boolean;
  result: AiSuggestion | null;
  onChat: () => void;
  chatMessages: { role: string; content: string }[];
  chatInput: string;
  onChatInput: (v: string) => void;
  chatLoading: boolean;
  hasKey: boolean;
  onOpenSettings: () => void;
}) {
  const [tab, setTab] = useState<'suggest' | 'chat'>('suggest');

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 gap-1 border-b border-border px-2 py-1.5">
        {[
          { key: 'suggest' as const, label: '创作建议', icon: <Sparkles size={13} /> },
          { key: 'chat' as const, label: '对话', icon: <MessageSquare size={13} /> },
        ].map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`btn-base h-7 flex-1 text-xs ${tab === t.key ? 'bg-surface-3 text-fg' : 'text-fg-subtle hover:text-fg-muted'}`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {!hasKey && (
        <div className="m-3 rounded-lg border border-warn/30 bg-warn/8 p-2.5">
          <p className="text-[11px] leading-relaxed text-warn">尚未配置 DeepSeek API Key，AI 功能不可用。</p>
          <Button size="sm" variant="secondary" className="mt-2 w-full" onClick={onOpenSettings}>
            去设置
          </Button>
        </div>
      )}

      {tab === 'suggest' ? (
        <div className="flex-1 space-y-3 overflow-y-auto p-3">
          <div className="grid grid-cols-2 gap-1.5">
            {QUICK_ACTIONS.map((a) => (
              <Button
                key={a.key}
                size="sm"
                variant="secondary"
                icon={a.icon}
                disabled={!hasKey || !detail || generating}
                loading={generating}
                onClick={() => onGenerate(a.key)}
              >
                {a.label}
              </Button>
            ))}
          </div>

          {result && (
            <div className="fade-up space-y-3">
              {result.titles?.length ? (
                <ResultBlock title="标题候选">
                  <ul className="space-y-1.5">
                    {result.titles.map((t, i) => (
                      <li
                        key={i}
                        className="cursor-pointer rounded-md border border-border bg-surface-2 px-2 py-1.5 text-[12px] leading-relaxed text-fg-muted transition-colors hover:border-brand/40 hover:text-fg"
                        onClick={() => navigator.clipboard?.writeText(t)}
                        title="点击复制"
                      >
                        {t}
                      </li>
                    ))}
                  </ul>
                </ResultBlock>
              ) : null}

              {result.hashtags?.length ? (
                <ResultBlock title="话题标签">
                  <div className="flex flex-wrap gap-1.5">
                    {result.hashtags.map((h, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => navigator.clipboard?.writeText(`#${h.replace(/^#/, '')}`)}
                        className="rounded-md bg-brand/12 px-2 py-0.5 text-[11px] text-brand transition-colors hover:bg-brand/20"
                      >
                        #{h.replace(/^#/, '')}
                      </button>
                    ))}
                  </div>
                </ResultBlock>
              ) : null}

              {result.summary ? (
                <ResultBlock title="内容摘要">
                  <p className="text-[12px] leading-relaxed text-fg-muted">{result.summary}</p>
                  {result.highlights?.length ? (
                    <ul className="mt-2 space-y-1">
                      {result.highlights.map((h, i) => (
                        <li key={i} className="text-[12px] text-fg-subtle">
                          · {h}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </ResultBlock>
              ) : null}

              {result.fullScript ? (
                <ResultBlock title="口播脚本">
                  <p className="whitespace-pre-wrap text-[12px] leading-relaxed text-fg-muted">{result.fullScript}</p>
                </ResultBlock>
              ) : null}
            </div>
          )}

          {!result && !generating && (
            <p className="pt-4 text-center text-[11px] leading-relaxed text-fg-subtle">
              {detail ? '选择上方能力，基于当前视频生成内容' : '先解析一个抖音链接'}
            </p>
          )}
        </div>
      ) : (
        <div className="flex flex-1 flex-col">
          <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
            {chatMessages.length === 0 && (
              <p className="pt-6 text-center text-[11px] text-fg-subtle">
                让 DeepSeek 基于当前视频给出建议
              </p>
            )}
            {chatMessages.map((m, i) => (
              <div
                key={i}
                className={`rounded-lg px-2.5 py-2 text-[12px] leading-relaxed whitespace-pre-wrap ${
                  m.role === 'user'
                    ? 'ml-8 bg-brand/12 text-fg'
                    : 'mr-8 bg-surface-2 text-fg-muted'
                }`}
              >
                {m.content}
              </div>
            ))}
            {chatLoading && <div className="mr-8 h-8 rounded-lg shimmer" />}
          </div>
          <div className="shrink-0 space-y-2 border-t border-border p-3">
            <Textarea
              value={chatInput}
              onChange={onChatInput}
              rows={2}
              placeholder="例如：给这条视频写 3 条小红书风格的标题"
            />
            <Button
              variant="primary"
              size="sm"
              className="w-full"
              disabled={!chatInput.trim() || !hasKey}
              loading={chatLoading}
              onClick={onChat}
            >
              发送
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function ResultBlock({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 text-[10px] font-medium uppercase tracking-wider text-fg-subtle">{title}</div>
      {children}
    </div>
  );
}
