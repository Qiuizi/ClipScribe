/**
 * AI 助手。创作建议和对话都只根据抖音作品文案生成，不读取本地音视频。
 */
import { useState } from 'react';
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
  { key: 'titles', label: '标题' },
  { key: 'hashtags', label: '话题' },
  { key: 'summary', label: '摘要' },
  { key: 'script', label: '脚本' },
] as const;

export function AiPanel({
  detail,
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
  const douyin = !!detail;
  const blocked = !douyin || !hasKey;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 gap-1 px-3 pt-3">
        {(
          [
            { key: 'suggest' as const, label: '创作建议' },
            { key: 'chat' as const, label: '对话' },
          ]
        ).map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setTab(item.key)}
            className={`h-7 flex-1 rounded-md text-[12.5px] ${tab === item.key ? 'bg-surface-3 text-fg' : 'text-fg-subtle'}`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {(!douyin || !hasKey) && (
        <div className="mx-3 mt-3 rounded-md bg-surface-2 px-3 py-2.5 text-[12.5px] leading-relaxed text-fg-muted">
          {!douyin && <p>仅抖音来源可用。创作建议和对话只根据抖音作品的标题和描述生成，不读取本地音视频。</p>}
          {!hasKey && <p className={douyin ? '' : 'mt-1.5'}>尚未配置 DeepSeek API Key。</p>}
          {!hasKey && (
            <Button size="sm" variant="quiet" className="mt-2 w-full" onClick={onOpenSettings}>
              去设置
            </Button>
          )}
        </div>
      )}

      {tab === 'suggest' ? (
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
          <div className="grid grid-cols-2 gap-1.5">
            {QUICK_ACTIONS.map((action) => (
              <Button
                key={action.key}
                size="sm"
                variant="quiet"
                disabled={blocked || generating}
                loading={generating}
                title={blocked ? '仅抖音来源可用，且需要 DeepSeek API Key' : '根据当前抖音作品的文案生成，不读取音频'}
                onClick={() => onGenerate(action.key)}
              >
                {action.label}
              </Button>
            ))}
          </div>

          {result && (
            <div className="fade-up space-y-3">
              {result.titles?.length ? (
                <ResultBlock title="标题候选">
                  <ul className="space-y-1.5">
                    {result.titles.map((title, i) => (
                      <li key={i}>
                        <button
                          type="button"
                          className="w-full rounded-md bg-surface-2 px-2 py-1.5 text-left text-[12.5px] leading-relaxed text-fg-muted"
                          onClick={() => void navigator.clipboard?.writeText(title)}
                          title="点击复制"
                        >
                          {title}
                        </button>
                      </li>
                    ))}
                  </ul>
                </ResultBlock>
              ) : null}
              {result.hashtags?.length ? (
                <ResultBlock title="话题标签">
                  <div className="flex flex-wrap gap-1.5">
                    {result.hashtags.map((tag, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => void navigator.clipboard?.writeText(`#${tag.replace(/^#/, '')}`)}
                        className="rounded-md bg-accent-soft px-2 py-0.5 text-[12px] text-accent"
                      >
                        #{tag.replace(/^#/, '')}
                      </button>
                    ))}
                  </div>
                </ResultBlock>
              ) : null}
              {result.summary ? (
                <ResultBlock title="内容摘要">
                  <p className="text-[12.5px] leading-relaxed text-fg-muted">{result.summary}</p>
                  {result.highlights?.length ? (
                    <ul className="mt-2 space-y-1">
                      {result.highlights.map((item, i) => (
                        <li key={i} className="text-[12.5px] text-fg-subtle">
                          · {item}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </ResultBlock>
              ) : null}
              {result.fullScript ? (
                <ResultBlock title="口播脚本">
                  <p className="text-[12.5px] leading-relaxed whitespace-pre-wrap text-fg-muted">{result.fullScript}</p>
                </ResultBlock>
              ) : null}
            </div>
          )}

          {!result && !generating && douyin && hasKey && (
            <p className="pt-4 text-center text-[12.5px] leading-relaxed text-fg-subtle">选择上面的一项，按当前抖音作品的文案生成</p>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
            {chatMessages.length === 0 && (
              <p className="pt-6 text-center text-[12.5px] text-fg-subtle">围绕当前抖音作品的文案提问。不读取音视频。</p>
            )}
            {chatMessages.map((message, i) => (
              <div
                key={i}
                className={`rounded-md px-2.5 py-2 text-[12.5px] leading-relaxed whitespace-pre-wrap ${
                  message.role === 'user' ? 'ml-8 bg-accent-soft text-fg' : 'mr-8 bg-surface-2 text-fg-muted'
                }`}
              >
                {message.content}
              </div>
            ))}
            {chatLoading && <div className="mr-8 h-8 rounded-md shimmer bg-surface-2" />}
          </div>
          <div className="shrink-0 space-y-2 border-t border-line p-3">
            <Textarea
              value={chatInput}
              onChange={onChatInput}
              rows={2}
              placeholder={douyin ? '例如：给这条作品写 3 个标题' : '仅抖音来源可用'}
            />
            <Button
              variant="primary"
              size="sm"
              className="w-full"
              disabled={!chatInput.trim() || blocked}
              loading={chatLoading}
              title={blocked ? '仅抖音来源可用，且需要 DeepSeek API Key' : '围绕当前抖音作品的文案回答'}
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
      <div className="mb-1.5 text-[12.5px] text-fg-subtle">{title}</div>
      {children}
    </div>
  );
}
