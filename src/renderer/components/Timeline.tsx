/**
 * 多轨时间轴：刻度、视频缩略图、波形、字幕、成片顺序。
 * 播放和缩放状态留在 VideoPlayer，这里只画和接指针。
 */
import { useState, type RefObject } from 'react';
import { ChevronLeft, ChevronRight, Minus, Plus, Scissors, Trash2 } from 'lucide-react';
import type { Segment } from '@shared/edit';
import { percentInView, ratioAtTime } from '@shared/timelineView';
import type { WaveformDto } from '@shared/ipc';
import { liveSilences } from '@shared/silence';
import { useApp } from '../store';
import { OrderLane } from './SegmentStrip';
import { Button } from './ui';
import { fmtTimeDec } from './VideoPlayer';

function fmtTimeShort(s: number): string {
  if (!Number.isFinite(s) || s < 0) return '00:00';
  const totalSec = Math.floor(s + 1e-6);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const sec = totalSec % 60;
  const body = `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return h > 0 ? `${String(h).padStart(2, '0')}:${body}` : body;
}

export function Timeline({
  trackRef,
  ready,
  mode,
  duration,
  time,
  zoom,
  span,
  visibleStart,
  safeStart,
  safeEnd,
  speed,
  summary,
  ticks,
  tickStep,
  removed,
  segments,
  selectedSegmentId,
  onSelectSegment,
  onSplit,
  onDeleteSegment,
  onMoveSegment,
  subtitles,
  pickedCueIndexes,
  waveform,
  thumbs,
  trackWidth,
  hasVideo,
  scrub,
  onTrackPointerDown,
  onTrackPointerMove,
  onTrackPointerUp,
  onTrackWheel,
  onTrackKeyDown,
  onHandlePointerDown,
  onHandlePointerMove,
  onHandlePointerUp,
  onHandleKeyDown,
  showStartHandle,
  showEndHandle,
  startPct,
  endPct,
  playPct,
  onNudgeZoom,
  onFit,
  onZoomSelection,
  onPanTo,
  onVideoHover,
  onVideoLeave,
  onOverviewPointerDown,
  onOverviewPointerMove,
  onOverviewPointerUp,
  editDisabled,
}: {
  trackRef: RefObject<HTMLDivElement | null>;
  ready: boolean;
  mode: 'source' | 'output';
  duration: number;
  time: number;
  zoom: number;
  span: number;
  visibleStart: number;
  safeStart: number;
  safeEnd: number;
  speed: number;
  summary: string;
  ticks: number[];
  tickStep: number;
  removed: { start: number; end: number }[];
  segments: Segment[];
  selectedSegmentId: string | null;
  onSelectSegment: (seg: Segment) => void;
  onSplit: () => void;
  onDeleteSegment: (id: string) => void;
  onMoveSegment: (from: number, to: number) => void;
  subtitles: { start: number; end: number; text: string }[];
  pickedCueIndexes: number[];
  waveform: WaveformDto | null;
  thumbs: { interval: number; times: number[]; urls: (string | null)[] } | null;
  trackWidth: number;
  hasVideo: boolean;
  scrub: { time: number; x: number; y: number; image: string | null } | null;
  onTrackPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onTrackPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  onTrackPointerUp: (e: React.PointerEvent<HTMLDivElement>) => void;
  onTrackWheel: (e: React.WheelEvent<HTMLDivElement>) => void;
  onTrackKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  onHandlePointerDown: (which: 'start' | 'end') => (e: React.PointerEvent<HTMLButtonElement>) => void;
  onHandlePointerMove: (which: 'start' | 'end') => (e: React.PointerEvent<HTMLButtonElement>) => void;
  onHandlePointerUp: (which: 'start' | 'end') => (e: React.PointerEvent<HTMLButtonElement>) => void;
  onHandleKeyDown: (which: 'start' | 'end') => (e: React.KeyboardEvent<HTMLButtonElement>) => void;
  showStartHandle: boolean;
  showEndHandle: boolean;
  startPct: number;
  endPct: number;
  playPct: number;
  onNudgeZoom: (factor: number) => void;
  onFit: () => void;
  onZoomSelection: () => void;
  onPanTo: (t: number) => void;
  onVideoHover: (e: React.MouseEvent<HTMLDivElement>) => void;
  onVideoLeave: () => void;
  onOverviewPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onOverviewPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  onOverviewPointerUp: (e: React.PointerEvent<HTMLDivElement>) => void;
  editDisabled?: boolean;
}) {
  const silences = useApp((st) => st.silences);
  const [locateOpen, setLocateOpen] = useState(false);
  const editing = mode === 'source' && segments.length > 0;
  const selectedIndex = segments.findIndex((seg) => seg.id === selectedSegmentId);
  const zoomLabel = zoom < 1.05 ? '1.0×' : `${zoom >= 10 ? Math.round(zoom) : Math.round(zoom * 10) / 10}×`;
  const ranges = editing ? segments : ready ? [{ id: 'all', start: 0, end: duration }] : [];

  const place = (t0: number, t1: number) => {
    if (!(span > 0)) return { left: 0, width: 0, show: false };
    const left = ratioAtTime(visibleStart, span, t0) * 100;
    const width = ratioAtTime(visibleStart, span, t1) * 100 - left;
    return { left, width, show: width > 0 && left < 100 && left + width > 0 };
  };

  const pins = mode === 'source' && ready ? [startPct, endPct] : [];
  const tickAlign = (t: number): 'hide' | 'left' | 'center' => {
    const pct = span > 0 ? ratioAtTime(visibleStart, span, t) * 100 : 0;
    const x = (pct / 100) * Math.max(trackWidth, 1);
    if (x < -4 || x > trackWidth - 4) return 'hide';
    for (const pin of pins) {
      const px = (pin / 100) * trackWidth;
      if (Math.abs(x - px) < 48) return 'hide';
    }
    if (x < 28) return 'left';
    return 'center';
  };

  const wavePeaks = waveform?.peaks ?? null;
  const waveDuration = waveform?.duration || duration;

  const barsFor = (start: number, end: number) => {
    if (!wavePeaks?.length || !(waveDuration > 0)) return null;
    const a = Math.max(0, Math.floor((start / waveDuration) * wavePeaks.length));
    const b = Math.min(wavePeaks.length, Math.ceil((end / waveDuration) * wavePeaks.length));
    const slice = wavePeaks.slice(a, Math.max(a + 1, b));
    const step = Math.max(1, Math.ceil(slice.length / 96));
    const bars: number[] = [];
    for (let i = 0; i < slice.length; i += step) bars.push(slice[i] ?? 0);
    return bars;
  };

  const tilesFor = (start: number, end: number) => {
    if (!thumbs) return [];
    const dur = end - start;
    if (!(dur > 0)) return [];
    const out: { key: string; left: number; width: number; url: string | null }[] = [];
    for (let i = 0; i < thumbs.times.length; i++) {
      const t = thumbs.times[i];
      const next = thumbs.times[i + 1] ?? t + thumbs.interval;
      if (next <= start || t >= end) continue;
      if (next < visibleStart - thumbs.interval || t > visibleStart + span + thumbs.interval) continue;
      out.push({
        key: `${t}`,
        left: ((t - start) / dur) * 100,
        width: ((next - t) / dur) * 100,
        url: thumbs.urls[i] ?? null,
      });
    }
    return out;
  };

  const locateButtons = (
    <>
      <button type="button" className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-md px-2 text-[13px] text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40" disabled={!ready || mode !== 'source'} onClick={() => onPanTo(safeStart)}>
        定位入点
      </button>
      <button type="button" className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-md px-2 text-[13px] text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40" disabled={!ready || mode !== 'source'} onClick={() => onPanTo(safeEnd)}>
        定位出点
      </button>
    </>
  );

  const cardLeft = scrub ? Math.min(window.innerWidth - 92, Math.max(92, scrub.x)) : 0;
  const cardTop = scrub ? Math.max(8, scrub.y - 12) : 0;

  return (
    <section className="timeline-shell" data-testid={editing ? 'segment-strip' : undefined}>
      <div className="tl-tools">
        {editing && (
          <>
            <Button size="sm" variant="ghost" disabled={editDisabled || !ready} onClick={onSplit} icon={<Scissors size={14} aria-hidden />} title="在播放头处分割 (S)">
              分割<span className="kbd">S</span>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={editDisabled || selectedIndex < 0 || segments.length < 2}
              onClick={() => selectedSegmentId && onDeleteSegment(selectedSegmentId)}
              icon={<Trash2 size={14} aria-hidden />}
              title="删除选中的片段 (Delete)"
            >
              删除片段
            </Button>
            <span className="mx-1 h-4 w-px shrink-0 bg-line-strong" />
            <button
              type="button"
              className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[13px] text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40"
              disabled={editDisabled || selectedIndex <= 0}
              onClick={() => onMoveSegment(selectedIndex, selectedIndex - 1)}
              aria-label="片段前移"
              title="片段前移"
            >
              <ChevronLeft size={14} aria-hidden />
              前移
            </button>
            <button
              type="button"
              className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[13px] text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40"
              disabled={editDisabled || selectedIndex < 0 || selectedIndex >= segments.length - 1}
              onClick={() => onMoveSegment(selectedIndex, selectedIndex + 1)}
              aria-label="片段后移"
              title="片段后移"
            >
              后移
              <ChevronRight size={14} aria-hidden />
            </button>
            <span className="mx-1 h-4 w-px shrink-0 bg-line-strong" />
            <span className="tl-locate-inline inline-flex shrink-0 items-center">{locateButtons}</span>
            <span className="tl-locate-more relative">
              <button type="button" className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-md px-2 text-[13px] text-fg-muted hover:bg-surface-2" aria-expanded={locateOpen} onClick={() => setLocateOpen((v) => !v)}>
                更多
              </button>
              {locateOpen && (
                <div className="pop-menu bottom-full left-0 mb-1 flex flex-col" onMouseLeave={() => setLocateOpen(false)}>
                  {locateButtons}
                </div>
              )}
            </span>
          </>
        )}
        <span className="tl-summary text-[12px] text-fg-subtle" data-testid="timeline-selection-summary">
          {summary}
        </span>
        <div className="zoom flex shrink-0 items-center gap-1.5">
          <button type="button" className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-fg-muted hover:bg-surface-2 disabled:opacity-40" disabled={!ready || zoom <= 1.01} onClick={() => onNudgeZoom(1 / 1.25)} aria-label="缩小时间轴" title="缩小">
            <Minus size={14} aria-hidden />
          </button>
          <span className="zoom-slider relative h-1 w-24 shrink-0 rounded-full bg-surface-2" aria-hidden>
            <i className="absolute inset-y-0 left-0 rounded-full bg-fg-subtle" style={{ width: `${Math.min(100, ((zoom - 1) / 63) * 100)}%` }} />
          </span>
          <button type="button" className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-fg-muted hover:bg-surface-2 disabled:opacity-40" disabled={!ready || zoom >= 64} onClick={() => onNudgeZoom(1.25)} aria-label="放大时间轴" title="放大">
            <Plus size={14} aria-hidden />
          </button>
          <span className="tnum w-10 shrink-0 text-center text-[12px] text-fg-muted" data-testid="timeline-zoom">
            {zoomLabel}
          </span>
        </div>
        <span className="mx-1 h-4 w-px shrink-0 bg-line-strong" />
        <button type="button" className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-md px-2 text-[13px] text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40" disabled={!ready} onClick={onFit} title="回到适合窗口">
          适合窗口
        </button>
        <button type="button" className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-md px-2 text-[13px] text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40" disabled={!ready || mode !== 'source'} onClick={onZoomSelection} title="让当前选区充满时间轴">
          缩放到选区
        </button>
      </div>

      <div className="flex min-h-0 min-w-0 flex-col">
        <div className="tl-body min-h-0 flex-1">
          <div className="tl-heads">
            <div style={{ height: 26 }} />
            <div className="tl-head" style={{ height: hasVideo ? 72 : 44, marginTop: 8 }}>
              视频
            </div>
            <div className="tl-head" style={{ height: 40, marginTop: 6 }}>
              音频
            </div>
            <div className="tl-head" style={{ height: 26, marginTop: 6 }}>
              字幕
            </div>
          </div>
          <div
            ref={trackRef}
            tabIndex={ready ? 0 : -1}
            role="slider"
            aria-label="播放时间轴"
            aria-valuemin={0}
            aria-valuemax={Number(duration.toFixed(2))}
            aria-valuenow={Number(time.toFixed(2))}
            data-testid="timeline-track"
            onPointerDown={onTrackPointerDown}
            onPointerMove={onTrackPointerMove}
            onPointerUp={onTrackPointerUp}
            onPointerCancel={onTrackPointerUp}
            onKeyDown={onTrackKeyDown}
            onWheel={onTrackWheel}
            className="track-stack focus:outline-none"
          >
            <div className="tl-ruler" aria-hidden>
              {ready &&
                ticks.map((t) => {
                  const align = tickAlign(t);
                  if (align === 'hide') return null;
                  const major = tickStep >= 1 ? Math.abs(t / tickStep - Math.round(t / tickStep)) < 0.01 : true;
                  if (!major) return null;
                  const left = percentInView(visibleStart, span, t);
                  return (
                    <span key={t} className="tl-tick tnum" style={align === 'left' ? { left: 0 } : { left: `${left}%`, transform: 'translateX(-50%)', paddingLeft: 0 }}>
                      {fmtTimeShort(t)}
                    </span>
                  );
                })}
            </div>

            <div
              className="tl-lane"
              data-testid="video-lane"
              style={{ height: hasVideo ? 72 : 44 }}
              onMouseMove={onVideoHover}
              onMouseLeave={onVideoLeave}
            >
              {ranges.map((range) => {
                const box = place(range.start, range.end);
                if (!box.show) return null;
                const order = segments.findIndex((seg) => seg.id === range.id);
                const tiles = hasVideo ? tilesFor(range.start, range.end) : [];
                const wide = (box.width / 100) * trackWidth > 72;
                return (
                  <div key={range.id} className={`tl-clip ${range.id === selectedSegmentId ? 'is-sel' : ''}`} style={{ left: `${box.left}%`, width: `${box.width}%` }}>
                    <div className="tl-thumbs">
                      {tiles.map((tile) =>
                        tile.url ? (
                          <img key={tile.key} src={tile.url} alt="" draggable={false} style={{ left: `${tile.left}%`, width: `${tile.width}%` }} />
                        ) : (
                          <i key={tile.key} style={{ left: `${tile.left}%`, width: `${tile.width}%`, background: 'var(--cs-raise)' }} />
                        ),
                      )}
                    </div>
                    {editing && order >= 0 && (
                      <span className="tl-clip-label">
                        <b>{order + 1}</b>
                        {wide && (
                          <span className="tnum">
                            {(range.end - range.start).toFixed(1)} 秒
                          </span>
                        )}
                      </span>
                    )}
                  </div>
                );
              })}
              {mode === 'source' &&
                removed.map((r) => {
                  const box = place(r.start, r.end);
                  if (!box.show) return null;
                  return (
                    <div key={`${r.start}-${r.end}`} className="tl-cut" data-testid="timeline-cut" style={{ left: `${box.left}%`, width: `${box.width}%` }} title={`已剪掉 ${fmtTimeDec(r.start)} – ${fmtTimeDec(r.end)}`}>
                      {box.width > 4 && <span>已剪</span>}
                    </div>
                  );
                })}
            </div>

            <div className="tl-lane" style={{ height: 40 }}>
              {ranges.map((range) => {
                const box = place(range.start, range.end);
                if (!box.show) return null;
                const bars = barsFor(range.start, range.end);
                return (
                  <div key={range.id} className={`tl-clip ${range.id === selectedSegmentId ? 'is-sel' : ''}`} style={{ left: `${box.left}%`, width: `${box.width}%` }}>
                    {bars ? (
                      <div className="tl-wave">
                        {bars.map((p, i) => (
                          <i key={i} style={{ height: `${Math.max(8, Math.min(100, p * 100))}%` }} />
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}
              {mode === 'source' &&
                removed.map((r) => {
                  const box = place(r.start, r.end);
                  if (!box.show) return null;
                  return <div key={`a-${r.start}-${r.end}`} className="tl-cut" style={{ left: `${box.left}%`, width: `${box.width}%` }} />;
                })}
              {mode === 'source' &&
                liveSilences(segments, silences).map((r) => {
                  const box = place(r.start, r.end);
                  if (!box.show) return null;
                  return (
                    <div key={`s-${r.start}-${r.end}`} className="tl-silence" data-testid="timeline-silence" style={{ left: `${box.left}%`, width: `${box.width}%` }} title={`静音 ${fmtTimeDec(r.start)} – ${fmtTimeDec(r.end)}（${(r.end - r.start).toFixed(1)} 秒）`}>
                      {box.width > 5 && <span>静音</span>}
                    </div>
                  );
                })}
            </div>

            <div className="tl-lane" style={{ height: 26 }}>
              {mode === 'source' &&
                subtitles.map((cue, i) => {
                  const box = place(cue.start, cue.end);
                  if (!box.show) return null;
                  const cut = removed.some((r) => cue.start >= r.start - 0.02 && cue.end <= r.end + 0.02);
                  const now = time >= cue.start && time < cue.end;
                  const marked = pickedCueIndexes.includes(i);
                  return (
                    <span key={`${i}-${cue.start}`} className={`tl-cue ${cut ? 'is-off' : ''} ${now ? 'is-now' : ''} ${marked ? 'is-mark' : ''}`} style={{ left: `${box.left}%`, width: `${Math.max(box.width, 0.4)}%` }}>
                      {cue.text}
                    </span>
                  );
                })}
            </div>

            {mode === 'source' && ready && startPct > 0 && <div className="tl-dim" style={{ left: 0, width: `${startPct}%` }} />}
            {mode === 'source' && ready && endPct < 100 && <div className="tl-dim" style={{ left: `${endPct}%`, right: 0 }} />}

            {showStartHandle && (
              <button
                type="button"
                role="slider"
                aria-label="入点"
                aria-valuemin={0}
                aria-valuemax={Number(duration.toFixed(2))}
                aria-valuenow={Number(safeStart.toFixed(2))}
                data-testid="trim-start-handle"
                onPointerDown={onHandlePointerDown('start')}
                onPointerMove={onHandlePointerMove('start')}
                onPointerUp={onHandlePointerUp('start')}
                onPointerCancel={onHandlePointerUp('start')}
                onKeyDown={onHandleKeyDown('start')}
                style={{ left: `${startPct}%` }}
                title={`入点 ${fmtTimeDec(safeStart)}`}
                className="trim-handle in"
              >
                <span className="trim-pin tnum">{fmtTimeDec(safeStart)}</span>
              </button>
            )}
            {showEndHandle && (
              <button
                type="button"
                role="slider"
                aria-label="出点"
                aria-valuemin={0}
                aria-valuemax={Number(duration.toFixed(2))}
                aria-valuenow={Number(safeEnd.toFixed(2))}
                data-testid="trim-end-handle"
                onPointerDown={onHandlePointerDown('end')}
                onPointerMove={onHandlePointerMove('end')}
                onPointerUp={onHandlePointerUp('end')}
                onPointerCancel={onHandlePointerUp('end')}
                onKeyDown={onHandleKeyDown('end')}
                style={{ left: `${endPct}%` }}
                title={`出点 ${fmtTimeDec(safeEnd)}`}
                className="trim-handle out"
              >
                <span className="trim-pin tnum">{fmtTimeDec(safeEnd)}</span>
              </button>
            )}
            {ready && span > 0 && <div data-testid="playhead" className="playhead" style={{ left: `${playPct}%` }} />}
            {!ready && <div className="grid flex-1 place-items-center text-[13px] text-fg-subtle">导入后，在这条时间轴上拖出要留下的一段</div>}
            {zoom > 1.01 && duration > 0 && (
              <div
                className="tl-overview"
                aria-label="时间轴滚动"
                onPointerDown={onOverviewPointerDown}
                onPointerMove={onOverviewPointerMove}
                onPointerUp={onOverviewPointerUp}
                onPointerCancel={onOverviewPointerUp}
              >
                {mode === 'source' && (
                  <i className="bg-accent/60" style={{ left: `${(safeStart / duration) * 100}%`, width: `${((safeEnd - safeStart) / duration) * 100}%` }} />
                )}
                <i style={{ left: `${(visibleStart / duration) * 100}%`, width: `${(span / duration) * 100}%` }} />
              </div>
            )}
          </div>
        </div>
        {editing && (
          <div className="order-row">
            <div className="tl-head">成片顺序</div>
            <OrderLane segments={segments} selectedId={selectedSegmentId} onSelect={onSelectSegment} onMove={onMoveSegment} disabled={editDisabled} />
          </div>
        )}
      </div>
      {scrub && (
        <div className="scrub-card" style={{ left: cardLeft, top: cardTop, transform: 'translate(-50%, -100%)' }}>
          <div className="scrub-frame">{scrub.image ? <img src={scrub.image} alt="" /> : null}</div>
          <div className="scrub-time">{fmtTimeDec(scrub.time)}</div>
        </div>
      )}
    </section>
  );
}
