/**
 * 顶部链接输入栏 —— 应用主入口
 */
import { useState } from 'react';
import { Link2, Sparkles, Loader2, ClipboardPaste } from 'lucide-react';
import { Button } from './ui';

export function UrlBar({
  value,
  onChange,
  onSubmit,
  loading,
  onPasteFromClipboard,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  loading: boolean;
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
          placeholder="粘贴抖音链接：v.douyin.com/... 或 douyin.com/video/..."
          className="flex-1 bg-transparent text-[13px] text-fg placeholder:text-fg-subtle focus:outline-none"
          spellCheck={false}
        />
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
        解析
      </Button>
    </div>
  );
}
