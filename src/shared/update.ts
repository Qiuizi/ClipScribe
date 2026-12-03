/** 新版本检查：版本比较和解析 GitHub Releases latest 的响应（纯函数；网络请求在主进程） */

export const RELEASES_API = 'https://api.github.com/repos/Qiuizi/ClipScribe/releases/latest';
export const RELEASES_PAGE_PREFIX = 'https://github.com/Qiuizi/ClipScribe/releases';

/** 解析 "v0.5.0" / "0.5.0-beta.1"；不合法返回 null。预发布后缀只用来排在同版本正式版之前 */
export function parseVersion(v: string): { nums: [number, number, number]; pre: string } | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(v.trim());
  if (!m) return null;
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? '' };
}

/** a > b 返回 1，相等 0，a < b 返回 -1；任一不合法返回 0（不提示更新） */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] > pb.nums[i] ? 1 : -1;
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre > pb.pre ? 1 : -1;
}

export interface UpdateInfo {
  /** 当前运行的版本 */
  current: string;
  /** Release 上的最新版本（去掉 v） */
  latest: string;
  /** 比当前新 */
  newer: boolean;
  /** Release 页地址（只会是本仓库的 releases 页） */
  url: string;
  /** Release 标题，可能为空 */
  name: string;
}

/** 从 GitHub API 响应里取最新版本；草稿、预发布、结构不对一律当作没有新版本 */
export function readLatestRelease(json: unknown, current: string): UpdateInfo | null {
  if (!json || typeof json !== 'object') return null;
  const r = json as { tag_name?: unknown; html_url?: unknown; name?: unknown; draft?: unknown; prerelease?: unknown };
  if (typeof r.tag_name !== 'string' || r.draft === true || r.prerelease === true) return null;
  const pv = parseVersion(r.tag_name);
  if (!pv) return null;
  const latest = r.tag_name.replace(/^v/, '');
  const url = typeof r.html_url === 'string' && r.html_url.startsWith(RELEASES_PAGE_PREFIX + '/') ? r.html_url : `${RELEASES_PAGE_PREFIX}/tag/${r.tag_name}`;
  return { current, latest, newer: compareVersions(latest, current) > 0, url, name: typeof r.name === 'string' ? r.name : '' };
}

/** 只允许打开本仓库的 Release 页 */
export function isReleaseUrl(url: unknown): url is string {
  return typeof url === 'string' && (url === RELEASES_PAGE_PREFIX || url.startsWith(RELEASES_PAGE_PREFIX + '/')) && !/\s/.test(url);
}
