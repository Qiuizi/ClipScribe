/**
 * 预览画面与底部时间轴。
 * 播放头、入点、出点共用一条轨道；滚轮和按钮缩放可见窗口，zoom = 1 时与全片等比例。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, Keyboard, Minus, Music, Pause, Play, Plus, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import type { MediaInfoDto } from '@shared/ipc';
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
import { Button } from './ui';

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

/** 「全片」留给选区预设。1 倍缩放读数用「适合窗口」。 */
function fmtZoom(zoom: number): string {
  if (zoom < 1.05) return '适合窗口';
  const rounded = zoom >= 10 ? Math.round(zoom) : Math.round(zoom * 10) / 10;
  return `${rounded}×`;
}

function codecLabel(codec: string | null | undefined): string | null {
  if (!codec) return null;
  const key = codec.toLowerCase();
  if (key === 'h264' || key === 'avc') return 'H.264';
  if (key === 'hevc' || key === 'h265') return 'H.265';
  if (key === 'aac') return 'AAC';
  return codec.toUpperCase();
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

const SHORTCUTS: [string, string][] = [
  ['空格', '播放 / 暂停'],
  ['I', '设为入点'],
  ['O', '设为出点'],
  ['S', '在播放头处分割'],
  ['Delete', '删除选中的片段'],
  ['Ctrl + Z', '撤销'],
  ['Ctrl + Shift + Z', '重做'],
  ['Ctrl + S', '保存项目'],
  ['← →', '每次 0.5 秒'],
  ['Shift + ← →', '每次 5 秒'],
  ['Home / End', '到开头 / 结尾'],
  ['+ / −', '缩放时间轴'],
  ['滚轮', '以指针为中心缩放'],
];

export function VideoPlayer({
  url,
  poster,
  mode,
  canSwitchToOutput,
  onModeChange,
  media,
  onTimeUpdate,
  onDuration,
  trimStart,
  trimEnd,
  speed = 1,
  onTrimChange,
  modalOpen = false,
  emptyState,
  playRanges,
  removed,
  splits,
  outputSeconds,
  segmentCount,
  seekRequest,
  editBar,
}: {
  url: string | null;
  poster?: string;
  mode: PreviewMode;
  canSwitchToOutput: boolean;
  onModeChange: (m: PreviewMode) => void;
  media: MediaInfoDto | null;
  onTimeUpdate?: (t: number) => void;
  onDuration?: (d: number) => void;
  trimStart?: number;
  trimEnd?: number;
  speed?: number;
  onTrimChange?: (patch: { start?: number; end?: number }) => void;
  modalOpen?: boolean;
  emptyState?: ReactNode;
  /** 多片段时「预览成片」按这些区间顺序播放 */
  playRanges?: { start: number; end: number }[];
  /** 已剪掉的原片区间（时间轴上画成暗色） */
  removed?: { start: number; end: number }[];
  /** 片段分界点 */
  splits?: number[];
  /** 成片时长（秒，已按倍速换算）；多片段时由外部算 */
  outputSeconds?: number;
  segmentCount?: number;
  /** 外部要求播放头跳到某处（nonce 变化才执行） */
  seekRequest?: { time: number; nonce: number } | null;
  /** 时间轴下方的片段条 */
  editBar?: ReactNode;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const dragPlayheadRef = useRef<{ pointerId: number; wasPlaying: boolean } | null>(null);
  const dragHandleRef = useRef<{ which: 'start' | 'end'; pointerId: number } | null>(null);
  const overviewDrag = useRef<{ pointerId: number; originX: number; originStart: number } | null>(null);
  const previewSelRef = useRef(false);
  const previewRangeIdx = useRef(0);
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
  const [keysOpen, setKeysOpen] = useState(false);

  zoomRef.current = zoom;
  viewStartRef.current = viewStart;

  const hasVideoTrack = media ? !!media.videoCodec : !/\.(mp3|m4a|wav|aac|ogg|flac|wma|aiff)$/i.test(url ?? '');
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
      if (previewSelRef.current && mode === 'source' && playRanges?.length) {
        const cur = playRanges[previewRangeIdx.current];
        if (cur && t >= cur.end - 0.03) {
          previewRangeIdx.current += 1;
          const next = playRanges[previewRangeIdx.current];
          if (next) {
            try {
              v.currentTime = next.start;
            } catch {
              /* ignore */
            }
          } else {
            v.pause();
            setPreviewSel(false);
          }
        }
      } else if (previewSelRef.current && mode === 'source' && t >= safeEnd - 0.03) {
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
  }, [url, mode, safeEnd, hasVideoTrack, onTimeUpdate, onDuration, setPreviewSel, revealTime, playRanges]);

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
    const first = playRanges?.length ? playRanges[0].start : safeStart;
    previewRangeIdx.current = 0;
    setPreviewSel(true);
    seekTo(first);
    revealTime(first);
    void v.play().catch(() => setPreviewSel(false));
  }, [url, mode, effectiveDuration, mediaError, safeStart, seekTo, setPreviewSel, revealTime, playRanges]);

  useEffect(() => {
    if (!seekRequest) return;
    setPreviewSel(false);
    seekTo(seekRequest.time);
    revealTime(seekRequest.time);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seekRequest?.nonce]);

  const markIn = useCallback(
    (targetTime = time) => {
      if (mode !== 'source' || !(effectiveDuration > 0)) return;
      onTrimChange?.(computeMarkIn(targetTime, safeEnd, effectiveDuration));
    },
    [mode, effectiveDuration, safeEnd, time, onTrimChange]
  );

  const markOut = useCallback(
    (targetTime = time) => {
      if (mode !== 'source' || !(effectiveDuration > 0)) return;
      onTrimChange?.(computeMarkOut(targetTime, safeStart, effectiveDuration));
    },
    [mode, effectiveDuration, safeStart, time, onTrimChange]
  );

  const nudgeZoom = useCallback(
    (factor: number) => {
      const z = clampZoom(zoomRef.current);
      const start = clampViewStart(viewStartRef.current, effectiveDuration, z);
      const currentSpan = viewSpan(effectiveDuration, z);
      const anchor = Math.min(start + currentSpan, Math.max(start, time));
      const next = zoomAround(effectiveDuration, z, start, anchor, z * factor);
      applyView(next.zoom, next.viewStart);
    },
    [effectiveDuration, time, applyView]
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
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        setPreviewSel(false);
        seekTo(time + (e.shiftKey ? 5 : 0.5) * (e.key === 'ArrowRight' ? 1 : -1));
      } else if (e.key === 'Home') {
        e.preventDefault();
        setPreviewSel(false);
        seekTo(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        setPreviewSel(false);
        seekTo(effectiveDuration);
      } else if (e.key === '=' || e.key === '+' || e.key === '-' || e.key === '_') {
        e.preventDefault();
        nudgeZoom(e.key === '-' || e.key === '_' ? 1 / 1.25 : 1.25);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalOpen, url, effectiveDuration, mode, time, markIn, markOut, toggle, seekTo, setPreviewSel, nudgeZoom]);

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
    if ((e.target as HTMLElement).closest('button')) return;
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
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (wasPlaying && ref.current && !mediaError) void ref.current.play().catch(() => undefined);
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

  const onHandlePointerDown = (which: 'start' | 'end') => (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!url || mode !== 'source' || !(effectiveDuration > 0) || e.button !== 0) return;
    // 不让按下触发浏览器默认的文字选择 / 原生拖拽，否则后续指针事件会被 pointercancel 截断
    e.preventDefault();
    setPreviewSel(false);
    dragHandleRef.current = { which, pointerId: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
  };

  const onHandlePointerMove = (which: 'start' | 'end') => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragHandleRef.current || dragHandleRef.current.which !== which || dragHandleRef.current.pointerId !== e.pointerId) return;
    e.stopPropagation();
    applyHandleAt(which, e.clientX);
  };

  const applyHandleAt = (which: 'start' | 'end', clientX: number) => {
    const minSpan = Math.min(MIN_CLIP_SPAN, effectiveDuration / 2);
    const t = timeFromClientX(clientX);
    if (which === 'start') {
      onTrimChange?.({ start: Math.round(Math.max(0, Math.min(safeEnd - minSpan, t)) * 100) / 100 });
    } else {
      onTrimChange?.({ end: Math.round(Math.min(effectiveDuration, Math.max(safeStart + minSpan, t)) * 100) / 100 });
    }
  };

  const onHandlePointerUp = (which: 'start' | 'end') => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragHandleRef.current || dragHandleRef.current.which !== which || dragHandleRef.current.pointerId !== e.pointerId) return;
    e.stopPropagation();
    dragHandleRef.current = null;
    // 松手位置也算一次：主线程忙时中间的 pointermove 可能被合并，不能只靠 move 更新
    if (e.type === 'pointerup') applyHandleAt(which, e.clientX);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const onHandleKeyDown = (which: 'start' | 'end') => (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (mode !== 'source' || !(effectiveDuration > 0)) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    e.stopPropagation();
    const step = (e.shiftKey ? 5 : 0.5) * (e.key === 'ArrowRight' ? 1 : -1);
    const minSpan = Math.min(MIN_CLIP_SPAN, effectiveDuration / 2);
    if (which === 'start') {
      onTrimChange?.({ start: Math.round(Math.max(0, Math.min(safeEnd - minSpan, safeStart + step)) * 100) / 100 });
    } else {
      onTrimChange?.({ end: Math.round(Math.min(effectiveDuration, Math.max(safeStart + minSpan, safeEnd + step)) * 100) / 100 });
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

  const onOverviewPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!(effectiveDuration > 0) || zoomClamped <= 1.01 || e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!(rect.width > 0)) return;
    const t = ((e.clientX - rect.left) / rect.width) * effectiveDuration;
    let origin = visibleStart;
    if (!(t >= visibleStart && t <= visibleStart + span)) {
      origin = clampViewStart(t - span / 2, effectiveDuration, zoomClamped);
      setViewStart(origin);
    }
    overviewDrag.current = { pointerId: e.pointerId, originX: e.clientX, originStart: origin };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onOverviewPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = overviewDrag.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!(rect.width > 0)) return;
    const dt = ((e.clientX - drag.originX) / rect.width) * effectiveDuration;
    setViewStart(clampViewStart(drag.originStart + dt, effectiveDuration, zoomClamped));
  };

  const onOverviewPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!overviewDrag.current || overviewDrag.current.pointerId !== e.pointerId) return;
    overviewDrag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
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
  const videoCodec = codecLabel(media?.videoCodec);
  const audioCodec = codecLabel(media?.audioCodec);

  const panTo = (t: number) => {
    const z = clampZoom(zoomRef.current);
    const currentSpan = viewSpan(effectiveDuration, z);
    applyView(z, clampViewStart(t - currentSpan / 2, effectiveDuration, z));
  };

  const summary = !ready
    ? '还没有素材'
    : mode === 'output'
      ? `正在预览上次导出的成片 · 成片总时长 ${fmtTimeDec(effectiveDuration)}`
      : `选中 ${selectedDuration.toFixed(1)} 秒 速度 ${speed.toFixed(1)}× · 成片 ${(outputSeconds ?? retimedDuration).toFixed(1)} 秒${
          segmentCount && segmentCount > 1 ? ` · ${segmentCount} 段` : ''
        }`;

  return (
    <div className="flex min-h-0 min-w-0 flex-col">
      <section className="flex min-h-0 flex-1 flex-col bg-stage">
        {url && (
          <div className="flex h-10 shrink-0 items-center gap-3 border-b border-line bg-bg px-4">
            <div className="inline-flex rounded-md bg-surface-2 p-0.5" role="tablist" aria-label="预览模式">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'source'}
                onClick={() => onModeChange('source')}
                className={`rounded px-2.5 py-0.5 text-[12px] ${mode === 'source' ? 'bg-surface-3 text-fg' : 'text-fg-subtle'}`}
              >
                原片
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'output'}
                disabled={!canSwitchToOutput}
                onClick={() => {
                  if (canSwitchToOutput) onModeChange('output');
                }}
                className={`rounded px-2.5 py-0.5 text-[12px] disabled:opacity-40 ${mode === 'output' ? 'bg-surface-3 text-fg' : 'text-fg-subtle'}`}
              >
                上次导出
              </button>
            </div>
            <div className="ml-auto flex items-center gap-3.5 text-[12px] text-fg-subtle">
              {media?.videoCodec && media.width > 0 && (
                <span className="tnum">
                  {media.width}×{media.height}
                </span>
              )}
              {(videoCodec || audioCodec) && <span>{[videoCodec, audioCodec].filter(Boolean).join(' · ')}</span>}
              {media && !media.videoCodec && <span>纯音频</span>}
              {media && media.videoCodec && !media.hasAudio && <span>无音轨</span>}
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
                className={hasVideoTrack && !mediaError ? 'h-full w-full object-contain' : 'pointer-events-none absolute h-0 w-0 opacity-0'}
                onClick={toggle}
              />
              {!hasVideoTrack && !mediaError && (
                <div className="flex cursor-pointer flex-col items-center gap-2.5 px-6 text-center" onClick={toggle}>
                  <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-surface-2 text-fg-muted">
                    <Music size={28} aria-hidden />
                  </div>
                  <div className="text-[13px] font-medium text-fg">{mode === 'output' ? '导出音频成片' : '纯音频素材'}</div>
                  <div className="text-[12px] text-fg-subtle">
                    {audioCodec ? `编码 ${audioCodec} · ` : ''}
                    总时长 {fmtTimeDec(effectiveDuration)} · 在下方时间轴上选段
                  </div>
                </div>
              )}
              {mediaError && (
                <div className="flex max-w-md flex-col items-center gap-2 rounded-lg bg-surface px-5 py-4 text-center shadow-[inset_0_0_0_1px_var(--line)]">
                  <AlertCircle size={22} className="text-danger" aria-hidden />
                  <div className="text-[12.5px] font-medium text-fg">{mediaError}</div>
                  {media && (
                    <div className="tnum text-[12px] text-fg-subtle">
                      视频: {media.videoCodec || '无'} · 音频: {media.audioCodec || '无'} · 时长 {fmtTimeDec(effectiveDuration)}
                    </div>
                  )}
                </div>
              )}
              {hasVideoTrack && !mediaError && videoDecodeUnsupported && (
                <div className="pointer-events-none absolute inset-x-3 top-3 flex justify-center">
                  <span className="rounded-md bg-surface/95 px-3 py-1 text-[12px] text-fg-muted">
                    当前视频编码浏览器暂不支持画面预览，可正常定位裁剪、转写与导出
                  </span>
                </div>
              )}
            </>
          ) : (
            <div className="h-full w-full overflow-auto">{emptyState}</div>
          )}
        </div>
      </section>

      <section className="shrink-0 border-t border-line bg-surface px-4 pt-2.5 pb-3">
        <div className="flex h-9 items-center gap-2.5">
          <button
            type="button"
            onClick={toggle}
            disabled={!url || !!mediaError}
            className="grid h-[34px] w-[34px] place-items-center rounded-full bg-fg text-bg disabled:opacity-35"
            aria-label={playing ? '暂停' : '播放'}
            title={playing ? '暂停 (Space)' : '播放 (Space)'}
          >
            {playing ? <Pause size={14} aria-hidden /> : <Play size={14} className="ml-0.5" aria-hidden />}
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
            className="grid h-[30px] w-[30px] place-items-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40"
            aria-label="试听静音"
            title="试听静音（只影响预览，不影响导出音量）"
          >
            {muted ? <VolumeX size={16} aria-hidden /> : <Volume2 size={16} aria-hidden />}
          </button>
          <span className="tnum text-[17px] font-medium" data-testid="timeline-time">
            {fmtTimeDec(time)} <small className="text-[13px] font-normal text-fg-subtle">/ {fmtTimeDec(effectiveDuration)}</small>
          </span>
          <div className="ml-auto flex items-center gap-1">
            {mode === 'source' ? (
              <>
                <Button variant="quiet" disabled={!ready} onClick={() => markIn(time)} title="将播放头设为入点 (I)">
                  设为入点<span className="kbd">I</span>
                </Button>
                <Button variant="quiet" disabled={!ready} onClick={() => markOut(time)} title="将播放头设为出点 (O)">
                  设为出点<span className="kbd">O</span>
                </Button>
                <Button variant="ghost" disabled={!url || !!mediaError || !ready} onClick={toggleSelectionPreview} title="从入点播放到出点">
                  {previewSelection ? '停止预览' : playRanges && playRanges.length > 1 ? '预览成片' : '预览选区'}
                </Button>
              </>
            ) : (
              <Button variant="quiet" icon={<RotateCcw size={12} aria-hidden />} onClick={() => onModeChange('source')}>
                切回原片裁剪
              </Button>
            )}
            <span className="mx-1 h-4 w-px bg-line" />
            <button
              type="button"
              className="grid h-[30px] w-[30px] place-items-center rounded-md text-fg-muted hover:bg-surface-2 disabled:opacity-40"
              disabled={!ready || zoomClamped <= 1.01}
              onClick={() => nudgeZoom(1 / 1.25)}
              aria-label="缩小时间轴"
              title="缩小"
            >
              <Minus size={14} aria-hidden />
            </button>
            <button
              type="button"
              className="min-w-[46px] px-1 text-center text-[12px] text-fg-muted disabled:opacity-40"
              disabled={!ready}
              data-testid="timeline-zoom"
              title="回到适合窗口"
              onClick={() => applyView(1, 0)}
            >
              {fmtZoom(zoomClamped)}
            </button>
            <button
              type="button"
              className="grid h-[30px] w-[30px] place-items-center rounded-md text-fg-muted hover:bg-surface-2 disabled:opacity-40"
              disabled={!ready || zoomClamped >= 64}
              onClick={() => nudgeZoom(1.25)}
              aria-label="放大时间轴"
              title="放大"
            >
              <Plus size={14} aria-hidden />
            </button>
            <Button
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
            <div className="relative">
              <button
                type="button"
                className="grid h-[30px] w-[30px] place-items-center rounded-md text-fg-muted hover:bg-surface-2"
                aria-label="快捷键"
                aria-expanded={keysOpen}
                onClick={() => setKeysOpen((v) => !v)}
              >
                <Keyboard size={15} aria-hidden />
              </button>
              {keysOpen && (
                <div className="absolute right-0 bottom-full z-20 mb-2 w-56 rounded-md border border-line bg-surface p-3 text-[12.5px] shadow-lg">
                  <div className="mb-2 font-medium text-fg">快捷键</div>
                  <ul className="space-y-1.5">
                    {SHORTCUTS.map(([key, desc]) => (
                      <li key={key} className="flex items-baseline justify-between gap-3">
                        <span className="tnum text-fg-muted">{key}</span>
                        <span className="text-fg-subtle">{desc}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        </div>

        {zoomClamped > 1.01 && effectiveDuration > 0 && (
          <div
            className="relative mt-3 h-1.5 cursor-pointer rounded-full bg-surface-2"
            aria-label="时间轴滚动"
            onPointerDown={onOverviewPointerDown}
            onPointerMove={onOverviewPointerMove}
            onPointerUp={onOverviewPointerUp}
            onPointerCancel={onOverviewPointerUp}
          >
            {mode === 'source' && (
              <div
                className="absolute top-0 bottom-0 rounded-full bg-accent opacity-55"
                style={{
                  left: `${(safeStart / effectiveDuration) * 100}%`,
                  width: `${((safeEnd - safeStart) / effectiveDuration) * 100}%`,
                }}
              />
            )}
            <div
              className="absolute top-0 bottom-0 rounded-sm shadow-[inset_0_0_0_1px_var(--line-strong)]"
              style={{ left: `${(visibleStart / effectiveDuration) * 100}%`, width: `${(span / effectiveDuration) * 100}%` }}
            />
          </div>
        )}

        <div className="relative mt-2 h-[22px]" aria-hidden="true">
          {ready &&
            ticks.map((t) => {
              const left = percentInView(visibleStart, span, t);
              const major = tickStep >= 1 ? Math.abs(t / tickStep - Math.round(t / tickStep)) < 0.01 : true;
              if (!major) return null;
              return (
                <span key={t} className="tnum absolute top-0 -translate-x-1/2 text-[11px] text-fg-subtle" style={{ left: `${left}%` }}>
                  {fmtTimeShort(t)}
                </span>
              );
            })}
        </div>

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
          className={`track-hatch mt-1 cursor-pointer touch-none focus:outline-none ${ready ? '' : 'is-empty'}`}
        >
          {ready &&
            mode === 'source' &&
            removed?.map((r) => {
              const a = percentInView(visibleStart, span, r.start);
              const b = percentInView(visibleStart, span, r.end);
              if (b <= 0 || a >= 100) return null;
              return (
                <div
                  key={`${r.start}-${r.end}`}
                  className="track-cut"
                  data-testid="timeline-cut"
                  style={{ left: `${Math.max(0, a)}%`, width: `${Math.min(100, b) - Math.max(0, a)}%` }}
                  title={`已剪掉 ${fmtTimeDec(r.start)} – ${fmtTimeDec(r.end)}`}
                />
              );
            })}
          {ready &&
            mode === 'source' &&
            splits?.map((t) => {
              const x = percentInView(visibleStart, span, t);
              if (x <= 0 || x >= 100) return null;
              return <span key={t} className="track-split" style={{ left: `${x}%` }} />;
            })}
          {ready && mode === 'source' && (
            <div className="track-sel" style={{ left: `${startPct}%`, width: `${Math.max(0, endPct - startPct)}%` }}>
              {endPct - startPct > 12 && <span className="track-dur tnum">{outputSeconds !== undefined ? `成片 ${outputSeconds.toFixed(1)}` : selectedDuration.toFixed(1)} 秒</span>}
            </div>
          )}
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
              className="trim-handle in z-10"
            >
              <span className="trim-pin">{fmtTimeDec(safeStart)}</span>
            </button>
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
              className="trim-handle out z-10"
            >
              <span className="trim-pin">{fmtTimeDec(safeEnd)}</span>
            </button>
          )}
          {ready && span > 0 && <div data-testid="playhead" className="playhead z-20" style={{ left: `${playPct}%` }} />}
          {!ready && (
            <>
              <span className="ghost-mark" style={{ left: '30%', borderLeftWidth: 2, borderTopWidth: 2 }} />
              <span className="ghost-mark" style={{ right: '30%', borderRightWidth: 2, borderBottomWidth: 2 }} />
              导入后，在这条时间轴上拖出要留下的一段
            </>
          )}
        </div>

        {editBar}

        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-fg-muted">
          {mode === 'source' && ready && (
            <>
              <span>
                入点 <b className="tnum font-medium text-fg">{fmtTimeDec(safeStart)}</b>
              </span>
              <span>
                出点 <b className="tnum font-medium text-fg">{fmtTimeDec(safeEnd)}</b>
              </span>
            </>
          )}
          <span data-testid="timeline-selection-summary">{summary}</span>
          <span className="ml-auto flex gap-3">
            {mode === 'source' && ready && !showStartHandle && (
              <button type="button" className="text-fg-muted underline decoration-line-strong underline-offset-3" onClick={() => panTo(safeStart)}>
                定位入点
              </button>
            )}
            {mode === 'source' && ready && !showEndHandle && (
              <button type="button" className="text-fg-muted underline decoration-line-strong underline-offset-3" onClick={() => panTo(safeEnd)}>
                定位出点
              </button>
            )}
            {mode === 'source' && ready && showStartHandle && showEndHandle && (
              <>
                <button type="button" className="text-fg-muted underline decoration-line-strong underline-offset-3" onClick={() => panTo(safeStart)}>
                  定位入点
                </button>
                <button type="button" className="text-fg-muted underline decoration-line-strong underline-offset-3" onClick={() => panTo(safeEnd)}>
                  定位出点
                </button>
              </>
            )}
          </span>
        </div>
      </section>
    </div>
  );
}
