/**
 * 「AI 建议删句」确认框：列出模型建议删掉的句子，用户勾选确认后才会剪。
 */
import { useEffect, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import type { AiCutSuggestionDto, SubtitleCueDto } from '@shared/ipc';
import { Button } from './ui';
import { fmtTimeDec } from './VideoPlayer';

export function CutSuggestionsDialog({
  suggestions,
  cues,
  onClose,
  onConfirm,
}: {
  suggestions: AiCutSuggestionDto[];
  cues: SubtitleCueDto[];
  onClose: () => void;
  /** 确认删除的字幕序号（从 1 开始） */
  onConfirm: (indexes: number[]) => void;
}) {
  const [picked, setPicked] = useState<Set<number>>(() => new Set(suggestions.map((x) => x.index)));

  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [onClose]);

  const total = suggestions.reduce((sum, x) => {
    const c = cues[x.index - 1];
    return picked.has(x.index) && c ? sum + (c.end - c.start) : sum;
  }, 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6 backdrop-blur-[2px]">
      <div role="dialog" aria-label="AI 建议删除的句子" className="fade-up flex max-h-[80vh] w-full max-w-[560px] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-2xl">
        <header className="flex items-center gap-2 border-b border-line px-4 py-3">
          <Sparkles size={15} className="text-accent" aria-hidden />
          <h2 className="text-[13.5px] font-semibold">AI 建议删除 {suggestions.length} 句</h2>
          <span className="text-[12px] text-fg-subtle">确认后才会剪，可撤销</span>
          <button type="button" onClick={onClose} className="ml-auto rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg" aria-label="关闭">
            <X size={15} />
          </button>
        </header>
        <ul className="min-h-0 flex-1 overflow-y-auto py-1">
          {suggestions.map((x) => {
            const c = cues[x.index - 1];
            if (!c) return null;
            return (
              <li key={x.index}>
                <label className="flex cursor-pointer items-start gap-2.5 px-4 py-2 hover:bg-surface-2">
                  <input
                    type="checkbox"
                    className="mt-1 accent-[var(--accent)]"
                    checked={picked.has(x.index)}
                    aria-label={`删除第 ${x.index} 句`}
                    onChange={(e) =>
                      setPicked((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(x.index);
                        else next.delete(x.index);
                        return next;
                      })
                    }
                  />
                  <span className="tnum w-[58px] shrink-0 pt-0.5 text-[11.5px] text-fg-subtle">{fmtTimeDec(c.start)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] leading-relaxed text-fg">{c.text}</span>
                    {x.reason && <span className="block text-[11.5px] text-accent">{x.reason}</span>}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        <footer className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">
          <span className="mr-auto text-[12px] text-fg-subtle">
            将剪掉约 <span className="tnum">{total.toFixed(1)}</span> 秒
          </span>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" disabled={!picked.size} onClick={() => onConfirm([...picked].sort((a, b) => a - b))}>
            删除选中的 {picked.size} 句
          </Button>
        </footer>
      </div>
    </div>
  );
}
