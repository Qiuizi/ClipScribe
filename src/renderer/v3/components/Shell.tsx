import {
  ArrowRight,
  Bot,
  Clapperboard,
  FileText,
  FolderOpen,
  History,
  Keyboard,
  Plus,
  Save,
  Settings,
  Sparkles,
  Undo2,
  Redo2,
  Download,
  PanelLeft,
  CircleDot,
  Film,
  Upload,
  ShieldCheck,
  Command,
} from 'lucide-react';
import { exportDuration, fmtTime, type RecentProject } from '../types';
import { useEditor, type ViewMode } from '../store';
import { isDesktop, pickPath } from '../api';
import { shortDate } from '../helpers';
import { SetupPanel } from './SetupPanel';

const VIEWS: Array<{ id: ViewMode; label: string; icon: typeof FileText }> = [
  { id: 'script', label: '文稿', icon: FileText },
  { id: 'stage', label: '剪辑台', icon: Clapperboard },
  { id: 'media', label: '素材', icon: FolderOpen },
  { id: 'versions', label: '版本', icon: History },
];

export function LeftRail() {
  const view = useEditor((s) => s.view);
  const setView = useEditor((s) => s.setView);
  const setSettingsOpen = useEditor((s) => s.setSettingsOpen);
  const setShortcutsOpen = useEditor((s) => s.setShortcutsOpen);
  const snapshot = useEditor((s) => s.snapshot);
  const pending = useEditor((s) => s.pendingEdits.length);
  const leftRailOpen = useEditor((s) => s.leftRailOpen);

  return (
    <aside className={`cs-rail ${leftRailOpen ? 'is-open' : ''}`} aria-label="主导航">
      <div className="cs-rail-brand" title="ClipScribe">
        <span className="cs-brand-mark">C</span>
      </div>
      <nav className="cs-rail-nav">
        {VIEWS.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              className={`cs-rail-btn ${view === item.id && snapshot ? 'is-active' : ''}`}
              onClick={() => (snapshot ? setView(item.id) : undefined)}
              title={item.label}
              aria-label={item.label}
              disabled={!snapshot}
            >
              <Icon size={21} strokeWidth={1.7} />
              <span>{item.label}</span>
              {item.id === 'stage' && pending > 0 ? <i className="cs-rail-dot" /> : null}
            </button>
          );
        })}
      </nav>
      <div className="cs-rail-bottom">
        <button
          type="button"
          className="cs-rail-btn"
          onClick={() => setShortcutsOpen(true)}
          title="快捷键"
          aria-label="快捷键"
        >
          <Keyboard size={20} strokeWidth={1.7} />
          <span>快捷键</span>
        </button>
        <button
          type="button"
          className="cs-rail-btn"
          onClick={() => setSettingsOpen(true)}
          title="设置"
          aria-label="设置"
        >
          <Settings size={20} strokeWidth={1.7} />
          <span>设置</span>
        </button>
      </div>
    </aside>
  );
}

