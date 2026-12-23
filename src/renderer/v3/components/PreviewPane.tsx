import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  Captions as CaptionsIcon,
  Wand2,
} from 'lucide-react';
import {
  TICKS_PER_SECOND,
  clipAtTimelineTick,
  clipTimelineEnd,
  exportBounds,
  fmtTime,
  timelineTickToSourceSec,
  type Caption,
  type ProjectView,
} from '../types';
import { resolvePreviewUrl } from '../api';
import { useEditor } from '../store';

function activeCaptionAt(project: ProjectView, tick: number): Caption | null {
  return (
    project.captions.find((c) => tick >= c.startTick && tick < c.endTick) ?? null
  );
}

function previewTick(project: ProjectView, tick: number): number {
  const total = project.timelineDurationTick;
  if (total <= 0) return 0;
  if (tick >= total) {
    for (const track of project.tracks) {
      if (track.kind !== 'video') continue;
      const clip = track.clips[track.clips.length - 1];
      if (clip) return Math.max(0, clipTimelineEnd(clip) - Math.round(0.04 * TICKS_PER_SECOND));
    }
    return Math.max(0, total - Math.round(0.04 * TICKS_PER_SECOND));
  }
  return tick;
}

function captionStyleObject(project: ProjectView, caption: Caption): React.CSSProperties {
  const style = project.captionStyle;
  const px = Math.max(12, Math.min(34, style.fontSize / 2.15));
  const outline = Math.max(1, style.outlineWidth / 2.4);
  const shadow = [
    `${outline}px 0 ${style.outlineColor}`,
    `-${outline}px 0 ${style.outlineColor}`,
    `0 ${outline}px ${style.outlineColor}`,
    `0 -${outline}px ${style.outlineColor}`,
    `${outline}px ${outline}px ${style.outlineColor}`,
    `-${outline}px -${outline}px ${style.outlineColor}`,
  ].join(', ');
  const justify = style.alignment === 'top' ? 'flex-start' : style.alignment === 'middle' ? 'center' : 'flex-end';
  return {
    justifyContent: justify,
    alignItems: 'center',
    paddingBottom: style.alignment === 'bottom' ? '6%' : 0,
    paddingTop: style.alignment === 'top' ? '6%' : 0,
    color: style.primaryColor,
    fontWeight: style.bold ? 700 : 500,
  };
}

