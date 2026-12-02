/**
 * 音视频预览播放器 + 交互式播放时间轴 + 底部当前任务栏
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Loader2,
  Music,
  Pause,
  Play,
  RotateCcw,
  Volume2,
  VolumeX,
  XCircle,
} from 'lucide-react';
import type { MediaInfoDto, TaskState } from '@shared/ipc';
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
  const totalSec = Math.floor(s);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const sec = totalSec % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${String(h).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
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
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const dragPlayheadRef = useRef<{ pointerId: number; wasPlaying: boolean } | null>(null);
  const dragHandleRef = useRef<{ which: 'start' | 'end'; pointerId: number } | null>(null);
  const previewSelRef = useRef(false);

  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [time, setTime] = useState(0);
  const [elementDuration, setElementDuration] = useState(0);
  const [previewSelection, setPreviewSelection] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [videoDecodeUnsupported, setVideoDecodeUnsupported] = useState(false);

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

  const setPreviewSel = useCallback((active: boolean) => {
    previewSelRef.current = active;
    setPreviewSelection(active);
  }, []);

  // 切换 URL 或原片/成片模式时重置播放状态与错误提示
  useEffect(() => {
    setTime(0);
    setElementDuration(0);
    setPlaying(false);
    setMediaError(null);
    setVideoDecodeUnsupported(false);
    setPreviewSel(false);
    if (ref.current) {
      ref.current.pause();
      ref.current.currentTime = 0;
    }
  }, [url, mode, setPreviewSel]);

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

  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const onTime = () => {
      const t = v.currentTime || 0;
      setTime(t);
      onTimeUpdate?.(t);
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
  }, [url, mode, safeEnd, hasVideoTrack, onTimeUpdate, onDuration, setPreviewSel]);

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
    void v.play().catch(() => setPreviewSel(false));
  }, [url, mode, effectiveDuration, mediaError, safeStart, seekTo, setPreviewSel]);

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

  // 全局 I / O / 空格快捷键（输入框聚焦时让给文本编辑）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (modalOpen || !url || !(effectiveDuration > 0)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableElement(e.target)) return;
      if (trackRef.current && trackRef.current.contains(e.target as Node)) return;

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
      if (!el || !(effectiveDuration > 0)) return 0;
      const rect = el.getBoundingClientRect();
      if (!(rect.width > 0)) return 0;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return Math.round(ratio * effectiveDuration * 100) / 100;
    },
    [effectiveDuration]
  );

  const onTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!url || !(effectiveDuration > 0) || e.button !== 0) return;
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
    }
  };

  const playPct = effectiveDuration > 0 ? Math.max(0, Math.min(100, (time / effectiveDuration) * 100)) : 0;
  const startPct = effectiveDuration > 0 ? Math.max(0, Math.min(100, (safeStart / effectiveDuration) * 100)) : 0;
  const endPct = effectiveDuration > 0 ? Math.max(startPct, Math.min(100, (safeEnd / effectiveDuration) * 100)) : 100;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-xl border border-border bg-black">
      {/* 顶部模式标识与切换栏 */}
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
              <Badge tone={mode === 'output' ? 'success' : 'brand'}>
                {mode === 'output' ? '上次导出' : '原片'}
              </Badge>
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

      {/* 预览视口 */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[#05070a]">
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
              <div
                className="flex cursor-pointer flex-col items-center gap-2.5 px-6 text-center"
                onClick={toggle}
              >
                <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-border bg-surface-2 text-brand">
                  <Music size={28} />
                </div>
                <div className="text-[13px] font-medium text-fg">
                  {activeName || (mode === 'output' ? '导出音频成片' : '纯音频素材')}
                </div>
                <div className="text-[11px] text-fg-subtle">
                  {media?.audioCodec ? `编码 ${media.audioCodec.toUpperCase()} · ` : ''}
                  总时长 {fmtTimeDec(effectiveDuration)} · 可点击或拖动下方时间轴定位裁剪
                </div>
              </div>
            )}

            {mediaError && (
              <div className="flex max-w-md flex-col items-center gap-2 rounded-xl border border-warn/30 bg-warn/8 px-5 py-4 text-center">
                <AlertCircle size={22} className="text-warn" />
                <div className="text-[12px] font-medium text-fg">{mediaError}</div>
                {media && (
                  <div className="font-mono text-[11px] text-fg-subtle">
                    视频: {media.videoCodec || '无'} · 音频: {media.audioCodec || '无'} · 时长{' '}
                    {fmtTimeDec(effectiveDuration)}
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

            {hasVideoTrack && !mediaError && !playing && !videoDecodeUnsupported && (
              <button
                type="button"
                onClick={toggle}
                className="absolute inset-0 flex items-center justify-center"
                aria-label="播放"
              >
                <span className="flex h-14 w-14 items-center justify-center rounded-full bg-black/55 backdrop-blur-sm">
                  <Play size={22} className="ml-0.5 text-white" />
                </span>
              </button>
            )}
          </>
        ) : (
          <div className="flex h-full w-full items-center justify-center text-xs text-fg-subtle">尚未加载音视频</div>
        )}
      </div>

      {/* 底部播放控制与交互时间轴 */}
      <div className="shrink-0 space-y-2 border-t border-border bg-surface px-3 py-2.5">
        {/* 行 1：播放/静音/时间 + 设点与选区预览 */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={toggle}
            disabled={!url || !!mediaError}
            className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
            aria-label={playing ? '暂停' : '播放'}
            title={playing ? '暂停 (Space)' : '播放 (Space)'}
          >
            {playing ? <Pause size={15} /> : <Play size={15} />}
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
            title="试听静音（仅影响播放器预览，不影响导出音量）"
          >
            {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
          </button>

          <span className="font-mono text-[12px] tabular-nums text-fg" data-testid="timeline-time">
            {fmtTimeDec(time)} <span className="text-fg-subtle">/ {fmtTimeDec(effectiveDuration)}</span>
          </span>

          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            {mode === 'source' ? (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!url || !(effectiveDuration > 0)}
                  onClick={() => markIn(time)}
                  title="将当前播放位置设为入点 (快捷键 I)"
                >
                  设为入点 I
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!url || !(effectiveDuration > 0)}
                  onClick={() => markOut(time)}
                  title="将当前播放位置设为出点 (快捷键 O)"
                >
                  设为出点 O
                </Button>
                <Button
                  size="sm"
                  variant={previewSelection ? 'primary' : 'secondary'}
                  disabled={!url || !!mediaError || !(effectiveDuration > 0)}
                  onClick={toggleSelectionPreview}
                  title="从入点开始试听/观看选区，到出点自动暂停"
                >
                  {previewSelection ? '停止预览' : '预览选区'}
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                icon={<RotateCcw size={12} />}
                onClick={() => onModeChange('source')}
              >
                切回原片裁剪
              </Button>
            )}
          </div>
        </div>

        {/* 行 2：可点击、拖动、键盘定位的播放时间轴 + 双手柄 */}
        <div className="flex items-center gap-2.5">
          <span className="w-10 shrink-0 font-mono text-[10px] tabular-nums text-fg-subtle">
            {fmtTimeShort(0)}
          </span>

          <div
            ref={trackRef}
            tabIndex={url && effectiveDuration > 0 ? 0 : -1}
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
            className="relative flex h-7 flex-1 cursor-pointer touch-none select-none items-center rounded-md px-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            {/* 轨道底条 */}
            <div className="relative h-2 w-full rounded-full bg-surface-3">
              {/* 原片模式选区高亮 */}
              {mode === 'source' && effectiveDuration > 0 && (
                <div
                  className="absolute inset-y-0 rounded-full bg-brand/35"
                  style={{ left: `${startPct}%`, width: `${Math.max(0, endPct - startPct)}%` }}
                />
              )}

              {/* 已播放填充（成片或普通位置视觉参考） */}
              {mode === 'output' && effectiveDuration > 0 && (
                <div
                  className="absolute inset-y-0 left-0 rounded-full bg-success/45"
                  style={{ width: `${playPct}%` }}
                />
              )}
            </div>

            {/* 原片模式双裁剪手柄 */}
            {mode === 'source' && effectiveDuration > 0 && (
              <>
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
                  title={`入点 ${fmtTimeDec(safeStart)}（拖动或用左右方向键调整）`}
                  className="absolute top-1/2 z-10 flex h-5 w-3 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize items-center justify-center rounded-sm border border-brand bg-surface text-[9px] font-bold text-brand shadow hover:bg-brand hover:text-white"
                >
                  [
                </button>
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
                  title={`出点 ${fmtTimeDec(safeEnd)}（拖动或用左右方向键调整）`}
                  className="absolute top-1/2 z-10 flex h-5 w-3 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize items-center justify-center rounded-sm border border-brand bg-surface text-[9px] font-bold text-brand shadow hover:bg-brand hover:text-white"
                >
                  ]
                </button>
              </>
            )}

            {/* 播放头 */}
            {effectiveDuration > 0 && (
              <div
                data-testid="playhead"
                style={{ left: `${playPct}%` }}
                className="pointer-events-none absolute inset-y-0 z-20 -translate-x-1/2"
              >
                <div className="mx-auto h-full w-[2px] bg-white shadow-[0_0_6px_rgba(255,255,255,0.65)]" />
                <div className="absolute -top-0.5 left-1/2 h-2.5 w-2.5 -translate-x-1/2 rounded-full border border-black/40 bg-white shadow" />
              </div>
            )}
          </div>

          <span className="w-10 shrink-0 text-right font-mono text-[10px] tabular-nums text-fg-subtle">
            {fmtTimeShort(effectiveDuration)}
          </span>
        </div>

        {/* 行 3：选区时间摘要 */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-fg-subtle">
          {mode === 'source' ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono tabular-nums">
              <span>入点 {fmtTimeDec(safeStart)}</span>
              <span>出点 {fmtTimeDec(safeEnd)}</span>
            </div>
          ) : (
            <span className="text-success">正在预览上次导出的成片（实际时长 {fmtTimeDec(effectiveDuration)}）</span>
          )}
          <span className="font-mono tabular-nums text-fg-muted" data-testid="timeline-selection-summary">
            {mode === 'source' ? (
              <>
                选中 {selectedDuration.toFixed(1)} 秒
                {speed !== 1 ? ` · ${speed}× 后 ${retimedDuration.toFixed(1)} 秒` : ''}
              </>
            ) : (
              `成片总时长 ${fmtTimeDec(effectiveDuration)}`
            )}
          </span>
        </div>

        {/* 行 4：当前任务状态 + 统一导出入口 */}
        <div className="flex items-center gap-3 border-t border-border/70 pt-2">
          <div className="min-w-0 flex-1" data-testid="bottom-task-bar">
            {latestTask ? (
              <div className="flex items-center gap-2.5">
                {latestTask.status === 'running' && <Loader2 size={13} className="shrink-0 animate-spin text-brand" />}
                {latestTask.status === 'success' && <CheckCircle2 size={13} className="shrink-0 text-success" />}
                {(latestTask.status === 'failed' || latestTask.status === 'cancelled') && (
                  <XCircle size={13} className="shrink-0 text-danger" />
                )}

                <span className="max-w-[220px] shrink-0 truncate text-[12px] text-fg-muted" title={latestTask.message}>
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
            ) : null}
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
      </div>
    </div>
  );
}
