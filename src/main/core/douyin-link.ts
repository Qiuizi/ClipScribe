/**
 * 抖音链接解析 —— 从任意形态的抖音链接中提取 aweme_id
 * 支持：v.douyin.com 短链、douyin.com/video/{id}、note/、modal_id=、纯数字 id、分享文案
 */
import { extractLink, isDouyinHost, type ParsedLink } from '../../shared/douyinLink.js';

export { extractLink, isDouyinHost, type ParsedLink };

/** 短链重定向，拿到真实 aweme_id（校验最终落地主机名） */
export async function resolveShortLink(url: string, timeoutMs = 12000): Promise<string | null> {
  const parsed = extractLink(url);
  if (!parsed || parsed.kind !== 'short') return parsed?.awemeId || null;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(parsed.normalized, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
        Accept: 'text/html,application/xhtml+xml',
      },
    });
    const finalUrl = res.url || parsed.normalized;
    let host = '';
    try {
      host = new URL(finalUrl).hostname;
    } catch {
      return null;
    }
    if (!isDouyinHost(host)) return null;
    const m = finalUrl.match(/\/video\/(\d{15,25})/) || finalUrl.match(/\/note\/(\d{15,25})/);
    if (m) return m[1];
    const m2 = finalUrl.match(/[?&](?:modal_id|aweme_id)=(\d{15,25})/);
    return m2 ? m2[1] : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
