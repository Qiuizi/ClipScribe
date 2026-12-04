/**
 * 新版本检查：查 GitHub Releases 的 latest。失败（断网、限流、响应异常）一律返回 null，不打扰用户。
 * 不下载、不安装，只告诉渲染进程有没有新版和 Release 页地址。
 */
import { RELEASES_API, readLatestRelease, type UpdateInfo } from '../../shared/update.js';

export type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export async function checkForUpdate(current: string, opts: { fetchImpl?: FetchLike; url?: string; timeoutMs?: number } = {}): Promise<UpdateInfo | null> {
  const fetchImpl = opts.fetchImpl ?? (fetch as unknown as FetchLike);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 8000);
  try {
    const res = await fetchImpl(opts.url ?? RELEASES_API, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ClipScribe-update-check' }, signal: ctrl.signal });
    if (!res.ok) return null;
    return readLatestRelease(await res.json(), current);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
