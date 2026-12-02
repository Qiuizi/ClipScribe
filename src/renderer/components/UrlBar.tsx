/**
 * 顶部链接输入栏 —— 支持抖音链接或整段分享文案一次导入
 */
import { useState } from 'react';
import { Link2, Sparkles, ClipboardPaste } from 'lucide-react';
import { Button } from './ui';

export function UrlBar({
  value,
  onChange,
  onSubmit,
  loading,
  stageLabel,
  onPasteFromClipboard,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  loading: boolean;
  stageLabel?: string | null;
  onPasteFromClipboard: () => void;
}) {
  const [focused, setFocused] = useState(false);

  return (
    <div className="flex items-center gap-2">
      <div
        className={`group relative flex h-11 flex-1 items-center gap-2.5 rounded-xl border bg-bg/50 px-3.5 transition-all ${
          focused ? 'border-brand shadow-[0_0_0_3px_var(--color-brand-soft)]' : 'border-border'
        }`}
      >
        <Link2 size={16} className={focused ? 'text-brand' : 'text-fg-subtle'} />
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onSubmit();
          }}
          placeholder="粘贴抖音链接或整段分享文案：v.douyin.com/... 或 douyin.com/video/..."
          className="flex-1 bg-transparent text-[13px] text-fg placeholder:text-fg-subtle focus:outline-none"
          spellCheck={false}
        />
        {stageLabel && loading && (
          <span className="shrink-0 rounded bg-brand/15 px-2 py-0.5 text-[11px] text-brand">{stageLabel}</span>
        )}
        <button
          type="button"
          onClick={onPasteFromClipboard}
          title="从剪贴板粘贴"
          className="rounded-md p-1.5 text-fg-subtle transition-colors hover:bg-surface-3 hover:text-fg"
        >
          <ClipboardPaste size={15} />
        </button>
      </div>

      <Button variant="primary" onClick={onSubmit} loading={loading} icon={<Sparkles size={15} />}>
        导入
      </Button>
    </div>
  );
}
