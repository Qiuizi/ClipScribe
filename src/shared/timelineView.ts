/**
 * 时间轴可见窗口。
 * zoom = 1 时整段素材铺满轨道，指针位置与改动前的全片映射一致。
 */

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 64;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return MIN_ZOOM;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function viewSpan(duration: number, zoom: number): number {
  if (!(duration > 0) || !Number.isFinite(duration)) return 0;
  return duration / clampZoom(zoom);
}

export function clampViewStart(viewStart: number, duration: number, zoom: number): number {
  if (!(duration > 0) || !Number.isFinite(duration)) return 0;
  const span = viewSpan(duration, zoom);
  const maxStart = Math.max(0, duration - span);
  if (!Number.isFinite(viewStart)) return 0;
  return Math.min(maxStart, Math.max(0, viewStart));
}

export function timeAtRatio(viewStart: number, span: number, ratio: number): number {
  if (!(span > 0)) return Number.isFinite(viewStart) && viewStart > 0 ? viewStart : 0;
  const r = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  return viewStart + r * span;
}

export function ratioAtTime(viewStart: number, span: number, time: number): number {
  if (!(span > 0) || !Number.isFinite(time)) return 0;
  return (time - viewStart) / span;
}

export function percentInView(viewStart: number, span: number, time: number): number {
  return Math.max(0, Math.min(100, ratioAtTime(viewStart, span, time) * 100));
}

/** 以锚点时刻为不动点缩放，避免滚轮缩放时画面跳走。 */
export function zoomAround(
  duration: number,
  zoom: number,
  viewStart: number,
  anchorTime: number,
  nextZoom: number,
): { zoom: number; viewStart: number } {
  const current = clampZoom(zoom);
  const next = clampZoom(nextZoom);
  const oldSpan = viewSpan(duration, current);
  const safeStart = clampViewStart(viewStart, duration, current);
  const anchor = Number.isFinite(anchorTime) ? anchorTime : safeStart;
  const ratio = oldSpan > 0 ? (anchor - safeStart) / oldSpan : 0;
  const newSpan = viewSpan(duration, next);
  return {
    zoom: next,
    viewStart: clampViewStart(anchor - ratio * newSpan, duration, next),
  };
}

/** 让入点到出点落在轨道中部，两侧留白。 */
export function zoomToRange(
  duration: number,
  start: number,
  end: number,
): { zoom: number; viewStart: number } {
  if (!(duration > 0)) return { zoom: MIN_ZOOM, viewStart: 0 };
  const lo = Math.max(0, Math.min(Number.isFinite(start) ? start : 0, Number.isFinite(end) ? end : 0));
  const hi = Math.min(duration, Math.max(Number.isFinite(start) ? start : 0, Number.isFinite(end) ? end : 0));
  const pad = Math.max((hi - lo) * 0.12, duration * 0.01, 0.05);
  const viewLo = Math.max(0, lo - pad);
  const viewHi = Math.min(duration, hi + pad);
  const span = Math.max(viewHi - viewLo, duration / MAX_ZOOM);
  const zoom = clampZoom(duration / span);
  return { zoom, viewStart: clampViewStart(viewLo, duration, zoom) };
}

export function chooseTickStep(span: number): number {
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800];
  if (!(span > 0)) return 1;
  const target = span / 8;
  for (const step of steps) {
    if (step >= target) return step;
  }
  return steps[steps.length - 1] ?? 1;
}

export function tickTimes(viewStart: number, span: number): number[] {
  if (!(span > 0)) return [];
  const step = chooseTickStep(span);
  const end = viewStart + span;
  const first = Math.ceil((viewStart - 1e-6) / step) * step;
  const ticks: number[] = [];
  for (let t = first; t <= end + 1e-6; t += step) {
    const rounded = Math.round(t * 1000) / 1000;
    if (rounded >= viewStart - 1e-6 && rounded <= end + 1e-6) ticks.push(rounded);
    if (ticks.length > 48) break;
  }
  return ticks;
}
