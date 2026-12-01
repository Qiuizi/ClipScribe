/**
 * 字幕链路验证：SRT 解析 -> ASS 转换 -> FFmpeg 烧录 -> 像素校验
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseSrt, toSrt, toAss, trimCues, formatSrtTime } from '../src/main/core/subtitle.js';
import { renderClip, probeMedia } from '../src/main/core/ffmpeg.js';

const FFMPEG = path.resolve('resources/ffmpeg/ffmpeg.exe');
const OUT = path.resolve('.verify');
fs.mkdirSync(OUT, { recursive: true });

let failures = 0;
const check = (name: string, cond: boolean, extra = '') => {
  if (!cond) failures++;
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${extra ? ' — ' + extra : ''}`);
};

console.log('\n=== 1. SRT 解析 ===');
const srt = `1
00:00:00,000 --> 00:00:03,500
第一行字幕

2
00:00:03,500 --> 00:00:07,000
第二行字幕
换行内容

3
00:00:07,000 --> 00:00:10,250
第三行`;
const cues = parseSrt(srt);
check('解析出 3 条', cues.length === 3, `${cues.length}`);
check('首条时间正确', cues[0]?.start === 0 && cues[0]?.end === 3.5);
check('多行文本合并', cues[1]?.text === '第二行字幕\n换行内容', JSON.stringify(cues[1]?.text));
check('末条时间正确', cues[2]?.end === 10.25);

console.log('\n=== 2. SRT 往返一致性 ===');
const round = parseSrt(toSrt(cues));
check('往返后条数一致', round.length === cues.length);
check(
  '往返后时间一致',
  round.every((c, i) => Math.abs(c.start - cues[i].start) < 0.002 && Math.abs(c.end - cues[i].end) < 0.002)
);

console.log('\n=== 3. 时间戳格式 ===');
check('时间戳格式', formatSrtTime(3661.5) === '01:01:01,500', formatSrtTime(3661.5));
check('负数兜底', formatSrtTime(-5) === '00:00:00,000');

console.log('\n=== 4. ASS 转换 ===');
const ass = toAss(cues, undefined, 1080, 1920);
check('含 Script Info 头', ass.includes('[Script Info]'));
check('含样式定义', ass.includes('Style: Default'));
check('含事件段', ass.includes('[Events]'));
check('Dialogue 数量正确', (ass.match(/^Dialogue:/gm) || []).length === 3);
check('换行转义为 \\N', ass.includes('第二行字幕\\N换行内容'));
// 颜色必须是 &HAABBGGRR：白色 -> &H00FFFFFF，黑色描边 -> &H00000000
check('白色转 ASS 格式正确', ass.includes('&H00FFFFFF'), ass.match(/Style: Default,[^\n]*/)?.[0]?.slice(0, 80) ?? '');
check('黑色描边转 ASS 格式正确', ass.includes('&H00000000'));
check(
  '样式字段数正确(23)',
  (ass.match(/^Style: Default,(.*)$/m)?.[0] ?? '').split(',').length === 23,
  `${(ass.match(/^Style: Default,(.*)$/m)?.[0] ?? '').split(',').length}`
);
// 红色 #FF0000 -> &H000000FF (BGR)
const redAss = toAss(cues, {
  fontFamily: 'Microsoft YaHei',
  fontSize: 64,
  primaryColor: '#FF0000',
  outlineColor: '#000000',
  outlineWidth: 4,
  shadow: 1,
  alignment: 'bottom',
  marginV: 220,
  bold: true,
});
check('红色 #FF0000 -> &H000000FF (BGR 顺序)', redAss.includes('&H000000FF'), redAss.match(/Style: Default,[^\n]*/)?.[0]?.slice(0, 70) ?? '');

console.log('\n=== 5. 按裁剪区间裁剪字幕 ===');
// 区间 [2,8]：cue1(0-3.5) 跨界、cue2(3.5-7) 全在内、cue3(7-10.25) 跨界 -> 3 条全部保留
const trimmed = trimCues(cues, 2, 8);
check('跨界字幕保留', trimmed.length === 3, `${trimmed.length}`);
check('首条起点归零', trimmed[0].start === 0, `start=${trimmed[0].start}`);
check('末条终点被裁到区间末尾', Math.abs(trimmed[2].end - 6) < 0.001, `end=${trimmed[2].end}`);

// 完全不相交的区间应被丢弃
const outside = trimCues(cues, 20, 30);
check('区间外字幕全部丢弃', outside.length === 0, `${outside.length}`);

console.log('\n=== 6. 字幕烧录进视频 ===');
// 复用 verify-core 下载的素材（按 aweme_id 命名）
const sourceCandidates = fs
  .readdirSync(OUT)
  .filter((f) => f.endsWith('.mp4') && !f.includes('_edited') && !f.includes('_ipc') && !f.startsWith('stale'))
  .map((f) => path.join(OUT, f));
const src = sourceCandidates[0];
if (!src) {
  console.log('  [SKIP] 需要先运行 npm run verify 生成素材');
  process.exit(failures > 0 ? 1 : 0);
}
console.log(`      素材: ${path.basename(src)}`);
const outPath = path.join(OUT, 'with_subs.mp4');
try {
  const r = await renderClip(FFMPEG, src, outPath, {
    start: 0,
    end: 10,
    aspect: 'vertical',
    subtitles: cues,
    quality: 'medium',
  });
  check('带字幕渲染成功', fs.existsSync(outPath) && r.bytes > 1000, `${(r.bytes / 1024).toFixed(0)} KB`);
  const info = await probeMedia(FFMPEG, outPath);
  check('输出分辨率 1080x1920', info.width === 1080 && info.height === 1920, `${info.width}x${info.height}`);

  // A/B 对比：同参数渲染「带字幕」与「不带字幕」两份，比较整帧平均亮度
  const noSubsPath = path.join(OUT, 'no_subs.mp4');
  await renderClip(FFMPEG, src, noSubsPath, {
    start: 0, end: 10, aspect: 'vertical', quality: 'medium',
  });

  const { spawnSync } = await import('node:child_process');
  // 统计字幕带内的近白像素数量（白色描边字 >=235 灰度）
  const whitePixels = (file: string) => {
    const r = spawnSync(
      FFMPEG,
      ['-hide_banner', '-loglevel', 'error', '-ss', '1', '-i', file, '-frames:v', '1',
       '-vf', 'crop=1080:140:0:1580,format=gray', '-f', 'rawvideo', '-'],
      { encoding: 'buffer' }
    );
    const buf = r.stdout ?? Buffer.alloc(0);
    let n = 0;
    for (const b of buf) if (b >= 235) n++;
    return n;
  };
  const withW = whitePixels(outPath);
  const withoutW = whitePixels(noSubsPath);
  check(
    '字幕带内近白像素显著增加（字幕已烧录）',
    withW > withoutW + 200,
    `带字幕=${withW} 无字幕=${withoutW}`
  );

  // 抽帧存图，供人工确认
  const frame = path.join(OUT, 'subs_frame.png');
  spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-ss', '1', '-i', outPath,
    '-frames:v', '1', frame]);
  check('抽帧成功', fs.existsSync(frame), frame);
} catch (e) {
  check('字幕烧录', false, e instanceof Error ? e.message : String(e));
}

console.log(`\n=== 结果：${failures === 0 ? '全部通过' : failures + ' 项失败'} ===\n`);
process.exit(failures > 0 ? 1 : 0);
