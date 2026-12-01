/**
 * 抖音作品详情 —— 通过真实浏览器环境请求 web API
 *
 * 背景（2026-09 实测）：抖音 Argus 网关对所有非浏览器请求返回
 *   403 Blocked by ArgusSecurityPlugin Uifid Not Found
 * web 详情接口强制校验 uifid 请求头 + x-secsdk-web-signature 签名，
 * 该签名只能由抖音页面内置 SDK 在真实浏览器环境中算出。
 * 因此本模块必须跑在 Chromium 里，通过页面上下文发起 fetch。
 */

export interface VideoCandidate {
  /** 画质档位名，如 normal_1080_0 */
  quality: string;
  /** 码率（bps），0 表示未知 */
  bitrate: number;
  url: string;
  width: number;
  height: number;
  codec: string;
}

export interface VideoDetail {
  awemeId: string;
  desc: string;
  author: string;
  authorId: string;
  /** 时长（毫秒） */
  duration: number;
  cover: string;
  /** 全部候选清晰度，按码率降序 */
  candidates: VideoCandidate[];
  /** 是否为图文作品 */
  isImage: boolean;
  images: string[];
  stats: {
    likes: number;
    comments: number;
    shares: number;
    collects: number;
  };
}

export const DOUYIN_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

export const API_BASE_PARAMS =
  'device_platform=webapp&aid=6383&channel=channel_pc_web&pc_client_type=1&version_code=190500&version_name=19.5.0&cookie_enabled=true&screen_width=1440&screen_height=900&browser_language=zh-CN&browser_platform=Win32&browser_name=Chrome&browser_version=140.0.0.0&browser_online=true&engine_name=Blink&engine_version=140.0.0.0&os_name=Windows&os_version=10&cpu_core_num=16&device_type=1&acpt=2&update_version_code=170400&pc_libra_divert=Windows';

/** 在页面上下文中执行，提取作品详情。返回 null 表示接口未返回作品（被风控过滤或不存在） */
export async function fetchDetailInPage(
  pageEvaluate: (fn: string, arg: unknown) => Promise<any>,
  awemeId: string
): Promise<VideoDetail | null> {
  const raw = await pageEvaluate(
    `async (arg) => {
      const { id, base } = arg;
      const res = await fetch('/aweme/v1/web/aweme/detail/?' + base + '&aweme_id=' + id, { credentials: 'include' });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (e) { return { ok: false, error: 'non-json: ' + text.slice(0, 120) }; }
      if (!json.aweme_detail) {
        return { ok: false, error: json.filter_detail?.filter_reason || ('status_' + json.status_code) };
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
    }`,
    { id: awemeId, base: API_BASE_PARAMS }
  );

  if (!raw?.ok) {
    throw new Error(`抖音接口未返回作品：${raw?.error || 'unknown'}`);
  }
  return raw as VideoDetail;
}
