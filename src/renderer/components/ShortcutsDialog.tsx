/**
 * 快捷键一览。内容来自 @shared/shortcuts —— 和键盘处理代码用的是同一份注册表。
 */
import { useEffect } from 'react';
import { X } from 'lucide-react';
import { POINTER_HINTS, shortcutGroups } from '@shared/shortcuts';

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/55 p-6" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="快捷键一览" data-testid="shortcuts-dialog" className="w-full max-w-[640px] rounded-lg bg-surface text-fg shadow-[0_24px_80px_rgba(0,0,0,.5),inset_0_0_0_1px_var(--line-strong)]">
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 className="text-[15px] font-semibold">快捷键</h2>
          <button type="button" onClick={onClose} aria-label="关闭" className="grid h-7 w-7 place-items-center rounded-md text-fg-muted hover:bg-surface-2">
            <X size={16} aria-hidden />
          </button>
        </div>
        <div className="grid max-h-[70vh] grid-cols-2 gap-x-8 gap-y-5 overflow-auto px-5 py-4">
          {shortcutGroups().map(({ group, items }) => (
            <section key={group}>
              <h3 className="mb-2 text-[12px] font-semibold text-fg-subtle">{group}</h3>
              <ul className="space-y-1.5 text-[13px]">
                {items.map((it) => (
                  <li key={it.id} className="flex items-baseline justify-between gap-3" data-shortcut={it.id}>
                    <span className="text-fg-muted">{it.label}</span>
                    <span className="flex shrink-0 gap-1">
                      {it.keys.map((k) => (
                        <kbd key={k} className="kbd">
                          {k}
                        </kbd>
                      ))}
                    </span>
                  </li>
                ))}
                {group === '时间轴' &&
                  POINTER_HINTS.map((h) => (
                    <li key={h.keys} className="flex items-baseline justify-between gap-3">
                      <span className="text-fg-muted">{h.label}</span>
                      <kbd className="kbd">{h.keys}</kbd>
                    </li>
                  ))}
              </ul>
            </section>
          ))}
        </div>
        <div className="border-t border-line px-5 py-2.5 text-[12px] text-fg-subtle">按 ? 或 Esc 关闭。在输入框里打字时不会触发这些快捷键。</div>
      </div>
    </div>
  );
}
