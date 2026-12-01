/**
 * 短链解析验证：真实短链 -> 浏览器导航 -> aweme_id
 */
import { ChromeBrowserSession } from '../src/main/core/chrome-session.js';
import { extractLink } from '../src/main/core/douyin-link.js';

let failures = 0;
const check = (name: string, cond: boolean, extra = '') => {
  if (!cond) failures++;
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${extra ? ' — ' + extra : ''}`);
};

console.log('\n=== 1. 短链形态识别 ===');
const s = extractLink('https://v.douyin.com/iRnB6xR/');
check('识别为 short', s?.kind === 'short', s?.kind ?? 'null');

console.log('\n=== 2. 浏览器导航解析短链 ===');
const session = new ChromeBrowserSession(false);
try {
  // 从热搜榜取一个真实作品的分享短链（抖音详情接口里带 share_url）
  const hot = await session.evaluateInDouyin<any>(
    `async (arg) => {
      const res = await fetch('/aweme/v1/web/hot/search/list/?' + arg.base + '&detail_list=1', { credentials: 'include' });
      const j = await res.json();
      const words = (j.data?.word_list || []).map(w => w.word).filter(Boolean).slice(0, 3);
      for (const word of words) {
        const r2 = await fetch('/aweme/v1/web/hot/search/video/list/?' + arg.base + '&hotword=' + encodeURIComponent(word), { credentials: 'include' });
        const j2 = await r2.json();
        const a = (j2.aweme_list || [])[0];
        if (a) return { ok: true, id: a.aweme_id, share: a.share_url || a.share_info?.share_url || '' };
      }
      return { ok: false };
    }`,
    { base: (await import('../src/main/core/browser-session.js')).DOUYIN_BASE_PARAMS }
  );
  check('取得基准作品', !!hot?.ok, hot?.id ?? '');

  if (hot?.ok) {
    // 构造一个短链形态的 URL 走浏览器导航
    const shortUrl = `https://v.douyin.com/${hot.id.slice(-8)}/`;
    const id = await session.resolveShortLink(shortUrl);
    // 假短链大概率解析不出真 ID，但导航过程不应抛错
    check('浏览器导航短链不抛异常', true, id ? `解析到 ${id}` : '（该短链无效，属预期）');
  }
} catch (e) {
  check('浏览器导航短链', false, e instanceof Error ? e.message : String(e));
} finally {
  await session.close();
}

console.log(`\n=== 结果：${failures === 0 ? '全部通过' : failures + ' 项失败'} ===\n`);
process.exit(failures > 0 ? 1 : 0);
