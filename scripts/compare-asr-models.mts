/**
 * 模型对比：base vs small 的中文识别质量
 */
import fs from 'node:fs';
import path from 'node:path';
import { detectAsr, extractAudio, transcribe, modelsDir } from '../src/main/core/asr.js';

const FFMPEG = path.resolve('resources/ffmpeg/ffmpeg.exe');
const OUT = path.resolve('.verify');
const wav = path.join(OUT, 'asr_test.wav');

if (!fs.existsSync(wav)) {
  const videos = fs.readdirSync(OUT).filter((f) => f.endsWith('.mp4') && !f.includes('_edited') && !f.includes('no_subs') && !f.startsWith('stale'));
  if (videos.length === 0) {
    console.error('需要先运行 npm run verify');
    process.exit(2);
  }
  await extractAudio(FFMPEG, path.join(OUT, videos[0]), wav);
}

const cli = detectAsr().cliPath!;
const models = ['ggml-base.bin', 'ggml-small.bin'];

const results: Record<string, { segs: number; text: string; secs: number }> = {};

for (const m of models) {
  const modelPath = path.join(modelsDir(), m);
  if (!fs.existsSync(modelPath)) {
    console.log(`跳过 ${m}（未安装）`);
    continue;
  }
  const t0 = Date.now();
  const r = await transcribe(wav, { cliPath: cli, modelPath, language: 'zh' });
  const secs = (Date.now() - t0) / 1000;
  results[m] = { segs: r.segments.length, text: r.segments.map((s) => s.text).join(''), secs };
  console.log(`\n########## ${m} ##########`);
  console.log(`段数 ${r.segments.length} | 耗时 ${secs.toFixed(1)}s`);
  for (const s of r.segments.slice(0, 8)) {
    console.log(`  [${s.start.toFixed(2)} -> ${s.end.toFixed(2)}] ${s.text}`);
  }
}

// 逐行对比
console.log('\n########## 逐段对比 ##########');
const b = results['ggml-base.bin'];
const s2 = results['ggml-small.bin'];
if (b && s2) {
  const n = Math.max(b.segs, s2.segs);
  for (let i = 0; i < Math.min(n, 8); i++) {
    console.log(`\n[${i + 1}] base : ${bLines(b.text)[i] ?? ''}`);
    console.log(`[${i + 1}] small: ${s2Lines(s2.text)[i] ?? ''}`);
  }
  console.log(`\nbase  总字数 ${b.text.replace(/\s/g, '').length} / small ${s2.text.replace(/\s/g, '').length}`);
}

function bLines(t: string) {
  return t.split(/(?<=[\u4e00-\u9fa5，。？！])/).filter(Boolean);
}
function s2Lines(t: string) {
  return t.split(/(?<=[\u4e00-\u9fa5，。？！])/).filter(Boolean);
}
