import {
  ArrowUpRight,
  Captions,
  Clock3,
  Download,
  FileText,
  Film,
  FolderOpen,
  History,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  Undo2,
  Upload,
} from 'lucide-react';
import { clipDurationTick, exportDuration, fmtTime, tickToSec } from '../types';
import { useEditor } from '../store';
import { gw } from '../api';
import { baseName, isRunningTask, shortDate } from '../helpers';

export function MediaView() {
  const snapshot = useEditor((s) => s.snapshot);
  const importMedia = useEditor((s) => s.importMedia);
  const tasks = useEditor((s) => s.tasks);
  const loadTasks = useEditor((s) => s.loadTasks);
  const notify = useEditor((s) => s.notify);
  const setView = useEditor((s) => s.setView);
  const selectCaption = useEditor((s) => s.selectCaption);
  if (!snapshot) return null;
  const project = snapshot.project;
  const totalClips = project.tracks.reduce((n, t) => n + t.clips.length, 0);

  const cancel = async (taskId: string) => {
    const res = await gw('task.cancel', { taskId });
    if (!res.ok) notify('error', res.error.message);
    await loadTasks();
  };

  return (
    <div className="cs-extra-view">
      <div className="cs-extra-inner">
        <header className="cs-extra-head">
          <div>
            <span className="cs-eyebrow">素材与任务</span>
            <h1>素材库</h1>
            <p>查看工程里的源素材、字幕轨与后台转写 / 导出任务。导入新素材会创建一个新工程。</p>
          </div>
          <div className="cs-extra-actions">
            <button type="button" className="cs-ghost-btn" onClick={() => setView('script')}><FileText size={15} /> 回到文稿</button>
            <button type="button" className="cs-hero-btn is-primary is-small" onClick={() => void importMedia()}><Upload size={15} /> 导入新素材</button>
          </div>
        </header>

        <div className="cs-extra-stats">
          <div><span>素材</span><strong>{project.sources.length}</strong><small>个源文件</small></div>
          <div><span>片段</span><strong>{totalClips}</strong><small>个时间线片段</small></div>
          <div><span>字幕</span><strong>{project.captions.length}</strong><small>句</small></div>
          <div><span>成片</span><strong>{fmtTime(exportDuration(project), true)}</strong><small>当前导出范围</small></div>
        </div>

        <section className="cs-extra-section">
          <div className="cs-section-title"><h2>源素材</h2><span>{project.sources.length} 个</span></div>
          {project.sources.length === 0 ? (
            <div className="cs-extra-empty">
              <FolderOpen size={26} />
              <p>还没有导入素材。点击右上角「导入新素材」，ClipScribe 会自动探测时长与分辨率、建好视频 / 音频轨并打开文稿剪辑室。</p>
            </div>
          ) : (
            <div className="cs-media-cards">
              {project.sources.map((source) => {
                const used = project.tracks.reduce((n, t) => n + t.clips.filter((c) => c.sourceId === source.id).length, 0);
                const media = source.media;
                return (
                  <article key={source.id} className="cs-media-card">
                    <div className="cs-media-card-thumb"><Film size={30} /><span>{fmtTime(media?.durationTick ?? 0, true)}</span></div>
                    <div className="cs-media-card-body">
                      <strong title={source.path}>{baseName(source.path)}</strong>
                      <small title={source.path}>{source.path}</small>
                      <div className="cs-media-card-meta">
                        <span>{media?.width && media?.height ? `${media.width}×${media.height}` : '分辨率未知'}</span>
                        <span>{media?.fps ? `${Math.round(media.fps)} fps` : '自适应帧率'}</span>
                        {media?.videoCodec ? <span>{media.videoCodec}</span> : null}
                        {media?.audioCodec ? <span>{media.audioCodec}</span> : null}
                        {media?.bitrate ? <span>{Math.round(media.bitrate / 1000)} kbps</span> : null}
                      </div>
                      <div className="cs-media-card-foot">
                        <span>{used > 0 ? `${used} 个片段在时间线上` : '尚未使用'}</span>
                        <button type="button" className="cs-link-btn" onClick={() => setView('stage')}>去剪辑台 <ArrowUpRight size={13} /></button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <section className="cs-extra-section">
          <div className="cs-section-title"><h2>字幕轨</h2><span>{project.captions.length} 句</span></div>
          {project.captions.length === 0 ? (
            <div className="cs-extra-empty is-small"><Captions size={22} /><p>还没有字幕。在文稿剪辑室点击「本地转写」，或手动添加一句。</p></div>
          ) : (
            <div className="cs-caption-table">
              {project.captions.map((caption, index) => (
                <button key={caption.id} type="button" className="cs-caption-row" onClick={() => { selectCaption(caption.id); setView('script'); }}>
                  <span className="cs-caption-no">S{index + 1}</span>
                  <span className="cs-caption-time">{fmtTime(caption.startTick)} → {fmtTime(caption.endTick)}</span>
                  <span className="cs-caption-text">{caption.text}</span>
                  <span className="cs-caption-src">{caption.source === 'asr' ? '转写' : caption.source === 'manual' ? '手写' : '导入'}</span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="cs-extra-section">
          <div className="cs-section-title"><h2>后台任务</h2><span>{tasks.length} 条</span></div>
          {tasks.length === 0 ? (
            <div className="cs-extra-empty is-small"><Clock3 size={22} /><p>还没有任务记录。导入素材后可执行本地转写，或导出成片。</p></div>
          ) : (
            <div className="cs-task-table">
              {tasks.map((task) => (
                <div key={task.id} className={`cs-task-row-card is-${task.status}`}>
                  <span className="cs-task-kind">{task.kind === 'asr' ? <Captions size={15} /> : <Download size={15} />}{task.kind === 'asr' ? '本地转写' : '成片导出'}</span>
                  <div className="cs-task-body">
                    <strong>{task.error?.message ?? task.stage ?? task.status}</strong>
                    <small>{task.error?.hint ?? `${task.id}`}</small>
                  </div>
                  <div className="cs-task-progress">
                    {isRunningTask(task) ? (
                      <>
                        <div className="cs-task-bar"><span style={{ width: `${Math.max(3, task.progress)}%` }} /></div>
                        <em>{task.progress}%</em>
                        <button type="button" className="cs-icon-btn is-small" onClick={() => void cancel(task.id)} title="取消任务" aria-label="取消任务"><Trash2 size={14} /></button>
                      </>
                    ) : (
                      <span className={`cs-task-state is-${task.status}`}>{task.status === 'succeeded' ? '已完成' : task.status === 'failed' ? '失败' : '已取消'}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

export function VersionsView() {
  const snapshot = useEditor((s) => s.snapshot);
  const undo = useEditor((s) => s.undo);
  const redo = useEditor((s) => s.redo);
  const saveProject = useEditor((s) => s.saveProject);
  const recent = useEditor((s) => s.recent);
  const openProject = useEditor((s) => s.openProject);
  const setView = useEditor((s) => s.setView);
  if (!snapshot) return null;
  const project = snapshot.project;
  const h = snapshot.history;
  const duration = project.timelineDurationTick;

  return (
    <div className="cs-extra-view">
      <div className="cs-extra-inner">
        <header className="cs-extra-head">
          <div>
            <span className="cs-eyebrow">版本与回溯</span>
            <h1>版本</h1>
            <p>所有手动编辑、AI 确认变更与撤销记录都由 Rust 命令层统一管理，工程每次提交 revision +1。</p>
          </div>
          <div className="cs-extra-actions">
            <button type="button" className="cs-ghost-btn" onClick={() => setView('script')}><FileText size={15} /> 回到文稿</button>
            <button type="button" className="cs-hero-btn is-primary is-small" onClick={() => void saveProject(false)}><Save size={15} /> 保存工程</button>
          </div>
        </header>

        <div className="cs-extra-stats">
          <div><span>当前 revision</span><strong>r{project.revision}</strong><small>{snapshot.dirty ? '有未保存修改' : '已保存'}</small></div>
          <div><span>可撤销</span><strong>{h.undoDepth}</strong><small>步（上限 {h.limit}）</small></div>
          <div><span>可重做</span><strong>{h.redoDepth}</strong><small>步</small></div>
          <div><span>时间线时长</span><strong>{fmtTime(duration, true)}</strong><small>{project.captions.length} 句字幕</small></div>
        </div>

        <div className="cs-versions-grid">
          <section className="cs-version-card">
            <div className="cs-version-icon"><History size={20} /></div>
            <h2>撤销与重做</h2>
            <p>每次修改先在编辑会话的草稿上校验，确认无误后原子提交；历史最多保留 100 步，可随时回退。</p>
            <div className="cs-version-actions">
              <button type="button" className="cs-ghost-btn" onClick={() => void undo()} disabled={!h.canUndo}><Undo2 size={15} /> 撤销上一步</button>
              <button type="button" className="cs-ghost-btn" onClick={() => void redo()} disabled={!h.canRedo}><Redo2 size={15} /> 重做</button>
            </div>
            <div className="cs-history-bar">
              {Array.from({ length: Math.min(12, Math.max(4, h.undoDepth + 2)) }).map((_, i) => (
                <span key={i} className={i < h.undoDepth ? 'is-done' : i === h.undoDepth ? 'is-now' : ''} />
              ))}
            </div>
          </section>

          <section className="cs-version-card">
            <div className="cs-version-icon"><ShieldCheck size={20} /></div>
            <h2>工程文件</h2>
            <p>工程是不可变的 JSON 文档，自动保存采用滚动槽位；每次保存会刷新最近项目列表。</p>
            <dl className="cs-version-dl">
              <div><dt>当前路径</dt><dd title={snapshot.path ?? ''}>{snapshot.path ?? '尚未保存到本地'}</dd></div>
              <div><dt>创建时间</dt><dd>{shortDate(project.createdAt)}</dd></div>
              <div><dt>最近修改</dt><dd>{shortDate(project.updatedAt)}</dd></div>
              <div><dt>最近保存</dt><dd>{snapshot.dirty ? '有未保存修改' : '与磁盘一致'}</dd></div>
            </dl>
            <div className="cs-version-actions">
              <button type="button" className="cs-ghost-btn" onClick={() => void saveProject(false)}><Save size={15} /> 保存</button>
              <button type="button" className="cs-ghost-btn" onClick={() => void saveProject(true)}><Save size={15} /> 另存为副本</button>
            </div>
          </section>

          <section className="cs-version-card">
            <div className="cs-version-icon"><Play size={20} /></div>
            <h2>最近工程</h2>
            <p>最多保留最近打开或保存的 8 个工程。</p>
            <div className="cs-version-recent">
              {recent.length === 0 ? <span className="cs-muted">暂无记录</span> : recent.slice(0, 5).map((item) => (
                <button key={item.path} type="button" className="cs-version-recent-row" onClick={() => void openProject(item.path)} disabled={item.path === snapshot.path}>
                  <span><strong>{item.name}</strong><small>{shortDate(item.savedAt)}</small></span>
                  <ArrowUpRight size={14} />
                </button>
              ))}
            </div>
          </section>

          <section className="cs-version-card">
            <div className="cs-version-icon"><RotateCcw size={20} /></div>
            <h2>工程健康</h2>
            <p>提交前会校验轨道、片段、字幕时间与导出范围，防止产生不自洽的工程。</p>
            <dl className="cs-version-dl">
              <div><dt>源素材</dt><dd>{project.sources.length} 个</dd></div>
              <div><dt>轨道 / 片段</dt><dd>{project.tracks.length} 轨 · {project.tracks.reduce((n, t) => n + t.clips.length, 0)} 段</dd></div>
              <div><dt>成片范围</dt><dd>{fmtTime(project.settings.exportInTick ?? 0, true)} – {fmtTime(project.settings.exportOutTick ?? duration, true)}</dd></div>
              <div><dt>校验警告</dt><dd>{project.warnings.length === 0 ? '无' : `${project.warnings.length} 条`}</dd></div>
            </dl>
          </section>
        </div>
      </div>
    </div>
  );
}