export function TopBar({ onOpenSettings }: { onOpenSettings?: () => void }) {
  const snapshot = useEditor((s) => s.snapshot);
  const view = useEditor((s) => s.view);
  const setView = useEditor((s) => s.setView);
  const undo = useEditor((s) => s.undo);
  const redo = useEditor((s) => s.redo);
  const saveProject = useEditor((s) => s.saveProject);
  const setExportOpen = useEditor((s) => s.setExportOpen);
  const toggleLeftRail = useEditor((s) => s.toggleLeftRail);
  const aiStatus = useEditor((s) => s.aiStatus);
  const pending = useEditor((s) => s.pendingEdits.length);
  const setRightTab = useEditor((s) => s.setRightTab);

  const project = snapshot?.project;
  const sourceOriginal = project
    ? project.sources.reduce((max, s) => Math.max(max, s.media?.durationTick ?? 0), 0)
    : 0;

  return (
    <header className="cs-topbar">
      <div className="cs-topbar-left">
        <button type="button" className="cs-icon-btn cs-rail-toggle" onClick={toggleLeftRail} aria-label="展开导航">
          <PanelLeft size={18} />
        </button>
        {project ? (
          <div className="cs-project-title">
            <span className="cs-project-kicker">ClipScribe 3.1</span>
            <strong title={project.name}>{project.name}</strong>
            <span className={`cs-save-state ${snapshot?.dirty ? 'is-dirty' : ''}`}>
              <CircleDot size={11} />
              {snapshot?.dirty ? '有未保存修改' : '已保存'}
            </span>
          </div>
        ) : (
          <div className="cs-project-title">
            <span className="cs-project-kicker">ClipScribe 3.1</span>
            <strong>AI 剪辑工作台</strong>
          </div>
        )}
      </div>

      {project ? (
        <>
          <nav className="cs-top-tabs" aria-label="工作模式">
            {VIEWS.slice(0, 2).map((item) => (
              <button
                key={item.id}
                type="button"
                className={view === item.id ? 'is-active' : ''}
                onClick={() => setView(item.id)}
              >
                {item.label}
                {item.id === 'stage' && pending > 0 ? <span className="cs-tab-badge">{pending}</span> : null}
              </button>
            ))}
          </nav>

          <div className="cs-topbar-right">
            <div className="cs-time-summary" title="原片时长与成片时长">
              <span>原片 <b>{fmtTime(sourceOriginal, true)}</b></span>
              <i />
              <span>成片 <b>{fmtTime(exportDuration(project), true)}</b></span>
            </div>
            <div className="cs-top-actions">
              <button
                type="button"
                className="cs-icon-btn"
                onClick={() => void undo()}
                disabled={!snapshot?.history.canUndo}
                title="撤销 (Ctrl+Z)"
                aria-label="撤销"
              >
                <Undo2 size={17} />
              </button>
              <button
                type="button"
                className="cs-icon-btn"
                onClick={() => void redo()}
                disabled={!snapshot?.history.canRedo}
                title="重做 (Ctrl+Shift+Z)"
                aria-label="重做"
              >
                <Redo2 size={17} />
              </button>
              <button
                type="button"
                className={`cs-ai-status ${aiStatus?.ready ? 'is-ready' : ''}`}
                onClick={() => {
                  if (view !== 'script' && view !== 'stage') setView('script');
                  setRightTab('ai');
                  if (!aiStatus?.ready) onOpenSettings?.();
                }}
                title={aiStatus?.ready ? `AI 已就绪 · ${aiStatus.model}` : '配置 AI 接口后可使用内置搭档'}
              >
                <Bot size={15} />
                <span>{aiStatus?.ready ? 'AI 就绪' : '配置 AI'}</span>
              </button>
              <button
                type="button"
                className="cs-icon-btn"
                onClick={() => void saveProject(false)}
                title={snapshot?.path ? '保存 (Ctrl+S)' : '另存为'}
                aria-label="保存"
              >
                <Save size={17} />
              </button>
              <button
                type="button"
                className="cs-primary-btn"
                onClick={() => setExportOpen(true)}
                disabled={project.timelineDurationTick <= 0}
                title="导出成片"
              >
                <Download size={15} />
                <span>导出</span>
              </button>
            </div>
          </div>
        </>
      ) : (
        <div className="cs-topbar-right">
          <span className="cs-welcome-chip"><Sparkles size={13} /> Rust 内核 · AI 可操作</span>
        </div>
      )}
    </header>
  );
}

function RecentRow({ item }: { item: RecentProject }) {
  const openProject = useEditor((s) => s.openProject);
  const loading = useEditor((s) => s.loading);
  return (
    <button type="button" className="cs-recent-row" disabled={loading} onClick={() => void openProject(item.path)}>
      <span className="cs-recent-icon"><Film size={17} /></span>
      <span className="cs-recent-main">
        <strong>{item.name}</strong>
        <small title={item.path}>{item.path.startsWith('demo://') ? '浏览器演示工程' : item.path}</small>
      </span>
      <span className="cs-recent-date">{shortDate(item.savedAt)}</span>
      <ArrowRight size={15} className="cs-recent-arrow" />
    </button>
  );
}

