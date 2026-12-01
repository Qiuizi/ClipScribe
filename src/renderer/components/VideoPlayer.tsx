/**
 * 视频预览播放器
 */
import { useEffect, useRef, useState } from 'react';
import { Play, Pause, Volume2, VolumeX } from 'lucide-react';

function fmt(s: number): string {
  if (!Number.isFinite(s)) return '0:00';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, '0')}`;
}

export function VideoPlayer({
  url,
  poster,
  onTimeUpdate,
  onDuration,
  trimStart,
  trimEnd,
  trimActive,
}: {
  url: string | null;
  poster?: string;
  onTimeUpdate?: (t: number) => void;
  onDuration?: (d: number) => void;
  trimStart?: number;
  trimEnd?: number;
  trimActive?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const onTime = () => {
      setTime(v.currentTime);
      onTimeUpdate?.(v.currentTime);
    };
    const onDur = () => {
      setDuration(v.duration || 0);
      onDuration?.(v.duration || 0);
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onEnd = () => setPlaying(false);

    v.addEventListener('timeupdate', onTime);
    v.addEventListener('loadedmetadata', onDur);
    v.addEventListener('play', onPlay);
    v.addEventListener('pause', onPause);
    v.addEventListener('ended', onEnd);
    return () => {
      v.removeEventListener('timeupdate', onTime);
      v.removeEventListener('loadedmetadata', onDur);
      v.removeEventListener('play', onPlay);
      v.removeEventListener('pause', onPause);
      v.removeEventListener('ended', onEnd);
    };
  }, [onTimeUpdate, onDuration]);

  // 裁剪区间外自动暂停并回到起点
  useEffect(() => {
    const v = ref.current;
    if (!v || !trimActive) return;
    if (trimStart !== undefined && trimEnd !== undefined) {
      if (v.currentTime < trimStart - 0.05 || v.currentTime > trimEnd + 0.05) {
        v.currentTime = trimStart;
        if (!v.paused) v.pause();
      }
    }
  }, [time, trimStart, trimEnd, trimActive]);

  const toggle = () => {
    const v = ref.current;
    if (!v) return;
    if (v.paused) {
      if (trimActive && trimStart !== undefined && v.currentTime < trimStart) v.currentTime = trimStart;
      v.play();
    } else v.pause();
  };

  const pct = duration ? (time / duration) * 100 : 0;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-xl border border-border bg-black">
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[#05070a]">
        {url ? (
          <video
            ref={ref}
            src={url}
            poster={poster}
            className="h-full w-full object-contain"
            onClick={toggle}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-xs text-fg-subtle">尚未加载视频</div>
        )}

        {url && !playing && (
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

        {trimActive && trimStart !== undefined && duration > 0 && (
          <>
            <div
              className="pointer-events-none absolute inset-x-0 top-0 bg-black/55"
              style={{ height: `${(trimStart / duration) * 100}%` }}
            />
            <div
              className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/55"
              style={{ height: `${((duration - (trimEnd ?? duration)) / duration) * 100}%` }}
            />
          </>
        )}
      </div>

      <div className="flex items-center gap-3 border-t border-border bg-surface px-3 py-2">
        <button
          type="button"
          onClick={toggle}
          className="rounded-md p-1 text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg"
          aria-label={playing ? '暂停' : '播放'}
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
          className="rounded-md p-1 text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg"
          aria-label="静音"
        >
          {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
        </button>

        <span className="font-mono text-[11px] text-fg-subtle">{fmt(time)}</span>

        <div className="relative h-1 flex-1 overflow-hidden rounded-full bg-surface-3">
          <div className="absolute inset-y-0 left-0 bg-brand" style={{ width: `${pct}%` }} />
        </div>

        <span className="font-mono text-[11px] text-fg-subtle">{fmt(duration)}</span>
      </div>
    </div>
  );
}
