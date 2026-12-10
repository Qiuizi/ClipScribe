import { memo, useMemo } from 'react';
import { cueDensityPath, cutLookup } from '../lib/cue-index';

interface Cue {
  start: number;
  end: number;
  text: string;
}
type PlacedCue = Cue & { id: number; left: number; right: number; cut: boolean };

const DENSITY_THRESHOLD = 160;

export const CueTrack = memo(function CueTrack({ cues, picked, removed, start, span, time }: {
  cues: Cue[];
  picked: number[];
  removed: { start: number; end: number }[];
  start: number;
  span: number;
  time: number;
}) {
  const isCut = useMemo(() => cutLookup(removed), [removed]);
  const marked = useMemo(() => new Set(picked), [picked]);
  const visible = useMemo(() => {
    const out: PlacedCue[] = [];
    if (!(span > 0)) return out;
    cues.forEach((cue, id) => {
      if (!(cue.end > cue.start && cue.end > start && cue.start < start + span)) return;
      out.push({ ...cue, id, left: (cue.start - start) / span * 100, right: (cue.end - start) / span * 100, cut: isCut(cue) });
    });
    return out;
  }, [cues, start, span, isCut]);
  const dense = visible.length > DENSITY_THRESHOLD;
  const density = useMemo(() => dense ? {
    normal: cueDensityPath(visible.filter((c) => !c.cut)),
    cut: cueDensityPath(visible.filter((c) => c.cut)),
    marked: cueDensityPath(visible.filter((c) => marked.has(c.id))),
  } : null, [dense, visible, marked]);
  const active = dense ? visible.find((cue) => cue.start <= time && time < cue.end) : null;
  const painted = dense ? (active ? [active] : []) : visible;
  return (
    <>
      {density && (
        <svg aria-hidden="true" data-testid="subtitle-density" className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 512 26" preserveAspectRatio="none">
          <path d={density.cut} fill="var(--cs-line)" transform="translate(0 10)" />
          <path d={density.normal} fill="var(--cs-line-2)" transform="translate(0 7) scale(1 2)" />
          <path d={density.marked} fill="var(--cs-accent-line)" transform="translate(0 4) scale(1 3)" />
        </svg>
      )}
      {painted.map((cue) => (
        <CueBlock
          key={cue.id}
          cue={cue}
          now={time >= cue.start && time < cue.end}
          marked={marked.has(cue.id)}
        />
      ))}
    </>
  );
});

const CueBlock = memo(function CueBlock({ cue, now, marked }: { cue: PlacedCue; now: boolean; marked: boolean }) {
  return (
    <span
      className={['tl-cue', cue.cut && 'is-off', now && 'is-now', marked && 'is-mark'].filter(Boolean).join(' ')}
      style={{ left: cue.left + '%', width: Math.max(cue.right - cue.left, 0.4) + '%' }}
    >{cue.text}</span>
  );
});
