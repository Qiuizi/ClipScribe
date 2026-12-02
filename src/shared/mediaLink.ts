/**
 * 通用视频链接：从分享文案里找出链接、识别平台、把 yt-dlp 的输出翻译成中文。
 * 只做纯字符串处理，主进程和渲染进程都能用，也方便单测。
 */
import { extractLink as extractDouyinLink, isDouyinHost } from './douyinLink.js';

export type LinkPlatform = 'douyin' | 'bilibili' | 'youtube' | 'other';

export interface MediaLink {
  /** 规范化后的完整地址（https://...） */
  url: string;
  host: string;
  platform: LinkPlatform;
}

const PLATFORM_LABEL: Record<LinkPlatform, string> = {
  douyin: '抖音',
  bilibili: '哔哩哔哩',
  youtube: 'YouTube',
  other: '网页视频',
};

export function platformLabel(p: LinkPlatform): string {
  return PLATFORM_LABEL[p];
}

function hostIs(host: string, domain: string): boolean {
  return host === domain || host.endsWith('.' + domain);
}

export function platformOf(host: string): LinkPlatform {
  const h = host.toLowerCase();
  if (isDouyinHost(h)) return 'douyin';
  if (hostIs(h, 'bilibili.com') || hostIs(h, 'b23.tv') || hostIs(h, 'bili2233.cn')) return 'bilibili';
  if (hostIs(h, 'youtube.com') || hostIs(h, 'youtu.be') || hostIs(h, 'youtube-nocookie.com')) return 'youtube';
  return 'other';
}

/** 分享文案里链接后面常跟的中文标点和括号，都不属于链接 */
const STOP = '\\s"\'<>`，。！？、；：（）【】《》「」『』“”‘’…';
const URL_RE = new RegExp(`https?:\\/\\/[^${STOP}]+`, 'gi');
const BARE_RE = new RegExp(
  `(?:^|[^\\w.@/-])((?:[\\w-]+\\.)*(?:b23\\.tv|bilibili\\.com|youtu\\.be|youtube\\.com|douyin\\.com|iesdouyin\\.com)\\/[^${STOP}]*)`,
  'i'
);
const TRAILING = /[.,;:!?)\]}'"*~]+$/;

function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  if (h.includes(':')) return true; // IPv6 字面量：本地软件不需要
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function normalize(raw: string): MediaLink | null {
  let candidate = raw.trim().replace(TRAILING, '');
  if (!/^https?:\/\//i.test(candidate)) candidate = 'https://' + candidate;
  let u: URL;
  try {
    u = new URL(candidate);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null; // https://bilibili.com@evil.com 这类伪装
  const host = u.hostname.toLowerCase();
  if (!host.includes('.') || isPrivateHost(host)) return null;
  u.hash = '';
  return { url: u.toString(), host, platform: platformOf(host) };
}

/**
 * 从任意文本里找出第一个能下载的视频链接。
 * 支持：完整链接、分享文案（【标题】 https://b23.tv/xxx）、不带 https:// 的常见短链、
 * 单独的 BV 号、单独的抖音作品 ID。
 */
export function extractMediaLink(text: string): MediaLink | null {
  const input = (text || '').trim();
  if (!input) return null;
  for (const m of input.matchAll(URL_RE)) {
    const link = normalize(m[0]);
    if (link) return link;
  }
  const bare = BARE_RE.exec(input);
  if (bare) {
    const link = normalize(bare[1]);
    if (link) return link;
  }
  const bv = /(?:^|[^0-9A-Za-z])(BV[0-9A-Za-z]{10})(?![0-9A-Za-z])/.exec(input);
  if (bv) return normalize('https://www.bilibili.com/video/' + bv[1]);
  const dy = extractDouyinLink(input);
  if (dy?.awemeId) return normalize('https://www.douyin.com/video/' + dy.awemeId);
  return null;
}

// ---------------- yt-dlp 输出 ----------------

export interface YtDlpProgress {
  downloaded: number;
  total: number;
  /** 0-100；不知道总大小时为 null */
  percent: number | null;
  speed: number | null;
}

/** 解析 --progress-template "download:CSPROG %(progress.downloaded_bytes)s/..." 输出的一行 */
export function parseYtDlpProgress(line: string): YtDlpProgress | null {
  const m = /^CSPROG (\S+)\/(\S+)\/(\S+)\/(\S+)/.exec(line.trim());
  if (!m) return null;
  const num = (v: string) => (v === 'NA' || v === 'None' || v === '' ? 0 : Number(v) || 0);
  const downloaded = num(m[1]);
  const total = num(m[2]) || num(m[3]);
  const speed = num(m[4]) || null;
  return {
    downloaded,
    total,
    percent: total > 0 ? Math.max(0, Math.min(100, (downloaded / total) * 100)) : null,
    speed,
  };
}

export type LinkErrorKind = 'login' | 'region' | 'unsupported' | 'unavailable' | 'format' | 'network' | 'unknown';

const RULES: [LinkErrorKind, RegExp][] = [
  ['region', /available in your (?:country|region|location)|geo[ -]?restrict|geo[ -]?block|区域|地区限制|仅限.{0,6}地区/i],
  ['login', /sign in to confirm|log ?in (?:required|to|with)|login required|requires? (?:a )?(?:login|authentication|cookies)|use --cookies|cookies-from-browser|fresh cookies|members?[- ]only|private video|this video is private|registered users|premium|大会员|需要登录|付费|account cookies|not a bot/i],
  ['unsupported', /unsupported url|is not a valid url|no suitable extractor|not a video/i],
  ['unavailable', /video unavailable|has been removed|does not exist|no longer available|deleted|http error 404|not found|已删除|不存在|已失效/i],
  ['format', /requested format is not available|no video formats found|only images are available|no formats/i],
  ['network', /unable to download (?:webpage|api|json)|timed? ?out|getaddrinfo|name resolution|failed to resolve|connection (?:refused|reset|aborted)|network is unreachable|winerror 100\d\d|ssl|certificate|proxy|unable to connect|errno|remote end closed/i],
];

const ERROR_TEXT: Record<LinkErrorKind, string> = {
  login: '这个视频需要登录才能下载。可以在「需要登录？」里选择从浏览器读取 cookies，或导入 cookies.txt 后重试。',
  region: '这个视频有地区限制，当前网络所在地区看不了。',
  unsupported: '不支持这个链接：没有找到可下载的视频。请确认是视频页面的链接（直播、图文和合集页不支持）。',
  unavailable: '视频不存在或已被删除、设为私密。',
  format: '这个链接没有可下载的视频流（可能是图文、直播或需要会员的清晰度）。',
  network: '网络连接失败，打不开这个网站。请检查网络，部分境外网站可能需要代理。',
  unknown: '下载失败。',
};

/** 取 yt-dlp stderr 里最后一条 ERROR 作为原始原因 */
export function lastYtDlpError(stderr: string): string {
  const lines = (stderr || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const errors = lines.filter((l) => /^ERROR:/i.test(l));
  const pick = errors[errors.length - 1] ?? lines[lines.length - 1] ?? '';
  return pick.replace(/^ERROR:\s*/i, '').slice(0, 300);
}

export function classifyYtDlpError(stderr: string): { kind: LinkErrorKind; message: string; detail: string } {
  const detail = lastYtDlpError(stderr);
  const haystack = detail || stderr || '';
  for (const [kind, re] of RULES) {
    if (re.test(haystack)) return { kind, message: ERROR_TEXT[kind], detail };
  }
  return { kind: 'unknown', message: ERROR_TEXT.unknown + (detail ? '（' + detail + '）' : ''), detail };
}
