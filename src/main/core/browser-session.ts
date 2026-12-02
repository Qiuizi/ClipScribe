/**
 * 浏览器会话抽象
 *
 * 抖音 Argus 网关要求 uifid + x-secsdk-web-signature，这两个值只能由
 * 真实浏览器环境中的抖音 SDK 产出。因此下载能力必须挂在浏览器会话上。
 *
 * 提供两种实现：
 *  - ElectronBrowserSession：使用 Electron 内置 Chromium（生产环境，零外部依赖）
 *  - ChromeBrowserSession：使用系统已安装的 Chrome/Edge（开发/备用环境）
 */

import { isDouyinHost } from '../../shared/douyinLink.js';

export interface BrowserSession {
  /** 在抖音站点页面上下文中执行函数（自动带上页面 cookie 与 SDK 环境） */
  evaluateInDouyin<T>(fn: string, arg: unknown): Promise<T>;
  /**
   * 在浏览器中真实导航短链，返回解析出的 aweme_id。
   * 不能用 fetch 跨域解析：v.douyin.com 与 www.douyin.com 不同源，会被 CORS 拦；
   * 也不能只靠 HTTP 302：部分网络下抖音会返回 JS 挑战页而非重定向。
   */
  resolveShortLink(url: string): Promise<string | null>;
  close(): Promise<void>;
}

/** 抖音 API 基础参数（与页面 UA 匹配） */
export const DOUYIN_BASE_PARAMS =
  'device_platform=webapp&aid=6383&channel=channel_pc_web&pc_client_type=1&version_code=190500&version_name=19.5.0&cookie_enabled=true&screen_width=1440&screen_height=900&browser_language=zh-CN&browser_platform=Win32&browser_name=Chrome&browser_version=140.0.0.0&browser_online=true&engine_name=Blink&engine_version=140.0.0.0&os_name=Windows&os_version=10&cpu_core_num=16&device_type=1&acpt=2&update_version_code=170400&pc_libra_divert=Windows';

export const DOUYIN_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

/** 在页面上下文中执行：返回 aweme_detail 或结构化失败原因 */
export const DETAIL_FN = `async (arg) => {
  const { id, base } = arg;
  const res = await fetch('/aweme/v1/web/aweme/detail/?' + base + '&aweme_id=' + id, { credentials: 'include' });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { return { ok: false, error: 'non-json: ' + text.slice(0, 160) }; }
  if (!json.aweme_detail) {
    return { ok: false, error: json.filter_detail?.filter_reason || ('status_' + (json.status_code ?? '?')) };
  }
  const d = json.aweme_detail;
  const v = d.video || {};
  const out = [];
  for (const br of v.bit_rate || []) {
    for (const u of br.play_addr?.url_list || []) {
      out.push({ quality: br.gear_name || '', bitrate: br.bit_rate || 0, url: u,
        width: br.play_addr?.width || 0, height: br.play_addr?.height || 0, codec: br.codec_type_name || '' });
    }
  }
  for (const u of v.play_addr?.url_list || []) {
    out.push({ quality: 'play_addr', bitrate: 0, url: u,
      width: v.width || 0, height: v.height || 0, codec: '' });
  }
  out.sort((a, b) => b.bitrate - a.bitrate);
  return {
    ok: true,
    awemeId: d.aweme_id,
    desc: d.desc || '',
    author: d.author?.nickname || '',
    authorId: d.author?.sec_uid || '',
    duration: d.duration || 0,
    cover: v.cover?.url_list?.[0] || v.origin_cover?.url_list?.[0] || v.dynamic_cover?.url_list?.[0] || '',
    candidates: out,
    isImage: !!(d.images && d.images.length),
    images: (d.images || []).map(i => i.url_list?.[0]).filter(Boolean),
    stats: {
      likes: d.statistics?.digg_count || 0,
      comments: d.statistics?.comment_count || 0,
      shares: d.statistics?.share_count || 0,
      collects: d.statistics?.collect_count || 0,
    },
  };
}`;

/** 在页面上下文中执行：搜索热搜视频列表（用于无链接时找素材） */
export const HOTWORD_FN = `async (arg) => {
  const { base, word } = arg;
  const res = await fetch('/aweme/v1/web/hot/search/video/list/?' + base + '&hotword=' + encodeURIComponent(word), { credentials: 'include' });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { return { ok: false, error: 'non-json' }; }
  const list = json.aweme_list || [];
  return {
    ok: true,
    items: list.slice(0, 20).map(d => ({
      awemeId: d.aweme_id, desc: d.desc || '', author: d.author?.nickname || '',
      duration: d.duration || 0, cover: d.video?.cover?.url_list?.[0] || '',
      playUrl: d.video?.play_addr?.url_list?.[0] || '',
    })),
  };
}`;

/** 在页面上下文中执行：取热搜词表 */
export const HOT_LIST_FN = `async (arg) => {
  const { base } = arg;
  const res = await fetch('/aweme/v1/web/hot/search/list/?' + base + '&detail_list=1', { credentials: 'include' });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { return { ok: false, error: 'non-json' }; }
  const words = (json.data?.word_list || []).map(w => w.word).filter(Boolean);
  return { ok: true, words: words.slice(0, 30) };
}`;

export const HOT_LIST_URL = 'https://www.douyin.com/hot';

/** 从浏览器最终 URL 中提取 aweme_id（仅限抖音域名） */
export function extractAwemeIdFromUrl(url: string): string | null {
  try {
    const u = new URL(url, 'https://www.douyin.com');
    if (!isDouyinHost(u.hostname)) return null;
  } catch {
    return null;
  }
  const m =
    url.match(/\/(?:video|note|slides)\/(\d{15,25})/) ||
    url.match(/[?&](?:modal_id|aweme_id)=(\d{15,25})/) ||
    url.match(/aweme_id=(\d{15,25})/);
  return m ? m[1] : null;
}

/**
 * 把「函数字符串 + 参数」打包成可直接求值的 IIFE 表达式。
 * Playwright 的 evaluate 与 Electron 的 executeJavaScript 都只接受表达式字符串，
 * 不会像函数调用那样自动注入参数，因此统一在此包装。
 */
export function wrapCall(fnSrc: string, arg: unknown): string {
  return `(${fnSrc})(${JSON.stringify(arg ?? null)})`;
}