export function Welcome() {
  const recent = useEditor((s) => s.recent);
  const loading = useEditor((s) => s.loading);
  const importMedia = useEditor((s) => s.importMedia);
  const createBlank = useEditor((s) => s.createBlank);
  const openProject = useEditor((s) => s.openProject);
  const aiStatus = useEditor((s) => s.aiStatus);
  const diagnostics = useEditor((s) => s.diagnostics);
  const setSettingsOpen = useEditor((s) => s.setSettingsOpen);
  const notify = useEditor((s) => s.notify);

  const pickProject = async () => {
    if (!isDesktop) {
      notify('info', '浏览器演示模式无法读取本地工程文件；桌面端会弹出文件选择框');
      return;
    }
    const path = await pickPath('openProject');
    if (path) await openProject(path);
  };

  const startImport = () => {
    if (diagnostics && !diagnostics.ffmpeg.ok) {
      notify('info', '先配置 FFmpeg：在下方「开剪前准备」里选择 ffmpeg.exe，或放到程序 resources/ffmpeg/ 目录');
      document.getElementById('cs-setup')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    void importMedia();
  };

  return (
    <main className="cs-welcome">
      <section className="cs-welcome-hero">
        <div className="cs-welcome-copy">
          <span className="cs-eyebrow">ClipScribe 3.1 · AI-Native Video Editor</span>
          <h1>
            让剪辑回到
            <br />
            <em>文字与故事。</em>
          </h1>
          <p>
            底层是 Rust 的确定性剪辑引擎，上层是一个听得懂人话、也听得懂 Agent 的剪辑台。
            先改文稿，再精修时间线；每一次 AI 操作都先起草变更单，由你决定是否落笔。
          </p>
          <div className="cs-welcome-actions">
            <button type="button" className="cs-hero-btn is-primary" onClick={startImport} disabled={loading}>
              <Upload size={17} />
              <span>{diagnostics && !diagnostics.ffmpeg.ok ? '先配置 FFmpeg' : '导入视频，开始剪辑'}</span>
            </button>
            <button type="button" className="cs-ghost-btn" onClick={() => void pickProject()} disabled={loading}>
              <FolderOpen size={16} />
              <span>打开工程</span>
            </button>
            <button type="button" className="cs-text-btn" onClick={() => void createBlank()} disabled={loading}>
              <Plus size={15} />
              <span>新建空工程</span>
            </button>
          </div>
          <div className="cs-welcome-meta">
            <button type="button" className="cs-meta-pill" onClick={() => setSettingsOpen(true, 'ai')}>
              <Bot size={14} />
              {aiStatus?.ready ? `内置 AI 已就绪 · ${aiStatus.model}` : '配置内置 AI（BYOK）'}
            </button>
            <span className="cs-meta-pill"><ShieldCheck size={14} /> 密钥存系统凭据库</span>
            <span className="cs-meta-pill"><Command size={14} /> 支持外部 Agent / MCP</span>
          </div>
        </div>

        <div className="cs-welcome-visual" aria-hidden="true">
          <div className="cs-paper-card cs-paper-back">
            <span className="cs-paper-tag">S2 · 建议删除</span>
            <p>“说实话，其实我们一开始也没想好要去哪儿……”</p>
          </div>
          <div className="cs-paper-card cs-paper-front">
            <div className="cs-paper-head">
              <span>文稿剪辑室</span>
              <span className="cs-paper-time">00:05.4</span>
            </div>
            <p className="cs-paper-line is-muted">周五下班，我们决定逃离成都两天。</p>
            <p className="cs-paper-line">导航显示，川西其实离我们很近。</p>
            <div className="cs-paper-ai">
              <Sparkles size={14} />
              <span>删去重复开场，节奏提前 4.2 秒</span>
              <b>应用</b>
            </div>
            <div className="cs-paper-timeline">
              <i style={{ width: '26%' }} /><i style={{ width: '18%' }} /><i style={{ width: '34%' }} /><i style={{ width: '12%' }} />
            </div>
          </div>
        </div>
      </section>

      <SetupPanel />

      <section className="cs-welcome-bottom">
        <div className="cs-recent-panel">
          <div className="cs-section-title">
            <h2>最近的工程</h2>
            <span>{recent.length > 0 ? `${recent.length} 个` : '还没有记录'}</span>
          </div>
          {recent.length === 0 ? (
            <div className="cs-empty-recent">
              <FolderOpen size={22} />
              <p>还没有打开过工程。导入一段视频，ClipScribe 会自动建好时间线与工程草稿。</p>
            </div>
          ) : (
            <div className="cs-recent-list">
              {recent.slice(0, 6).map((item) => (
                <RecentRow key={item.path} item={item} />
              ))}
            </div>
          )}
        </div>
        <div className="cs-feature-panel">
          <div className="cs-feature">
            <span className="cs-feature-num">01</span>
            <div>
              <h3>改字，就是剪片</h3>
              <p>逐句编辑文稿，删除一句即可从原片对应位置剪掉并自动前移后续片段。</p>
            </div>
          </div>
          <div className="cs-feature">
            <span className="cs-feature-num">02</span>
            <div>
              <h3>AI 只起草，不越权</h3>
              <p>内置搭档与外部 MCP Agent 共享同一套受控命令，所有改动先审后应用、可撤销。</p>
            </div>
          </div>
          <div className="cs-feature">
            <span className="cs-feature-num">03</span>
            <div>
              <h3>专业精剪不打折</h3>
              <p>多轨时间线、B-roll / 画中画、音乐闪避、转场与 -14 LUFS 响度统一，最后以高光切片一键生成竖屏成片。</p>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}