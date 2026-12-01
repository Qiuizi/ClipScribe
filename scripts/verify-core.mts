/**
 * 核心逻辑集成验证（不依赖 Electron 二进制）
 * 覆盖：链接解析 -> 浏览器通道取详情 -> 下载 -> FFmpeg 剪辑 -> 产物校验
 */
import { ChromeBrowserSession } from '../src/main/core/chrome-session.js';
import { extractLink, resolveShortLink } from '../src/main/core/douyin-link.js';
import { DETAIL_FN, DOUYIN_BASE_PARAMS } from '../src/main/core/browser-session.js';
import { downloadFile, pickBestCandidate } from '../src/main/core/downloader.js';
import { probeMedia, renderClip } from '../src/main/core/ffmpeg.js';
import fs from 'node:fs';
import path from 'node:path';

const FFMPEG = process.env.FFMPEG_PATH || path.resolve('resources/ffmpeg/ffmpeg.exe');
const OUT = path.resolve('.verify');
fs.mkdirSync(OUT, { recursive: true });

let failures = 0;
function check(name: string, cond: boolean, extra = '') {
  const mark = cond ? 'PASS' : 'FAIL';
  if (!cond) failures++;
  console.log(`  [${mark}] ${name}${extra ? ' — ' + extra : ''}`);
}

console.log('\n=== 1. 链接解析（纯函数，无需网络）===');
const cases: [string, string][] = [
  ['https://www.douyin.com/video/7408653711063969563', '7408653711063969563'],
  ['https://v.douyin.com/i5AbCdEf/', ''],
  ['7.08 复制打开抖音，看看【人民日报】的作品 https://v.douyin.com/iRnB6xR/ 抖音', ''],
  ['https://www.douyin.com/user/xxx?modal_id=7408653711063969563', '7408653711063969563'],
  ['https://www.douyin.com/note/7408653711063969563', '7408653711063969563'],
  ['7408653711063969563', '7408653711063969563'],
];
for (const [input, expect] of cases) {
  const r = extractLink(input);
  const ok = r !== null && (expect === '' ? r.kind === 'short' || r.awemeId.length > 0 : r.awemeId === expect);
  check(`解析 "${input.slice(0, 52)}"`, ok, r ? `-> ${r.kind} ${r.awemeId || '(短链待解)'}` : '-> null');
}
check('空输入返回 null', extractLink('') === null);
check('无关文本返回 null', extractLink('hello world') === null);

console.log('\n=== 2. 短链/长链归一化 ===');
// 全程复用同一个浏览器会话：连续启动两个 Chrome 实例在慢网络下易超时
const session = new ChromeBrowserSession(false);
let resolved: string | null = null;
try {
  // 取一个真实作品作为后续验证基准
  const hotRes = await session.evaluateInDouyin<any>(
    `async (arg) => {
      const res = await fetch('/aweme/v1/web/hot/search/list/?' + arg.base + '&detail_list=1', { credentials: 'include' });
      const j = await res.json();
      const words = (j.data?.word_list || []).map(w => w.word).filter(Boolean).slice(0, 3);
      for (const word of words) {
        const r2 = await fetch('/aweme/v1/web/hot/search/video/list/?' + arg.base + '&hotword=' + encodeURIComponent(word), { credentials: 'include' });
        const j2 = await r2.json();
        const a = (j2.aweme_list || [])[0];
        if (a) return { ok: true, id: a.aweme_id, word };
      }
      return { ok: false, words };
    }`,
    { base: DOUYIN_BASE_PARAMS }
  );
  check('获取到基准真实作品', !!hotRes?.ok, hotRes?.ok ? `${hotRes.id} (词: ${hotRes.word})` : JSON.stringify(hotRes));
  resolved = hotRes?.id || null;

  const longParsed = extractLink(`https://www.douyin.com/video/${resolved}`);
  check('长链解析', longParsed?.awemeId === resolved, longParsed?.awemeId ?? '(null)');

  const shortParsed = extractLink('https://v.douyin.com/iRnB6xR/');
  check('短链识别为 short 类型', shortParsed?.kind === 'short');
} catch (e) {
  check('基准获取', false, e instanceof Error ? e.message : String(e));
}

