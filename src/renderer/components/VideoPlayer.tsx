/**
 * 预览画面与底部时间轴。
 * 播放头、入点、出点共用一条轨道；滚轮和按钮缩放可见窗口，zoom = 1 时与全片等比例。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, Keyboard, Music, RotateCcw, SkipBack, SkipForward, Volume2, VolumeX } from 'lucide-react';
import type { Segment } from '@shared/edit';
import type { MediaInfoDto } from '@shared/ipc';
import { nextKeyframe, prevKeyframe } from '@shared/keyframes';
import { matches } from '@shared/shortcuts';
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
import { clampClipRange, computeMarkIn, computeMarkOut, MIN_CLIP_SPAN, useApp, type PreviewMode } from '../store';
import {
  chooseThumbInterval,
  chooseWaveBuckets,
  grabFrame,
  gridTimes,
  loadFrameAt,
  loadThumbnailStrip,
  loadWaveform,
  nearestThumb,
  yieldToUi,
} from '../lib/filmstrip';
import type { WaveformDto } from '@shared/ipc';
import { Timeline } from './Timeline';
import { Button } from './ui';
import { TimeInput } from './TimeInput';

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
  segments = [],
  selectedSegmentId = null,
  onSelectSegment,
  onSplit,
  onDeleteSegment,
  onMoveSegment,
  subtitles = [],
  filePath = null,
  pickedCueIndexes = [],
  editDisabled,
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
  segments?: Segment[];
  selectedSegmentId?: string | null;
  onSelectSegment?: (seg: Segment) => void;
  onSplit?: () => void;
  onDeleteSegment?: (id: string) => void;
  onMoveSegment?: (from: number, to: number) => void;
  subtitles?: { start: number; end: number; text: string }[];
  /** 原片或成片的本地路径，交给 window.clipscribe 抽波形和缩略图 */
  filePath?: string | null;
  pickedCueIndexes?: number[];
  editDisabled?: boolean;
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
  const [keyframes, setKeyframes] = useState<number[]>([]);
  const toggleShortcuts = useApp((st) => st.toggleShortcuts);
  const shortcutsOpen = useApp((st) => st.shortcutsOpen);
  const [timelineHost, setTimelineHost] = useState<HTMLElement | null>(null);
  const [trackWidth, setTrackWidth] = useState(800);
  const [scrub, setScrub] = useState<{ time: number; x: number; y: number } | null>(null);
  const [wave, setWave] = useState<WaveformDto | null>(null);
  const [thumbs, setThumbs] = useState<{ source: 'api' | 'local'; interval: number; times: number[]; urls: (string | null)[] } | null>(null);
  const [exactFrame, setExactFrame] = useState<{ time: number; url: string | null } | null>(null);
  const frameSeq = useRef(0);
  const draggingPlayhead = useRef(false);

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

  useEffect(() => {
    setKeyframes([]);
    if (!filePath || mode !== 'source' || !media?.videoCodec) return;
    let alive = true;
    void window.api.media.getKeyframes?.(filePath).then((k) => {
      if (alive && Array.isArray(k)) setKeyframes(k);
    });
    return () => {
      alive = false;
    };
  }, [filePath, mode, media?.videoCodec]);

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

  /** 播放和定位类快捷键（匹配规则在 @shared/shortcuts，这里只做动作）；返回是否处理了这个按键 */
  const runPlayerKey = useCallback(
    (e: KeyboardEvent | React.KeyboardEvent, opts: { ignoreSpaceOnButton?: boolean } = {}): boolean => {
      const target = e.target as HTMLElement | null;
      if (matches('markIn', e)) {
        if (mode !== 'source') return false;
        markIn(time);
      } else if (matches('markOut', e)) {
        if (mode !== 'source') return false;
        markOut(time);
      } else if (matches('playPause', e)) {
        if (opts.ignoreSpaceOnButton && target?.tagName === 'BUTTON') return false;
        toggle();
      } else if (matches('seekBack', e) || matches('seekForward', e) || matches('seekBackBig', e) || matches('seekForwardBig', e)) {
        setPreviewSel(false);
        seekTo(time + (e.shiftKey ? 5 : 0.5) * (e.key === 'ArrowRight' ? 1 : -1));
      } else if (matches('toStart', e)) {
        setPreviewSel(false);
        seekTo(0);
      } else if (matches('toEnd', e)) {
        setPreviewSel(false);
        seekTo(effectiveDuration);
      } else if (matches('prevKeyframe', e)) {
        jumpKeyframe(-1);
      } else if (matches('nextKeyframe', e)) {
        jumpKeyframe(1);
      } else if (matches('gotoTime', e)) {
        document.getElementById('goto-time-input')?.focus();
      } else if (matches('zoomIn', e)) {
        nudgeZoom(1.25);
      } else if (matches('zoomOut', e)) {
        nudgeZoom(1 / 1.25);
      } else return false;
      return true;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mode, time, markIn, markOut, toggle, seekTo, setPreviewSel, effectiveDuration, nudgeZoom, keyframes]
  );

  const jumpKeyframe = useCallback(
    (dir: -1 | 1) => {
      const target = dir < 0 ? prevKeyframe(keyframes, time) : nextKeyframe(keyframes, time);
      if (target === null) return;
      setPreviewSel(false);
      seekTo(target);
    },
    [keyframes, time, seekTo, setPreviewSel]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (modalOpen || !url || !(effectiveDuration > 0)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableElement(e.target)) return;
      if (e.target === trackRef.current) return;
      if (runPlayerKey(e, { ignoreSpaceOnButton: true })) e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalOpen, url, effectiveDuration, runPlayerKey]);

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
    draggingPlayhead.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    const next = timeFromClientX(e.clientX);
    seekTo(next);
    setScrub({ time: next, x: e.clientX, y: e.clientY });
  };

  const onTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragPlayheadRef.current || dragPlayheadRef.current.pointerId !== e.pointerId) return;
    const next = timeFromClientX(e.clientX);
    seekTo(next);
    setScrub({ time: next, x: e.clientX, y: e.clientY });
  };

  const finishTrackDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragPlayheadRef.current || dragPlayheadRef.current.pointerId !== e.pointerId) return;
    const { wasPlaying } = dragPlayheadRef.current;
    dragPlayheadRef.current = null;
    draggingPlayhead.current = false;
    setScrub(null);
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
    if (runPlayerKey(e)) e.preventDefault();
  };

  const onOverviewPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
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


  useEffect(() => {
    setTimelineHost(document.getElementById('timeline-slot'));
  }, []);

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const apply = () => setTrackWidth(el.clientWidth || 800);
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, [timelineHost, url, mode]);

  const thumbInterval = chooseThumbInterval(span, trackWidth);
  const waveBuckets = chooseWaveBuckets(trackWidth);
  const viewBucket = Math.round(visibleStart / Math.max(thumbInterval, 0.5));

  useEffect(() => {
    setWave(null);
    setThumbs(null);
  }, [filePath, url]);

  useEffect(() => {
    if (!filePath) return;
    let cancel = false;
    const timer = window.setTimeout(() => {
      void loadWaveform(filePath, waveBuckets).then((res) => {
        if (!cancel) setWave(res);
      });
    }, 160);
    return () => {
      cancel = true;
      window.clearTimeout(timer);
    };
  }, [filePath, waveBuckets]);

  useEffect(() => {
    if (!filePath || !hasVideoTrack || !(effectiveDuration > 0)) return;
    let cancel = false;
    const height = 84;
    const viewEnd = visibleStart + span;
    const timer = window.setTimeout(() => {
      void (async () => {
        const apiStrip = await loadThumbnailStrip(filePath, thumbInterval, height);
        if (cancel) return;
        if (apiStrip) {
          setThumbs({ source: 'api', interval: thumbInterval, times: apiStrip.times, urls: apiStrip.urls });
          return;
        }
        if (!url) return;
        const times = gridTimes(effectiveDuration, thumbInterval, visibleStart, viewEnd);
        setThumbs({ source: 'local', interval: thumbInterval, times, urls: times.map(() => null) });
        for (let i = 0; i < times.length; i++) {
          if (cancel) return;
          const frame = await grabFrame(url, times[i], height);
          if (cancel) return;
          setThumbs((cur) => {
            if (!cur || cur.source !== 'local' || cur.interval !== thumbInterval) return cur;
            const urls = cur.urls.slice();
            urls[i] = frame;
            return { ...cur, urls };
          });
          await yieldToUi();
        }
      })();
    }, 180);
    return () => {
      cancel = true;
      window.clearTimeout(timer);
    };
    // viewBucket 把播放中的微小滚动收成一档，避免每帧重抓
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, url, thumbInterval, hasVideoTrack, effectiveDuration, viewBucket, span]);

  const scrubQuant = scrub ? Math.round(scrub.time * 10) / 10 : null;
  useEffect(() => {
    if (scrubQuant == null) return;
    const seq = ++frameSeq.current;
    const timer = window.setTimeout(() => {
      void loadFrameAt(filePath ?? null, url, scrubQuant, 90).then((frame) => {
        if (seq !== frameSeq.current) return;
        setExactFrame({ time: scrubQuant, url: frame });
      });
    }, 70);
    return () => window.clearTimeout(timer);
  }, [scrubQuant, filePath, url]);

  const scrubPreview = scrub
    ? {
        time: scrub.time,
        x: scrub.x,
        y: scrub.y,
        image:
          (exactFrame && Math.abs(exactFrame.time - (scrubQuant ?? -1)) < 0.001 ? exactFrame.url : null) ||
          (thumbs ? nearestThumb(thumbs.times, thumbs.urls, scrub.time) : null),
      }
    : null;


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
                className={`shrink-0 rounded px-2.5 py-0.5 text-[12px] whitespace-nowrap ${mode === 'source' ? 'bg-surface-3 text-fg' : 'text-fg-subtle'}`}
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
                className={`shrink-0 rounded px-2.5 py-0.5 text-[12px] whitespace-nowrap disabled:opacity-40 ${mode === 'output' ? 'bg-surface-3 text-fg' : 'text-fg-subtle'}`}
              >
                上次导出
              </button>
            </div>
            <div className="ml-auto flex min-w-0 items-center gap-3 text-[12px] whitespace-nowrap text-fg-subtle">
              {filePath && <span className="max-w-[200px] truncate text-fg-muted">{filePath.split(/[\\/]/).pop()}</span>}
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

        <div className="transport">
          <div className="flex min-w-0 items-center">
            <span className="timecode shrink-0" data-testid="timeline-time">
              {fmtTimeDec(time)}
              <small>/ {fmtTimeDec(effectiveDuration)}</small>
            </span>
            <TimeInput
              id="goto-time-input"
              testId="goto-time"
              value={time}
              max={effectiveDuration}
              disabled={!url || !!mediaError || !(effectiveDuration > 0)}
              onCommit={(t) => {
                setPreviewSel(false);
                seekTo(t);
              }}
              title="输入时间后回车跳转（G）：83.5、1:23.5、1:02:03.25"
              label="跳转"
              className="ml-2 w-[88px] min-w-[48px] shrink"
            />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {mode === 'source' ? (
              <Button variant="secondary" disabled={!ready} onClick={() => markIn(time)} title="将播放头设为入点 (I)">
                设为入点<span className="kbd">I</span>
              </Button>
            ) : null}
            <button
              type="button"
              onClick={() => jumpKeyframe(-1)}
              disabled={!url || !!mediaError || prevKeyframe(keyframes, time) === null}
              className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40"
              aria-label="上一个关键帧"
              data-testid="prev-keyframe"
              title="跳到上一个关键帧 ([)"
            >
              <SkipBack size={15} aria-hidden />
            </button>
            <button
              type="button"
              onClick={toggle}
              disabled={!url || !!mediaError}
              className="play-btn"
              aria-label={playing ? '暂停' : '播放'}
              title={playing ? '暂停 (Space)' : '播放 (Space)'}
            >
              {playing ? (
                <svg viewBox="0 0 16 16" aria-hidden>
                  <rect x="3.2" y="2.6" width="3.2" height="10.8" rx="1.1" fill="currentColor" />
                  <rect x="9.6" y="2.6" width="3.2" height="10.8" rx="1.1" fill="currentColor" />
                </svg>
              ) : (
                <svg viewBox="0 0 16 16" aria-hidden>
                  <path fill="currentColor" d="M5 2.9c0-.7.8-1.2 1.4-.8l7.1 4.4c.6.4.6 1.3 0 1.6l-7.1 4.4c-.6.4-1.4 0-1.4-.8z" />
                </svg>
              )}
            </button>
            <button
              type="button"
              onClick={() => jumpKeyframe(1)}
              disabled={!url || !!mediaError || nextKeyframe(keyframes, time) === null}
              className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40"
              aria-label="下一个关键帧"
              data-testid="next-keyframe"
              title="跳到下一个关键帧 (])"
            >
              <SkipForward size={15} aria-hidden />
            </button>
            {mode === 'source' ? (
              <Button variant="secondary" disabled={!ready} onClick={() => markOut(time)} title="将播放头设为出点 (O)">
                设为出点<span className="kbd">O</span>
              </Button>
            ) : (
              <Button variant="secondary" icon={<RotateCcw size={14} aria-hidden />} onClick={() => onModeChange('source')}>
                切回原片裁剪
              </Button>
            )}
          </div>
          <div className="flex items-center justify-end gap-1">
            {mode === 'source' ? (
              <Button variant="ghost" disabled={!url || !!mediaError || !ready} onClick={toggleSelectionPreview} title="从入点播放到出点">
                {previewSelection ? '停止预览' : playRanges && playRanges.length > 1 ? '预览成片' : '预览选区'}
              </Button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                const v = ref.current;
                if (!v) return;
                v.muted = !v.muted;
                setMuted(v.muted);
              }}
              disabled={!url}
              className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40"
              aria-label="试听静音"
              title="试听静音（只影响预览，不影响导出音量）"
            >
              {muted ? <VolumeX size={16} aria-hidden /> : <Volume2 size={16} aria-hidden />}
            </button>
            <button
              type="button"
              className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-fg-muted hover:bg-surface-2"
              aria-label="快捷键"
              aria-expanded={shortcutsOpen}
              data-testid="open-shortcuts"
              title="快捷键一览 (?)"
              onClick={toggleShortcuts}
            >
              <Keyboard size={15} aria-hidden />
            </button>
          </div>
        </div>

      </section>

      {timelineHost
        ? createPortal(
            <Timeline
              trackRef={trackRef}
              ready={ready}
              mode={mode}
              duration={effectiveDuration}
              time={time}
              zoom={zoomClamped}
              span={span}
              visibleStart={visibleStart}
              safeStart={safeStart}
              safeEnd={safeEnd}
              speed={speed}
              summary={summary}
              ticks={ticks}
              tickStep={tickStep}
              removed={removed ?? []}
              segments={segments}
              selectedSegmentId={selectedSegmentId}
              onSelectSegment={(seg) => onSelectSegment?.(seg)}
              onSplit={() => onSplit?.()}
              onDeleteSegment={(id) => onDeleteSegment?.(id)}
              onMoveSegment={(from, to) => onMoveSegment?.(from, to)}
              subtitles={subtitles}
              pickedCueIndexes={pickedCueIndexes}
              waveform={wave}
              thumbs={thumbs}
              trackWidth={trackWidth}
              hasVideo={hasVideoTrack}
              scrub={scrubPreview}
              onTrackPointerDown={onTrackPointerDown}
              onTrackPointerMove={onTrackPointerMove}
              onTrackPointerUp={finishTrackDrag}
              onTrackWheel={onTrackWheel}
              onTrackKeyDown={onTrackKeyDown}
              onHandlePointerDown={onHandlePointerDown}
              onHandlePointerMove={onHandlePointerMove}
              onHandlePointerUp={onHandlePointerUp}
              onHandleKeyDown={onHandleKeyDown}
              showStartHandle={showStartHandle}
              showEndHandle={showEndHandle}
              startPct={startPct}
              endPct={endPct}
              playPct={playPct}
              onNudgeZoom={nudgeZoom}
              onFit={() => applyView(1, 0)}
              onZoomSelection={() => {
                const next = zoomToRange(effectiveDuration, safeStart, safeEnd);
                applyView(next.zoom, next.viewStart);
              }}
              onPanTo={panTo}
              onVideoHover={(event) => {
                if (!ready) return;
                setScrub({ time: timeFromClientX(event.clientX), x: event.clientX, y: event.clientY });
              }}
              onVideoLeave={() => {
                if (!draggingPlayhead.current) setScrub(null);
              }}
              onOverviewPointerDown={onOverviewPointerDown}
              onOverviewPointerMove={onOverviewPointerMove}
              onOverviewPointerUp={onOverviewPointerUp}
              editDisabled={editDisabled}
            />,
            timelineHost,
          )
        : null}
    </div>
  );
}
