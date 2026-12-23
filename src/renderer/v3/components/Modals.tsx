import { useEffect, useMemo, useState } from 'react';
import {
  Bot,
  Captions,
  Check,
  CircleAlert,
  CircleCheck,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  KeyRound,
  LoaderCircle,
  LocateFixed,
  Plug,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  exportBounds,
  fmtTime,
  type AppSettings,
  type McpStatus,
} from '../types';
import { useEditor, type SettingsTab } from '../store';
import { gw, mcpStatus, pickPath } from '../api';
import { Modal, Segmented } from './ui';

function CopyButton({ text, label, onCopied }: { text: string; label?: string; onCopied: (ok: boolean) => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={`cs-mini-btn ${copied ? 'is-copied' : ''}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          onCopied(true);
          window.setTimeout(() => setCopied(false), 1600);
        } catch {
          onCopied(false);
        }
      }}
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
      {copied ? '已复制' : label ?? '复制'}
    </button>
  );
}

export function SettingsModal() {
  const open = useEditor((s) => s.settingsOpen);
  const setOpen = useEditor((s) => s.setSettingsOpen);
  const notify = useEditor((s) => s.notify);
  const refreshAiStatus = useEditor((s) => s.refreshAiStatus);
  const diagnostics = useEditor((s) => s.diagnostics);
  const diagnosticsLoading = useEditor((s) => s.diagnosticsLoading);
  const refreshDiagnostics = useEditor((s) => s.refreshDiagnostics);
  const tab = useEditor((s) => s.settingsTab);
  const setTab = useEditor((s) => s.setSettingsTab);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [temperature, setTemperature] = useState(0.3);
  const [maxTokens, setMaxTokens] = useState(2048);
  const [modelPath, setModelPath] = useState('');
  const [ffmpegPath, setFfmpegPath] = useState('');
  const [outputDir, setOutputDir] = useState('');
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [mcp, setMcp] = useState<McpStatus | null>(null);
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [mcpLoading, setMcpLoading] = useState(false);
  const [showToken, setShowToken] = useState(false);

  const loadSettings = async () => {
    setLoading(true);
    const res = await gw<AppSettings>('settings.get');
    setLoading(false);
    if (!res.ok) {
      notify('error', `读取设置失败：${res.error.message}`);
      return;
    }
    const s = res.data;
    setSettings(s);
    setBaseUrl(s.ai?.baseUrl ?? '');
    setModel(s.ai?.model ?? '');
    setTemperature(typeof s.ai?.temperature === 'number' ? s.ai.temperature : 0.3);
    setMaxTokens(typeof s.ai?.maxTokens === 'number' ? s.ai.maxTokens : 2048);
    setModelPath(s.modelPath ?? s.model ?? '');
    setFfmpegPath(s.ffmpegPath ?? '');
    setOutputDir(s.outputDir ?? s.folder ?? '');
    setApiKey('');
  };

  const loadMcp = async () => {
    setMcpLoading(true);
    setMcpError(null);
    const res = await mcpStatus();
    setMcpLoading(false);
    if (res.ok) setMcp(res.data);
    else {
      setMcp(null);
      setMcpError(res.error.message + (res.error.hint ? ` · ${res.error.hint}` : ''));
    }
  };

  useEffect(() => {
    if (!open) return;
    setSavedNote(null);
    void loadSettings();
    void loadMcp();
    void refreshDiagnostics();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const saveAi = async () => {
    if (!baseUrl.trim() || !model.trim()) {
      notify('error', '请填写接口地址和模型名称');
      return;
    }
    setSaving(true);
    const aiPatch: Record<string, unknown> = {
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      temperature: Math.max(0, Math.min(2, Number(temperature) || 0)),
      maxTokens: Math.max(256, Math.min(8192, Math.round(Number(maxTokens) || 2048))),
    };
    if (apiKey.trim()) aiPatch.apiKey = apiKey.trim();
    const res = await gw<AppSettings>('settings.update', { patch: { ai: aiPatch } });
    setSaving(false);
    if (!res.ok) {
      notify('error', `保存失败：${res.error.message}${res.error.hint ? ` · ${res.error.hint}` : ''}`);
      return;
    }
    setSavedNote('AI 接口已保存，密钥已写入系统凭据库（不会写入设置文件）。');
    await loadSettings();
    await refreshAiStatus();
  };

  const clearKey = async () => {
    setSaving(true);
    const res = await gw('settings.update', { patch: { ai: { apiKey: '' } } });
    setSaving(false);
    if (!res.ok) {
      notify('error', `清除密钥失败：${res.error.message}`);
      return;
    }
    setSavedNote('已从系统凭据库清除 AI 密钥。');
    await loadSettings();
    await refreshAiStatus();
  };

  const saveLocal = async () => {
    setSaving(true);
    const res = await gw('settings.update', {
      patch: { modelPath: modelPath.trim(), outputDir: outputDir.trim(), ffmpegPath: ffmpegPath.trim() },
    });
    setSaving(false);
    if (!res.ok) {
      notify('error', `保存失败：${res.error.message}${res.error.hint ? ` · ${res.error.hint}` : ''}`);
      return;
    }
    const next = await refreshDiagnostics();
    setSavedNote(
      next?.ffmpeg.ok
        ? '转写模型、FFmpeg 与输出位置已保存。'
        : '设置已保存；但还没检测到可用的 FFmpeg，请检查路径是否正确。',
    );
    await loadSettings();
  };

  if (!open) return null;

  const clientConfigText = mcp?.clientConfig
    ? JSON.stringify(mcp.clientConfig, null, 2)
    : mcp
      ? JSON.stringify(
          {
            mcpServers: {
              clipscribe: {
                command: mcp.stdioCommand || 'clipscribe-mcp',
                args: ['--url', mcp.url ?? '', '--token', mcp.token ?? ''],
              },
            },
          },
          null,
          2,
        )
      : '';

  const copiedFeedback = (ok: boolean) => notify(ok ? 'ok' : 'error', ok ? '已复制到剪贴板' : '复制失败，请手动选择文本复制');

  return (
    <Modal title="设置" subtitle="内置 AI、本地转写与外部 Agent 接入" onClose={() => setOpen(false)} width={720}>
      <div className="cs-settings-tabs">
        <button type="button" className={tab === 'ai' ? 'is-active' : ''} onClick={() => setTab('ai')}>
          <Bot size={15} /> 内置 AI（BYOK）
        </button>
        <button type="button" className={tab === 'local' ? 'is-active' : ''} onClick={() => setTab('local')}>
          <Captions size={15} /> 转写与输出
        </button>
        <button type="button" className={tab === 'mcp' ? 'is-active' : ''} onClick={() => setTab('mcp')}>
          <Plug size={15} /> 外部 Agent（MCP）
        </button>
      </div>

      {savedNote ? (
        <div className="cs-settings-saved">
          <CircleCheck size={15} /> {savedNote}
        </div>
      ) : null}
      {loading && !settings ? (
        <div className="cs-settings-loading"><LoaderCircle size={18} className="cs-spin" /> 正在读取设置…</div>
      ) : null}

      {tab === 'ai' ? (
        <div className="cs-settings-panel">
          <div className="cs-settings-note">
            <Sparkles size={16} />
            <div>
              <strong>用你自己的大模型来剪片</strong>
              <p>
                支持任意 OpenAI Chat Completions 兼容接口：DeepSeek、OpenAI、通义千问、Kimi、智谱，或本地 Ollama / vLLM。
                只要兼容 Base URL 和模型名即可，密钥只保存到系统凭据库。
              </p>
            </div>
          </div>

          <label className="cs-field">
            <span>接口地址 Base URL</span>
            <input
              type="url"
              value={baseUrl}
              placeholder="https://api.deepseek.com/v1"
              onChange={(e) => setBaseUrl(e.target.value)}
              spellCheck={false}
            />
            <small>可以填到 <code>/v1</code>，也可以填完整 <code>…/chat/completions</code> 路径。</small>
          </label>

          <div className="cs-field-grid">
            <label className="cs-field">
              <span>模型名称</span>
              <input type="text" value={model} placeholder="deepseek-chat / gpt-4o-mini / qwen-plus" onChange={(e) => setModel(e.target.value)} spellCheck={false} />
            </label>
            <label className="cs-field">
              <span>温度 temperature</span>
              <input type="number" min={0} max={2} step={0.1} value={temperature} onChange={(e) => setTemperature(Number(e.target.value))} />
            </label>
          </div>

          <div className="cs-field-grid">
            <label className="cs-field">
              <span>API Key</span>
              <div className="cs-input-with-action">
                <input
                  type={showKey ? 'text' : 'password'}
                  value={apiKey}
                  placeholder={settings?.hasApiKey ? '已保存在系统凭据库，留空表示不修改' : '粘贴你的 API Key'}
                  onChange={(e) => setApiKey(e.target.value)}
                  spellCheck={false}
                  autoComplete="off"
                />
                <button type="button" className="cs-icon-btn is-small" onClick={() => setShowKey((v) => !v)} aria-label={showKey ? '隐藏密钥' : '显示密钥'}>
                  {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
              <small><KeyRound size={11} /> 明文只经一次调用写入系统凭据库；设置文件里只保留占位标记。</small>
            </label>
            <label className="cs-field">
              <span>最大输出 tokens</span>
              <input type="number" min={256} max={8192} step={128} value={maxTokens} onChange={(e) => setMaxTokens(Number(e.target.value))} />
            </label>
          </div>

          <div className="cs-key-status">
            <span className={`cs-dot ${settings?.hasApiKey ? 'is-ok' : ''}`} />
            {settings?.hasApiKey ? '已配置 API Key' : '尚未配置 API Key'}
            <span className="cs-key-sep">·</span>
            <ShieldCheck size={13} /> 存储位置：系统凭据库（Windows Credential Manager）
          </div>

          <div className="cs-settings-actions">
            {settings?.hasApiKey ? (
              <button type="button" className="cs-mini-btn is-quiet" onClick={() => void clearKey()} disabled={saving}>
                清除密钥
              </button>
            ) : null}
            <button type="button" className="cs-primary-btn" onClick={() => void saveAi()} disabled={saving}>
              {saving ? <LoaderCircle size={14} className="cs-spin" /> : <Check size={14} />}
              保存 AI 设置
            </button>
          </div>
        </div>
      ) : null}

      {tab === 'local' ? (
        <div className="cs-settings-panel">
          <div className="cs-settings-note">
            <Captions size={16} />
            <div>
              <strong>本地离线转写（Whisper.cpp）</strong>
              <p>
                转写完全在本机完成，不上传素材。需要选择一个 Whisper GGML 模型文件（例如 <code>ggml-base.bin</code>）；
                <code>whisper-cli</code> 已随应用打包。
              </p>
            </div>
          </div>

          <div className="cs-settings-status">
            <span className={`cs-dot ${diagnostics?.ffmpeg.ok ? 'is-ok' : ''}`} />
            <strong>{diagnostics?.ffmpeg.ok ? 'FFmpeg 已就绪' : '尚未找到 FFmpeg'}</strong>
            <small title={diagnostics?.ffmpeg.ok ? (diagnostics.ffmpeg.version || diagnostics.ffmpeg.path) : (diagnostics?.ffmpeg.hint || '')}>
              {diagnostics?.ffmpeg.ok
                ? (diagnostics.ffmpeg.version || diagnostics.ffmpeg.path)
                : (diagnostics?.ffmpeg.hint || '选择 ffmpeg.exe，或放到程序 resources/ffmpeg/ 目录后重新检测')}
            </small>
            <button
              type="button"
              className="cs-mini-btn"
              onClick={() => void refreshDiagnostics()}
              disabled={diagnosticsLoading}
            >
              <RefreshCw size={12} className={diagnosticsLoading ? 'cs-spin' : ''} /> 检测
            </button>
          </div>

          <label className="cs-field">
            <span>FFmpeg 可执行文件（导入与导出必需）</span>
            <div className="cs-input-with-action">
              <input
                type="text"
                value={ffmpegPath}
                placeholder="留空则自动查找内置目录、环境变量与 PATH"
                onChange={(e) => setFfmpegPath(e.target.value)}
                spellCheck={false}
              />
              <button
                type="button"
                className="cs-mini-btn"
                onClick={async () => {
                  const picked = await pickPath('pickFfmpeg', ffmpegPath);
                  if (picked) setFfmpegPath(picked);
                }}
              >
                <FolderOpen size={13} /> 选择 FFmpeg
              </button>
            </div>
            <small>保存后立即生效；留空时依次查找 <code>CLIPSCRIBE_FFMPEG_PATH</code>、程序 <code>resources/ffmpeg/</code> 与系统 <code>PATH</code>。</small>
          </label>

          <label className="cs-field">
            <span>Whisper 模型文件</span>
            <div className="cs-input-with-action">
              <input
                type="text"
                value={modelPath}
                placeholder="D:/ClipScribe/models/ggml-base.bin"
                onChange={(e) => setModelPath(e.target.value)}
                spellCheck={false}
              />
              <button
                type="button"
                className="cs-mini-btn"
                onClick={async () => {
                  const picked = await pickPath('pickModel', modelPath);
                  if (picked) setModelPath(picked);
                }}
              >
                <FolderOpen size={13} /> 选择模型
              </button>
            </div>
            <small>也可以留空，应用会依次查找环境变量 <code>CLIPSCRIBE_MODELS_DIR</code>、程序 <code>resources/asr/models/</code> 和数据目录下的 <code>models/</code>。</small>
          </label>

          {diagnostics && !diagnostics.whisperCli.ok ? (
            <div className="cs-settings-error">
              <CircleAlert size={15} />
              <span>{diagnostics.whisperCli.hint || '缺少 whisper-cli.exe，请重新下载完整发布包。'}</span>
            </div>
          ) : null}
          {diagnostics ? (
            <div className={`cs-settings-inline-status ${diagnostics.whisperModel.ok ? 'is-ready' : ''}`}>
              <span className={`cs-dot ${diagnostics.whisperModel.ok ? 'is-ok' : ''}`} />
              <span>
                {diagnostics.whisperModel.ok
                  ? `已识别转写模型：${diagnostics.whisperModel.path}`
                  : (diagnostics.whisperModel.hint || '尚未找到 Whisper 模型')}
              </span>
            </div>
          ) : null}

          <label className="cs-field">
            <span>默认导出目录</span>
            <input
              type="text"
              value={outputDir}
              placeholder="留空则每次导出时选择保存位置"
              onChange={(e) => setOutputDir(e.target.value)}
              spellCheck={false}
            />
            <small>导出成片时仍会弹出保存对话框确认路径。</small>
          </label>

          <div className="cs-settings-actions">
            <button type="button" className="cs-primary-btn" onClick={() => void saveLocal()} disabled={saving}>
              {saving ? <LoaderCircle size={14} className="cs-spin" /> : <Check size={14} />}
              保存本地设置
            </button>
          </div>
        </div>
      ) : null}

      {tab === 'mcp' ? (
        <div className="cs-settings-panel">
          <div className="cs-settings-note">
            <Plug size={16} />
            <div>
              <strong>让外部 Agent 连接 ClipScribe</strong>
              <p>
                ClipScribe 在本机启动一个仅监听 <code>127.0.0.1</code> 的 MCP 桥接服务。任何支持 MCP 的客户端都能读工程、起草修改，
                但只能使用受控白名单命令，且每次修改都需要你在界面里点击确认。
              </p>
            </div>
          </div>

          {mcpError ? (
            <div className="cs-settings-error">
              <CircleAlert size={15} />
              <span>{mcpError}</span>
              <button type="button" className="cs-mini-btn" onClick={() => void loadMcp()}>重试</button>
            </div>
          ) : null}

          <div className="cs-mcp-status">
            <div className="cs-mcp-status-head">
              <span className={`cs-dot ${mcp?.running ? 'is-ok' : ''}`} />
              <strong>{mcpLoading ? '正在检查 MCP 桥接服务…' : mcp?.running ? 'MCP 桥接服务运行中' : 'MCP 桥接服务未启动'}</strong>
              <button type="button" className="cs-icon-btn is-small" onClick={() => void loadMcp()} title="刷新 MCP 状态" aria-label="刷新 MCP 状态">
                <RefreshCw size={14} className={mcpLoading ? 'cs-spin' : ''} />
              </button>
            </div>
            {mcp?.running ? (
              <>
                <div className="cs-mcp-kv">
                  <span>本地地址</span>
                  <code>{mcp.url}</code>
                  {mcp.url ? <CopyButton text={mcp.url} label="复制" onCopied={copiedFeedback} /> : null}
                </div>
                <div className="cs-mcp-kv">
                  <span>访问令牌</span>
                  <code>{showToken ? mcp.token : '•'.repeat(Math.min(32, mcp.token?.length ?? 16))}</code>
                  <button type="button" className="cs-icon-btn is-small" onClick={() => setShowToken((v) => !v)} aria-label={showToken ? '隐藏令牌' : '显示令牌'}>
                    {showToken ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                  {mcp.token ? <CopyButton text={mcp.token} label="复制" onCopied={copiedFeedback} /> : null}
                </div>
                <div className="cs-mcp-kv">
                  <span>配置文件</span>
                  <code title={mcp.configPath}>{mcp.configPath}</code>
                </div>
                <div className="cs-mcp-commands">
                  <span>允许的命令</span>
                  <div>
                    {mcp.allowedCommands.map((c) => (
                      <code key={c}>{c}</code>
                    ))}
                  </div>
                </div>
                <div className="cs-mcp-config">
                  <div className="cs-mcp-config-head">
                    <span>客户端配置（stdio 代理）</span>
                    {clientConfigText ? (
                      <CopyButton
                        text={clientConfigText}
                        label="复制 JSON 配置"
                        onCopied={copiedFeedback}
                      />
                    ) : null}
                  </div>
                  <pre>{clientConfigText}</pre>
                  <small>
                    <LocateFixed size={12} /> 将以上配置粘贴到 Claude Desktop / Cursor / Claude Code 等支持 MCP 的客户端；
                    或直接让客户端运行内置的 <code>{mcp.stdioCommand || 'clipscribe-mcp'}</code> 二进制。
                  </small>
                </div>
              </>
            ) : (
              <p className="cs-mcp-offline">
                桥接服务可能在启动时遇到端口或运行时问题。重启应用后会自动重试；也可以查看 <code>{mcp?.configPath ?? '应用数据目录/mcp.json'}</code> 是否生成。
              </p>
            )}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

type MediaFormat = 'mp4' | 'mp3' | 'm4a' | 'wav';
type CaptionFormat = 'srt' | 'md' | 'txt';

export function ExportModal() {
  const open = useEditor((s) => s.exportOpen);
  const setOpen = useEditor((s) => s.setExportOpen);
  const snapshot = useEditor((s) => s.snapshot);
  const tasks = useEditor((s) => s.tasks);
  const submitExport = useEditor((s) => s.submitExport);
  const notify = useEditor((s) => s.notify);
  const [format, setFormat] = useState<MediaFormat>('mp4');
  const [submitting, setSubmitting] = useState(false);
  const [captionFormat, setCaptionFormat] = useState<CaptionFormat>('srt');
  const [captionScope, setCaptionScope] = useState<'all' | 'exportRange'>('all');
  const [captionBusy, setCaptionBusy] = useState(false);

  useEffect(() => {
    if (open) setSubmitting(false);
  }, [open]);

  const exportTask = useMemo(() => {
    return [...tasks].reverse().find((t) => t.kind === 'export') ?? null;
  }, [tasks]);

  if (!open || !snapshot) return null;
  const project = snapshot.project;
  const bounds = exportBounds(project);
  const duration = Math.max(0, bounds.outTick - bounds.inTick);
  const running = exportTask && (exportTask.status === 'running' || exportTask.status === 'queued');
  const aspectLabel = {
    origin: '原画幅',
    vertical: '9:16 竖屏',
    horizontal: '16:9 横屏',
    square: '1:1 方屏',
  }[project.settings.aspect];

  const submit = async () => {
    if (duration <= 0) {
      notify('info', '时间线为空，无法导出');
      return;
    }
    setSubmitting(true);
    const safeName = (project.name || 'clipscribe-export').replace(/[\\/:*?"<>|]/g, '').trim() || 'clipscribe-export';
    const picked = await pickPath('saveVideo', `${safeName}.${format}`);
    if (!picked) {
      setSubmitting(false);
      return;
    }
    const destination = /\.[a-z0-9]+$/i.test(picked) ? picked.replace(/\.[a-z0-9]+$/i, `.${format}`) : `${picked}.${format}`;
    const taskId = await submitExport(destination, format);
    setSubmitting(false);
    if (taskId) {
      setOpen(false);
      notify('info', '已开始后台导出，可在剪辑台素材库或右下角查看进度');
    }
  };

  const exportCaptions = async () => {
    setCaptionBusy(true);
    const safeName = (project.name || 'captions').replace(/[\\/:*?"<>|]/g, '').trim() || 'captions';
    const picked = await pickPath('saveCaptions', `${safeName}.${captionFormat}`);
    if (!picked) {
      setCaptionBusy(false);
      return;
    }
    const path = /\.[a-z0-9]+$/i.test(picked) ? picked.replace(/\.[a-z0-9]+$/i, `.${captionFormat}`) : `${picked}.${captionFormat}`;
    const res = await gw<{ path?: string; cueCount?: number }>('captions.export', {
      projectId: project.projectId,
      format: captionFormat,
      scope: captionScope,
      path,
    });
    setCaptionBusy(false);
    if (!res.ok) {
      notify('error', `导出文稿失败：${res.error.message}`);
      return;
    }
    notify('ok', `文稿已导出（${res.data.cueCount ?? project.captions.length} 条）`);
  };

  return (
    <Modal
      title="导出成片"
      subtitle="按当前工程快照渲染，后台执行并实时汇报进度"
      onClose={() => setOpen(false)}
      width={620}
    >
      <div className="cs-export-panel">
        <div className="cs-export-summary">
          <div>
            <span>工程</span>
            <strong>{project.name}</strong>
          </div>
          <div>
            <span>成片范围</span>
            <strong>{fmtTime(bounds.inTick, true)} – {fmtTime(bounds.outTick, true)}（{fmtTime(duration, true)}）</strong>
          </div>
          <div>
            <span>画幅 / 质量</span>
            <strong>{aspectLabel} · {{ high: '高质量', medium: '标准', low: '快速' }[project.settings.quality]}</strong>
          </div>
        </div>

        <div className="cs-export-section">
          <div className="cs-export-label">导出格式</div>
          <div className="cs-export-formats">
            {([
              ['mp4', 'MP4 视频', '包含画面与字幕，推荐'],
              ['m4a', 'M4A 音频', '仅音频，AAC 编码'],
              ['mp3', 'MP3 音频', '仅音频，兼容性最好'],
              ['wav', 'WAV 音频', '无损音频，体积较大'],
            ] as Array<[MediaFormat, string, string]>).map(([value, label, desc]) => (
              <button
                key={value}
                type="button"
                className={`cs-export-format ${format === value ? 'is-active' : ''}`}
                onClick={() => setFormat(value)}
              >
                <strong>{label}</strong>
                <small>{desc}</small>
              </button>
            ))}
          </div>
          <p className="cs-export-hint">
            字幕已按当前字幕样式烧录进视频；导出范围外的片段不会出现在成片中。导出使用 Rust 渲染引擎与内置 FFmpeg。
          </p>
        </div>

        {running ? (
          <div className="cs-export-progress">
            <div className="cs-export-progress-head">
              <LoaderCircle size={15} className="cs-spin" />
              <span>{exportTask.stage || '正在导出'}</span>
              <b>{exportTask.progress}%</b>
            </div>
            <div className="cs-export-progress-bar"><span style={{ width: `${Math.max(3, exportTask.progress)}%` }} /></div>
            <small>导出在后台进行，关闭窗口不会中断；完成后会弹出提示。可在剪辑台素材库查看任务进度。</small>
          </div>
        ) : exportTask?.status === 'failed' ? (
          <div className="cs-settings-error">
            <CircleAlert size={15} />
            <span>上次导出失败：{exportTask.error?.message ?? '未知错误'}{exportTask.error?.hint ? ` · ${exportTask.error.hint}` : ''}</span>
          </div>
        ) : null}

        <div className="cs-export-actions">
          <button type="button" className="cs-mini-btn is-quiet" onClick={() => setOpen(false)}>取消</button>
          <button type="button" className="cs-primary-btn" onClick={() => void submit()} disabled={submitting || Boolean(running) || duration <= 0}>
            {submitting ? <LoaderCircle size={14} className="cs-spin" /> : <Download size={14} />}
            {running ? '正在导出…' : '选择位置并开始导出'}
          </button>
        </div>

        <div className="cs-export-captions">
          <div className="cs-export-captions-head">
            <div>
              <strong><Captions size={14} /> 同时导出文稿</strong>
              <small>只导出字幕文本，不渲染视频</small>
            </div>
            <ExternalLink size={14} className="cs-export-ext" />
          </div>
          <div className="cs-export-caption-row">
            <Segmented
              value={captionFormat}
              options={[
                { value: 'srt', label: 'SRT 字幕' },
                { value: 'md', label: 'Markdown' },
                { value: 'txt', label: '纯文本' },
              ]}
              onChange={setCaptionFormat}
            />
            <Segmented
              value={captionScope}
              options={[
                { value: 'all', label: '全片' },
                { value: 'exportRange', label: '仅导出范围' },
              ]}
              onChange={setCaptionScope}
            />
            <button type="button" className="cs-mini-btn" onClick={() => void exportCaptions()} disabled={captionBusy || project.captions.length === 0}>
              {captionBusy ? <LoaderCircle size={13} className="cs-spin" /> : <Download size={13} />}
              保存文稿
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

export function ShortcutsModal() {
  const open = useEditor((s) => s.shortcutsOpen);
  const setOpen = useEditor((s) => s.setShortcutsOpen);
  if (!open) return null;
  const groups: Array<{ title: string; items: Array<[string, string]> }> = [
    {
      title: '全局',
      items: [
        ['Space', '播放 / 暂停预览'],
        ['1 / 2', '切换 文稿 / 剪辑台'],
        ['Ctrl + Z', '撤销'],
        ['Ctrl + Shift + Z / Ctrl + Y', '重做'],
        ['Ctrl + S', '保存工程'],
        ['Esc', '关闭弹窗 / 暂停播放'],
      ],
    },
    {
      title: '文稿剪辑室',
      items: [
        ['点击句子', '定位播放头并选中'],
        ['Ctrl + Enter', '完成当前句编辑'],
        ['剪掉这句', '从原片剪掉对应区间并前移'],
        ['仅删字幕', '保留画面，只删字幕'],
      ],
    },
    {
      title: '剪辑台',
      items: [
        ['Space', '播放 / 暂停'],
        ['S', '在播放头处切分片段'],
        ['Delete / Backspace', '删除所选片段'],
        ['点击时间线', '移动播放头'],
      ],
    },
  ];
  return (
    <Modal title="快捷键" subtitle="所有剪辑操作都可以撤销" onClose={() => setOpen(false)} width={560}>
      <div className="cs-shortcuts">
        {groups.map((group) => (
          <div key={group.title} className="cs-shortcut-group">
            <h3>{group.title}</h3>
            {group.items.map(([keys, label]) => (
              <div key={keys} className="cs-shortcut-row">
                <span>{label}</span>
                <kbd>{keys}</kbd>
              </div>
            ))}
          </div>
        ))}
      </div>
    </Modal>
  );
}