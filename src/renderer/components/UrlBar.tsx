/**
 * 抖音链接输入。空状态和标题栏「粘贴链接」弹层共用，导入逻辑不变。
 */
import { useState } from 'react';
import { Link2, ClipboardPaste } from 'lucide-react';

export function LinkField({
  value,
  onChange,
  onSubmit,
  loading,
  stageLabel,
  onPasteFromClipboard,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  loading: boolean;
  stageLabel?: string | null;
  onPasteFromClipboard: () => void;
  autoFocus?: boolean;
}) {
  const [focused, setFocused] = useState(false);

  return (
    <div>
      <div
        className={`flex h-10 items-center gap-2 rounded-md bg-surface-2 pr-1 pl-3 shadow-[inset_0_0_0_1px_var(--line-strong)] ${
          focused ? 'shadow-[inset_0_0_0_1px_var(--accent),0_0_0_3px_var(--accent-soft)]' : ''
        }`}
      >
        <Link2 size={16} className={focused ? 'text-accent' : 'text-fg-subtle'} aria-hidden />
        <input
          value={value}
          autoFocus={autoFocus}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onSubmit();
          }}
          placeholder="粘贴抖音分享链接或整段分享文案"
          className="min-w-0 flex-1 bg-transparent text-[13.5px] text-fg placeholder:text-fg-subtle focus:outline-none"
          spellCheck={false}
        />
        {stageLabel && loading && (
          <span className="shrink-0 rounded bg-accent-soft px-2 py-0.5 text-[11px] text-accent">{stageLabel}</span>
        )}
        <button
          type="button"
          onClick={onPasteFromClipboard}
          title="从剪贴板粘贴"
          className="rounded p-1.5 text-fg-subtle hover:bg-surface-3 hover:text-fg"
        >
          <ClipboardPaste size={15} aria-hidden />
        </button>
        <button
          type="button"
          onClick={onSubmit}
          disabled={loading}
          className="h-[30px] shrink-0 rounded-md bg-surface-3 px-3 text-[13px] font-medium text-fg shadow-[inset_0_0_0_1px_var(--line)] disabled:opacity-45"
        >
          导入
        </button>
      </div>
      <p className="mt-2 text-[12px] text-fg-subtle">抖音链接需要联网下载，图文作品不支持</p>
    </div>
  );
}
