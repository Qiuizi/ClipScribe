import { useState } from 'react';
import {
  Bot,
  CircleAlert,
  CircleCheck,
  Clapperboard,
  Download,
  Film,
  LoaderCircle,
  Mic,
  RefreshCw,
  X,
} from 'lucide-react';
import { useEditor } from '../store';
import { baseName } from '../helpers';

function StatusBadge({ ok, optional, label }: { ok: boolean; optional?: boolean; label?: string }) {
  const Icon = ok ? CircleCheck : CircleAlert;
  const cls = ok ? 'is-ready' : optional ? 'is-optional' : 'is-missing';
  return (
    <span className={`cs-setup-badge ${cls}`}>
      <Icon size={12} />
      {label ?? (ok ? '就绪' : optional ? '可选 · 未配置' : '必需 · 缺失')}
    </span>
  );
}

export function SetupPanel() {
  const diagnostics = useEditor((s) => s.diagnostics);
  const diagnosticsLoading = useEditor((s) => s.diagnosticsLoading);
  const refreshDiagnostics = useEditor((s) => s.refreshDiagnostics);
  const chooseFfmpeg = useEditor((s) => s.chooseFfmpeg);
  const chooseModel = useEditor((s) => s.chooseModel);
  const aiStatus = useEditor((s) => s.aiStatus);
  const setSettingsOpen = useEditor((s) => s.setSettingsOpen);
  const setupProgress = useEditor((s) => s.setupProgress);
  const downloadSetup = useEditor((s) => s.downloadSetup);
  const cancelSetupDownload = useEditor((s) => s.cancelSetupDownload);
  const openSample = useEditor((s) => s.openSample);
  const loading = useEditor((s) => s.loading);
  const [mirror, setMirror] = useState(false);
  const [modelChoice, setModelChoice] = useState<'tiny' | 'base' | 'small'>('base');

  const activeDownload = setupProgress && ['downloading', 'extracting'].includes(setupProgress.status);
  const downloadingKind = activeDownload ? setupProgress.kind : null;

  if (!diagnostics) {
    return (
      <section className="cs-setup" id="cs-setup" aria-label="开剪前准备">
        <div className="cs-setup-head">
          <div>
            <span className="cs-eyebrow">开剪前准备</span>
            <h2>{diagnosticsLoading ? '正在检查本机环境…' : '还没完成环境检测'}</h2>
          </div>
          <div className="cs-setup-head-right">
            <button
              type="button"
              className="cs-mini-btn"
              onClick={() => void refreshDiagnostics()}
              disabled={diagnosticsLoading}
            >
              <RefreshCw size={13} className={diagnosticsLoading ? 'cs-spin' : ''} /> 重新检测
            </button>
          </div>
        </div>
        {diagnosticsLoading ? (
          <div className="cs-setup-grid" aria-hidden="true">
            {[0, 1, 2].map((n) => (
              <div key={n} className="cs-setup-card is-skeleton">
                <span />
                <i />
                <i />
              </div>
            ))}
          </div>
        ) : (
          <p className="cs-setup-unavailable">暂时读不到环境状态。桌面端会检查 FFmpeg、转写引擎和模型；点「重新检测」再试一次。</p>
        )}
      </section>
    );
  }

  const { ffmpeg, whisperCli, whisperModel } = diagnostics;
  const ffmpegReady = Boolean(ffmpeg.ok);
  const cliReady = Boolean(whisperCli.ok);
  const modelReady = Boolean(whisperModel.ok);
  const asrReady = cliReady && modelReady;
  const aiReady = Boolean(aiStatus?.ready);
  const readyCount = [ffmpegReady, asrReady, aiReady].filter(Boolean).length;
  const allReady = readyCount === 3;

  const heading = allReady
    ? '环境已就绪，导入素材就能开剪。'
    : !ffmpegReady
      ? '还差一步：一键补齐 FFmpeg 就能开始剪辑。'
      : '核心引擎就绪，转写与 AI 可按需配置。';
  const shortVersion = ffmpeg.version
    ? ffmpeg.version.replace(/^ffmpeg version\s+/i, '').replace(/\s+/g, ' ')
    : '';
  const modelDir = whisperModel.modelsDir || diagnostics.settings?.outputDir || '';
  const progressPercent = setupProgress ? Math.max(0, Math.min(100, setupProgress.percent)) : 0;
  const progressKindLabel = setupProgress?.kind === 'ffmpeg' ? 'FFmpeg' : `Whisper ${modelChoice} 模型`;

  return (
    <section className="cs-setup" id="cs-setup" aria-label="开剪前准备">
      <div className="cs-setup-head">
        <div>
          <span className="cs-eyebrow">开剪前准备</span>
          <h2>{heading}</h2>
        </div>
        <div className="cs-setup-head-right">
          <span className={`cs-setup-count ${allReady ? 'is-ready' : ''}`}>{readyCount}/3 已就绪</span>
          <button
            type="button"
            className="cs-mini-btn cs-sample-btn"
            id="cs-sample-btn"
            onClick={() => void openSample()}
            disabled={loading}
            title="用内置示例短片体验 3.1 的转场、字幕与高光流程"
          >
            <Film size={13} /> 先看示例成片
          </button>
          <button
            type="button"
            className="cs-mini-btn"
            onClick={() => void refreshDiagnostics()}
            disabled={diagnosticsLoading}
          >
            <RefreshCw size={13} className={diagnosticsLoading ? 'cs-spin' : ''} /> 重新检测
          </button>
        </div>
      </div>

      <div className="cs-setup-grid">
        <article className={`cs-setup-card ${ffmpegReady ? 'is-ready' : 'is-missing'}`}>
          <div className="cs-setup-card-top">
            <span className="cs-setup-icon"><Clapperboard size={17} /></span>
            <StatusBadge ok={ffmpegReady} />
          </div>
          <h3>FFmpeg 媒体引擎</h3>
          {ffmpegReady ? (
            <p className="cs-setup-desc">
              <strong>{baseName(ffmpeg.path ?? '') || 'ffmpeg'}</strong>
              {shortVersion ? ` · ${shortVersion}` : ' · 已找到可执行文件'}
            </p>
          ) : (
            <p className="cs-setup-desc">
              导入、波形、多轨合成与导出都依赖它。可以直接一键下载，也可以手动选择 <code>ffmpeg.exe</code>。
            </p>
          )}
          <div className="cs-setup-card-foot">
            {!ffmpegReady ? (
              <button
                type="button"
                className="cs-setup-btn is-primary"
                id="cs-download-ffmpeg"
                disabled={Boolean(activeDownload)}
                onClick={() => void downloadSetup('ffmpeg', { mirror })}
              >
                {downloadingKind === 'ffmpeg' ? <LoaderCircle size={13} className="cs-spin" /> : <Download size={13} />}
                {downloadingKind === 'ffmpeg' ? '正在下载…' : '一键下载 FFmpeg'}
              </button>
            ) : null}
            <button
              type="button"
              className={`cs-setup-btn ${ffmpegReady ? '' : 'is-soft'}`}
              onClick={() => void chooseFfmpeg()}
              disabled={Boolean(activeDownload)}
            >
              {ffmpegReady ? '更换 FFmpeg' : '选择 ffmpeg.exe'}
            </button>
          </div>
        </article>

        <article className={`cs-setup-card ${asrReady ? 'is-ready' : 'is-optional'}`}>
          <div className="cs-setup-card-top">
            <span className="cs-setup-icon"><Mic size={17} /></span>
            <StatusBadge
              ok={asrReady}
              optional
              label={asrReady ? '就绪' : cliReady ? '可选 · 未配置' : '缺少转写引擎'}
            />
          </div>
          <h3>本地转写 · Whisper</h3>
          {asrReady ? (
            <p className="cs-setup-desc">
              <strong>{baseName(whisperModel.path ?? '') || 'Whisper 模型'}</strong> 已就绪，离线转写后字幕会自动写进文稿。
            </p>
          ) : !cliReady ? (
            <p className="cs-setup-desc">
              完整安装包会自带 <code>whisper-cli.exe</code>。当前没找到它，请重新下载完整发布包，或到设置里查看。
            </p>
          ) : (
            <p className="cs-setup-desc">
              一键下载官方 ggml 模型（支持国内镜像），也可以手动选择 <code>.bin</code> 文件。不配置也能手动剪辑字幕。
            </p>
          )}
          {!asrReady && cliReady ? (
            <div className="cs-setup-download-row">
              <select
                className="cs-setup-select"
                aria-label="选择 Whisper 模型规格"
                value={modelChoice}
                disabled={Boolean(activeDownload)}
                onChange={(e) => setModelChoice(e.target.value as 'tiny' | 'base' | 'small')}
              >
                <option value="tiny">tiny · 75MB · 最快</option>
                <option value="base">base · 142MB · 推荐</option>
                <option value="small">small · 466MB · 最准</option>
              </select>
              <label className="cs-setup-check">
                <input
                  type="checkbox"
                  checked={mirror}
                  disabled={Boolean(activeDownload)}
                  onChange={(e) => setMirror(e.target.checked)}
                />
                国内镜像
              </label>
            </div>
          ) : null}
          <div className="cs-setup-card-foot">
            {!cliReady ? (
              <button type="button" className="cs-setup-btn" onClick={() => setSettingsOpen(true, 'local')}>
                打开转写设置
              </button>
            ) : (
              <>
                {!asrReady ? (
                  <button
                    type="button"
                    className="cs-setup-btn is-soft"
                    id="cs-download-model"
                    disabled={Boolean(activeDownload)}
                    onClick={() => void downloadSetup('model', { mirror, model: modelChoice })}
                  >
                    {downloadingKind === 'model' ? <LoaderCircle size={13} className="cs-spin" /> : <Download size={13} />}
                    {downloadingKind === 'model' ? '正在下载…' : '一键下载模型'}
                  </button>
                ) : null}
                <button
                  type="button"
                  className={`cs-setup-btn ${asrReady ? '' : ''}`}
                  onClick={() => void chooseModel()}
                  disabled={Boolean(activeDownload)}
                >
                  {asrReady ? '更换模型' : '选择模型'}
                </button>
              </>
            )}
          </div>
        </article>

        <article className={`cs-setup-card ${aiReady ? 'is-ready' : 'is-optional'}`}>
          <div className="cs-setup-card-top">
            <span className="cs-setup-icon"><Bot size={17} /></span>
            <StatusBadge ok={aiReady} optional />
          </div>
          <h3>AI 剪辑搭档</h3>
          {aiReady ? (
            <p className="cs-setup-desc">
              已配置 <strong>{aiStatus?.model || '内置模型'}</strong>，可读文稿并起草剪辑变更单，由你确认后应用。
            </p>
          ) : (
            <p className="cs-setup-desc">
              未配置也能手动剪辑。填入任意 OpenAI 兼容接口后，AI 可读文稿并起草剪辑变更单。
            </p>
          )}
          <div className="cs-setup-card-foot">
            <button type="button" className="cs-setup-btn" onClick={() => setSettingsOpen(true, 'ai')}>
              {aiReady ? '查看 AI 设置' : '配置 AI'}
            </button>
          </div>
        </article>
      </div>

      {setupProgress ? (
        <div
          className={`cs-setup-progress is-${setupProgress.status}`}
          role="status"
          aria-live="polite"
          id="cs-setup-progress"
        >
          <div className="cs-setup-progress-head">
            <span className="cs-setup-progress-title">
              {activeDownload ? <LoaderCircle size={14} className="cs-spin" /> : setupProgress.status === 'done' ? <CircleCheck size={14} /> : <CircleAlert size={14} />}
              {setupProgress.status === 'done' ? '下载完成' : setupProgress.status === 'error' ? '下载失败' : setupProgress.status === 'cancelled' ? '已取消' : setupProgress.kind === 'ffmpeg' ? '正在下载 FFmpeg' : `正在下载 ${progressKindLabel}`}
              {activeDownload || setupProgress.status === 'done' ? <b>{progressPercent}%</b> : null}
            </span>
            <span className="cs-setup-progress-msg">{setupProgress.message}</span>
            {activeDownload ? (
              <button type="button" className="cs-mini-btn" id="cs-cancel-download" onClick={() => void cancelSetupDownload()}>
                <X size={12} /> 取消
              </button>
            ) : (
              <button type="button" className="cs-mini-btn" onClick={() => useEditor.setState({ setupProgress: null })}>
                关闭
              </button>
            )}
          </div>
          <div className="cs-setup-progress-bar" aria-hidden="true">
            <span style={{ width: `${progressPercent}%` }} />
          </div>
        </div>
      ) : null}

      {diagnosticsLoading ? (
        <div className="cs-setup-refreshing" role="status">
          <LoaderCircle size={13} className="cs-spin" /> 正在重新检测本机环境…
        </div>
      ) : null}
    </section>
  );
}