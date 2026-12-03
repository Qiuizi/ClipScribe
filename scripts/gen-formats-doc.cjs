/**
 * 把 verify-formats 的实测报告写成 src/shared/formats.json 和 docs/supported-formats.md。
 * 只有「导入、预览（原生或代理）、转写、普通导出、无损导出」全部实测通过的格式才标 supported。
 * 用法：node scripts/gen-formats-doc.cjs <formats-report.json> [lossless-report.json]
 * 需要先 npm run build（预览是否走代理的规则取自 dist/main/core/proxy.js）。
 */
const fs = require('node:fs');
const path = require('node:path');
const { needsPreviewProxy } = require('../dist/main/core/proxy.js');

const root = path.resolve(__dirname, '..');
const report = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const bench = process.argv[3] ? JSON.parse(fs.readFileSync(process.argv[3], 'utf8')) : null;
const LABEL = { 'mp4-h264': 'MP4 (H.264)', 'mp4-h265': 'MP4 (H.265/HEVC)', mov: 'MOV', mkv: 'MKV', avi: 'AVI', 'webm-vp9': 'WebM (VP9)', flv: 'FLV', mp3: 'MP3', wav: 'WAV', m4a: 'M4A', flac: 'FLAC', ogg: 'OGG (Vorbis)' };
const items = [];
for (const [id, r] of Object.entries(report)) {
  const proxied = needsPreviewProxy('x.' + r.ext, r.video || '');
  const ok = {
    import: !!r.imported,
    preview: !!r.previewPlayable,
    transcribe: !!(r.asr && r.asr.cues > 0),
    normalExport: !!(r.normalExport && r.normalExport.duration > 0),
    losslessExport: !!(r.lossless && r.lossless.ok && r.lossless.ext === r.ext),
  };
  items.push({
    id, label: LABEL[id] || id, ext: r.ext, kind: r.kind, videoCodec: r.video || null, audioCodec: r.audio || null,
    supported: Object.values(ok).every(Boolean),
    preview: ok.preview ? (proxied ? 'proxy' : 'native') : 'none',
    checks: ok,
    timingMs: { transcribe: r.asr?.ms ?? null, normalExport: r.normalExport?.ms ?? null, losslessExport: r.lossless?.engineMs ?? null },
    sampleDurationSec: r.duration,
    losslessKeepsContainer: ok.losslessExport,
  });
}
const out = { generatedBy: 'scripts/gen-formats-doc.cjs', testedAt: new Date().toISOString(), note: '样例为 ~4 秒语音片段；耗时只说明链路可用，速度对比见 benchmark。', benchmark: bench ? bench.speedup && { clipSeconds: Math.round(bench.selection.outT - bench.selection.inT), sourceCodec: 'H.264 720p', ...bench.speedup, normalBytes: bench.normalExport.bytes, losslessBytes: bench.losslessExport.bytes } : null, formats: items };
fs.writeFileSync(path.join(root, 'src/shared/formats.json'), JSON.stringify(out, null, 2) + '\n');

const yn = (b) => (b ? '✅' : '❌');
const lines = ['# 支持的媒体格式（实测）', '', '> 由 `scripts/gen-formats-doc.cjs` 根据 `npm run verify:formats` 在打包版上的实测生成，数据在 `src/shared/formats.json`。只有每一项都通过的格式才标「支持」。', '',
  '| 格式 | 编码 | 导入 | 预览 | 转写 | 普通导出 | 无损导出（保持容器） | 支持 |', '|---|---|---|---|---|---|---|---|'];
for (const i of items) lines.push(`| ${i.label} | ${[i.videoCodec, i.audioCodec].filter(Boolean).join(' + ')} | ${yn(i.checks.import)} | ${i.preview === 'proxy' ? '✅ 代理' : i.preview === 'native' ? '✅ 原生' : '❌'} | ${yn(i.checks.transcribe)} | ${yn(i.checks.normalExport)} | ${yn(i.checks.losslessExport)} | ${i.supported ? '**支持**' : '未通过'} |`);
lines.push('', '## 预览代理', '', 'Chromium 播不了的素材（AVI、FLV、WMV、TS、H.265 等）会在导入时先转成 360p H.264 + AAC 的小文件用于预览，缓存在 `userData/cache/proxy`（上限 2 GB，按最近使用清理）。转写、导出和无损导出始终使用原文件。', '',
  '## 无损快速导出', '', '- 视频：入点贴到前一个关键帧（`-c copy`），出点保持所选位置；多个片段逐段拷贝后用 concat 拼接。输出容器与原片一致（MP4→MP4、MKV→MKV、MOV→MOV、WebM→WebM、AVI→AVI、FLV→FLV）。', '- 音频：MP3/M4A/WAV/OGG 直接拷贝，起点不用对齐（按帧/页粒度，OGG 约 ±1 秒）；FLAC 重新封装（本身无损，样本逐位一致）。', '- 导出前界面会显示实际切点；字幕无法烧录，会另存一份按实际切点重映射的 SRT。', '- 倍速、画幅、音量、淡入淡出、字幕烧录都需要重新编码，不属于无损模式。');
if (out.benchmark) lines.push('', '## 速度对比（打包版实测）', '', `素材：5 分钟 1280×720 H.264，截取 ${out.benchmark.clipSeconds} 秒。`, '', '| 模式 | 耗时 | 体积 |', '|---|---|---|', `| 普通导出（重新编码） | ${(out.benchmark.normalMs / 1000).toFixed(1)} s | ${(out.benchmark.normalBytes / 1048576).toFixed(1)} MB |`, `| 无损快速导出 | ${(out.benchmark.losslessMs / 1000).toFixed(1)} s | ${(out.benchmark.losslessBytes / 1048576).toFixed(1)} MB |`, '', `无损约快 ${out.benchmark.factor} 倍。`);
fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
fs.writeFileSync(path.join(root, 'docs/supported-formats.md'), lines.join('\n') + '\n');
console.log(items.map((i) => `${i.id}: ${i.supported ? 'supported' : 'NOT'} preview=${i.preview}`).join('\n'));
