/** 关键帧跳转：keyframes 是升序的秒数列表（来自 ffmpeg 的关键帧扫描） */

/** 严格早于 t 的最后一个关键帧；t 在第一个关键帧之前（或没有关键帧）返回 null。eps 内算「就在这个关键帧上」 */
export function prevKeyframe(keyframes: number[], t: number, eps = 0.02): number | null {
  let lo = 0;
  let hi = keyframes.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (keyframes[mid] < t - eps) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans < 0 ? null : keyframes[ans];
}

/** 严格晚于 t 的第一个关键帧；没有返回 null */
export function nextKeyframe(keyframes: number[], t: number, eps = 0.02): number | null {
  let lo = 0;
  let hi = keyframes.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (keyframes[mid] > t + eps) {
      ans = mid;
      hi = mid - 1;
    } else lo = mid + 1;
  }
  return ans < 0 ? null : keyframes[ans];
}
