/**
 * 剪辑页：区间、画幅、速度与音量。输出质量和淡入淡出折叠。
 */
import { Disclosure, Select, Toggle } from './ui';
import { clampClipRange } from '../store';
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
}: {
  clip: ClipOptionsDto;
  onChange: (patch: Partial<ClipOptionsDto>) => void;
  duration: number;
  hasMedia: boolean;
  hasVideoTrack: boolean;
}) {
  const { start, end } = clampClipRange(clip.start, clip.end, duration);
  const trimmed = Math.max(0, end - start);
  const speed = clip.speed ?? 1;
  const outputDuration = speed > 0 ? trimmed / speed : trimmed;
  const quality = clip.quality ?? 'medium';
  const showFade = !hasMedia || hasVideoTrack;
  const aspectDisabled = hasMedia && !hasVideoTrack;

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <section className="border-b border-line px-4 py-3.5">
          <h4 className="mb-2.5 text-[12.5px] font-semibold text-fg-muted">区间</h4>
          <div className="grid grid-cols-2 gap-2">
            <label>
              <span className="mb-1.5 block text-[12px] text-fg-subtle">入点</span>
              <span className="flex h-[34px] items-center rounded-md bg-bg px-2.5 shadow-[inset_0_0_0_1px_var(--line-strong)]">
                <span className="mr-1.5 font-semibold text-accent" aria-hidden>
                  「
                </span>
                <input
                  type="number"
                  step={0.1}
                  min={0}
                  max={duration || undefined}
                  disabled={!hasMedia}
                  value={Number(start.toFixed(2))}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) onChange({ start: v });
                  }}
                  className="tnum w-full bg-transparent text-[14px] disabled:opacity-45"
                />
              </span>
            </label>
            <label>
              <span className="mb-1.5 block text-[12px] text-fg-subtle">出点</span>
              <span className="flex h-[34px] items-center rounded-md bg-bg px-2.5 shadow-[inset_0_0_0_1px_var(--line-strong)]">
                <input
                  type="number"
                  step={0.1}
                  min={0}
                  max={duration || undefined}
                  disabled={!hasMedia}
                  value={Number(end.toFixed(2))}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) onChange({ end: v });
                  }}
                  className="tnum w-full bg-transparent text-[14px] disabled:opacity-45"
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
                { value: 'origin' as const, label: '原始', hint: '不变', box: 'h-[15px] w-[22px]' },
                { value: 'vertical' as const, label: '竖屏', hint: '9:16', box: 'h-5 w-[11px]' },
                { value: 'horizontal' as const, label: '横屏', hint: '16:9', box: 'h-3 w-[22px]' },
                { value: 'square' as const, label: '方形', hint: '1:1', box: 'h-4 w-4' },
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
          {clip.aspect !== 'origin' && (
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
