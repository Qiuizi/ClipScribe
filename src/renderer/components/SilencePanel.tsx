/**
 * 静音自动分段：用 ffmpeg silencedetect 找出静音，在时间轴上按静音的起止分割（一步撤销），
 * 静音段标成条纹，用户可以逐段删除或一键删除全部静音。字幕时间随片段重映射，和手动删片段一样。
 */
import { useMemo, useState } from 'react';
import { AudioLines, Trash2 } from 'lucide-react';
import { clampSilenceOptions, liveSilences, SILENCE_DEFAULTS, SILENCE_LIMITS, totalDuration } from '@shared/silence';
import { fmtTimeDec } from './VideoPlayer';
import { useApp } from '../store';

export function SilencePanel({ hasMedia, hasAudioTrack }: { hasMedia: boolean; hasAudioTrack: boolean }) {
  const sourcePath = useApp((s) => s.sourcePath);
  const segments = useApp((s) => s.segments);
  const silences = useApp((s) => s.silences);
  const [noiseDb, setNoiseDb] = useState(String(SILENCE_DEFAULTS.noiseDb));
  const [minDur, setMinDur] = useState(String(SILENCE_DEFAULTS.minDur));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const live = useMemo(() => liveSilences(segments, silences), [segments, silences]);
  const disabled = !hasMedia || !hasAudioTrack || !sourcePath || busy;

  const detect = async () => {
    if (!sourcePath || !window.api.media.detectSilence) return;
    const opts = clampSilenceOptions({ noiseDb: Number(noiseDb), minDur: Number(minDur) });
    setNoiseDb(String(opts.noiseDb));
    setMinDur(String(opts.minDur));
    setBusy(true);
    setNote(null);
    try {
      const r = await window.api.media.detectSilence(sourcePath, opts);
      if (!r.ok) {
        setNote(r.error);
        return;
      }
      if (!r.data.hasAudio) {
        setNote('这个素材没有音轨，没法检测静音');
        return;
      }
      const added = useApp.getState().splitBySilence(r.data.ranges);
      setNote(r.data.ranges.length ? `找到 ${r.data.ranges.length} 段静音，共 ${totalDuration(r.data.ranges).toFixed(1)} 秒；已在静音起止处分割（${added} 刀，Ctrl+Z 一步撤销）` : '没有找到静音，可以调高阈值（比如 −30 dB）或缩短最短时长');
    } finally {
      setBusy(false);
    }
  };

  const remove = (ranges: { start: number; end: number }[]) => {
    if (!ranges.length) return;
    useApp.getState().cutSourceRanges(ranges);
    setNote(`已删除 ${ranges.length} 段静音，共 ${totalDuration(ranges).toFixed(1)} 秒（Ctrl+Z 撤销）`);
  };
  const jump = (t: number) => window.dispatchEvent(new CustomEvent('clipscribe:seek', { detail: t }));

  return (
    <section className="border-b border-line px-4 py-3" data-testid="silence-panel">
      <div className="mb-2 flex items-baseline justify-between">
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold">
          <AudioLines size={14} aria-hidden />
          静音自动分段
        </h3>
        <span className="text-[12px] text-fg-subtle">{hasAudioTrack || !hasMedia ? '只看音轨' : '没有音轨'}</span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label>
          <span className="mb-1.5 block text-[12px] text-fg-subtle">低于 (dB)</span>
          <input
            type="number"
            data-testid="silence-noise"
            step={1}
            min={SILENCE_LIMITS.noiseDb.min}
            max={SILENCE_LIMITS.noiseDb.max}
            value={noiseDb}
            disabled={disabled}
            onChange={(e) => setNoiseDb(e.target.value)}
            className="tnum h-[34px] w-full rounded-md bg-bg px-2.5 text-[14px] shadow-[inset_0_0_0_1px_var(--line-strong)] disabled:opacity-45"
          />
        </label>
        <label>
          <span className="mb-1.5 block text-[12px] text-fg-subtle">至少持续 (秒)</span>
          <input
            type="number"
            data-testid="silence-mindur"
            step={0.1}
            min={SILENCE_LIMITS.minDur.min}
            max={SILENCE_LIMITS.minDur.max}
            value={minDur}
            disabled={disabled}
            onChange={(e) => setMinDur(e.target.value)}
            className="tnum h-[34px] w-full rounded-md bg-bg px-2.5 text-[14px] shadow-[inset_0_0_0_1px_var(--line-strong)] disabled:opacity-45"
          />
        </label>
      </div>
      <button
        type="button"
        data-testid="silence-detect"
        disabled={disabled}
        onClick={() => void detect()}
        className="mt-2.5 h-8 w-full rounded-md bg-surface-2 text-[13px] font-medium text-fg shadow-[inset_0_0_0_1px_var(--line-strong)] hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-45"
      >
        {busy ? '正在检测…' : '检测并按静音分段'}
      </button>
      {note && (
        <p className="mt-2 text-[12.5px] leading-snug text-fg-muted" data-testid="silence-note">
          {note}
        </p>
      )}
      {live.length > 0 && (
        <div className="mt-2.5">
          <div className="mb-1.5 flex items-center justify-between text-[12.5px] text-fg-muted">
            <span>
              静音 <b className="tnum font-medium text-fg" data-testid="silence-count">{live.length}</b> 段 · 共 <b className="tnum font-medium text-fg">{totalDuration(live).toFixed(1)}</b> 秒
            </span>
            <button
              type="button"
              data-testid="silence-delete-all"
              onClick={() => remove(live)}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12.5px] text-danger shadow-[inset_0_0_0_1px_var(--line)] hover:bg-surface-2"
            >
              <Trash2 size={13} aria-hidden />
              删除全部静音
            </button>
          </div>
          <ul className="max-h-40 space-y-1 overflow-auto pr-0.5" data-testid="silence-list">
            {live.map((r) => (
              <li key={`${r.start}-${r.end}`} data-testid="silence-row" className="flex items-center justify-between gap-2 rounded-md bg-bg px-2 py-1 text-[12.5px] shadow-[inset_0_0_0_1px_var(--line)]">
                <button type="button" className="tnum min-w-0 truncate text-left text-fg-muted hover:text-fg" onClick={() => jump(r.start)} title="跳到这段静音">
                  {fmtTimeDec(r.start)} – {fmtTimeDec(r.end)} · {(r.end - r.start).toFixed(1)} 秒
                </button>
                <button type="button" data-testid="silence-delete-one" onClick={() => remove([r])} aria-label="删除这段静音" className="grid h-6 w-6 shrink-0 place-items-center rounded text-fg-subtle hover:bg-surface-2 hover:text-danger">
                  <Trash2 size={13} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
