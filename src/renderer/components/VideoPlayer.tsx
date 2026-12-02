/**
 * 预览画面与底部时间轴。
 * 播放头、入点、出点共用一条轨道；滚轮和按钮缩放可见窗口，zoom = 1 时与全片等比例。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Loader2,
  Minus,
  Music,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Volume2,
  VolumeX,
  XCircle,
} from 'lucide-react';
import type { MediaInfoDto, TaskState } from '@shared/ipc';
import {
  chooseTickStep,
  clampViewStart,
  clampZoom,
  percentInView,
  ratioAtTime,
  tickTimes,
  timeAtRatio,
  viewSpan,
  zoomAround,
  zoomToRange,
} from '@shared/timelineView';
import { clampClipRange, computeMarkIn, computeMarkOut, MIN_CLIP_SPAN, type PreviewMode } from '../store';
import { Badge, Button } from './ui';

/** MM:SS.d（或 HH:MM:SS.d）用于播放头与入出点读数 */
export function fmtTimeDec(s: number): string {
  if (!Number.isFinite(s) || s < 0) return '00:00.0';
  const totalTenths = Math.round(s * 10);
  const tenths = totalTenths % 10;
  const totalSec = Math.floor(totalTenths / 10);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const sec = totalSec % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${String(h).padStart(2, '0')}:${mm}:${ss}.${tenths}` : `${mm}:${ss}.${tenths}`;
}

function fmtTimeShort(s: number): string {
  if (!Number.isFinite(s) || s < 0) return '00:00';
  const totalSec = Math.floor(s + 1e-6);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const sec = totalSec % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${String(h).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
}

function fmtZoom(zoom: number): string {
  if (zoom < 1.05) return '全片';
  const rounded = zoom >= 10 ? Math.round(zoom) : Math.round(zoom * 10) / 10;
  return `${rounded}×`;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

export function VideoPlayer({
  url,
  poster,
  mode,
  canSwitchToOutput,
  onModeChange,
  media,
  sourceName,
  outputName,
  onTimeUpdate,
  onDuration,
  trimStart,
  trimEnd,
  speed = 1,
  onTrimChange,
  onOpenExport,
  canExport,
  latestTask,
  modalOpen = false,
  emptyState,
}: {
  url: string | null;
  poster?: string;
  mode: PreviewMode;
  canSwitchToOutput: boolean;
  onModeChange: (m: PreviewMode) => void;
  media: MediaInfoDto | null;
  sourceName?: string | null;
  outputName?: string | null;
  onTimeUpdate?: (t: number) => void;
  onDuration?: (d: number) => void;
  trimStart?: number;
  trimEnd?: number;
  speed?: number;
  onTrimChange?: (patch: { start?: number; end?: number }) => void;
  onOpenExport?: () => void;
  canExport?: boolean;
  latestTask?: TaskState | null;
  modalOpen?: boolean;
  emptyState?: ReactNode;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const dragPlayheadRef = useRef<{ pointerId: number; wasPlaying: boolean } | null>(null);
  const dragHandleRef = useRef<{ which: 'start' | 'end'; pointerId: number } | null>(null);
  const previewSelRef = useRef(false);
  const zoomRef = useRef(1);
  const viewStartRef = useRef(0);

  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [time, setTime] = useState(0);
  const [elementDuration, setElementDuration] = useState(0);
  const [previewSelection, setPreviewSelection] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [videoDecodeUnsupported, setVideoDecodeUnsupported] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [viewStart, setViewStart] = useState(0);

  zoomRef.current = zoom;
  viewStartRef.current = viewStart;

  const activeName = mode === 'output' ? outputName : sourceName;
  const hasVideoTrack = media
    ? !!media.videoCodec
    : mode === 'output'
      ? !/\.(mp3|m4a|wav|aac|ogg|flac|wma|aiff)$/i.test(outputName ?? '')
      : true;
  const effectiveDuration = elementDuration > 0 ? elementDuration : (media?.duration ?? 0);
  const range = clampClipRange(trimStart, trimEnd, effectiveDuration);
  const safeStart = range.start;
  const safeEnd = range.end;
  const selectedDuration = Math.max(0, safeEnd - safeStart);
  const retimedDuration = speed > 0 ? selectedDuration / speed : selectedDuration;
  const zoomClamped = clampZoom(zoom);
  const span = viewSpan(effectiveDuration, zoomClamped);
  const visibleStart = clampViewStart(viewStart, effectiveDuration, zoomClamped);

  const setPreviewSel = useCallback((active: boolean) => {
    previewSelRef.current = active;
    setPreviewSelection(active);
  }, []);

  const applyView = useCallback((nextZoom: number, nextStart: number) => {
    setZoom(nextZoom);
    setViewStart(nextStart);
  }, []);

  useEffect(() => {
    setTime(0);
    setElementDuration(0);
    setPlaying(false);
    setMediaError(null);
    setVideoDecodeUnsupported(false);
    setPreviewSel(false);
    applyView(1, 0);
    if (ref.current) {
      ref.current.pause();
      ref.current.currentTime = 0;
    }
  }, [url, mode, setPreviewSel, applyView]);

  const seekTo = useCallback(
    (nextTime: number) => {
      const clamped = effectiveDuration > 0 ? Math.max(0, Math.min(effectiveDuration, nextTime)) : 0;
      setTime(clamped);
      onTimeUpdate?.(clamped);
      const v = ref.current;
      if (v && !mediaError && Number.isFinite(v.duration) && v.duration > 0) {
        try {
          v.currentTime = Math.min(clamped, v.duration);
        } catch {
          /* ignore seek before metadata */
        }
      }
    },
    [effectiveDuration, mediaError, onTimeUpdate]
  );

  const revealTime = useCallback(
    (t: number) => {
      const duration = effectiveDuration;
      const z = clampZoom(zoomRef.current);
      const currentSpan = viewSpan(duration, z);
      const start = clampViewStart(viewStartRef.current, duration, z);
      if (!(currentSpan > 0)) return;
      if (t < start || t > start + currentSpan) {
        setViewStart(clampViewStart(t - currentSpan * 0.2, duration, z));
      }
    },
    [effectiveDuration]
  );

  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const onTime = () => {
      const t = v.currentTime || 0;
      setTime(t);
      onTimeUpdate?.(t);
      if (!v.paused) revealTime(t);
      if (previewSelRef.current && mode === 'source' && t >= safeEnd - 0.03) {
        v.pause();
        try {
          v.currentTime = safeEnd;
        } catch {
          /* ignore */
        }
        setTime(safeEnd);
        setPreviewSel(false);
      }
    };
    const onDur = () => {
      const d = Number.isFinite(v.duration) ? v.duration : 0;
      setElementDuration(d);
      if (d > 0) onDuration?.(d);
      if (hasVideoTrack && v.videoWidth === 0 && d > 0) {
        setVideoDecodeUnsupported(true);
      } else {
        setVideoDecodeUnsupported(false);
      }
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onEnd = () => {
      setPlaying(false);
      setPreviewSel(false);
    };
    const onError = () => {
      setPlaying(false);
      setPreviewSel(false);
      setMediaError('播放器无法直接预览该媒体编码（FFmpeg 已探测就绪，可正常定位裁剪、转写与导出）');
    };

    v.addEventListener('timeupdate', onTime);
    v.addEventListener('loadedmetadata', onDur);
    v.addEventListener('durationchange', onDur);
    v.addEventListener('play', onPlay);
    v.addEventListener('pause', onPause);
    v.addEventListener('ended', onEnd);
    v.addEventListener('error', onError);
    return () => {
      v.removeEventListener('timeupdate', onTime);
      v.removeEventListener('loadedmetadata', onDur);
      v.removeEventListener('durationchange', onDur);
      v.removeEventListener('play', onPlay);
      v.removeEventListener('pause', onPause);
      v.removeEventListener('ended', onEnd);
      v.removeEventListener('error', onError);
    };
  }, [url, mode, safeEnd, hasVideoTrack, onTimeUpdate, onDuration, setPreviewSel, revealTime]);

  const toggle = useCallback(() => {
    const v = ref.current;
    if (!v || !url || mediaError) return;
    setPreviewSel(false);
    if (v.paused) {
      void v.play().catch(() => undefined);
    } else {
      v.pause();
    }
  }, [url, mediaError, setPreviewSel]);

  const toggleSelectionPreview = useCallback(() => {
    const v = ref.current;
    if (!v || !url || mode !== 'source' || !(effectiveDuration > 0)) return;
    if (previewSelRef.current) {
      v.pause();
      setPreviewSel(false);
      return;
    }
    if (mediaError) return;
    setPreviewSel(true);
    seekTo(safeStart);
    revealTime(safeStart);
    void v.play().catch(() => setPreviewSel(false));
  }, [url, mode, effectiveDuration, mediaError, safeStart, seekTo, setPreviewSel, revealTime]);

  const markIn = useCallback(
    (targetTime = time) => {
      if (mode !== 'source' || !(effectiveDuration > 0)) return;
      const next = computeMarkIn(targetTime, safeEnd, effectiveDuration);
      onTrimChange?.(next);
    },
    [mode, effectiveDuration, safeEnd, time, onTrimChange]
  );

  const markOut = useCallback(
    (targetTime = time) => {
      if (mode !== 'source' || !(effectiveDuration > 0)) return;
      const next = computeMarkOut(targetTime, safeStart, effectiveDuration);
      onTrimChange?.(next);
    },
    [mode, effectiveDuration, safeStart, time, onTrimChange]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (modalOpen || !url || !(effectiveDuration > 0)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableElement(e.target)) return;
      if (e.target === trackRef.current) return;

      if (e.key === 'i' || e.key === 'I') {
        if (mode === 'source') {
          e.preventDefault();
          markIn(time);
        }
      } else if (e.key === 'o' || e.key === 'O') {
        if (mode === 'source') {
          e.preventDefault();
          markOut(time);
        }
      } else if (e.key === ' ' && (e.target as HTMLElement | null)?.tagName !== 'BUTTON') {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalOpen, url, effectiveDuration, mode, time, markIn, markOut, toggle]);

  const timeFromClientX = useCallback(
    (clientX: number): number => {
      const el = trackRef.current;
      const duration = effectiveDuration;
      const currentSpan = viewSpan(duration, clampZoom(zoomRef.current));
      const start = clampViewStart(viewStartRef.current, duration, clampZoom(zoomRef.current));
      if (!el || !(currentSpan > 0)) return 0;
      const rect = el.getBoundingClientRect();
      if (!(rect.width > 0)) return 0;
      const ratio = (clientX - rect.left) / rect.width;
      return Math.round(timeAtRatio(start, currentSpan, ratio) * 100) / 100;
    },
    [effectiveDuration]
  );

  const onTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!url || !(effectiveDuration > 0) || e.button !== 0) return;
    if (e.target !== e.currentTarget && (e.target as HTMLElement).closest('button')) return;
    const v = ref.current;
    const wasPlaying = !!(v && !v.paused);
    if (wasPlaying) v.pause();
    setPreviewSel(false);
    dragPlayheadRef.current = { pointerId: e.pointerId, wasPlaying };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    seekTo(timeFromClientX(e.clientX));
  };

  const onTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragPlayheadRef.current || dragPlayheadRef.current.pointerId !== e.pointerId) return;
    seekTo(timeFromClientX(e.clientX));
  };

  const finishTrackDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragPlayheadRef.current || dragPlayheadRef.current.pointerId !== e.pointerId) return;
    const { wasPlaying } = dragPlayheadRef.current;
    dragPlayheadRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (wasPlaying && ref.current && !mediaError) {
      void ref.current.play().catch(() => undefined);
    }
  };

  const onTrackWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!url || !(effectiveDuration > 0)) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
    const z = clampZoom(zoomRef.current);
    const start = clampViewStart(viewStartRef.current, effectiveDuration, z);
    const currentSpan = viewSpan(effectiveDuration, z);
    const anchor = timeAtRatio(start, currentSpan, ratio);
    const factor = e.deltaY > 0 ? 1 / 1.25 : 1.25;
    const next = zoomAround(effectiveDuration, z, start, anchor, z * factor);
    applyView(next.zoom, next.viewStart);
  };

  const nudgeZoom = (factor: number) => {
    const z = clampZoom(zoomRef.current);
    const start = clampViewStart(viewStartRef.current, effectiveDuration, z);
    const currentSpan = viewSpan(effectiveDuration, z);
    const anchor = Math.min(start + currentSpan, Math.max(start, time));
    const next = zoomAround(effectiveDuration, z, start, anchor, z * factor);
    applyView(next.zoom, next.viewStart);
  };

  const onHandlePointerDown = (which: 'start' | 'end') => (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!url || mode !== 'source' || !(effectiveDuration > 0) || e.button !== 0) return;
    setPreviewSel(false);
    dragHandleRef.current = { which, pointerId: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
  };

  const onHandlePointerMove = (which: 'start' | 'end') => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragHandleRef.current || dragHandleRef.current.which !== which || dragHandleRef.current.pointerId !== e.pointerId) {
      return;
    }
    e.stopPropagation();
    const minSpan = Math.min(MIN_CLIP_SPAN, effectiveDuration / 2);
    const t = timeFromClientX(e.clientX);
    if (which === 'start') {
      const nextStart = Math.max(0, Math.min(safeEnd - minSpan, t));
      onTrimChange?.({ start: Math.round(nextStart * 100) / 100 });
    } else {
      const nextEnd = Math.min(effectiveDuration, Math.max(safeStart + minSpan, t));
      onTrimChange?.({ end: Math.round(nextEnd * 100) / 100 });
    }
  };

  const onHandlePointerUp = (which: 'start' | 'end') => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragHandleRef.current || dragHandleRef.current.which !== which || dragHandleRef.current.pointerId !== e.pointerId) {
      return;
    }
    e.stopPropagation();
    dragHandleRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const onHandleKeyDown = (which: 'start' | 'end') => (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (mode !== 'source' || !(effectiveDuration > 0)) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    e.stopPropagation();
    const step = (e.shiftKey ? 5 : 0.5) * (e.key === 'ArrowRight' ? 1 : -1);
    const minSpan = Math.min(MIN_CLIP_SPAN, effectiveDuration / 2);
    if (which === 'start') {
      const nextStart = Math.max(0, Math.min(safeEnd - minSpan, safeStart + step));
      onTrimChange?.({ start: Math.round(nextStart * 100) / 100 });
    } else {
      const nextEnd = Math.min(effectiveDuration, Math.max(safeStart + minSpan, safeEnd + step));
      onTrimChange?.({ end: Math.round(nextEnd * 100) / 100 });
    }
  };

  const onTrackKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!url || !(effectiveDuration > 0)) return;
    const step = e.shiftKey ? 5 : 0.5;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setPreviewSel(false);
      seekTo(time - step);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setPreviewSel(false);
      seekTo(time + step);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setPreviewSel(false);
      seekTo(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setPreviewSel(false);
      seekTo(effectiveDuration);
    } else if (e.key === ' ') {
      e.preventDefault();
      toggle();
    } else if ((e.key === 'i' || e.key === 'I') && mode === 'source') {
      e.preventDefault();
      markIn(time);
    } else if ((e.key === 'o' || e.key === 'O') && mode === 'source') {
      e.preventDefault();
      markOut(time);
    } else if (e.key === '=' || e.key === '+') {
      e.preventDefault();
      nudgeZoom(1.25);
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      nudgeZoom(1 / 1.25);
    }
  };

  const playPct = span > 0 ? percentInView(visibleStart, span, time) : 0;
  const startRatio = span > 0 ? ratioAtTime(visibleStart, span, safeStart) : 0;
  const endRatio = span > 0 ? ratioAtTime(visibleStart, span, safeEnd) : 1;
  const showStartHandle = mode === 'source' && span > 0 && startRatio >= -0.02 && startRatio <= 1.02;
  const showEndHandle = mode === 'source' && span > 0 && endRatio >= -0.02 && endRatio <= 1.02;
  const startPct = Math.max(0, Math.min(100, startRatio * 100));
  const endPct = Math.max(0, Math.min(100, endRatio * 100));
  const ticks = tickTimes(visibleStart, span);
  const tickStep = chooseTickStep(span);
  const ready = !!url && effectiveDuration > 0;

  const panTo = (t: number) => {
    const z = clampZoom(zoomRef.current);
    const currentSpan = viewSpan(effectiveDuration, z);
    applyView(z, clampViewStart(t - currentSpan / 2, effectiveDuration, z));
  };

  return (
    <div className="contents">
      <section className="col-start-1 row-start-1 flex min-h-0 flex-col overflow-hidden bg-[#05070a]">
        {url && (
          <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface/90 px-3">
            <div className="flex min-w-0 items-center gap-2">
              {canSwitchToOutput ? (
                <div className="inline-flex rounded-lg border border-border bg-bg/60 p-0.5" role="tablist" aria-label="预览模式">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'source'}
                    onClick={() => onModeChange('source')}
                    className={`rounded-md px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                      mode === 'source' ? 'bg-brand text-white' : 'text-fg-subtle hover:text-fg'
                    }`}
                  >
                    原片
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'output'}
                    onClick={() => onModeChange('output')}
                    className={`rounded-md px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                      mode === 'output' ? 'bg-success/20 text-success' : 'text-fg-subtle hover:text-fg'
                    }`}
                  >
                    上次导出
                  </button>
                </div>
              ) : (
                <Badge tone={mode === 'output' ? 'success' : 'brand'}>{mode === 'output' ? '上次导出' : '原片'}</Badge>
              )}
              {activeName && (
                <span className="truncate font-mono text-[11px] text-fg-muted" title={activeName}>
                  {activeName}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {media && !media.videoCodec && <Badge tone="neutral">纯音频</Badge>}
              {media && media.videoCodec && !media.hasAudio && <Badge tone="warn">无音轨</Badge>}
              {media && media.videoCodec && media.width > 0 && (
                <span className="font-mono text-[10px] text-fg-subtle">
                  {media.width}×{media.height}
                </span>
              )}
            </div>
          </div>
        )}

        <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden">
          {url ? (
            <>
              <video
                ref={ref}
                src={url}
                poster={mode === 'source' ? poster : undefined}
                className={
                  hasVideoTrack && !mediaError
                    ? 'h-full w-full object-contain'
                    : 'pointer-events-none absolute h-0 w-0 opacity-0'
                }
                onClick={toggle}
              />

              {!hasVideoTrack && !mediaError && (
                <div className="flex cursor-pointer flex-col items-center gap-2.5 px-6 text-center" onClick={toggle}>
                  <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-border bg-surface-2 text-brand">
                    <Music size={28} />
                  </div>
                  <div className="text-[13px] font-medium text-fg">{activeName || '纯音频素材'}</div>
                  <div className="text-[11px] text-fg-subtle">
                    {media?.audioCodec ? `编码 ${media.audioCodec.toUpperCase()} · ` : ''}
                    总时长 {fmtTimeDec(effectiveDuration)} · 在下方时间轴上选段
                  </div>
                </div>
              )}

              {mediaError && (
                <div className="flex max-w-md flex-col items-center gap-2 rounded-xl border border-warn/30 bg-warn/8 px-5 py-4 text-center">
                  <AlertCircle size={22} className="text-warn" />
                  <div className="text-[12px] font-medium text-fg">{mediaError}</div>
                  {media && (
                    <div className="font-mono text-[11px] text-fg-subtle">
                      视频: {media.videoCodec || '无'} · 音频: {media.audioCodec || '无'} · 时长 {fmtTimeDec(effectiveDuration)}
                    </div>
                  )}
                </div>
              )}

              {hasVideoTrack && !mediaError && videoDecodeUnsupported && (
                <div className="pointer-events-none absolute inset-x-3 top-3 flex justify-center">
                  <span className="rounded-lg border border-warn/35 bg-surface/90 px-3 py-1 text-[11px] text-warn">
                    当前视频编码浏览器暂不支持画面预览，可正常定位裁剪、转写与导出
                  </span>
                </div>
              )}

              {hasVideoTrack && !mediaError && !playing && !videoDecodeUnsupported && time < 0.2 && (
                <button type="button" onClick={toggle} className="absolute inset-0 flex items-center justify-center" aria-label="播放">
                  <span className="flex h-14 w-14 items-center justify-center rounded-full bg-black/55 backdrop-blur-sm">
                    <Play size={22} className="ml-0.5 text-white" />
                  </span>
                </button>
              )}
            </>
          ) : (
            <div className="h-full w-full">{emptyState}</div>
          )}
        </div>
      </section>

      <section className="col-span-full row-start-2 shrink-0 border-t border-border bg-surface px-4 pb-3 pt-2.5">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={toggle}
            disabled={!url || !!mediaError}
            className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
            aria-label={playing ? '暂停' : '播放'}
            title={playing ? '暂停 (Space)' : '播放 (Space)'}
          >
            {playing ? <Pause size={16} /> : <Play size={16} />}
          </button>
          <button
            type="button"
            onClick={() => {
              const v = ref.current;
              if (!v) return;
              v.muted = !v.muted;
              setMuted(v.muted);
            }}
            disabled={!url}
            className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="试听静音"
            title="试听静音（只影响预览，不影响导出音量）"
          >
            {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
          </button>
          <span className="font-mono text-[12px] tabular-nums text-fg" data-testid="timeline-time">
            {fmtTimeDec(time)} <span className="text-fg-subtle">/ {fmtTimeDec(effectiveDuration)}</span>
          </span>

          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            {mode === 'source' ? (
              <>
                <Button size="sm" variant="secondary" disabled={!ready} onClick={() => markIn(time)} title="将播放头设为入点 (I)">
                  设为入点 I
                </Button>
                <Button size="sm" variant="secondary" disabled={!ready} onClick={() => markOut(time)} title="将播放头设为出点 (O)">
                  设为出点 O
                </Button>
                <Button
                  size="sm"
                  variant={previewSelection ? 'primary' : 'secondary'}
                  disabled={!url || !!mediaError || !ready}
                  onClick={toggleSelectionPreview}
                  title="从入点播放到出点"
                >
                  {previewSelection ? '停止预览' : '预览选区'}
                </Button>
              </>
            ) : (
              <Button size="sm" variant="secondary" icon={<RotateCcw size={12} />} onClick={() => onModeChange('source')}>
                切回原片裁剪
              </Button>
            )}
            <span className="mx-1 h-4 w-px bg-border" />
            <button
              type="button"
              className="rounded-md p-1.5 text-fg-muted hover:bg-surface-3 hover:text-fg disabled:opacity-40"
              disabled={!ready || zoomClamped <= 1.01}
              onClick={() => nudgeZoom(1 / 1.25)}
              aria-label="缩小时间轴"
              title="缩小"
            >
              <Minus size={14} />
            </button>
            <button
              type="button"
              className="min-w-[52px] rounded-md px-1.5 py-1 font-mono text-[11px] text-fg-muted hover:bg-surface-3 hover:text-fg disabled:opacity-40"
              disabled={!ready}
              data-testid="timeline-zoom"
              title="回到全片"
              onClick={() => applyView(1, 0)}
            >
              {fmtZoom(zoomClamped)}
            </button>
            <button
              type="button"
              className="rounded-md p-1.5 text-fg-muted hover:bg-surface-3 hover:text-fg disabled:opacity-40"
              disabled={!ready || zoomClamped >= 64}
              onClick={() => nudgeZoom(1.25)}
              aria-label="放大时间轴"
              title="放大"
            >
              <Plus size={14} />
            </button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!ready || mode !== 'source'}
              onClick={() => {
                const next = zoomToRange(effectiveDuration, safeStart, safeEnd);
                applyView(next.zoom, next.viewStart);
              }}
              title="让当前选区充满时间轴"
            >
              缩放到选区
            </Button>
          </div>
        </div>

        <div className="relative mb-1 h-4" aria-hidden="true">
          {ticks.map((t) => {
            const left = percentInView(visibleStart, span, t);
            const major = tickStep >= 1 ? Math.abs(t / tickStep - Math.round(t / tickStep)) < 0.01 : true;
            return (
              <span
                key={t}
                className="absolute top-0 -translate-x-1/2 font-mono text-[10px] tabular-nums text-fg-subtle"
                style={{ left: `${left}%` }}
              >
                {major ? fmtTimeShort(t) : ''}
              </span>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <div
            ref={trackRef}
            tabIndex={ready ? 0 : -1}
            role="slider"
            aria-label="播放时间轴"
            aria-valuemin={0}
            aria-valuemax={Number(effectiveDuration.toFixed(2))}
            aria-valuenow={Number(time.toFixed(2))}
            data-testid="timeline-track"
            onPointerDown={onTrackPointerDown}
            onPointerMove={onTrackPointerMove}
            onPointerUp={finishTrackDrag}
            onPointerCancel={finishTrackDrag}
            onKeyDown={onTrackKeyDown}
            onWheel={onTrackWheel}
            className="relative flex h-12 flex-1 cursor-pointer touch-none select-none items-center rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            <div className="relative h-3 w-full overflow-hidden rounded-full bg-surface-3">
              {mode === 'source' && span > 0 && (
                <div
                  className="absolute inset-y-0 bg-brand/45"
                  style={{
                    left: `${Math.max(0, Math.min(100, startRatio * 100))}%`,
                    width: `${Math.max(0, Math.min(100, endRatio * 100) - Math.max(0, Math.min(100, startRatio * 100)))}%`,
                  }}
                />
              )}
              {mode === 'output' && span > 0 && (
                <div className="absolute inset-y-0 left-0 bg-success/45" style={{ width: `${playPct}%` }} />
              )}
            </div>

            {showStartHandle && (
              <button
                type="button"
                role="slider"
                aria-label="入点"
                aria-valuemin={0}
                aria-valuemax={Number(effectiveDuration.toFixed(2))}
                aria-valuenow={Number(safeStart.toFixed(2))}
                data-testid="trim-start-handle"
                onPointerDown={onHandlePointerDown('start')}
                onPointerMove={onHandlePointerMove('start')}
                onPointerUp={onHandlePointerUp('start')}
                onPointerCancel={onHandlePointerUp('start')}
                onKeyDown={onHandleKeyDown('start')}
                style={{ left: `${startPct}%` }}
                title={`入点 ${fmtTimeDec(safeStart)}`}
                className="absolute top-1/2 z-10 h-9 w-3.5 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize rounded-sm border-2 border-white bg-brand shadow"
              />
            )}
            {showEndHandle && (
              <button
                type="button"
                role="slider"
                aria-label="出点"
                aria-valuemin={0}
                aria-valuemax={Number(effectiveDuration.toFixed(2))}
                aria-valuenow={Number(safeEnd.toFixed(2))}
                data-testid="trim-end-handle"
                onPointerDown={onHandlePointerDown('end')}
                onPointerMove={onHandlePointerMove('end')}
                onPointerUp={onHandlePointerUp('end')}
                onPointerCancel={onHandlePointerUp('end')}
                onKeyDown={onHandleKeyDown('end')}
                style={{ left: `${endPct}%` }}
                title={`出点 ${fmtTimeDec(safeEnd)}`}
                className="absolute top-1/2 z-10 h-9 w-3.5 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize rounded-sm border-2 border-white bg-brand shadow"
              />
            )}

            {span > 0 && (
              <div
                data-testid="playhead"
                style={{ left: `${playPct}%` }}
                className="pointer-events-none absolute inset-y-1 z-20 -translate-x-1/2"
              >
                <div className="mx-auto h-full w-[2px] bg-[#ffc44d]" />
                <div className="absolute -top-0.5 left-1/2 h-2.5 w-2.5 -translate-x-1/2 rotate-45 bg-[#ffc44d]" />
              </div>
            )}
          </div>
        </div>

        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-fg-subtle">
          {mode === 'source' && ready ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono tabular-nums">
              <span>入点 {fmtTimeDec(safeStart)}</span>
              <span>出点 {fmtTimeDec(safeEnd)}</span>
              {!showStartHandle && (
                <button type="button" className="text-brand hover:underline" onClick={() => panTo(safeStart)}>
                  定位入点
                </button>
              )}
              {!showEndHandle && (
                <button type="button" className="text-brand hover:underline" onClick={() => panTo(safeEnd)}>
                  定位出点
                </button>
              )}
            </div>
          ) : mode === 'output' ? (
            <span className="text-success">正在预览上次导出的成片（实际时长 {fmtTimeDec(effectiveDuration)}）</span>
          ) : (
            <span>导入素材后，拖拽两端手柄选择要保留的一段</span>
          )}
          <span className="font-mono tabular-nums text-fg-muted" data-testid="timeline-selection-summary">
            {mode === 'output' ? (
              `成片总时长 ${fmtTimeDec(effectiveDuration)}`
            ) : ready ? (
              <>
                选中 {selectedDuration.toFixed(1)} 秒
                {speed !== 1 ? ` · ${speed}× 后 ${retimedDuration.toFixed(1)} 秒` : ''}
              </>
            ) : (
              '尚未导入'
            )}
          </span>
        </div>

        {zoomClamped > 1.01 && span > 0 && (
          <label className="mt-2 flex items-center gap-2 text-[11px] text-fg-subtle">
            <span className="shrink-0">左右查看</span>
            <input
              type="range"
              aria-label="时间轴滚动"
              className="h-2 min-w-0 flex-1 cursor-pointer accent-brand"
              min={0}
              max={Math.max(0.001, effectiveDuration - span)}
              step={Math.max(0.01, span / 200)}
              value={visibleStart}
              onChange={(e) => setViewStart(clampViewStart(Number(e.target.value), effectiveDuration, zoomClamped))}
            />
          </label>
        )}

        <p className="mt-1 text-[10px] text-fg-subtle">
          单击或拖动播放头定位 · 拖两端手柄改选区 · 滚轮缩放 · I / O 设入点出点 · 空格播放
        </p>

        <div className="mt-2 flex items-center gap-3 border-t border-border/70 pt-2">
          <div className="min-w-0 flex-1" data-testid="bottom-task-bar">
            {latestTask ? (
              <div className="flex items-center gap-2.5">
                {latestTask.status === 'running' && <Loader2 size={13} className="shrink-0 animate-spin text-brand" />}
                {latestTask.status === 'success' && <CheckCircle2 size={13} className="shrink-0 text-success" />}
                {(latestTask.status === 'failed' || latestTask.status === 'cancelled') && (
                  <XCircle size={13} className="shrink-0 text-danger" />
                )}
                <span className="max-w-[280px] shrink-0 truncate text-[12px] text-fg-muted" title={latestTask.message}>
                  {latestTask.message || latestTask.stage || latestTask.kind}
                </span>
                {latestTask.status === 'running' && (
                  <>
                    <div className="h-1.5 min-w-[80px] flex-1 overflow-hidden rounded-full bg-surface-3">
                      {latestTask.progressKnown ? (
                        <div
                          className="h-full bg-brand transition-[width]"
                          style={{ width: `${Math.max(0, Math.min(100, latestTask.progress))}%` }}
                        />
                      ) : (
                        <div className="h-full w-full shimmer" />
                      )}
                    </div>
                    {latestTask.progressKnown && (
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-fg-muted">
                        {Math.round(latestTask.progress)}%
                      </span>
                    )}
                  </>
                )}
              </div>
            ) : (
              <span className="text-[12px] text-fg-subtle">{url ? '选好一段后导出视频、音频或文字' : '导入后在这里选段'}</span>
            )}
          </div>
          <Button
            variant="primary"
            size="sm"
            icon={<Download size={13} />}
            disabled={!canExport}
            onClick={onOpenExport}
            title={canExport ? '导出视频、音频或文稿' : '请先打开音视频或导入字幕'}
          >
            导出…
          </Button>
        </div>
      </section>
    </div>
  );
}
