/**
 * 快手：yt-dlp 没有快手提取器。做法参考开源项目 KS-Downloader / DouyinVedioDownload：
 * 用手机 UA 打开分享页 v.m.chenzhongtech.com/fw/photo/<作品ID>，页面内联的 window.INIT_STATE
 * 里有 photo.manifest（多档清晰度）和 mainMvUrls，匿名即可，不需要 cookies。
 * 纯 fetch，不起浏览器。
 */
import type { SourceCandidate } from './multi-download.js';

export const KUAISHOU_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1';

export interface KuaishouVideo {
  photoId: string;
  title: string;
  author: string;
  duration: number;
  candidates: SourceCandidate[];
}

export class KuaishouError extends Error {
  constructor(public kind: 'notVideo' | 'notFound' | 'blocked' | 'network' | 'parse', message: string) {
    super(message);
    this.name = 'KuaishouError';
  }
}

/** 从各种快手地址里取作品 ID：/short-video/<id>、/fw/photo/<id>、/photo/<uid>/<id>、?photoId=<id> */
export function kuaishouPhotoId(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const q = u.searchParams.get('photoId') || u.searchParams.get('photo_id') || u.searchParams.get('shareObjectId');
  if (q && /^[0-9a-zA-Z_-]{8,30}$/.test(q)) return q;
  const m = /\/(?:short-video|fw\/photo|photo(?:\/[0-9a-zA-Z_-]+)?|video)\/([0-9a-zA-Z_-]{8,30})(?:[/?#]|$)/.exec(u.pathname);
  return m ? m[1] : null;
}

/** 在 INIT_STATE 里找到带 manifest 的作品节点（外层的键被页面混淆过，作品节点内部的键是明文） */
export function findPhotoNode(state: unknown): Record<string, any> | null {
  const seen = new Set<unknown>();
  const stack: unknown[] = [state];
  while (stack.length) {
    const o = stack.pop();
    if (!o || typeof o !== 'object' || seen.has(o)) continue;
    seen.add(o);
    const r = o as Record<string, any>;
    if (r.photoId && (r.manifest || r.mainMvUrls)) return r;
    for (const k of Object.keys(r)) stack.push(r[k]);
  }
  return null;
}

export function parseInitState(html: string): unknown | null {
  const m = /window\.INIT_STATE\s*=\s*(\{[\s\S]*?\})\s*<\/script>/.exec(html);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

export function candidatesFromPhoto(photo: Record<string, any>): SourceCandidate[] {
  const out: SourceCandidate[] = [];
  const reps: any[] = (photo.manifest?.adaptationSet ?? []).flatMap((a: any) => a?.representation ?? []);
  for (const r of reps) {
    const bitrate = Number(r.avgBitrate ?? r.maxBitrate ?? 0) * 1000 || Number(r.height ?? 0) * 1000;
    const quality = String(r.qualityType ?? (r.height ? r.height + 'p' : ''));
    // 清晰度优先，同清晰度看码率
    const score = Number(r.height ?? 0) * 1_000_000 + bitrate;
    for (const url of [r.url, ...(Array.isArray(r.backupUrl) ? r.backupUrl : [])]) {
      if (typeof url === 'string' && /^https?:\/\//.test(url)) out.push({ quality, bitrate: score, url });
    }
  }
  for (const m of photo.mainMvUrls ?? []) {
    if (typeof m?.url === 'string' && /^https?:\/\//.test(m.url)) out.push({ quality: 'main', bitrate: 1, url: m.url });
  }
  const seen = new Set<string>();
  return out.filter((c) => (seen.has(c.url) ? false : (seen.add(c.url), true)));
}

async function fetchText(url: string, signal?: AbortSignal): Promise<{ text: string; finalUrl: string; status: number }> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20_000);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: signal ? AbortSignal.any([signal, ctl.signal]) : ctl.signal,
      headers: { 'User-Agent': KUAISHOU_UA, 'Accept-Language': 'zh-CN,zh;q=0.9', Accept: 'text/html,application/xhtml+xml' },
    });
    return { text: await res.text(), finalUrl: res.url || url, status: res.status };
  } catch (e) {
    signal?.throwIfAborted();
    throw new KuaishouError('network', e instanceof Error ? e.message : String(e));
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveKuaishou(url: string, signal?: AbortSignal): Promise<KuaishouVideo> {
  let photoId = kuaishouPhotoId(url);
  let page: { text: string; finalUrl: string; status: number } | null = null;
  if (!photoId) {
    // 短链（v.kuaishou.com/xxx、kuaishou.com/f/xxx）：跟随跳转后再找作品 ID
    page = await fetchText(url, signal);
    photoId = kuaishouPhotoId(page.finalUrl);
    if (!photoId) {
      const m = /(?:short-video|fw\/photo|photoId=)\/?([0-9a-zA-Z_-]{8,30})/.exec(page.text);
      photoId = m ? m[1] : null;
    }
    if (!photoId) throw new KuaishouError('notVideo', '没有在这个快手链接里找到视频（可能是直播、主页或已失效的分享链接）。');
  }
  const html = page && /chenzhongtech\.com\/fw\/photo\//.test(page.finalUrl) ? page : await fetchText('https://v.m.chenzhongtech.com/fw/photo/' + photoId, signal);
  if (html.status === 404) throw new KuaishouError('notFound', '快手视频不存在或已被删除。');
  const state = parseInitState(html.text);
  if (!state) {
    if (/captcha|验证码|verify/i.test(html.text)) throw new KuaishouError('blocked', '快手要求完成验证码，暂时无法解析。请稍后再试。');
    throw new KuaishouError('parse', '没有读到快手视频信息（页面结构可能变了，或视频已被删除、设为私密）。');
  }
  const photo = findPhotoNode(state);
  if (!photo) throw new KuaishouError('notFound', '快手视频不存在、已被删除或设为私密。');
  if (photo.photoType && photo.photoType !== 'VIDEO') throw new KuaishouError('notVideo', '这条快手作品是图集，不是视频。');
  const candidates = candidatesFromPhoto(photo);
  if (!candidates.length) throw new KuaishouError('notVideo', '这条快手作品没有可下载的视频流。');
  return {
    photoId,
    title: String(photo.caption || photo.userName || photoId).replace(/\s+/g, ' ').trim().slice(0, 120),
    author: String(photo.userName || ''),
    duration: Number(photo.duration || 0) / 1000,
    candidates,
  };
}
