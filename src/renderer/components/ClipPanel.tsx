/**
 * 剪辑参数面板 —— 支持视频与纯音频裁剪、变速、音量调节
 */
import { Crop, Download, Gauge, Scissors, Volume2 } from 'lucide-react';
import { Button, Field, SegmentedControl, Select, Toggle } from './ui';
import { clampClipRange } from '../store';
import type { ClipOptionsDto } from '@shared/ipc';

export function ClipPanel({
  clip,
  onChange,
  duration,
  onOpenExport,
  exporting,
  hasMedia,
  hasVideoTrack,
  sourcePath,
}: {
  clip: ClipOptionsDto;
  onChange: (patch: Partial<ClipOptionsDto>) => void;
  duration: number;
  onOpenExport: () => void;
  exporting: boolean;
  hasMedia: boolean;
  hasVideoTrack: boolean;
  sourcePath: string | null;
}) {
  const { start, end } = clampClipRange(clip.start, clip.end, duration);
  const trimmed = Math.max(0, end - start);
  const speed = clip.speed ?? 1;
  const outputDuration = speed > 0 ? trimmed / speed : trimmed;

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
                disabled={!hasMedia}
                value={Number(start.toFixed(2))}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) onChange({ start: v });
                }}
                className="h-8 w-full rounded-lg border border-border bg-bg/60 px-2.5 font-mono text-xs focus:border-brand focus:outline-none disabled:opacity-45"
              />
            </Field>
            <Field label="出点">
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
                className="h-8 w-full rounded-lg border border-border bg-bg/60 px-2.5 font-mono text-xs focus:border-brand focus:outline-none disabled:opacity-45"
              />
            </Field>
          </div>
          <div className="flex items-center justify-between text-[11px] text-fg-subtle">
            <span>选中 / 预计成片</span>
            <span className="font-mono text-fg-muted">
              {trimmed.toFixed(2)}s{speed !== 1 ? ` → ${outputDuration.toFixed(2)}s` : ''}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {[
              { label: '前 3s', s: 0, e: Math.min(3, duration || 3) },
              { label: '前 10s', s: 0, e: Math.min(10, duration || 10) },
              { label: '全片', s: 0, e: duration },
            ].map((p) => (
              <button
                key={p.label}
                type="button"
                disabled={!hasMedia || !(duration > 0)}
                onClick={() => onChange({ start: p.s, end: p.e })}
                className="rounded-md border border-border bg-surface-2 py-1 text-[11px] text-fg-muted transition-colors hover:border-border-strong hover:text-fg disabled:cursor-not-allowed disabled:opacity-45"
              >
                {p.label}
              </button>
            ))}
          </div>
        </section>

        <section className={`space-y-2 ${hasMedia && !hasVideoTrack ? 'opacity-50' : ''}`}>
          <div className="flex items-center justify-between gap-1.5 text-[11px] font-medium uppercase tracking-wider text-fg-subtle">
            <span className="inline-flex items-center gap-1.5">
              <Crop size={12} />
              画幅
            </span>
            {hasMedia && !hasVideoTrack && <span className="text-[10px] normal-case text-warn">仅视频可用</span>}
          </div>
          <SegmentedControl
            value={clip.aspect}
            onChange={(v) => {
              if (!hasMedia || hasVideoTrack) onChange({ aspect: v });
            }}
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
              onChange={(v) => {
                if (!hasMedia || hasVideoTrack) onChange({ blurredBackground: v });
              }}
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
              disabled={!hasMedia}
              value={clip.speed ?? 1}
              onChange={(e) => onChange({ speed: Number(e.target.value) })}
              className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-surface-3 accent-brand disabled:cursor-not-allowed"
            />
          </Field>
          <Field label="导出音量" hint={`${Math.round((clip.volume ?? 1) * 100)}%`}>
            <input
              type="range"
              min={0}
              max={2}
              step={0.05}
              disabled={!hasMedia}
              value={clip.volume ?? 1}
              onChange={(e) => onChange({ volume: Number(e.target.value) })}
              className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-surface-3 accent-brand disabled:cursor-not-allowed"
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
                { value: 'high', label: '高（CRF 18 / 192k）' },
                { value: 'medium', label: '中（CRF 22 / 128k，推荐）' },
                { value: 'low', label: '低（CRF 26 / 96k，快）' },
              ]}
            />
          </Field>
          {(!hasMedia || hasVideoTrack) && (
            <div className="grid grid-cols-2 gap-2">
              <Field label="画面淡入 (s)">
                <input
                  type="number"
                  step={0.1}
                  min={0}
                  disabled={!hasMedia}
                  value={clip.fadeIn ?? 0}
                  onChange={(e) => onChange({ fadeIn: Number(e.target.value) })}
                  className="h-8 w-full rounded-lg border border-border bg-bg/60 px-2.5 font-mono text-xs focus:border-brand focus:outline-none disabled:opacity-45"
                />
              </Field>
              <Field label="画面淡出 (s)">
                <input
                  type="number"
                  step={0.1}
                  min={0}
                  disabled={!hasMedia}
                  value={clip.fadeOut ?? 0}
                  onChange={(e) => onChange({ fadeOut: Number(e.target.value) })}
                  className="h-8 w-full rounded-lg border border-border bg-bg/60 px-2.5 font-mono text-xs focus:border-brand focus:outline-none disabled:opacity-45"
                />
              </Field>
            </div>
          )}
        </section>
      </div>

      <div className="border-t border-border bg-surface-2/40 p-3.5">
        <Button
          variant="primary"
          className="w-full"
          onClick={onOpenExport}
          loading={exporting}
          disabled={!hasMedia}
          icon={<Download size={15} />}
        >
          导出…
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
