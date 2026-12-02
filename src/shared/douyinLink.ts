export interface ParsedLink {
  awemeId: string;
  /** 原始输入 */
  raw: string;
  /** 归一化后的完整链接 */
  normalized: string;
  kind: 'short' | 'video' | 'note' | 'modal' | 'raw-id';
}

const SHORT_HOSTS = new Set(['v.douyin.com', 'v.iesdouyin.com']);

export function isDouyinHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.+$/, '');
  return (
    host === 'douyin.com' ||
    host.endsWith('.douyin.com') ||
    host === 'iesdouyin.com' ||
    host.endsWith('.iesdouyin.com')
  );
}

export function isShortDouyinHost(hostname: string): boolean {
  return SHORT_HOSTS.has(hostname.trim().toLowerCase().replace(/\.+$/, ''));
}

function parseDouyinUrl(rawUrl: string, rawInput: string): ParsedLink | null {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!isDouyinHost(u.hostname)) return null;

  if (isShortDouyinHost(u.hostname)) {
    if (u.pathname.length <= 1) return null;
    return { awemeId: '', raw: rawInput, normalized: u.toString(), kind: 'short' };
  }

  const target = u.pathname + u.search;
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
    const m = target.match(re);
    if (m) return { awemeId: m[1], raw: rawInput, normalized: u.toString(), kind };
  }
  return null;
}

/** 从任意文本中提取第一个经主机名校验的抖音链接或裸视频 ID */
export function extractLink(input: string): ParsedLink | null {
  const text = (input || '').trim();
  if (!text) return null;

  // 1) 显式 URL（支持分享文案夹杂中文）
  const urlMatches = text.match(/https?:\/\/[^\s\u4e00-\u9fa5，。！？、）)】\]]+/gi) ?? [];
  if (urlMatches.length > 0) {
    for (const match of urlMatches) {
      const cleaned = match.replace(/[.,;:!?'"\])>]+$/, '');
      const parsed = parseDouyinUrl(cleaned, text);
      if (parsed) return parsed;
    }
    return null;
  }

  // 2) 无协议头的常见抖音域名
  const hostMatches = text.match(/(?:^|\s)((?:v\.douyin\.com|v\.iesdouyin\.com|(?:www\.|m\.)?douyin\.com)\/[^\s\u4e00-\u9fa5，。！？、）)】\]]+)/gi) ?? [];
  if (hostMatches.length > 0) {
    for (const match of hostMatches) {
      const cleaned = match.trim().replace(/[.,;:!?'"\])>]+$/, '');
      const parsed = parseDouyinUrl(`https://${cleaned}`, text);
      if (parsed) return parsed;
    }
    return null;
  }

  // 3) 拒绝含非抖音域或任意 URI scheme（如 javascript:, data:, file:）的输入落回裸 ID
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) || /[a-z0-9-]+\.[a-z]{2,}\//i.test(text)) {
    return null;
  }

  // 4) 裸 id（15~25 位数字，或纯数字）
  const bare = text.match(/^\d{15,25}$/) || text.match(/\b(\d{18,20})\b/);
  if (bare) {
    const id = bare[1] ?? bare[0];
    return { awemeId: id, raw: text, normalized: `https://www.douyin.com/video/${id}`, kind: 'raw-id' };
  }

  return null;
}

/** 从拖放数据中提取唯一导入候选项：优先 text/uri-list，其次 text/plain */
export function extractDropLinkCandidate(uriList: string, plainText: string): string {
  const lines = (uriList || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  if (lines.length > 0) return lines[0];
  return (plainText || '').trim();
}
