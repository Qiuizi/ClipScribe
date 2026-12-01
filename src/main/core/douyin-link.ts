/**
 * 抖音链接解析 —— 从任意形态的抖音链接中提取 aweme_id
 * 支持：v.douyin.com 短链、douyin.com/video/{id}、note/、modal_id=、纯数字 id、分享文案
 */

export interface ParsedLink {
  awemeId: string;
  /** 原始输入 */
  raw: string;
  /** 归一化后的完整链接 */
  normalized: string;
  kind: 'short' | 'video' | 'note' | 'modal' | 'raw-id';
}

const SHORT_HOSTS = /^(https?:\/\/)?(v\.douyin\.com|v\.iesdouyin\.com)\//i;

/** 从任意文本中提取第一个抖音链接或视频 id */
export function extractLink(input: string): ParsedLink | null {
  const text = (input || '').trim();
  if (!text) return null;

  // 1) 显式 URL
  const urlMatch = text.match(/https?:\/\/[^\s一-龥，。！？、）)】\]]+/i);
  const url = urlMatch ? urlMatch[0] : '';

  if (url) {
    // 短链
    if (SHORT_HOSTS.test(url)) {
      return { awemeId: '', raw: text, normalized: url, kind: 'short' };
    }
    // 长链各种形态
    const patterns: [RegExp, ParsedLink['kind']][] = [
      [/\/video\/(\d{15,25})/, 'video'],
      [/\/note\/(\d{15,25})/, 'note'],
      [/\/share\/(?:video|note|slides)\/(\d{15,25})/, 'video'],
      [/[?&]modal_id=(\d{15,25})/, 'modal'],
      [/[?&]aweme_id=(\d{15,25})/, 'modal'],
      [/\/shipin\/(\d{15,25})/, 'video'],
      [/\/lvdetail\/(\d{15,25})/, 'video'],
    ];
    for (const [re, kind] of patterns) {
      const m = url.match(re);
      if (m) return { awemeId: m[1], raw: text, normalized: url, kind };
    }
  }

  // 2) 裸 id（19 位左右）
  const bare = text.match(/\b(\d{18,20})\b/);
  if (bare) return { awemeId: bare[1], raw: text, normalized: `https://www.douyin.com/video/${bare[1]}`, kind: 'raw-id' };

  return null;
}

/** 短链重定向，拿到真实 aweme_id */
export async function resolveShortLink(url: string, timeoutMs = 12000): Promise<string | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
        Accept: 'text/html,application/xhtml+xml',
      },
    });
    const finalUrl = res.url || url;
    const m = finalUrl.match(/\/video\/(\d{15,25})/) || finalUrl.match(/\/note\/(\d{15,25})/);
    if (m) return m[1];
    // 有些短链重定向到带 modal_id 的页面
    const m2 = finalUrl.match(/[?&]modal_id=(\d{15,25})/);
    return m2 ? m2[1] : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
