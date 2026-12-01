/**
 * 剪辑参数面板
 */
import { Crop, Gauge, Scissors, Sparkles, Volume2 } from 'lucide-react';
import { Button, Field, SegmentedControl, Select, Toggle } from './ui';
import type { ClipOptionsDto } from '@shared/ipc';

export function ClipPanel({
  clip,
  onChange,
  duration,
  onRender,
  rendering,
  hasSource,
  sourcePath,
}: {
  clip: ClipOptionsDto;
  onChange: (patch: Partial<ClipOptionsDto>) => void;
  duration: number;
  onRender: () => void;
  rendering: boolean;
  hasSource: boolean;
  sourcePath: string | null;
}) {  const start = clip.start ?? 0;
  const end = clip.end ?? duration;
  const trimmed = end - start;

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 space-y-4 overflow-y-auto p-3.5">
        <section className="space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-fg-subtle">
            <Scissors size={12} />
            裁剪区间
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Field label="入点">
              <input
                type="number"
                step={0.1}
                min={0}
                max={duration || undefined}
                value={Number(start.toFixed(2))}
                onChange={(e) => onChange({ start: Number(e.target.value) })}
                className="h-8 w-full rounded-lg border border-border bg-bg/60 px-2.5 font-mono text-xs focus:border-brand focus:outline-none"
              />
            </Field>
            <Field label="出点">
              <input
                type="number"
                step={0.1}
                min={0}
                max={duration || undefined}
                value={Number(end.toFixed(2))}
                onChange={(e) => onChange({ end: Number(e.target.value) })}
                className="h-8 w-full rounded-lg border border-border bg-bg/60 px-2.5 font-mono text-xs focus:border-brand focus:outline-none"
              />
            </Field>
          </div>
          <div className="flex items-center justify-between text-[11px] text-fg-subtle">
            <span>成片时长</span>
            <span className="font-mono text-fg-muted">{trimmed.toFixed(2)}s</span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {[
              { label: '前 3s', s: 0, e: 3 },
              { label: '前 10s', s: 0, e: 10 },
              { label: '全片', s: 0, e: duration },
            ].map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => onChange({ start: p.s, end: p.e })}
                className="rounded-md border border-border bg-surface-2 py-1 text-[11px] text-fg-muted transition-colors hover:border-border-strong hover:text-fg"
              >
                {p.label}
              </button>
            ))}
          </div>
        </section>

        <section className="space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-fg-subtle">
            <Crop size={12} />
            画幅
          </div>
          <SegmentedControl
            value={clip.aspect}
            onChange={(v) => onChange({ aspect: v })}
            options={[
              { value: 'origin', label: '原始' },
              { value: 'vertical', label: '竖屏 9:16' },
              { value: 'horizontal', label: '横屏 16:9' },
              { value: 'square', label: '方形 1:1' },
            ]}
          />
          {clip.aspect !== 'origin' && (
            <Toggle
              checked={clip.blurredBackground ?? true}
              onChange={(v) => onChange({ blurredBackground: v })}
              label="模糊背景填充（不裁切画面）"
            />
          )}
        </section>

        <section className="space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-fg-subtle">
            <Gauge size={12} />
            速度与音量
          </div>
          <Field label="速度" hint={`${clip.speed ?? 1}x`}>
            <input
              type="range"
              min={0.25}
              max={3}
              step={0.05}
              value={clip.speed ?? 1}
              onChange={(e) => onChange({ speed: Number(e.target.value) })}
              className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-surface-3 accent-brand"
            />
          </Field>
          <Field label="音量" hint={`${Math.round((clip.volume ?? 1) * 100)}%`}>
            <input
              type="range"
              min={0}
              max={2}
              step={0.05}
              value={clip.volume ?? 1}
              onChange={(e) => onChange({ volume: Number(e.target.value) })}
              className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-surface-3 accent-brand"
            />
          </Field>
        </section>

        <section className="space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-fg-subtle">
            <Volume2 size={12} />
            输出质量
          </div>
          <Field label="编码预设">
            <Select
              value={clip.quality ?? 'medium'}
              onChange={(v) => onChange({ quality: v })}
              options={[
                { value: 'high', label: '高（CRF 18，慢）' },
                { value: 'medium', label: '中（CRF 22，推荐）' },
                { value: 'low', label: '低（CRF 26，快）' },
              ]}
            />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="淡入 (s)">
              <input
                type="number"
                step={0.1}
                min={0}
                value={clip.fadeIn ?? 0}
                onChange={(e) => onChange({ fadeIn: Number(e.target.value) })}
                className="h-8 w-full rounded-lg border border-border bg-bg/60 px-2.5 font-mono text-xs focus:border-brand focus:outline-none"
              />
            </Field>
            <Field label="淡出 (s)">
              <input
                type="number"
                step={0.1}
                min={0}
                value={clip.fadeOut ?? 0}
                onChange={(e) => onChange({ fadeOut: Number(e.target.value) })}
                className="h-8 w-full rounded-lg border border-border bg-bg/60 px-2.5 font-mono text-xs focus:border-brand focus:outline-none"
              />
            </Field>
          </div>
        </section>
      </div>

      <div className="border-t border-border bg-surface-2/40 p-3.5">
        <Button
          variant="primary"
          className="w-full"
          onClick={onRender}
          loading={rendering}
          disabled={!hasSource}
          icon={<Sparkles size={15} />}
        >
          渲染导出
        </Button>
        {sourcePath && (
          <p className="mt-2 truncate font-mono text-[10px] text-fg-subtle" title={sourcePath}>
            {sourcePath}
          </p>
        )}
      </div>
    </div>
  );
}
