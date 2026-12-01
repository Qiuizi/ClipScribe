import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppSettings, AsrTranscribeDto } from '../../shared/ipc.js';

type Pending = {
  id: string;
  resolve: (value: AsrTranscribeDto) => void;
  reject: (error: Error) => void;
  progress: (message: string) => void;
};

/** A single model stays warm between jobs. Each child owns its listeners. */
export class FasterWorker {
  private child?: ChildProcessWithoutNullStreams;
  private configKey = '';
  private pending?: Pending;

  close(): void {
    const child = this.child;
    this.child = undefined;
    this.pending?.reject(new Error('转写已取消'));
    this.pending = undefined;
    child?.kill();
  }

  private open(script: string, cfg: AppSettings) {
    const key = JSON.stringify([cfg.pythonPath, cfg.modelPath]);
    if (this.child && this.configKey === key) return this.child;
    this.close();
    if (!cfg.pythonPath || !fs.existsSync(cfg.pythonPath)) throw new Error('请在设置中指定 Python 可执行文件');
    if (!fs.existsSync(path.join(cfg.modelPath, 'model.bin'))) throw new Error('本地模型目录缺少 model.bin');
    const child = spawn(cfg.pythonPath, ['-u', script, '--model-path', cfg.modelPath], {
      windowsHide: true, stdio: 'pipe', env: { ...process.env, PYTHONUTF8: '1' },
    });
    this.child = child;
    this.configKey = key;
    let diagnostics = '';
    child.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-500); });
    const failed = (reason: string) => {
      if (child !== this.child) return;
      this.child = undefined;
      this.pending?.reject(new Error(reason));
      this.pending = undefined;
      child.kill();
    };
    child.on('error', error => failed(error.message));
    child.stdin.on('error', error => failed(error.message));
    child.once('close', code => failed(`转写进程已退出 (${code}) ${diagnostics}`));
    createInterface({ input: child.stdout }).on('line', line => {
      const job = this.pending;
      if (!job || this.child !== child) return;
      try {
        const msg = JSON.parse(line);
        if (msg.job_id !== job.id) return;
        if (msg.type === 'status') job.progress(msg.status === 'loading_model' ? '加载模型中' : '识别中');
        if (msg.type === 'segment') job.progress('已识别 ' + (Number(msg.index) + 1) + ' 段');
        if (msg.type === 'complete') {
          const segments = msg.segments.map((s: { start: number; end: number; text: string }, i: number) =>
            ({ index: i + 1, start: s.start, end: s.end, text: s.text }));
          this.pending = undefined;
          job.resolve({ language: msg.detected_language, segments });
        } else if (msg.type === 'error' || msg.type === 'cancelled') {
          this.pending = undefined;
          job.reject(new Error(msg.message || '转写已取消'));
        }
      } catch {
        failed('转写进程返回的数据格式错误');
      }
    });
    return child;
  }

  async transcribe(script: string, cfg: AppSettings, file: string, language: string,
      progress: (message: string) => void): Promise<AsrTranscribeDto> {
    if (this.pending) throw new Error('已有转写任务正在执行');
    const child = this.open(script, cfg);
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      this.pending = { id, resolve, reject, progress };
      child.stdin.write(JSON.stringify({ command: 'transcribe', job_id: id, path: file, language }) + '\n');
    });
  }
}
