/**
 * 任务状态管理 —— 主进程维护，渲染进程只读订阅
 */
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { TaskState } from '../../shared/ipc.js';

class TaskManager extends EventEmitter {
  private tasks = new Map<string, TaskState>();

  create(
    kind: TaskState['kind'],
    message = '',
    opts?: { progressKnown?: boolean; stage?: string }
  ): TaskState {
    const t: TaskState = {
      id: randomUUID(),
      kind,
      status: 'running',
      progress: 0,
      progressKnown: opts?.progressKnown ?? false,
      stage: opts?.stage,
      message,
      startedAt: Date.now(),
    };
    this.tasks.set(t.id, t);
    this.emitUpdate(t);
    return t;
  }

  update(id: string, patch: Partial<TaskState>): void {
    const t = this.tasks.get(id);
    if (!t) return;
    Object.assign(t, patch);
    this.emitUpdate(t);
  }

  progress(
    id: string,
    progress: number,
    message?: string,
    opts?: { progressKnown?: boolean; stage?: string }
  ): void {
    this.update(id, {
      progress,
      ...(message !== undefined ? { message } : {}),
      ...(opts?.progressKnown !== undefined ? { progressKnown: opts.progressKnown } : {}),
      ...(opts?.stage !== undefined ? { stage: opts.stage } : {}),
    });
  }

  succeed(id: string, message?: string): void {
    this.update(id, {
      status: 'success',
      progress: 100,
      progressKnown: true,
      endedAt: Date.now(),
      ...(message !== undefined ? { message } : {}),
    });
  }

  fail(id: string, error: string): void {
    this.update(id, {
      status: 'failed',
      progressKnown: false,
      endedAt: Date.now(),
      message: error,
    });
  }

  list(): TaskState[] {
    return [...this.tasks.values()].sort((a, b) => b.startedAt - a.startedAt);
  }

  private emitUpdate(t: TaskState): void {
    this.emit('update', { ...t });
  }
}

export const taskManager = new TaskManager();
