/**
 * 任务状态管理 —— 主进程维护，渲染进程只读订阅
 */
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { TaskState } from '../../shared/ipc.js';

class TaskManager extends EventEmitter {
  private tasks = new Map<string, TaskState>();

  create(kind: TaskState['kind'], message = ''): TaskState {
    const t: TaskState = {
      id: randomUUID(),
      kind,
      status: 'running',
      progress: 0,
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

  progress(id: string, progress: number, message?: string): void {
    this.update(id, { progress, ...(message ? { message } : {}) });
  }

  succeed(id: string, message?: string): void {
    this.update(id, { status: 'success', progress: 100, endedAt: Date.now(), ...(message ? { message } : {}) });
  }

  fail(id: string, error: string): void {
    this.update(id, { status: 'failed', endedAt: Date.now(), message: error });
  }

  list(): TaskState[] {
    return [...this.tasks.values()].sort((a, b) => b.startedAt - a.startedAt);
  }

  private emitUpdate(t: TaskState): void {
    this.emit('update', t);
  }
}

export const taskManager = new TaskManager();
