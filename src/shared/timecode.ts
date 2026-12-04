/**
 * 时间码：输入框里手敲的时间（秒、分:秒、时:分:秒，可带小数）和显示用的格式化。
 * 渲染进程的入点 / 出点 / 跳转输入框和单测共用。
 */

/**
 * 解析手敲的时间，返回秒；不合法返回 null。
 * 接受：`83.5`、`83`、`1:23.5`、`01:23.500`、`1:02:03.25`、`1h2m3.5s`、`1m23s`、`83s`。
 */
export function parseTimecode(input: string): number | null {
  const s = input.trim().toLowerCase().replace(/：/g, ':').replace(/[，,]/g, '.');
  if (!s) return null;
  const units = /^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s?)?$/.exec(s);
  if (units && /[hms]/.test(s)) {
    const [h, m, sec] = [units[1], units[2], units[3]].map((x) => (x ? Number(x) : 0));
    return round3(h * 3600 + m * 60 + sec);
  }
  const parts = s.split(':');
  if (parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return null;
  const nums = parts.map(Number);
  if (nums.length > 1 && nums.slice(1).some((n) => n >= 60)) return null;
  return round3(nums.reduce((acc, n) => acc * 60 + n, 0));
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** 00:01:23.456 / 01:23.456（不足一小时省略小时）；ms=false 时到秒 */
export function formatTimecode(seconds: number, ms = true): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const total = Math.round(seconds * 1000);
  const msPart = total % 1000;
  const sec = Math.floor(total / 1000) % 60;
  const min = Math.floor(total / 60000) % 60;
  const h = Math.floor(total / 3600000);
  const base = h > 0 ? `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return ms ? `${base}.${String(msPart).padStart(3, '0')}` : base;
}
