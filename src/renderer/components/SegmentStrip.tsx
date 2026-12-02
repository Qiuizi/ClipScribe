/**
 * 片段条：时间轴下方按成片顺序排列的片段。
 * 点选、拖动重排、在播放头分割、删除，以及撤销 / 重做。
 */
import { useState } from 'react';
import { ChevronLeft, ChevronRight, Redo2, Scissors, Trash2, Undo2 } from 'lucide-react';
import type { Segment } from '@shared/edit';
import { Button } from './ui';

function fmt(t: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

export function SegmentStrip({
  segments,
  selectedId,
  onSelect,
  onSplit,
  onDelete,
  onMove,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  disabled,
}: {
  segments: Segment[];
  selectedId: string | null;
  onSelect: (seg: Segment) => void;
  onSplit: () => void;
  onDelete: (id: string) => void;
  onMove: (from: number, to: number) => void;
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  disabled?: boolean;
}) {
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const selectedIndex = segments.findIndex((s) => s.id === selectedId);
  const total = segments.reduce((sum, s) => sum + (s.end - s.start), 0) || 1;

  return (
    <div className="mt-3 flex items-center gap-2" data-testid="segment-strip">
      <div className="flex shrink-0 items-center gap-1">
        <Button size="sm" variant="quiet" disabled={disabled} onClick={onSplit} icon={<Scissors size={12} aria-hidden />} title="在播放头处分割 (S)">
          分割<span className="kbd">S</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || selectedIndex < 0 || segments.length < 2}
          onClick={() => selectedId && onDelete(selectedId)}
          icon={<Trash2 size={12} aria-hidden />}
          title="删除选中的片段 (Delete)"
        >
          删除片段
        </Button>
        <button
          type="button"
          className="grid h-7 w-7 place-items-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-35"
          disabled={disabled || selectedIndex <= 0}
          onClick={() => onMove(selectedIndex, selectedIndex - 1)}
          aria-label="片段前移"
          title="片段前移"
        >
          <ChevronLeft size={14} aria-hidden />
        </button>
        <button
          type="button"
          className="grid h-7 w-7 place-items-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-35"
          disabled={disabled || selectedIndex < 0 || selectedIndex >= segments.length - 1}
          onClick={() => onMove(selectedIndex, selectedIndex + 1)}
          aria-label="片段后移"
          title="片段后移"
        >
          <ChevronRight size={14} aria-hidden />
        </button>
        <span className="mx-1 h-4 w-px bg-line" />
        <button
          type="button"
          className="grid h-7 w-7 place-items-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-35"
          disabled={!canUndo}
          onClick={onUndo}
          aria-label="撤销"
          title="撤销 (Ctrl+Z)"
        >
          <Undo2 size={14} aria-hidden />
        </button>
        <button
          type="button"
          className="grid h-7 w-7 place-items-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-35"
          disabled={!canRedo}
          onClick={onRedo}
          aria-label="重做"
          title="重做 (Ctrl+Shift+Z)"
        >
          <Redo2 size={14} aria-hidden />
        </button>
      </div>
      <ol className="flex min-w-0 flex-1 gap-1 overflow-x-auto" aria-label="片段（按成片顺序，可拖动重排）">
        {segments.map((seg, i) => {
          const len = seg.end - seg.start;
          return (
            <li key={seg.id} className="min-w-[56px]" style={{ flex: `${Math.max(len / total, 0.04)} 1 0` }}>
              <button
                type="button"
                draggable={!disabled}
                aria-pressed={seg.id === selectedId}
                data-testid="segment-chip"
                data-start={seg.start}
                data-end={seg.end}
                className={`seg-chip w-full ${dropAt === i && dragFrom !== null && dragFrom !== i ? 'is-drop-target' : ''}`}
                title={`片段 ${i + 1}：${fmt(seg.start)} – ${fmt(seg.end)}（${len.toFixed(1)} 秒）`}
                onClick={() => onSelect(seg)}
                onDragStart={(e) => {
                  setDragFrom(i);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('application/x-clipscribe-segment', String(i));
                }}
                onDragOver={(e) => {
                  if (dragFrom === null) return;
                  e.preventDefault();
                  setDropAt(i);
                }}
                onDragLeave={() => setDropAt((v) => (v === i ? null : v))}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const from = Number(e.dataTransfer.getData('application/x-clipscribe-segment'));
                  if (Number.isInteger(from) && from !== i) onMove(from, i);
                  setDragFrom(null);
                  setDropAt(null);
                }}
                onDragEnd={() => {
                  setDragFrom(null);
                  setDropAt(null);
                }}
              >
                <span className="tnum block truncate font-semibold">{i + 1}</span>
                <span className="tnum block truncate text-[10.5px] opacity-80">
                  {fmt(seg.start)} · {len.toFixed(1)}s
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
