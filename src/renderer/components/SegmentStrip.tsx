/**
 * 成片顺序条：不按时间对齐，拖动重排。工具按钮在时间轴工具条里。
 */
import { useState } from 'react';
import type { Segment } from '@shared/edit';
import { fmtTimeDec } from './VideoPlayer';

export function OrderLane({
  segments,
  selectedId,
  onSelect,
  onMove,
  disabled,
}: {
  segments: Segment[];
  selectedId: string | null;
  onSelect: (seg: Segment) => void;
  onMove: (from: number, to: number) => void;
  disabled?: boolean;
}) {
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const total = segments.reduce((sum, s) => sum + Math.max(0.1, s.end - s.start), 0) || 1;

  return (
    <ol className="order-lane" aria-label="片段（按成片顺序，可拖动重排）">
      {segments.map((seg, i) => {
        const len = Math.max(0.1, seg.end - seg.start);
        const left = segments.slice(0, i).reduce((sum, s) => sum + Math.max(0.1, s.end - s.start), 0) / total;
        const width = len / total;
        return (
          <li key={seg.id} className="contents">
            <button
              type="button"
              draggable={!disabled}
              aria-pressed={seg.id === selectedId}
              data-testid="segment-chip"
              data-start={seg.start}
              data-end={seg.end}
              className={`order-chip ${dropAt === i && dragFrom !== null && dragFrom !== i ? 'is-drop-target' : ''}`}
              style={{ left: `calc(${left * 100}% + 4px)`, width: `calc(${width * 100}% - 8px)`, minWidth: 28 }}
              title={`片段 ${i + 1}：${fmtTimeDec(seg.start)} – ${fmtTimeDec(seg.end)}（${len.toFixed(1)} 秒）`}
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
              <span className="order-grip" aria-hidden />
              <b>{i + 1}</b>
              <span className="order-time">
                {fmtTimeDec(seg.start)} – {fmtTimeDec(seg.end)}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
