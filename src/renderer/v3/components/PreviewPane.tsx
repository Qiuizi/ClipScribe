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
  Layers3,
} from 'lucide-react';
import {
  TICKS_PER_SECOND,
  clipAtTimelineTick,
  clipTimelineEnd,
  exportBounds,
  fmtTime,
  timelineTickToSourceSec,
  type Caption,
  type PreviewPlan,
  type PreviewPrepareResult,
  type ProjectView,
} from '../types';
import { gw, isDesktop, resolvePreviewUrl } from '../api';
import { useEditor } from '../store';

const PREVIEW_CHUNK_SECONDS = 4;
const PREVIEW_CHUNK_TICKS = PREVIEW_CHUNK_SECONDS * TICKS_PER_SECOND;
const PLAN_BUCKET_TICKS = Math.round(TICKS_PER_SECOND / 10);

type ProxyPreview = {
  url: string;
  startTick: number;
  endTick: number;
  key: string;
};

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
  const revision = snapshot?.revision ?? 0;
  const projectId = project?.projectId ?? null;

  const [previewUrls, setPreviewUrls] = useState<Record<string, string | null>>({});
  const [previewPlan, setPreviewPlan] = useState<PreviewPlan | null>(null);
  const [proxy, setProxy] = useState<ProxyPreview | null>(null);
  const [proxyState, setProxyState] = useState<'idle' | 'loading' | 'ready' | 'fallback'>('idle');
  const [muted, setMuted] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);

  const sourceKey = project?.sources.map((s) => `${s.id}:${s.path}`).join('|') ?? '';
  const total = project?.timelineDurationTick ?? 0;
  const atTick = project ? previewTick(project, currentTick) : 0;
  const mapping = project ? timelineTickToSourceSec(project, atTick) : null;
  const activeClip = mapping?.clip ?? null;
  const activeSourceId = activeClip?.sourceId ?? project?.sources[0]?.id ?? null;
  const previewUrl = activeSourceId ? previewUrls[activeSourceId] : null;
  const activeCaption = project ? activeCaptionAt(project, currentTick) : null;
  const bounds = useMemo(() => (project ? exportBounds(project) : { inTick: 0, outTick: 0 }), [project]);
  const chunkStartTick = Math.max(0, Math.floor(atTick / PREVIEW_CHUNK_TICKS) * PREVIEW_CHUNK_TICKS);
  const planTick = Math.max(0, Math.floor(atTick / PLAN_BUCKET_TICKS) * PLAN_BUCKET_TICKS);

  // 原始素材 URL（旧单源回退用）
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

  // 切换工程时清空旧工程的预览派生状态
  useEffect(() => {
    setProxy(null);
    setProxyState('idle');
    setPreviewPlan(null);
    setVideoFailed(false);
  }, [projectId]);

  // 浏览器演示：按时间点读取只读 PreviewPlan，驱动多轨演示合成层
  useEffect(() => {
    if (!projectId || isDesktop) return;
    let cancelled = false;
    (async () => {
      const res = await gw<PreviewPlan>('preview.plan', {
        projectId,
        tick: planTick,
        chunkSeconds: PREVIEW_CHUNK_SECONDS,
      });
      if (!cancelled && res.ok) setPreviewPlan(res.data);
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, revision, planTick]);

  // 桌面端：按分片请求 Rust 引擎渲染/命中合成代理，编辑提交（revision 变化）后自动失效
  useEffect(() => {
    if (!isDesktop || !projectId) return;
    if (total <= 0) {
      setProxy(null);
      setProxyState('fallback');
      return;
    }
    let cancelled = false;
    setProxyState('loading');
    (async () => {
      const res = await gw<PreviewPrepareResult>('preview.prepare', {
        projectId,
        tick: chunkStartTick,
        chunkSeconds: PREVIEW_CHUNK_SECONDS,
      });
      if (cancelled) return;
      if (!res.ok) {
        setProxy(null);
        setProxyState('fallback');
        return;
      }
      setPreviewPlan(res.data.plan);
      if (res.data.mode === 'proxy' && res.data.path) {
        const url = await resolvePreviewUrl(res.data.path);
        if (cancelled) return;
        if (url) {
          setProxy({
            url,
            startTick: res.data.plan.chunkStartTick,
            endTick: res.data.plan.chunkEndTick,
            key: res.data.plan.cacheKey,
          });
          setProxyState('ready');
          return;
        }
      }
      setProxy(null);
      setProxyState('fallback');
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, revision, chunkStartTick, total]);

  const usingProxy = Boolean(proxy) && !videoFailed && proxyState !== 'fallback';
  const effectiveVideoUrl = usingProxy ? proxy?.url ?? null : previewUrl;
  const hasRealVideo = Boolean(effectiveVideoUrl) && !videoFailed;
  const demoPlan = !isDesktop && !hasRealVideo ? previewPlan : null;
  const source = project?.sources.find((s) => s.id === activeSourceId);
  const previewMode = usingProxy
    ? 'proxy'
    : hasRealVideo
      ? 'single-source'
      : isDesktop
        ? 'fallback'
        : demoPlan?.hasMultitrack
          ? 'demo-multitrack'
          : 'demo-scene';
  const demoVideoLayers = demoPlan?.videoLayers ?? [];
  const demoBrollLayer = demoVideoLayers.find((layer) => layer.isOverlay && !layer.overlay);
  const demoPipLayer = demoVideoLayers.find((layer) => layer.isOverlay && layer.overlay);
  const demoBaseLayer = demoVideoLayers.find((layer) => !layer.isOverlay);
  const demoBlurred =
    Boolean(demoPlan?.blurredBackground) && project?.settings.aspect !== 'origin' && !demoBrollLayer;
  const showCaptionOverlay = !usingProxy && Boolean(activeCaption);
  const modeChipText =
    usingProxy && proxyState === 'loading'
      ? '更新合成预览…'
      : usingProxy
        ? '合成预览'
        : demoPlan?.hasMultitrack
          ? '多轨合成预览'
          : null;

  const syncVideoToTick = () => {
    const video = videoRef.current;
    if (!video || !project) return;
    if (usingProxy && proxy) {
      const relSec = Math.max(0, (atTick - proxy.startTick) / TICKS_PER_SECOND);
      const durationSec = Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : Math.max(0, (proxy.endTick - proxy.startTick) / TICKS_PER_SECOND);
      const target = Math.max(0, Math.min(relSec, Math.max(0, durationSec - 0.04)));
      if (video.readyState >= 1 && Math.abs(video.currentTime - target) > 0.2) {
        try {
          video.currentTime = target;
        } catch {
          // 忽略尚未可跳转的瞬时错误
        }
      }
      video.volume = muted ? 0 : 1;
      video.muted = muted;
      return;
    }
    if (!previewUrl || !mapping) return;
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
  };

  // 同步 HTMLVideoElement 到时间线时钟（代理模式按分片内相对时间）
  useEffect(() => {
    syncVideoToTick();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, usingProxy, proxy?.url, proxy?.startTick, proxy?.endTick, atTick, mapping?.seconds, muted, previewUrl]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !project) return;
    if (playing) {
      if (usingProxy && proxy) {
        const inChunk = atTick >= proxy.startTick && atTick < proxy.endTick;
        if (inChunk) {
          void video.play().catch(() => undefined);
        } else {
          video.pause();
        }
      } else if (previewUrl) {
        const rate = activeClip?.speed ?? 1;
        video.playbackRate = Math.max(0.25, Math.min(4, rate));
        void video.play().catch(() => undefined);
      }
    } else {
      video.pause();
    }
  }, [playing, usingProxy, proxy?.url, proxy?.startTick, proxy?.endTick, previewUrl, activeClip?.speed, atTick, project]);

  useEffect(() => {
    setVideoFailed(false);
  }, [effectiveVideoUrl, previewUrl]);

  if (!project) return null;

  const progress = total > 0 ? Math.max(0, Math.min(1, currentTick / total)) : 0;
  const inPct = total > 0 ? (bounds.inTick / total) * 100 : 0;
  const outPct = total > 0 ? (bounds.outTick / total) * 100 : 100;
  const aspect = project.settings.aspect;
  const aspectClass =
    aspect === 'vertical' ? 'is-vertical' : aspect === 'square' ? 'is-square' : 'is-wide';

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
      <div
        className={`cs-preview-frame ${aspectClass} ${demoBlurred ? 'is-blurred-bg' : ''}`}
        ref={frameRef}
        data-preview-mode={previewMode}
        data-preview-layers={demoPlan ? demoPlan.videoLayers.length : 0}
        data-preview-chunk={previewPlan ? `${previewPlan.chunkStartTick}-${previewPlan.chunkEndTick}` : ''}
        data-proxy-state={proxyState}
      >
        {hasRealVideo ? (
          <video
            key={effectiveVideoUrl ?? 'video'}
            ref={videoRef}
            src={effectiveVideoUrl ?? undefined}
            className="cs-video"
            playsInline
            preload="auto"
            onLoadedMetadata={syncVideoToTick}
            onError={() => setVideoFailed(true)}
            onClick={togglePlay}
          />
        ) : (
          <>
            <div className="cs-demo-scene" aria-label="演示画面">
              <div className="cs-demo-sky" />
              <div className="cs-demo-sun" />
              <div className="cs-demo-mountain cs-m1" />
              <div className="cs-demo-mountain cs-m2" />
              <div className="cs-demo-mountain cs-m3" />
              <div className="cs-demo-road" />
              <div className="cs-demo-vignette" />
              {demoBlurred ? (
                <div className="cs-demo-fg-card">
                  <span>{demoBaseLayer?.label ?? '前景画面'}</span>
                  <small>{aspect === 'vertical' ? '9:16 竖屏 · 模糊背景' : '1:1 方屏 · 模糊背景'}</small>
                </div>
              ) : null}
              <div className="cs-demo-label">
                <span>{demoPlan?.hasMultitrack ? '多轨合成画面' : '演示画面'}</span>
                <small>
                  {demoPlan?.hasMultitrack
                    ? '预览层与导出使用同一份渲染计划'
                    : '导入真实素材后这里会显示原片'}
                </small>
              </div>
              {source ? (
                <div className="cs-demo-filename">
                  {source.path.split(/[\\/]/).pop()} · {fmtTime(atTick, true)}
                </div>
              ) : (
                <div className="cs-demo-filename">空工程 · 导入素材后可预览</div>
              )}
            </div>
            {demoBrollLayer ? (
              <div className="cs-demo-broll" data-preview-layer="broll">
                <div className="cs-demo-broll-tag">
                  <Layers3 size={12} /> B-roll · {demoBrollLayer.label}
                </div>
              </div>
            ) : null}
            {demoPipLayer?.overlay ? (
              <div
                className={`cs-demo-pip ${demoPipLayer.overlay.fit === 'contain' ? 'is-contain' : ''}`}
                data-preview-layer="pip"
                style={{
                  left: `${demoPipLayer.overlay.x * 100}%`,
                  top: `${demoPipLayer.overlay.y * 100}%`,
                  width: `${demoPipLayer.overlay.width * 100}%`,
                  height: `${demoPipLayer.overlay.height * 100}%`,
                  opacity: demoPipLayer.overlay.opacity,
                }}
              >
                <span>{demoPipLayer.label}</span>
              </div>
            ) : null}
          </>
        )}

        {showCaptionOverlay && activeCaption && !expanded ? (
          <div
            className={`cs-subtitle-overlay align-${project.captionStyle.alignment}`}
            style={captionStyleObject(project, activeCaption)}
          >
            <span data-caption-overlay>{activeCaption.text}</span>
          </div>
        ) : null}

        {showCaptionOverlay && activeCaption && expanded ? (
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
          {modeChipText ? (
            <span className={`cs-preview-mode-chip is-${previewMode}`}>
              <Layers3 size={11} />
              {modeChipText}
            </span>
          ) : null}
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