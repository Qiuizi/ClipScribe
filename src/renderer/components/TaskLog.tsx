/**
 * 任务日志面板 —— 展示主进程任务流（下载/渲染/AI）
 */
import { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { Badge } from './ui';
import type { TaskState } from '@shared/ipc';

export function TaskLog() {
  const [tasks, setTasks] = useState<TaskState[]>([]);

  useEffect(() => {
    let alive = true;
    const pull = async () => {
      try {
        const list = await window.api.tasks.list();
        if (alive) setTasks(list);
      } catch {
        /* ignore */
      }
    };
    void pull();
    const timer = window.setInterval(pull, 1500);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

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
            {t.status === 'failed' && <XCircle size={11} className="text-danger" />}
            <span className="font-mono text-[10px] uppercase text-fg-subtle">{t.kind}</span>
            <Badge tone={t.status === 'failed' ? 'danger' : t.status === 'success' ? 'success' : 'brand'}>
              {t.status}
            </Badge>
          </div>
          <div className="mt-0.5 truncate text-[11px] text-fg-muted" title={t.message}>
            {t.message || '—'}
          </div>
          {t.status === 'running' && (
            <div className="mt-1.5 h-0.5 overflow-hidden rounded-full bg-surface-3">
              <div className="h-full bg-brand transition-[width]" style={{ width: `${t.progress}%` }} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
