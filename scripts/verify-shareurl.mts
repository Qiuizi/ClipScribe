/**
 * 真实分享链接解析验证：iesdouyin.com/share/video/{id}?...
 */
import { ChromeBrowserSession } from '../src/main/core/chrome-session.js';
import { extractLink } from '../src/main/core/douyin-link.js';

const SHARE_URL =
  'https://www.iesdouyin.com/share/video/7703471416364092698/?region=CN&mid=7703471399750421302&from_ssr=1&share_version=190500';

let failures = 0;
const check = (name: string, cond: boolean, extra = '') => {
  if (!cond) failures++;
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${extra ? ' — ' + extra : ''}`);
};

console.log('\n=== 1. 分享链接形态识别 ===');
const p1 = extractLink(SHARE_URL);
check('识别出 aweme_id', p1?.awemeId === '7703471416364092698', p1?.awemeId ?? 'null');

console.log('\n=== 2. 带参数的分享文案 ===');
const p2 = extractLink(
  '7.08 复制打开抖音，看看【新华社】的作品 https://www.iesdouyin.com/share/video/7703471416364092698/?region=CN&from_ssr=1 抖音'
);
check('从分享文案中提取 ID', p2?.awemeId === '7703471416364092698', p2?.awemeId ?? 'null');

console.log('\n=== 3. 浏览器导航跟随分享链接 ===');
const session = new ChromeBrowserSession(false);
try {
  const id = await session.resolveShortLink(SHARE_URL);
  check('导航后解析出 aweme_id', id === '7703471416364092698', id ?? '(null)');
} catch (e) {
  check('浏览器导航分享链接', false, e instanceof Error ? e.message : String(e));
} finally {
  await session.close();
}

console.log(`\n=== 结果：${failures === 0 ? '全部通过' : failures + ' 项失败'} ===\n`);
process.exit(failures > 0 ? 1 : 0);
