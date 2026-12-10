interface Range {
  start: number;
  end: number;
}

/** Check whole-cue containment with the editor's existing 20ms edge tolerance.
 * Prefix maximum ends handle overlapping and nested cuts without merging their boundaries.
 */
export function cutLookup(removed: readonly Range[]) {
  if (removed.length === 0) return (_cue: Range) => false;
  const sorted = removed.filter((r) => !Number.isNaN(r.start) && !Number.isNaN(r.end)).sort((a, b) => a.start - b.start);
  let longestEnd = -Infinity;
  const maxEnds = sorted.map(({ end }) => (longestEnd = Math.max(longestEnd, end)));
  return (cue: Range) => {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (cue.start >= sorted[mid].start - 0.02) low = mid + 1;
      else high = mid;
    }
    return low > 0 && cue.end <= maxEnds[low - 1] + 0.02;
  };
}

/** Render sub-pixel intervals into one bounded-resolution shape, active/cut/selected independently. */
export function cueDensityPath(intervals: readonly { left: number; right: number }[]) {
  const width = 512;
  const edges = new Int32Array(width + 1);
  for (const { left, right } of intervals) {
    if (!(right > left && right > 0 && left < 100)) continue;
    const from = Math.max(0, Math.floor(left * width / 100));
    const to = Math.min(width, Math.ceil(right * width / 100));
    edges[from]++;
    edges[to]--;
  }
  let active = 0;
  let start = 0;
  let path = '';
  for (let x = 0; x <= width; x++) {
    const previous = active;
    active += edges[x];
    if (previous === 0 && active > 0) start = x;
    else if (previous > 0 && active === 0) path += 'M' + start + ' 0H' + x + 'V6H' + start + 'Z';
  }
  return path;
}
