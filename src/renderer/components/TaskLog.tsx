/**
 * 任务列表。状态用中文，和底部状态栏共用同一份任务。
 */
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import type { TaskState } from '@shared/ipc';
import { useApp } from '../store';

export const TASK_STATUS_LABEL: Record<TaskState['status'], string> = {
  pending: '等待中',
  running: '进行中',
  success: '完成',
  failed: '失败',
  cancelled: '已取消',
};

export const TASK_KIND_LABEL: Record<TaskState['kind'], string> = {
  parse: '解析',
  download: '下载',
  render: '导出',
  ai: 'AI',
  asr: '转写',
};

export function TaskLog() {
  const tasks = useApp((s) => s.tasks);

  if (tasks.length === 0) {
    return <p className="p-4 text-center text-[12.5px] text-fg-subtle">还没有任务</p>;
  }

  return (
    <div className="space-y-1.5 p-2.5">
      {tasks.slice(0, 30).map((t) => (
        <div key={t.id} className="rounded-md bg-surface-2 px-2.5 py-1.5 shadow-[inset_0_0_0_1px_var(--line)]">
          <div className="flex items-center gap-1.5">
            {t.status === 'running' && <Loader2 size={11} className="animate-spin text-accent" aria-hidden />}
            {t.status === 'success' && <CheckCircle2 size={11} className="text-ok" aria-hidden />}
            {(t.status === 'failed' || t.status === 'cancelled') && <XCircle size={11} className="text-danger" aria-hidden />}
            <span className="text-[12px] text-fg-subtle">{TASK_KIND_LABEL[t.kind]}</span>
            <span
              className={`text-[12px] ${
                t.status === 'failed' || t.status === 'cancelled' ? 'text-danger' : t.status === 'success' ? 'text-ok' : 'text-fg-muted'
              }`}
            >
              {TASK_STATUS_LABEL[t.status]}
            </span>
            {t.status === 'running' && t.progressKnown && (
              <span className="tnum ml-auto text-[12px] text-fg-muted">{Math.round(t.progress)}%</span>
            )}
          </div>
          <div className="mt-0.5 truncate text-[12.5px] text-fg-muted" title={t.message}>
            {t.message || t.stage || '—'}
          </div>
          {t.status === 'running' && (
            <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-3">
              {t.progressKnown ? (
                <div className="h-full bg-accent" style={{ width: `${t.progress}%` }} />
              ) : (
                <div className="h-full w-full shimmer bg-accent" />
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