console.log('\n=== 3. 浏览器通道取作品详情 ===');
let detail: any = null;
try {
  const awemeId = resolved ?? '7703183848355466496';
  const res = await session.evaluateInDouyin<any>(DETAIL_FN, { id: awemeId, base: DOUYIN_BASE_PARAMS });
  check('接口返回作品详情', !!res?.ok, res?.ok ? '' : `err=${res?.error}`);
  if (res?.ok) {
    detail = res;
    check('包含描述', typeof res.desc === 'string' && res.desc.length > 0, res.desc.slice(0, 30));
    check('包含作者', typeof res.author === 'string');
    check('时长 > 0', res.duration > 0, `${res.duration} ms`);
    check('候选清晰度非空', res.candidates?.length > 0, `${res.candidates?.length} 个`);
    check('候选含无水印直链', /^https:\/\//.test(res.candidates?.[0]?.url || ''));
  }
} catch (e) {
  check('浏览器通道', false, e instanceof Error ? e.message : String(e));
} finally {
  await session.close();
}

if (!detail) {
  console.log('\n详情获取失败，后续步骤跳过');
  process.exit(failures > 0 ? 1 : 0);
}

console.log('\n=== 4. 下载（含完整性校验 + 断点续传重试）===');
const best = pickBestCandidate(detail.candidates);
const filePath = path.join(OUT, `${detail.awemeId}.mp4`);
const dl = await downloadFile(best.url, filePath, {
  onProgress: (p) => {
    if (p.percent > 0 && p.percent % 25 < 3) console.log(`      ${p.percent.toFixed(0)}%`);
  },
});
check('下载完成', fs.existsSync(filePath) && dl.bytes > 10000, `${(dl.bytes / 1048576).toFixed(2)} MB`);

// 重复下载应命中"已完整"短路
const dl2 = await downloadFile(best.url, filePath);
check('重复下载命中已完整短路', dl2.skipped === true && dl2.bytes === dl.bytes, `skipped=${dl2.skipped}`);

// 模拟残留文件（大小不符）应触发重下而非拼接
const stalePath = path.join(OUT, 'stale.mp4');
fs.writeFileSync(stalePath, Buffer.alloc(1024 * 512, 7));
const dl3 = await downloadFile(best.url, stalePath);
const probe3 = await probeMedia(FFMPEG, stalePath);
check('残留文件被识别并重下（未拼接损坏）', probe3.duration > 5 && Math.abs(probe3.duration - detail.duration / 1000) < 2,
  `${probe3.duration.toFixed(2)}s（期望约 ${(detail.duration / 1000).toFixed(2)}s）`);

console.log('\n=== 5. 媒体探测 ===');
const info = await probeMedia(FFMPEG, filePath);
check('时长解析正确', Math.abs(info.duration - detail.duration / 1000) < 2, `${info.duration.toFixed(2)}s`);
check('分辨率解析成功', info.width > 0 && info.height > 0, `${info.width}x${info.height}`);
check('视频编码识别', info.videoCodec.length > 0, info.videoCodec);

console.log('\n=== 6. 剪辑渲染（竖屏 + 裁剪 + 变速 + 音量）===');
const outPath = path.join(OUT, 'edited_vertical.mp4');
const r = await renderClip(
  FFMPEG,
  filePath,
  outPath,
  {
    start: 2,
    end: 8,
    aspect: 'vertical',
    blurredBackground: false,
    speed: 1.25,
    volume: 0.8,
    fadeIn: 0.3,
    fadeOut: 0.3,
    quality: 'medium',
  },
  (pct) => {
    if (pct > 0 && pct % 30 < 5) console.log(`      ${pct.toFixed(0)}%`);
  }
);
check('渲染产出文件', fs.existsSync(outPath) && r.bytes > 1000, `${(r.bytes / 1024).toFixed(0)} KB`);
const outInfo = await probeMedia(FFMPEG, outPath);
check('输出为 1080x1920 竖屏', outInfo.width === 1080 && outInfo.height === 1920, `${outInfo.width}x${outInfo.height}`);
check('时长符合裁剪+变速预期', outInfo.duration > 3 && outInfo.duration < 8, `${outInfo.duration.toFixed(2)}s（6s/1.25倍速=4.8s）`);
check('保留音轨', outInfo.hasAudio);

console.log('\n=== 7. 模糊背景模式 ===');
const outPath2 = path.join(OUT, 'edited_blur.mp4');
await renderClip(FFMPEG, filePath, outPath2, {
  start: 0,
  end: 3,
  aspect: 'vertical',
  blurredBackground: true,
  quality: 'low',
});
const outInfo2 = await probeMedia(FFMPEG, outPath2);
check('模糊背景输出 1080x1920', outInfo2.width === 1080 && outInfo2.height === 1920, `${outInfo2.width}x${outInfo2.height}`);

console.log(`\n=== 结果：${failures === 0 ? '全部通过' : failures + ' 项失败'} ===\n`);
process.exit(failures > 0 ? 1 : 0);
