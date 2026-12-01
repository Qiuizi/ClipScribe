/**
 * ASR 验证：真实抖音视频 -> 抽音轨 -> whisper.cpp 转写 -> 字幕分段
 */
import fs from 'node:fs';
import path from 'node:path';
import { detectAsr, extractAudio, transcribe, modelsDir } from '../src/main/core/asr.js';

const FFMPEG = path.resolve('resources/ffmpeg/ffmpeg.exe');
const OUT = path.resolve('.verify');

let failures = 0;
const check = (name: string, cond: boolean, extra = '') => {
  if (!cond) failures++;
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${extra ? ' — ' + extra : ''}`);
};

console.log('\n=== 1. ASR 引擎与模型探测 ===');
const st = detectAsr();
check('找到 whisper-cli.exe', !!st.cliPath, st.cliPath ?? '');
check('找到 ggml 模型', !!st.modelPath, st.modelPath ?? '');
check('模型在用户数据目录', !!st.modelPath && st.modelPath.startsWith(modelsDir()), st.modelPath ?? '');
check('模型目录可写', fs.existsSync(modelsDir()) || (() => { fs.mkdirSync(modelsDir(), { recursive: true }); return true; })());

if (!st.cliPath || !st.modelPath) {
  console.log('  [SKIP] ASR 未就绪');
  process.exit(1);
}

console.log('\n=== 2. 准备测试音频 ===');
const videos = fs.readdirSync(OUT).filter((f) => f.endsWith('.mp4') && !f.includes('_edited') && !f.includes('no_subs') && !f.startsWith('stale'));
if (videos.length === 0) {
  console.log('  [SKIP] 需要先运行 npm run verify 下载素材');
  process.exit(1);
}
const video = path.join(OUT, videos[0]);
const wav = path.join(OUT, 'asr_test.wav');
console.log(`      素材: ${path.basename(video)}`);
await extractAudio(FFMPEG, video, wav);
check('抽取 16kHz 单声道 wav', fs.existsSync(wav), `${(fs.statSync(wav).size / 1048576).toFixed(1)} MB`);

console.log('\n=== 3. whisper.cpp 转写 ===');
const t0 = Date.now();
const r = await transcribe(wav, { cliPath: st.cliPath, modelPath: st.modelPath, language: 'zh' });
const elapsed = (Date.now() - t0) / 1000;
check('转写返回分段', r.segments.length > 0, `${r.segments.length} 段 / 语言 ${r.language} / ${elapsed.toFixed(1)}s`);
check('分段带时间轴', r.segments.every((s) => s.end >= s.start && s.start >= 0));
check('分段文本非空', r.segments.filter((s) => s.text.length > 0).length > 0);
check('时间轴递增', r.segments.every((s, i) => i === 0 || s.start >= r.segments[i - 1].start));

console.log('\n=== 4. 识别内容抽样 ===');
const sample = r.segments.slice(0, 6);
for (const s of sample) {
  console.log(`      [${s.start.toFixed(2)} -> ${s.end.toFixed(2)}] ${s.text}`);
}
const chinese = r.segments.some((s) => /[\u4e00-\u9fa5]/.test(s.text));
check('识别出中文内容', chinese);

console.log(`\n=== 结果：${failures === 0 ? '全部通过' : failures + ' 项失败'} ===\n`);
process.exit(failures > 0 ? 1 : 0);
