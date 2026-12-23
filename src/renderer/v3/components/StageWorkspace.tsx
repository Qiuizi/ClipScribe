import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Captions,
  CircleAlert,
  Film,
  FolderOpen,
  Image as ImageIcon,
  LoaderCircle,
  Lock,
  Magnet,
  Mic,
  Music,
  PictureInPicture2,
  Pause,
  Play,
  Plus,
  Scissors,
  SplitSquareHorizontal,
  Trash2,
  Unlock,
  Upload,
  Volume2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  TICKS_PER_SECOND,
  clipAtTimelineTick,
  clipDurationTick,
  clipTimelineEnd,
  exportBounds,
  fmtTime,
  tickToSec,
  type Clip,
  type ProjectView,
} from '../types';
import { linkedClipIds, useEditor } from '../store';
import { PreviewPane } from './PreviewPane';
import { baseName, isRunningTask, sourceName } from '../helpers';
import { gw } from '../api';

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function MediaLibrary() {
  const snapshot = useEditor((s) => s.snapshot);
  const setView = useEditor((s) => s.setView);
  const importMedia = useEditor((s) => s.importMedia);
  const tasks = useEditor((s) => s.tasks);
  const loadTasks = useEditor((s) => s.loadTasks);
  const notify = useEditor((s) => s.notify);
  const selectCaption = useEditor((s) => s.selectCaption);
  const totalTicks = snapshot?.project.timelineDurationTick ?? 0;

  if (!snapshot) return null;
  const project = snapshot.project;
  const activeTasks = tasks.filter((t) => isRunningTask(t) || t.status === 'failed');
  const cancelTask = async (taskId: string) => {
    const res = await gw('task.cancel', { taskId });
    if (!res.ok) notify('error', res.error.message);
    await loadTasks();
  };

  return (
    <aside className="cs-media-lib" aria-label="素材库">
      <div className="cs-media-head">
        <div>
          <strong>素材库</strong>
          <small>{project.sources.length} 个素材 · {project.captions.length} 句字幕</small>
        </div>
        <button type="button" className="cs-dark-icon-btn" onClick={() => void importMedia()} title="导入新素材（新建工程）" aria-label="导入素材">
          <Plus size={16} />
        </button>
      </div>

      <div className="cs-media-scroll">
        <div className="cs-media-section-title"><span>视频 / 音频</span><em>{project.sources.length}</em></div>
        {project.sources.length === 0 ? (
          <button type="button" className="cs-media-import-empty" onClick={() => void importMedia()}>
            <Upload size={18} />
            <span>导入视频或音频</span>
            <small>自动建时间线与字幕轨</small>
          </button>
        ) : (
          <div className="cs-media-list">
            {project.sources.map((source, index) => {
              const media = source.media;
              const onTimeline = project.tracks.some((t) => t.clips.some((c) => c.sourceId === source.id));
              return (
                <button
                  key={source.id}
                  type="button"
                  className={`cs-media-item ${index === 0 ? 'is-active' : ''}`}
                  title={source.path}
                  onClick={() => notify('info', onTimeline ? '这个素材已经在时间线上' : '这个素材还没有放入时间线')}
                >
                  <span className="cs-media-thumb">
                    <Film size={17} />
                    <em>{fmtTime(media?.durationTick ?? 0, true)}</em>
                  </span>
                  <span className="cs-media-info">
                    <strong>{baseName(source.path)}</strong>
                    <small>
                      {media?.width && media?.height ? `${media.width}×${media.height}` : '分辨率未知'} · {media?.fps ? `${Math.round(media.fps)}fps` : '自适应帧率'}
                    </small>
                    <span className="cs-media-usage">
                      {media?.hasAudio ? <Volume2 size={11} /> : null}
                      {onTimeline ? '已在时间线' : '未使用'}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div className="cs-media-section-title">
          <span>字幕轨</span>
          <em>{project.captions.length}</em>
        </div>
        {project.captions.length === 0 ? (
          <div className="cs-media-empty-hint">还没有字幕。回到文稿剪辑室做本地转写，或手动添加一句。</div>
        ) : (
          <div className="cs-media-captions">
            {project.captions.slice(0, 6).map((caption, index) => (
              <button
                key={caption.id}
                type="button"
                className="cs-media-caption-row"
                onClick={() => selectCaption(caption.id)}
                title={caption.text}
              >
                <span>S{index + 1}</span>
                <p>{caption.text}</p>
                <em>{fmtTime(caption.startTick, true)}</em>
              </button>
            ))}
            {project.captions.length > 6 ? (
              <button type="button" className="cs-media-more" onClick={() => setView('script')}>
                还有 {project.captions.length - 6} 句 · 去文稿查看
              </button>
            ) : null}
          </div>
        )}

        <div className="cs-media-section-title">
          <span>后台任务</span>
          <em>{activeTasks.length}</em>
        </div>
        {activeTasks.length === 0 ? (
          <div className="cs-media-empty-hint">没有正在运行的任务。</div>
        ) : (
          <div className="cs-task-list">
            {activeTasks.map((task) => (
              <div key={task.id} className={`cs-task-card is-${task.status}`}>
                <div className="cs-task-card-head">
                  <span>{task.kind === 'asr' ? <Mic size={12} /> : <Film size={12} />}{task.kind === 'asr' ? '本地转写' : '导出成片'}</span>
                  {isRunningTask(task) ? (
                    <button type="button" onClick={() => void cancelTask(task.id)} title="取消任务" aria-label="取消任务">
                      <Trash2 size={12} />
                    </button>
                  ) : null}
                </div>
                <div className="cs-task-card-stage">
                  {isRunningTask(task) ? <LoaderCircle size={12} className="cs-spin" /> : <CircleAlert size={12} />}
                  <span>{task.error?.message ?? task.stage ?? task.status}</span>
                </div>
                {isRunningTask(task) ? (
                  <div className="cs-task-card-bar"><span style={{ width: `${Math.max(4, task.progress)}%` }} /></div>
                ) : task.error?.hint ? <p>{task.error.hint}</p> : null}
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}

function SourceMonitor() {
  const snapshot = useEditor((s) => s.snapshot);
  const currentTick = useEditor((s) => s.currentTick);
  const selectedClipId = useEditor((s) => s.selectedClipId);
  const project = snapshot?.project;
  if (!project) return null;
  const selected = selectedClipId
    ? project.tracks.flatMap((t) => t.clips).find((c) => c.id === selectedClipId)
    : null;
  const active = selected ?? clipAtTimelineTick(project, currentTick)?.clip ?? null;
  const hasSource = project.sources.length > 0;

  return (
    <div className="cs-source-monitor">
      <div className="cs-monitor-head">
        <span><span className="cs-monitor-dot is-source" />源监视器</span>
        <small>{active ? baseName(sourceName(project, active.sourceId)) : '未选择素材'}</small>
      </div>
      <div className="cs-source-frame">
        {hasSource ? (
          <div className="cs-demo-scene is-small">
            <div className="cs-demo-sky" />
            <div className="cs-demo-sun" />
            <div className="cs-demo-mountain cs-m1" />
            <div className="cs-demo-mountain cs-m2" />
            <div className="cs-demo-mountain cs-m3" />
            <div className="cs-demo-road" />
            <div className="cs-demo-vignette" />
            <div className="cs-source-badge">源素材 · 入点 {active ? fmtTime(active.sourceInTick) : '00:00.0'}</div>
          </div>
        ) : (
          <div className="cs-monitor-empty"><FolderOpen size={22} /><span>还没有素材</span></div>
        )}
      </div>
      <div className="cs-source-meta">
        {active ? (
          <>
            <span>入 {fmtTime(active.sourceInTick, true)}</span>
            <span>出 {fmtTime(active.sourceOutTick, true)}</span>
            <span>{active.speed.toFixed(2)}×</span>
            <span>{Math.round(active.volume * 100)}%</span>
          </>
        ) : (
          <span>选中时间线片段后显示源区间</span>
        )}
      </div>
    </div>
  );
}

function Waveform({ seed, count = 28 }: { seed: string; count?: number }) {
  const bars = useMemo(() => {
    let hash = 7;
    for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) % 9973;
    return Array.from({ length: count }, (_, i) => {
      const v = Math.abs(Math.sin(hash + i * 0.71) * Math.cos(i * 0.31 + hash * 0.01));
      return Math.max(16, Math.round(v * 88));
    });
  }, [seed, count]);
  return (
    <div className="cs-waveform" aria-hidden="true">
      {bars.map((h, i) => (
        <i key={i} style={{ height: `${h}%` }} />
      ))}
    </div>
  );
}

function TimelinePanel() {
  const snapshot = useEditor((s) => s.snapshot);
  const currentTick = useEditor((s) => s.currentTick);
  const playing = useEditor((s) => s.playing);
  const togglePlay = useEditor((s) => s.togglePlay);
  const seek = useEditor((s) => s.seek);
  const selectedClipId = useEditor((s) => s.selectedClipId);
  const selectClip = useEditor((s) => s.selectClip);
  const applyOps = useEditor((s) => s.applyOps);
  const addBroll = useEditor((s) => s.addBroll);
  const addMusic = useEditor((s) => s.addMusic);
  const notify = useEditor((s) => s.notify);
  const [pxPerSec, setPxPerSec] = useState(72);
  const [linked, setLinked] = useState(true);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const project = snapshot?.project;
  const totalTick = project?.timelineDurationTick ?? 0;
  const totalSec = Math.max(0.1, tickToSec(totalTick));
  const bounds = project ? exportBounds(project) : { inTick: 0, outTick: 0 };
  const laneWidth = Math.max(480, totalSec * pxPerSec + 40);
  const playheadPx = tickToSec(currentTick) * pxPerSec;

  const selectedClip: Clip | null = selectedClipId && project
    ? project.tracks.flatMap((t) => t.clips).find((c) => c.id === selectedClipId) ?? null
    : null;

  const targetAtPlayhead = useMemo(() => {
    if (!project) return null;
    if (selectedClip) {
      const end = clipTimelineEnd(selectedClip);
      if (currentTick > selectedClip.timelineStartTick && currentTick < end) return selectedClip;
    }
    return clipAtTimelineTick(project, currentTick)?.clip ?? null;
  }, [project, selectedClip, currentTick]);

  useEffect(() => {
    if (!playing || !scrollRef.current) return;
    const el = scrollRef.current;
    const x = playheadPx;
    if (x > el.scrollLeft + el.clientWidth - 80) el.scrollLeft = x - el.clientWidth * 0.35;
    if (x < el.scrollLeft + 20) el.scrollLeft = Math.max(0, x - 40);
  }, [playing, playheadPx]);

  const splitAtPlayhead = async () => {
    if (!project) return;
    if (!targetAtPlayhead) {
      notify('info', '把播放头移到某个片段内部，或先选中一个片段，再切分');
      return;
    }
    const clip = targetAtPlayhead;
    if (currentTick <= clip.timelineStartTick || currentTick >= clipTimelineEnd(clip)) {
      notify('info', '播放头需要落在所选片段内部才能切分');
      return;
    }
    await applyOps(
      [{ op: 'timeline.split', clipId: clip.id, atTimelineTick: currentTick, linked }],
      `已在 ${fmtTime(currentTick)} 切分片段`,
    );
  };

  const removeSelected = async () => {
    if (!project || !selectedClip) {
      notify('info', '先在时间线上点选一个片段');
      return;
    }
    const clipIds = linked ? linkedClipIds(project, selectedClip.id) : [selectedClip.id];
    const ok = await applyOps(
      [{ op: 'timeline.remove_clips', clipIds, ripple: 'shift_following' }],
      linked && clipIds.length > 1 ? '已删除联动片段并前移后续内容' : '已删除片段并前移后续内容',
    );
    if (ok) useEditor.setState({ selectedClipId: null });
  };

  const moveSelected = async (direction: -1 | 1) => {
    if (!project || !selectedClip) {
      notify('info', '先选中一个片段');
      return;
    }
    const ids = linked ? linkedClipIds(project, selectedClip.id) : [selectedClip.id];
    const ops: Array<{ op: 'timeline.move'; clipId: string; toIndex: number }> = [];
    for (const id of ids) {
      for (const track of project.tracks) {
        const index = track.clips.findIndex((c) => c.id === id);
        if (index < 0) continue;
        const toIndex = Math.max(0, Math.min(track.clips.length - 1, index + direction));
        if (toIndex !== index) ops.push({ op: 'timeline.move', clipId: id, toIndex });
      }
    }
    if (ops.length === 0) {
      notify('info', direction < 0 ? '已经是第一个片段' : '已经是最后一个片段');
      return;
    }
    await applyOps(ops, direction < 0 ? '片段已前移' : '片段已后移');
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 's' || event.key === 'S') {
        event.preventDefault();
        void splitAtPlayhead();
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        if (!selectedClip) return;
        event.preventDefault();
        void removeSelected();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!project) return null;

  const secToPx = (tick: number) => tickToSec(tick) * pxPerSec;
  const markStep = pxPerSec >= 130 ? 1 : pxPerSec >= 70 ? 2 : 5;
  const labelEvery = markStep * 2;
  const marks: number[] = [];
  for (let s = 0; s <= Math.ceil(totalSec) + labelEvery; s += markStep) marks.push(s);

  const onLaneClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const tick = Math.round(Math.max(0, x / pxPerSec) * TICKS_PER_SECOND);
    seek(Math.min(tick, totalTick));
  };

  const setInPoint = () => void applyOps([{ op: 'timeline.set_export_range', inTick: Math.min(currentTick, Math.max(0, bounds.outTick - 1000)), outTick: bounds.outTick > currentTick ? bounds.outTick : totalTick }], `入点设为 ${fmtTime(currentTick, true)}`);
  const setOutPoint = () => void applyOps([{ op: 'timeline.set_export_range', inTick: bounds.inTick < currentTick ? bounds.inTick : 0, outTick: currentTick }], `出点设为 ${fmtTime(currentTick, true)}`);

  const videoTracks = project.tracks.filter((t) => t.kind === 'video');
  const audioTracks = project.tracks.filter((t) => t.kind === 'audio');
  const otherTracks = project.tracks.filter((t) => t.kind !== 'video' && t.kind !== 'audio');

  return (
    <section className="cs-timeline-panel" aria-label="多轨时间线">
      <header className="cs-timeline-toolbar">
        <div className="cs-timeline-tools-left">
          <button type="button" className="cs-dark-play-btn" onClick={togglePlay} aria-label={playing ? '暂停' : '播放'} title="播放 / 暂停 (空格)">
            {playing ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
          </button>
          <div className="cs-timeline-timecode">
            <strong>{fmtTime(currentTick)}</strong>
            <span>/ {fmtTime(totalTick)}</span>
          </div>
          <span className="cs-tl-divider" />
          <button type="button" className="cs-tl-btn is-accent" onClick={() => void splitAtPlayhead()} title="在播放头处切分片段 (S)">
            <SplitSquareHorizontal size={14} /> 切分
          </button>
          <button type="button" className="cs-tl-btn" onClick={() => void removeSelected()} disabled={!selectedClip} title="删除所选片段并前移 (Delete)">
            <Trash2 size={14} /> 删除
          </button>
          <button type="button" className="cs-tl-btn is-icon" onClick={() => void moveSelected(-1)} disabled={!selectedClip} title="在前移一个位置"><ArrowLeft size={14} /></button>
          <button type="button" className="cs-tl-btn is-icon" onClick={() => void moveSelected(1)} disabled={!selectedClip} title="后移一个位置"><ArrowRight size={14} /></button>
          <button type="button" className="cs-tl-btn" onClick={() => void addBroll(false)} title="在播放头位置添加 4 秒全屏 B-roll（视频或图片空镜）">
            <ImageIcon size={14} /> 加 B-roll
          </button>
          <button type="button" className="cs-tl-btn" onClick={() => void addBroll(true)} title="在播放头位置添加 4 秒画中画（右上角叠层）">
            <PictureInPicture2 size={14} /> 画中画
          </button>
          <button type="button" className="cs-tl-btn" onClick={() => void addMusic()} title="从片头添加背景音乐（25% 音量、淡入淡出、自动闪避）">
            <Music size={14} /> 加音乐
          </button>
          <button className={`cs-tl-btn ${linked ? 'is-on' : ''}`} onClick={() => setLinked((v) => !v)} title="视频与音频联动编辑">
            {linked ? <Lock size={13} /> : <Unlock size={13} />} 联动
          </button>
        </div>
        <div className="cs-timeline-tools-right">
          <span className="cs-inout-chip" title="导出范围">
            <Magnet size={12} /> 入 {fmtTime(bounds.inTick, true)} · 出 {fmtTime(bounds.outTick, true)}
          </span>
          <button type="button" className="cs-tl-btn is-icon-text" onClick={setInPoint} title="把当前播放头设为导出入点">设入点</button>
          <button type="button" className="cs-tl-btn is-icon-text" onClick={setOutPoint} title="把当前播放头设为导出出点">设出点</button>
          <div className="cs-zoom">
            <ZoomOut size={13} />
            <input type="range" min={36} max={180} step={2} value={pxPerSec} aria-label="时间线缩放" onChange={(e) => setPxPerSec(Number(e.target.value))} />
            <ZoomIn size={13} />
          </div>
        </div>
      </header>

      <div className="cs-timeline-body">
        <div className="cs-track-heads">
          <div className="cs-track-head is-ruler"><span>轨道</span><small>{project.tracks.length} 轨 + 字幕</small></div>
          <div className="cs-track-head is-subtitle"><Captions size={13} /><span>V2 字幕</span></div>
          {videoTracks.map((track, i) => (
            <div key={track.id} className="cs-track-head is-video">
              <Film size={13} /><span>V{i + 1} {track.name}</span>
            </div>
          ))}
          {otherTracks.map((track) => (
            <div key={track.id} className="cs-track-head"><span>{track.name}</span></div>
          ))}
          {audioTracks.map((track, i) => (
            <div key={track.id} className="cs-track-head is-audio">
              <Music size={13} /><span>A{i + 1} {track.name}</span>
            </div>
          ))}
        </div>

        <div className="cs-timeline-scroll" ref={scrollRef}>
          <div
            className="cs-timeline-canvas"
            style={{ width: laneWidth, ['--px-sec' as string]: `${pxPerSec}px` }}
          >
            <div className="cs-ruler" onClick={onLaneClick}>
              {marks.map((s) => (
                <div key={s} className={`cs-ruler-mark ${s % labelEvery === 0 ? 'is-major' : ''}`} style={{ left: s * pxPerSec }}>
                  {s % labelEvery === 0 ? <span>{fmtTime(s * TICKS_PER_SECOND, true)}</span> : null}
                </div>
              ))}
            </div>

            {bounds.inTick > 0 ? <div className="cs-outside-dim" style={{ left: 0, width: secToPx(bounds.inTick) }} /> : null}
            {bounds.outTick < totalTick ? <div className="cs-outside-dim" style={{ left: secToPx(bounds.outTick), width: Math.max(0, laneWidth - secToPx(bounds.outTick)) }} /> : null}

            <div className="cs-lanes">
              <div className="cs-lane is-subtitle" onClick={onLaneClick}>
                {project.captions.map((caption) => (
                  <button
                    key={caption.id}
                    type="button"
                    className={`cs-caption-block ${currentTick >= caption.startTick && currentTick < caption.endTick ? 'is-current' : ''}`}
                    style={{ left: secToPx(caption.startTick), width: Math.max(14, secToPx(caption.endTick - caption.startTick)) }}
                    title={caption.text}
                    onClick={(e) => {
                      e.stopPropagation();
                      useEditor.getState().selectCaption(caption.id);
                    }}
                  >
                    {caption.text}
                  </button>
                ))}
              </div>

              {videoTracks.map((track) => (
                <div key={track.id} className="cs-lane is-video" onClick={onLaneClick}>
                  {track.clips.map((clip, idx) => {
                    const width = Math.max(12, secToPx(clipDurationTick(clip)));
                    const selected = selectedClipId === clip.id;
                    return (
                      <button
                        key={clip.id}
                        type="button"
                        className={`cs-clip-block is-video ${selected ? 'is-selected' : ''} ${!clip.enabled ? 'is-disabled' : ''}`}
                        style={{ left: secToPx(clip.timelineStartTick), width }}
                        onClick={(e) => {
                          e.stopPropagation();
                          selectClip(clip.id);
                        }}
                        title={`${sourceName(project, clip.sourceId)} · ${fmtTime(clip.sourceInTick)}–${fmtTime(clip.sourceOutTick)}`}
                      >
                        <span className="cs-clip-stripes" />
                        <span className="cs-clip-label">
                          <Film size={12} />
                          <span>片段 {idx + 1}</span>
                        </span>
                        <span className="cs-clip-sub">{fmtTime(clipDurationTick(clip), true)}</span>
                        {Math.abs(clip.speed - 1) > 0.001 ? <em className="cs-clip-badge">{clip.speed.toFixed(2)}×</em> : null}
                        {clip.overlay ? <em className="cs-clip-badge is-pip">画中画</em> : null}
                      </button>
                    );
                  })}
                  {track.clips.length === 0 ? <span className="cs-lane-empty">拖入或导入素材后显示在这里</span> : null}
                </div>
              ))}

              {audioTracks.map((track) => (
                <div key={track.id} className="cs-lane is-audio" onClick={onLaneClick}>
                  {track.clips.map((clip, idx) => {
                    const width = Math.max(12, secToPx(clipDurationTick(clip)));
                    const selected = selectedClipId === clip.id;
                    return (
                      <button
                        key={clip.id}
                        type="button"
                        className={`cs-clip-block is-audio ${selected ? 'is-selected' : ''} ${!clip.enabled ? 'is-disabled' : ''}`}
                        style={{ left: secToPx(clip.timelineStartTick), width }}
                        onClick={(e) => {
                          e.stopPropagation();
                          selectClip(clip.id);
                        }}
                        title={`${sourceName(project, clip.sourceId)} · 音量 ${Math.round(clip.volume * 100)}%`}
                      >
                        <Waveform seed={`${clip.id}_${idx}`} count={Math.max(10, Math.floor(width / 7))} />
                        <span className="cs-clip-label">
                          <Music size={12} />
                          <span>{idx + 1}</span>
                        </span>
                        {Math.abs(clip.volume - 1) > 0.001 ? <em className="cs-clip-badge">{(clip.volume * 100).toFixed(0)}%</em> : null}
                      </button>
                    );
                  })}
                  {track.clips.length === 0 ? <span className="cs-lane-empty">暂无音频</span> : null}
                </div>
              ))}
            </div>

            <div className="cs-playhead" style={{ left: playheadPx }} aria-hidden="true">
              <span className="cs-playhead-handle" />
              <span className="cs-playhead-line" />
            </div>
            {bounds.inTick > 0 ? <div className="cs-range-marker is-in" style={{ left: secToPx(bounds.inTick) }} title="导出入点" /> : null}
            {bounds.outTick < totalTick && bounds.outTick > 0 ? <div className="cs-range-marker is-out" style={{ left: secToPx(bounds.outTick) }} title="导出出点" /> : null}
          </div>
        </div>
      </div>

      {selectedClip ? (
        <footer className="cs-timeline-foot">
          <span><b>已选片段</b> {baseName(sourceName(project, selectedClip.sourceId))}</span>
          <span>源区间 {fmtTime(selectedClip.sourceInTick)} – {fmtTime(selectedClip.sourceOutTick)}</span>
          <span>速度 {selectedClip.speed.toFixed(2)}×</span>
          <span>音量 {Math.round(selectedClip.volume * 100)}%</span>
          <span>时长 {fmtTime(clipDurationTick(selectedClip), true)}</span>
          {selectedClip.overlay ? <span>画中画 {Math.round(selectedClip.overlay.width * 100)}% · {selectedClip.overlay.fit === 'cover' ? '裁切填充' : '完整显示'}</span> : null}
        </footer>
      ) : (
        <footer className="cs-timeline-foot is-hint">
          <span><Scissors size={12} /> 点击片段选中 · S 切分 · Delete 删除 · 空格播放</span>
          <span>播放头 {fmtTime(currentTick)}</span>
        </footer>
      )}
    </section>
  );
}

export function StageWorkspace() {
  return (
    <div className="cs-stage">
      <MediaLibrary />
      <div className="cs-stage-center">
        <div className="cs-monitors">
          <SourceMonitor />
          <div className="cs-program-monitor">
            <div className="cs-monitor-head">
              <span><span className="cs-monitor-dot is-program" />节目监视器</span>
              <small>成片预览</small>
            </div>
            <PreviewPane compact showInspectorMeta={false} />
          </div>
        </div>
        <TimelinePanel />
      </div>
    </div>
  );
}