export function PreviewPane({
  compact = false,
  showInspectorMeta = true,
}: {
  compact?: boolean;
  showInspectorMeta?: boolean;
}) {
  const snapshot = useEditor((s) => s.snapshot);
  const currentTick = useEditor((s) => s.currentTick);
  const playing = useEditor((s) => s.playing);
  const togglePlay = useEditor((s) => s.togglePlay);
  const seek = useEditor((s) => s.seek);
  const project = snapshot?.project ?? null;

  const [previewUrls, setPreviewUrls] = useState<Record<string, string | null>>({});
  const [muted, setMuted] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);

  const sourceKey = project?.sources.map((s) => `${s.id}:${s.path}`).join('|') ?? '';

  useEffect(() => {
    let cancelled = false;
    if (!project || project.sources.length === 0) {
      setPreviewUrls({});
      return;
    }
    (async () => {
      const next: Record<string, string | null> = {};
      for (const source of project.sources) {
        next[source.id] = await resolvePreviewUrl(source.path);
      }
      if (!cancelled) setPreviewUrls(next);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey]);

  const atTick = project ? previewTick(project, currentTick) : 0;
  const mapping = project ? timelineTickToSourceSec(project, atTick) : null;
  const activeClip = mapping?.clip ?? null;
  const activeSourceId = activeClip?.sourceId ?? project?.sources[0]?.id ?? null;
  const previewUrl = activeSourceId ? previewUrls[activeSourceId] : null;
  const activeCaption = project ? activeCaptionAt(project, currentTick) : null;
  const bounds = useMemo(() => (project ? exportBounds(project) : { inTick: 0, outTick: 0 }), [project]);

  // 同步 HTMLVideoElement 到时间线时钟
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !project || !previewUrl || !mapping) return;
    const target = mapping.seconds;
    if (video.readyState < 1) return;
    const active = clipAtTimelineTick(project, atTick);
    const volume = Math.max(0, Math.min(1, active?.clip.volume ?? 1));
    video.volume = volume;
    video.muted = muted || volume <= 0.001;
    if (Math.abs(video.currentTime - target) > 0.35) {
      try {
        video.currentTime = target;
      } catch {
        // 忽略尚未可跳转的瞬时错误
      }
    }
  }, [project, previewUrl, mapping, atTick, muted]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !previewUrl) return;
    if (playing) {
      const rate = activeClip?.speed ?? 1;
      video.playbackRate = Math.max(0.25, Math.min(4, rate));
      void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  }, [playing, previewUrl, activeClip?.speed]);

  useEffect(() => {
    setVideoFailed(false);
  }, [previewUrl]);

  if (!project) return null;

  const total = project.timelineDurationTick;
  const progress = total > 0 ? Math.max(0, Math.min(1, currentTick / total)) : 0;
  const inPct = total > 0 ? (bounds.inTick / total) * 100 : 0;
  const outPct = total > 0 ? (bounds.outTick / total) * 100 : 100;
  const aspect = project.settings.aspect;
  const aspectClass =
    aspect === 'vertical' ? 'is-vertical' : aspect === 'square' ? 'is-square' : 'is-wide';
  const hasRealVideo = Boolean(previewUrl) && !videoFailed;
  const source = project.sources.find((s) => s.id === activeSourceId);

  const toggleFullscreen = () => {
    const el = frameRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
      setExpanded(false);
    } else if (el.requestFullscreen) {
      void el.requestFullscreen().then(() => setExpanded(true)).catch(() => setExpanded((v) => !v));
    } else {
      setExpanded((v) => !v);
    }
  };

  return (
    <div className={`cs-preview ${compact ? 'is-compact' : ''} ${expanded ? 'is-expanded' : ''}`}>
      <div className={`cs-preview-frame ${aspectClass}`} ref={frameRef}>
        {hasRealVideo ? (
          <video
            key={previewUrl ?? 'video'}
            ref={videoRef}
            src={previewUrl ?? undefined}
            className="cs-video"
            playsInline
            preload="auto"
            onError={() => setVideoFailed(true)}
            onClick={togglePlay}
          />
        ) : (
          <div className="cs-demo-scene" aria-label="演示画面">
            <div className="cs-demo-sky" />
            <div className="cs-demo-sun" />
            <div className="cs-demo-mountain cs-m1" />
            <div className="cs-demo-mountain cs-m2" />
            <div className="cs-demo-mountain cs-m3" />
            <div className="cs-demo-road" />
            <div className="cs-demo-vignette" />
            <div className="cs-demo-label">
              <span>演示画面</span>
              <small>导入真实素材后这里会显示原片</small>
            </div>
            {source ? (
              <div className="cs-demo-filename">
                {source.path.split(/[\\/]/).pop()} · {fmtTime(atTick, true)}
              </div>
            ) : (
              <div className="cs-demo-filename">空工程 · 导入素材后可预览</div>
            )}
          </div>
        )}

        {activeCaption && !expanded ? (
          <div
            className={`cs-subtitle-overlay align-${project.captionStyle.alignment}`}
            style={captionStyleObject(project, activeCaption)}
          >
            <span data-caption-overlay>{activeCaption.text}</span>
          </div>
        ) : null}

        {activeCaption && expanded ? (
          <div
            className="cs-subtitle-overlay"
            style={captionStyleObject(project, activeCaption)}
          >
            <span>{activeCaption.text}</span>
          </div>
        ) : null}

        <div className="cs-preview-corner-tl">
          <span className="cs-preview-badge">
            <span className="cs-live-dot" />
            时间线 {fmtTime(currentTick)}
          </span>
        </div>
        <div className="cs-preview-corner-tr">
          <button type="button" className="cs-preview-chip" onClick={() => setExpanded(false)} style={{ display: expanded ? 'inline-flex' : 'none' }}>
            退出全屏
          </button>
          <button type="button" className="cs-preview-chip" onClick={toggleFullscreen} aria-label={expanded ? '退出全屏' : '全屏预览'} title="全屏预览">
            {expanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
        </div>

        <div className="cs-preview-controls" onClick={(e) => e.stopPropagation()}>
          <button type="button" onClick={() => seek(currentTick - TICKS_PER_SECOND)} aria-label="后退 1 秒" title="后退 1 秒">
            <SkipBack size={15} />
          </button>
          <button type="button" className="cs-play-btn" onClick={togglePlay} aria-label={playing ? '暂停' : '播放'} title="播放 / 暂停 (空格)">
            {playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
          </button>
          <button type="button" onClick={() => seek(currentTick + TICKS_PER_SECOND)} aria-label="前进 1 秒" title="前进 1 秒">
            <SkipForward size={15} />
          </button>
          <span className="cs-preview-time">
            {fmtTime(currentTick)} <i>/</i> {fmtTime(total)}
          </span>
          <div className="cs-preview-scrub">
            <div className="cs-preview-track">
              <div className="cs-preview-range" style={{ left: `${inPct}%`, width: `${Math.max(0, outPct - inPct)}%` }} />
              <div className="cs-preview-fill" style={{ width: `${progress * 100}%` }} />
            </div>
            <input
              type="range"
              min={0}
              max={Math.max(1, total)}
              value={currentTick}
              aria-label="预览进度"
              onChange={(e) => seek(Number(e.target.value))}
            />
          </div>
          <button type="button" onClick={() => setMuted((v) => !v)} aria-label={muted ? '取消静音' : '静音'} title={muted ? '取消静音' : '静音'}>
            {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
          </button>
          <button type="button" onClick={toggleFullscreen} aria-label="全屏预览" title="全屏预览">
            {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
        </div>
      </div>

      {showInspectorMeta && !expanded ? (
        <div className="cs-preview-meta">
          <div className="cs-preview-now">
            <span className="cs-now-label"><CaptionsIcon size={14} /> 当前句</span>
            <p>{activeCaption ? activeCaption.text : '当前位置没有字幕，可在文稿里新增一句。'}</p>
          </div>
          <div className="cs-preview-stats">
            <span>
              <b>{fmtTime(bounds.outTick - bounds.inTick, true)}</b>
              成片时长
            </span>
            <span>
              <b>{project.captions.length}</b>
              条字幕
            </span>
            <span>
              <b>{project.sources.length}</b>
              个素材
            </span>
          </div>
          {project.warnings.length > 0 ? (
            <div className="cs-preview-warnings">
              <Wand2 size={13} />
              <span>{project.warnings[0]?.message}</span>
            </div>
          ) : null}
          <button
            type="button"
            className="cs-preview-reset"
            onClick={() => {
              seek(0);
            }}
            title="回到开头"
          >
            <RotateCcw size={13} /> 回到开头
          </button>
        </div>
      ) : null}
    </div>
  );
}