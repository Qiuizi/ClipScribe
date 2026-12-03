/**
 * 设置弹窗
 */
import { useEffect, useState } from 'react';
import { Check, FolderOpen, Search, X } from 'lucide-react';
import { Button, Field, Input, Select } from './ui';
import type { AppSettings } from '@shared/ipc';

const AI_PRESETS = [
  { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
  { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { label: 'Moonshot', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  { label: '本机 Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b' },
];

export function SettingsDialog({
  settings,
  onClose,
  onSave,
  onPickDir,
  onDetectFfmpeg,
  onTestAi,
  focusSection,
}: {
  settings: AppSettings;
  onClose: () => void;
  onSave: (patch: Partial<AppSettings>) => Promise<void>;
  onPickDir: () => Promise<string | null>;
  onDetectFfmpeg: () => Promise<{ path: string; source: string } | null>;
  onTestAi: () => Promise<{ ok: boolean; message: string }>;
  focusSection?: 'ai' | null;
}) {
  const [asrEngine, setAsrEngine] = useState(settings.asrEngine);
  const [pythonPath, setPythonPath] = useState(settings.pythonPath);
  const [modelPath, setModelPath] = useState(settings.modelPath);
  const [apiKey, setApiKey] = useState(settings.ai.apiKey);
  const [baseUrl, setBaseUrl] = useState(settings.ai.baseUrl);
  const [model, setModel] = useState(settings.ai.model);
  const [temperature, setTemperature] = useState(settings.ai.temperature);
  const [outputDir, setOutputDir] = useState(settings.outputDir);
  const [ffmpegPath, setFfmpegPath] = useState(settings.ffmpegPath);
  const [engine, setEngine] = useState(settings.browserEngine);
  const [checkUpdates, setCheckUpdates] = useState(settings.checkUpdates !== false);
  const [aiStatus, setAiStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [ffmpegStatus, setFfmpegStatus] = useState<string | null>(null);

  useEffect(() => {
    if (focusSection === 'ai') document.getElementById('settings-ai')?.scrollIntoView({ block: 'start' });
  }, [focusSection]);

  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [onClose]);

  const save = async () => {
    await onSave({
      ai: { ...settings.ai, apiKey, baseUrl, model, temperature },
      asrEngine, pythonPath, modelPath,
      outputDir,
      ffmpegPath,
      browserEngine: engine,
      checkUpdates,
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-6 backdrop-blur-[2px]">
      <div className="fade-up flex max-h-[86vh] w-full max-w-[560px] flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl">
        <header className="flex items-center justify-between border-b border-border px-4 py-3">
          <h2 className="text-[13px] font-semibold">设置</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-fg-subtle transition-colors hover:bg-surface-3 hover:text-fg"
            aria-label="关闭"
          >
            <X size={16} />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto p-4">
          <section className="space-y-2.5">
            <Field label="转写引擎">
              <Select value={asrEngine} onChange={setAsrEngine} options={[
                { value: 'cpp', label: 'whisper.cpp · 内置引擎' }, { value: 'faster', label: 'Faster-Whisper · 本地 Python' }]} />
            </Field>
            {asrEngine === 'faster' && <>
              <Field label="Python 可执行文件"><Input value={pythonPath} onChange={setPythonPath} placeholder="Python 环境中的 python.exe" /></Field>
              <Field label="本地模型目录"><Input value={modelPath} onChange={setModelPath} placeholder="包含 model.bin 的文件夹" /></Field>
            </>}
          </section>
          <section id="settings-ai" className="space-y-2.5">
            <h3 className="text-[12px] font-medium text-fg-subtle">AI 模型（OpenAI 兼容接口）</h3>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="常用接口">
              {AI_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className={`rounded-md border px-2 py-1 text-[11.5px] ${baseUrl === p.baseUrl ? 'border-accent text-fg' : 'border-line text-fg-muted hover:text-fg'}`}
                  onClick={() => {
                    setBaseUrl(p.baseUrl);
                    setModel(p.model);
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <Field label="API Key" hint="只存在这台电脑上，用 Windows 账户加密">
              <Input value={apiKey} onChange={setApiKey} type="password" placeholder="sk-...（本机 Ollama / LM Studio 可留空）" mono ariaLabel="API Key" />
            </Field>
            <div className="grid grid-cols-2 gap-2.5">
              <Field label="Base URL">
                <Input value={baseUrl} onChange={setBaseUrl} placeholder="https://api.deepseek.com" mono ariaLabel="Base URL" />
              </Field>
              <Field label="模型">
                <Input value={model} onChange={setModel} placeholder="deepseek-chat" mono ariaLabel="模型名" />
              </Field>
            </div>
            <Field label={`温度 ${temperature}`}>
              <input
                type="range"
                min={0}
                max={1.5}
                step={0.1}
                value={temperature}
                onChange={(e) => setTemperature(Number(e.target.value))}
                className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-surface-3 accent-brand"
              />
            </Field>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                icon={<Search size={13} />}
                onClick={async () => {
                  const r = await onTestAi();
                  setAiStatus(r);
                }}
              >
                测试连接
              </Button>
              {aiStatus && (
                <span className={`text-[11px] ${aiStatus.ok ? 'text-success' : 'text-danger'}`}>{aiStatus.message}</span>
              )}
            </div>
          </section>

          <section className="space-y-2.5 border-t border-border pt-4">
            <h3 className="text-[11px] font-medium uppercase tracking-wider text-fg-subtle">下载与输出</h3>
            <Field label="输出目录">
              <div className="flex gap-2">
                <Input value={outputDir} onChange={setOutputDir} placeholder="默认：下载/ClipScribe" />
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<FolderOpen size={13} />}
                  onClick={async () => {
                    const d = await onPickDir();
                    if (d) setOutputDir(d);
                  }}
                >
                  选择
                </Button>
              </div>
            </Field>
          </section>

          <section className="space-y-2.5 border-t border-border pt-4">
            <h3 className="text-[11px] font-medium uppercase tracking-wider text-fg-subtle">运行时</h3>
            <Field label="浏览器引擎" hint="抖音接口需真实浏览器环境">
              <Select
                value={engine}
                onChange={setEngine}
                options={[
                  { value: 'auto', label: '自动（优先内置 Chromium）' },
                  { value: 'electron', label: '仅内置 Chromium' },
                  { value: 'chrome', label: '仅系统 Chrome / Edge' },
                ]}
              />
            </Field>
            <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
              <input type="checkbox" data-testid="settings-check-updates" checked={checkUpdates} onChange={(e) => setCheckUpdates(e.target.checked)} className="mt-0.5 accent-[var(--accent)]" />
              <span>
                <span className="text-fg">启动时检查新版本</span>
                <span className="block text-[12px] text-fg-subtle">只查 GitHub Releases 上有没有更新并提示，不会自动下载或安装；联网失败时不打扰。</span>
              </span>
            </label>
            <Field label="FFmpeg 路径" hint="留空则自动检测">
              <div className="flex gap-2">
                <Input value={ffmpegPath} onChange={setFfmpegPath} placeholder="自动检测" mono />
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Search size={13} />}
                  onClick={async () => {
                    const r = await onDetectFfmpeg();
                    setFfmpegStatus(r ? `已找到：${r.path}` : '未检测到 ffmpeg');
                    if (r) setFfmpegPath(r.path);
                  }}
                >
                  检测
                </Button>
              </div>
            </Field>
            {ffmpegStatus && (
              <p className="flex items-center gap-1.5 text-[11px] text-fg-subtle">
                <Check size={12} className="text-success" />
                {ffmpegStatus}
              </p>
            )}
          </section>
        </div>

        <footer className="flex justify-end gap-2 border-t border-border bg-surface-2/40 px-4 py-3">
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" onClick={save}>
            保存
          </Button>
        </footer>
      </div>
    </div>
  );
}
