/**
 * 剪辑页：区间、画幅、速度与音量。输出质量和淡入淡出折叠。
 */
import { ChevronLeft, ChevronRight, Trash2 } from 'lucide-react';
import { Disclosure, Select, Toggle } from './ui';
import { clampClipRange } from '../store';
import { fmtTimeDec } from './VideoPlayer';
import { SilencePanel } from './SilencePanel';
import { TimeInput } from './TimeInput';
import type { ClipOptionsDto } from '@shared/ipc';

const QUALITY_SUMMARY: Record<NonNullable<ClipOptionsDto['quality']>, string> = {
  high: '高 · CRF 18 / 192k',
  medium: '中 · CRF 22 / 128k',
  low: '低 · CRF 26 / 96k',
};

function fmtSpeed(speed: number): string {
  const rounded = Math.round(speed * 100) / 100;
  return Number.isInteger(rounded) ? rounded.toFixed(2) : rounded.toFixed(2);
}

export function ClipPanel({
  clip,
  onChange,
  duration,
  hasMedia,
  hasVideoTrack,
  hasAudioTrack = true,
  segments = [],
  selectedId = null,
  localOnly = false,
  onMove,
  onDelete,
}: {
  clip: ClipOptionsDto;
  onChange: (patch: Partial<ClipOptionsDto>) => void;
  duration: number;
  hasMedia: boolean;
  hasVideoTrack: boolean;
  hasAudioTrack?: boolean;
  segments?: { id: string; start: number; end: number }[];
  selectedId?: string | null;
  localOnly?: boolean;
  onMove?: (from: number, to: number) => void;
  onDelete?: (id: string) => void;
}) {
  const { start, end } = clampClipRange(clip.start, clip.end, duration);
  const trimmed = Math.max(0, end - start);
  const speed = clip.speed ?? 1;
  const outputDuration = speed > 0 ? trimmed / speed : trimmed;
  const quality = clip.quality ?? 'medium';
  const showFade = !hasMedia || hasVideoTrack;
  const aspectDisabled = hasMedia && !hasVideoTrack;
  const selectedIndex = segments.findIndex((seg) => seg.id === selectedId);
  const selected = selectedIndex >= 0 ? segments[selectedIndex] : null;
  const before = selected ? segments.slice(0, selectedIndex).reduce((sum, seg) => sum + Math.max(0, seg.end - seg.start), 0) : 0;
  const selectedLen = selected ? Math.max(0, selected.end - selected.start) : 0;
  const outStart = speed > 0 ? before / speed : before;
  const outEnd = speed > 0 ? (before + selectedLen) / speed : before + selectedLen;

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        {selected && (
          <section className="border-b border-line px-4 py-3">
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <h3 className="text-[13px] font-semibold">
                片段 {selectedIndex + 1}
                <span className="font-normal text-fg-subtle"> / {segments.length}</span>
              </h3>
              <span className="text-[12px] text-fg-subtle">
                <b className="tnum font-medium text-fg">{selectedLen.toFixed(1)}</b> 秒
              </span>
            </div>
            <dl className="grid grid-cols-[64px_minmax(0,1fr)] gap-y-1 text-[12px]">
              <dt className="text-fg-subtle">原片位置</dt>
              <dd className="text-right">
                <span className="tnum">{fmtTimeDec(selected.start)}</span> – <span className="tnum">{fmtTimeDec(selected.end)}</span>
              </dd>
              <dt className="text-fg-subtle">成片位置</dt>
              <dd className="text-right">
                <span className="tnum">{fmtTimeDec(outStart)}</span> – <span className="tnum">{fmtTimeDec(outEnd)}</span>
              </dd>
            </dl>
            <div className="mt-2.5 flex items-center gap-1.5">
              <button
                type="button"
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-surface-2 px-2 text-[13px] whitespace-nowrap shadow-[inset_0_0_0_1px_var(--line)] disabled:opacity-40"
                disabled={!onMove || selectedIndex <= 0}
                onClick={() => onMove?.(selectedIndex, selectedIndex - 1)}
              >
                <ChevronLeft size={14} aria-hidden />
                前移
              </button>
              <button
                type="button"
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-surface-2 px-2 text-[13px] whitespace-nowrap shadow-[inset_0_0_0_1px_var(--line)] disabled:opacity-40"
                disabled={!onMove || selectedIndex < 0 || selectedIndex >= segments.length - 1}
                onClick={() => onMove?.(selectedIndex, selectedIndex + 1)}
              >
                后移
                <ChevronRight size={14} aria-hidden />
              </button>
              <span className="flex-1" />
              <button
                type="button"
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[13px] whitespace-nowrap text-fg-muted disabled:opacity-40"
                disabled={!onDelete || segments.length < 2}
                onClick={() => onDelete?.(selected.id)}
              >
                <Trash2 size={14} aria-hidden />
                删除片段
              </button>
            </div>
          </section>
        )}
        <SilencePanel hasMedia={hasMedia} hasAudioTrack={hasAudioTrack} />
        <section className="border-b border-line px-4 py-3">
          <div className="mb-2 flex items-baseline justify-between">
            <h3 className="text-[13px] font-semibold">入点和出点</h3>
            <span className="text-[12px] text-fg-subtle">对整条成片生效</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label>
              <span className="mb-1.5 block text-[12px] text-fg-subtle">入点</span>
              <span className="flex h-[34px] items-center rounded-md bg-bg px-2.5 shadow-[inset_0_0_0_1px_var(--line-strong)]">
                <span className="mr-1.5 font-semibold text-accent" aria-hidden>
                  「
                </span>
                <TimeInput
                  bare
                  testId="in-time"
                  label="入点"
                  title="输入时间，回车生效：12.5、1:23.5、1:02:03.25"
                  value={start}
                  max={duration || undefined}
                  disabled={!hasMedia}
                  onCommit={(v) => onChange({ start: v })}
                  className="w-full text-[14px]"
                />
              </span>
            </label>
            <label>
              <span className="mb-1.5 block text-[12px] text-fg-subtle">出点</span>
              <span className="flex h-[34px] items-center rounded-md bg-bg px-2.5 shadow-[inset_0_0_0_1px_var(--line-strong)]">
                <TimeInput
                  bare
                  testId="out-time"
                  label="出点"
                  title="输入时间，回车生效：12.5、1:23.5、1:02:03.25"
                  value={end}
                  max={duration || undefined}
                  disabled={!hasMedia}
                  onCommit={(v) => onChange({ end: v })}
                  className="w-full text-[14px]"
                />
                <span className="ml-auto font-semibold text-accent" aria-hidden>
                  」
                </span>
              </span>
            </label>
          </div>
          <div className="mt-2.5 flex items-center justify-between text-[12.5px] text-fg-muted">
            <span>
              选中 <b className="tnum font-medium text-fg">{trimmed.toFixed(1)}</b> 秒
            </span>
            <span>
              按速度换算后 <b className="tnum font-medium text-fg">{outputDuration.toFixed(1)}</b> 秒
            </span>
          </div>
          <div className="mt-2.5 flex gap-1.5">
            {[
              { label: '前 3 秒', s: 0, e: Math.min(3, duration || 3) },
              { label: '前 10 秒', s: 0, e: Math.min(10, duration || 10) },
              { label: '全片', s: 0, e: duration },
            ].map((p) => (
              <button
                key={p.label}
                type="button"
                disabled={!hasMedia || !(duration > 0)}
                onClick={() => onChange({ start: p.s, end: p.e })}
                className="h-7 rounded-md px-2.5 text-[12.5px] text-fg-muted shadow-[inset_0_0_0_1px_var(--line)] disabled:cursor-not-allowed disabled:opacity-45"
              >
                {p.label}
              </button>
            ))}
          </div>
        </section>

        <section className={`border-b border-line px-4 py-3.5 ${aspectDisabled ? 'opacity-50' : ''}`}>
          <h4 className="mb-2.5 flex items-center justify-between text-[12.5px] font-semibold text-fg-muted">
            画幅
            <span className="font-normal text-fg-subtle">仅视频</span>
          </h4>
          <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="画幅">
            {(
              [
                { value: 'origin' as const, label: '原始', hint: '', box: 'h-3 w-5' },
                { value: 'vertical' as const, label: '9:16', hint: '', box: 'h-5 w-[11px]' },
                { value: 'horizontal' as const, label: '16:9', hint: '', box: 'h-3 w-5' },
                { value: 'square' as const, label: '1:1', hint: '', box: 'h-4 w-4' },
              ]
            ).map((item) => {
              const on = clip.aspect === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  disabled={aspectDisabled}
                  onClick={() => {
                    if (!aspectDisabled) onChange({ aspect: item.value });
                  }}
                  className={`flex flex-col items-center gap-1.5 rounded-md py-2.5 text-[12px] disabled:cursor-not-allowed ${
                    on ? 'bg-accent-soft text-fg shadow-[inset_0_0_0_1.5px_var(--accent)]' : 'text-fg-muted shadow-[inset_0_0_0_1px_var(--line)]'
                  }`}
                >
                  <span className="grid h-[22px] place-items-center">
                    <i className={`block rounded-[2px] border-[1.5px] border-current ${item.box}`} />
                  </span>
                  {item.label}
                  <small className="tnum text-[11px] text-fg-subtle">{item.hint}</small>
                </button>
              );
            })}
          </div>
          {!localOnly && clip.aspect !== 'origin' && (
            <div className="mt-3">
              <Toggle
                checked={clip.blurredBackground ?? true}
                onChange={(v) => {
                  if (!aspectDisabled) onChange({ blurredBackground: v });
                }}
                label="模糊背景填充，不裁切画面"
              />
            </div>
          )}
        </section>

        <section className="px-4 py-3.5">
          <h4 className="mb-3 text-[12.5px] font-semibold text-fg-muted">速度与音量</h4>
          <label className="block">
            <span className="flex items-baseline justify-between text-[12.5px] text-fg-muted">
              速度
              <b className="tnum font-medium text-fg">{fmtSpeed(speed)}×</b>
            </span>
            <input
              type="range"
              min={0.25}
              max={3}
              step={0.05}
              disabled={!hasMedia}
              value={speed}
              onChange={(e) => onChange({ speed: Number(e.target.value) })}
              className="mt-2.5 w-full"
              style={{
                background: `linear-gradient(to right, var(--fg-muted) ${((speed - 0.25) / 2.75) * 100}%, var(--surface-3) ${((speed - 0.25) / 2.75) * 100}%)`,
              }}
            />
          </label>
          <label className="mt-3.5 block">
            <span className="flex items-baseline justify-between text-[12.5px] text-fg-muted">
              导出音量
              <b className="tnum font-medium text-fg">{Math.round((clip.volume ?? 1) * 100)}%</b>
            </span>
            <input
              type="range"
              min={0}
              max={2}
              step={0.05}
              disabled={!hasMedia}
              value={clip.volume ?? 1}
              onChange={(e) => onChange({ volume: Number(e.target.value) })}
              className="mt-2.5 w-full"
              style={{
                background: `linear-gradient(to right, var(--fg-muted) ${((clip.volume ?? 1) / 2) * 100}%, var(--surface-3) ${((clip.volume ?? 1) / 2) * 100}%)`,
              }}
            />
          </label>
          <p className="mt-3 text-[12px] text-fg-subtle">播放器上的试听静音不影响导出音量</p>
        </section>
      </div>

      <div className="shrink-0">
        <Disclosure title="输出质量" summary={QUALITY_SUMMARY[quality]}>
          <Select
            value={quality}
            onChange={(v) => onChange({ quality: v })}
            options={[
              { value: 'high', label: '高（CRF 18 / 192k）' },
              { value: 'medium', label: '中（CRF 22 / 128k，推荐）' },
              { value: 'low', label: '低（CRF 26 / 96k）' },
            ]}
          />
        </Disclosure>
        {showFade && (
          <Disclosure title="淡入淡出" summary={`${clip.fadeIn ?? 0} 秒 / ${clip.fadeOut ?? 0} 秒`}>
            <div className="grid grid-cols-2 gap-2">
              <label>
                <span className="mb-1.5 block text-[12px] text-fg-subtle">画面淡入（秒）</span>
                <input
                  type="number"
                  step={0.1}
                  min={0}
                  disabled={!hasMedia}
                  value={clip.fadeIn ?? 0}
                  onChange={(e) => onChange({ fadeIn: Number(e.target.value) })}
                  className="tnum h-8 w-full rounded-md bg-bg px-2.5 text-[13px] shadow-[inset_0_0_0_1px_var(--line-strong)] disabled:opacity-45"
                />
              </label>
              <label>
                <span className="mb-1.5 block text-[12px] text-fg-subtle">画面淡出（秒）</span>
                <input
                  type="number"
                  step={0.1}
                  min={0}
                  disabled={!hasMedia}
                  value={clip.fadeOut ?? 0}
                  onChange={(e) => onChange({ fadeOut: Number(e.target.value) })}
                  className="tnum h-8 w-full rounded-md bg-bg px-2.5 text-[13px] shadow-[inset_0_0_0_1px_var(--line-strong)] disabled:opacity-45"
                />
              </label>
            </div>
          </Disclosure>
        )}
      </div>
    </div>
  );
}
