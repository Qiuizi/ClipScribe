/**
 * 任务日志面板 —— 与底部任务栏共用同一份主进程任务状态
 */
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { Badge } from './ui';
import { useApp } from '../store';

export function TaskLog() {
  const tasks = useApp((s) => s.tasks);

  if (tasks.length === 0) {
    return <p className="p-4 text-center text-[11px] text-fg-subtle">暂无任务</p>;
  }

  return (
    <div className="space-y-1.5 p-2.5">
      {tasks.slice(0, 30).map((t) => (
        <div key={t.id} className="rounded-lg border border-border bg-surface-2 px-2.5 py-1.5">
          <div className="flex items-center gap-1.5">
            {t.status === 'running' && <Loader2 size={11} className="animate-spin text-brand" />}
            {t.status === 'success' && <CheckCircle2 size={11} className="text-success" />}
            {(t.status === 'failed' || t.status === 'cancelled') && <XCircle size={11} className="text-danger" />}
            <span className="font-mono text-[10px] uppercase text-fg-subtle">{t.kind}</span>
            <Badge
              tone={
                t.status === 'failed'
                  ? 'danger'
                  : t.status === 'cancelled'
                    ? 'warn'
                    : t.status === 'success'
                      ? 'success'
                      : 'brand'
              }
            >
              {t.status}
            </Badge>
            {t.status === 'running' && t.progressKnown && (
              <span className="ml-auto font-mono text-[10px] text-fg-muted">{Math.round(t.progress)}%</span>
            )}
          </div>
          <div className="mt-0.5 truncate text-[11px] text-fg-muted" title={t.message}>
            {t.message || t.stage || '—'}
          </div>
          {t.status === 'running' && (
            <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-3">
              {t.progressKnown ? (
                <div className="h-full bg-brand transition-[width]" style={{ width: `${t.progress}%` }} />
              ) : (
                <div className="h-full w-full shimmer" />
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
