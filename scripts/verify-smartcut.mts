/**
 * 智能模式（帧精确无损）实测：生成带帧号水印 + 每秒一个 beep 的素材，逐格式导出，用 ffprobe 帧级核对。
 *  - 切点：输出每一帧左上角的 16 个方块编码了源帧号，直接读回来和请求的入点/出点比，单位是帧（目标 ≤ 1）
 *  - 接缝：每帧和源里同一帧号的画面比 PSNR（copy 段必须逐像素一致，重编码段 > 35 dB 才算没有花屏），并输出接缝前后各一帧的截图
 *  - 音画：输出里每个整数秒帧（帧号 % 30 == 0）的 pts 对 beep 起点，扣掉源文件本来的偏差；并找接缝处的爆音（相邻采样最大跳变）
 *  - 速度：智能 / 纯无损 / 普通导出（重新编码）
 * 用法：npx tsx scripts/verify-smartcut.mts [--out <目录>] [--speed] [--keep]
 * 需要 ffprobe（PATH 里，或环境变量 FFPROBE）。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { probeMedia, renderClip } from '../src/main/core/ffmpeg.js';
import { exportLossless, planLossless } from '../src/main/core/lossless.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FF = process.env.CLIPSCRIBE_FFMPEG || path.join(root, 'resources/ffmpeg/ffmpeg.exe');
const FP = process.env.FFPROBE || (spawnSync(process.platform === 'win32' ? 'where' : 'which', ['ffprobe'], { encoding: 'utf8' }).stdout.split(/\r?\n/)[0] || '');
assert.ok(fs.existsSync(FF), 'ffmpeg: ' + FF);
assert.ok(FP && fs.existsSync(FP), '需要 ffprobe（PATH 或 FFPROBE）');
const argv = process.argv.slice(2);
const outDir = path.resolve(argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : path.join(root, '.verify', 'smartcut'));
const SPEED = argv.includes('--speed');
fs.mkdirSync(outDir, { recursive: true });
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-sc-'));
const FPS = 30;

function run(bin: string, args: string[], raw = false) {
  const r = spawnSync(bin, args, { encoding: raw ? 'buffer' : 'utf8', maxBuffer: 1 << 30, windowsHide: true });
  return r as any;
}
const ID_VF = "geq=lum='if(lt(Y,16)*lt(X,256),255*bitand(floor(N/pow(2,floor(X/16))),1),lum(X,Y))':cb='cb(X,Y)':cr='cr(X,Y)'";
const AUD = "aevalsrc='0.25*sin(2*PI*220*t)+if(lt(mod(t,1),0.1),0.5*pow(sin(PI*mod(t,1)/0.1),2)*sin(2*PI*1000*t),0)':s=48000:c=stereo:d=";

function gen(out: string, o: { dur?: number; vcodec?: string; vargs?: string[]; aargs?: string[]; acodec?: string; pix?: string; extra?: string[]; noAudio?: boolean }) {
  const dur = o.dur ?? 24;
  const pix = o.pix ?? 'yuv420p';
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=s=1280x720:r=${FPS}:d=${dur},${ID_VF},format=${pix}`];
  if (!o.noAudio) args.push('-f', 'lavfi', '-i', AUD + dur);
  args.push('-c:v', o.vcodec ?? 'libx264', ...(o.vargs ?? []), '-pix_fmt', pix);
  if (!o.noAudio) args.push('-c:a', o.acodec ?? 'aac', ...(o.aargs ?? []));
  args.push(...(o.extra ?? []), out);
  const r = run(FF, args);
  if (r.status !== 0) throw new Error('gen failed: ' + r.stderr);
}

function frameIds(file: string): number[] {
  const r = run(FF, ['-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0:v:0', '-vf', 'crop=256:16:0:0,scale=16:1:flags=area,format=gray', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], true);
  assert.equal(r.status, 0, String(r.stderr));
  const buf: Buffer = r.stdout;
  const ids: number[] = [];
  for (let i = 0; i + 16 <= buf.length; i += 16) {
    let v = 0;
    for (let b = 0; b < 16; b++) if (buf[i + b] > 128) v |= 1 << b;
    ids.push(v);
  }
  return ids;
}
function grayFrames(file: string): Buffer[] {
  const r = run(FF, ['-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0:v:0', '-vf', 'scale=640:360:flags=area,format=gray', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], true);
  assert.equal(r.status, 0, String(r.stderr));
  const buf: Buffer = r.stdout;
  const sz = 640 * 360;
  const out: Buffer[] = [];
  for (let i = 0; i + sz <= buf.length; i += sz) out.push(buf.subarray(i, i + sz));
  return out;
}
function psnr(a: Buffer, b: Buffer): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    s += d * d;
  }
  if (s === 0) return Infinity;
  return 10 * Math.log10((255 * 255) / (s / a.length));
}
function ffprobeVideo(file: string): { pts: number[]; dur: number } {
  const r = run(FP, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=pts_time,best_effort_timestamp_time', '-of', 'csv=p=0', file]);
  const pts = r.stdout.trim().split(/\r?\n/).filter(Boolean).map((l: string) => {
    const [a, b] = l.split(',');
    return Number(a !== 'N/A' && a !== '' ? a : b);
  });
  const d = run(FP, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0', file]);
  return { pts, dur: Number(d.stdout.trim()) };
}
function ffprobeAudioDur(file: string): number {
  const d = run(FP, ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0', file]);
  return Number(d.stdout.trim());
}
function pcm(file: string): Float32Array {
  const r = run(FF, ['-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'], true);
  assert.equal(r.status, 0, String(r.stderr));
  const b: Buffer = r.stdout;
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length - (b.length % 4)));
}
function beepOnsets(p: Float32Array): number[] {
  const sr = 48000;
  const win = 240;
  const on: number[] = [];
  let prev = false;
  for (let i = 0; i + win <= p.length; i += win) {
    let re = 0;
    let im = 0;
    for (let n = 0; n < win; n++) {
      const a = (2 * Math.PI * 1000 * (i + n)) / sr;
      re += p[i + n] * Math.cos(a);
      im += p[i + n] * Math.sin(a);
    }
    const hi = Math.hypot(re, im) / win > 0.08;
    if (hi && !prev) on.push(i / sr);
    prev = hi;
  }
  return on;
}
/** 相邻采样最大跳变；skip 里的区间（秒）不算：每段的起点终点本来就是在波形中间切的，普通剪切也一样 */
function maxStep(p: Float32Array, skip: [number, number][] = []): number {
  let m = 0;
  for (let i = 1; i < p.length; i++) {
    const t = i / 48000;
    if (skip.some(([a, b]) => t >= a && t <= b)) continue;
    m = Math.max(m, Math.abs(p[i] - p[i - 1]));
  }
  return m;
}
const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? 0;

interface Row {
  name: string;
  mode: string;
  segs: string;
  startErr: number[];
  endErr: number[];
  frames: string;
  contiguous: boolean;
  decodeErrors: string;
  minPsnrRe: string;
  copyIdentical: string;
  avSyncMs: string;
  clickRatio: string;
  smartMs: number;
  bytes: number;
  shots: string[];
  pass: boolean;
  notes: string[];
}
const rows: Row[] = [];

async function runCase(name: string, src: string, srcPts: number[], srcGray: Buffer[], srcBeepBias: number, ranges: { start: number; end: number }[]) {
  const info = await probeMedia(FF, src);
  const ext = path.extname(src);
  const out = path.join(work, `${name}_${Math.random().toString(36).slice(2, 6)}${ext}`);
  const plan = await planLossless(FF, src, info, { ranges, smart: true });
  const notes: string[] = [];
  assert.ok(plan.smart?.active, `${name}: smart inactive: ${plan.smart?.reason}`);
  const t0 = Date.now();
  const r = await exportLossless(FF, src, out, plan);
  const smartMs = Date.now() - t0;
  assert.ok(!r.plan.smartFallback, `${name}: fell back: ${r.plan.smartFallback}`);
  const ids = frameIds(out);
  const gray = grayFrames(out);
  assert.equal(ids.length, gray.length);
  // 期望：每个请求区间 = 含入点的那一帧 … 第一个 >= 出点的帧（不含）
  const expect: number[] = [];
  const startErr: number[] = [];
  const endErr: number[] = [];
  let pos = 0;
  for (const rg of ranges) {
    let first = 0;
    for (let i = 0; i < srcPts.length; i++) if (srcPts[i] <= rg.start + 1e-3) first = i;
    let endEx = srcPts.length;
    for (let i = first; i < srcPts.length; i++) if (srcPts[i] >= rg.end - 1e-3) { endEx = i; break; }
    for (let i = first; i < endEx; i++) expect.push(i);
    // 在输出里按帧号跳变切段，量实际首尾
    let j = pos;
    while (j + 1 < ids.length && ids[j + 1] === ids[j] + 1) j++;
    startErr.push(ids[pos] - first);
    endErr.push(ids[j] + 1 - endEx);
    pos = j + 1;
  }
  const contiguous = ids.length === expect.length && ids.every((v, i) => v === expect[i]);
  // 接缝画面
  const kinds: string[] = [];
  for (const s of r.plan.segments) for (const p of s.parts!) for (let k = 0; k < p.frames; k++) kinds.push(p.kind);
  assert.equal(kinds.length, ids.length, `${name}: plan frames ${kinds.length} vs output ${ids.length}`);
  let minRe = Infinity;
  let copyTotal = 0;
  let copySame = 0;
  for (let i = 0; i < ids.length; i++) {
    const ref = srcGray[ids[i]];
    if (!ref) continue;
    const ps = psnr(gray[i], ref);
    if (kinds[i] === 'copy') {
      copyTotal++;
      if (ps === Infinity) copySame++;
    } else minRe = Math.min(minRe, ps);
  }
  const dec = run(FF, ['-hide_banner', '-v', 'error', '-i', out, '-f', 'null', '-']);
  const decodeErrors = String(dec.stderr).trim();
  // 接缝截图
  const shots: string[] = [];
  let acc = 0;
  for (let i = 1; i < kinds.length; i++) {
    if (kinds[i] !== kinds[i - 1] && kinds[i] !== 'all') {
      const png = path.join(outDir, `${name}_seam${++acc}_${kinds[i - 1]}-${kinds[i]}.png`);
      const rr = run(FF, ['-y', '-hide_banner', '-loglevel', 'error', '-i', out, '-vf', `select='eq(n,${i - 1})+eq(n,${i})',scale=640:-1,tile=2x1`, '-frames:v', '1', png]);
      if (rr.status === 0) shots.push(path.relative(root, png));
    }
  }
  // 音画
  const vp = ffprobeVideo(out);
  let avSync = 'n/a';
  let click = 'n/a';
  let avMax = 0;
  if (info.hasAudio) {
    const p = pcm(out);
    const on = beepOnsets(p);
    const offs: number[] = [];
    for (let i = 0; i < ids.length; i++) {
      if (ids[i] % FPS !== 0) continue;
      const tv = vp.pts[i];
      const cand = on.reduce((b, x) => (Math.abs(x - tv) < Math.abs(b - tv) ? x : b), Infinity);
      if (Math.abs(cand - tv) < 0.2) offs.push(cand - tv - srcBeepBias);
    }
    if (offs.length) {
      avMax = Math.max(...offs.map((x) => Math.abs(x))) * 1000;
      avSync = `${(avMax).toFixed(1)}ms/${offs.length}`;
    } else notes.push('no beep matched');
    const bounds: [number, number][] = [];
    let cum = 0;
    for (const sg of r.plan.segments) {
      bounds.push([cum - 0.06, cum + 0.06]);
      cum += sg.end - sg.start;
      bounds.push([cum - 0.06, cum + 0.06]);
    }
    const srcStep = maxStep(pcm(src), [[0, 0.06]]);
    click = (maxStep(p, bounds) / srcStep).toFixed(2);
    const ad = ffprobeAudioDur(out);
    if (Math.abs(ad - vp.dur) > 0.05) notes.push(`audio ${ad.toFixed(3)} vs video ${vp.dur.toFixed(3)}`);
  }
  // pts 连续
  const dts = vp.pts.slice(1).map((x, i) => x - vp.pts[i]);
  if (dts.some((d) => Math.abs(d - 1 / FPS) > 0.0015)) notes.push('pts step irregular (max ' + Math.max(...dts.map((d) => Math.abs(d - 1 / FPS))).toFixed(4) + ')');
  if (Math.abs(vp.pts[0]) > 1 / FPS + 1e-6) notes.push('first pts ' + vp.pts[0]);
  const pass =
    contiguous &&
    startErr.every((e) => Math.abs(e) <= 1) &&
    endErr.every((e) => Math.abs(e) <= 1) &&
    decodeErrors === '' &&
    minRe > 35 &&
    copySame === copyTotal &&
    (!info.hasAudio || (avMax <= 1000 / FPS && Number(click) < 2)) &&
    notes.length === 0;
  rows.push({
    name,
    mode: `${plan.smart!.codec}/${plan.smart!.profile}/L${plan.smart!.level}`,
    segs: r.plan.segments.map((s) => s.parts!.map((p) => p.kind[0] + p.frames).join('+')).join(' | '),
    startErr,
    endErr,
    frames: `${ids.length}/${expect.length}`,
    contiguous,
    decodeErrors: decodeErrors.slice(0, 200) || 'none',
    minPsnrRe: minRe === Infinity ? 'n/a' : minRe.toFixed(1) + 'dB',
    copyIdentical: `${copySame}/${copyTotal}`,
    avSyncMs: avSync,
    clickRatio: click,
    smartMs,
    bytes: r.bytes,
    shots,
    pass,
    notes,
  });
  fs.rmSync(out, { force: true });
}

const long = (a: number, b: number) => ({ start: a, end: b });

async function main() {
  const S: Record<string, string> = {
    'h264.mp4': path.join(work, 'h264.mp4'),
    'h264.mkv': path.join(work, 'h264.mkv'),
    'h264.mov': path.join(work, 'h264.mov'),
    'h265.mp4': path.join(work, 'h265.mp4'),
  };
  gen(S['h264.mp4'], { vargs: ['-preset', 'veryfast', '-g', '90', '-bf', '3', '-profile:v', 'high'] });
  gen(S['h264.mkv'], { vargs: ['-preset', 'veryfast', '-g', '75', '-bf', '2', '-profile:v', 'high'], aargs: ['-b:a', '160k'] });
  gen(S['h264.mov'], { vargs: ['-preset', 'veryfast', '-g', '100', '-bf', '3', '-profile:v', 'main'], extra: ['-movflags', '+faststart'] });
  gen(S['h265.mp4'], { vcodec: 'libx265', vargs: ['-preset', 'veryfast', '-x265-params', 'keyint=90:min-keyint=90:scenecut=0:bframes=3:open-gop=0:log-level=error', '-tag:v', 'hvc1'] });
  const cases: [string, { start: number; end: number }[]][] = [
    ['A-mid-gop', [long(10.0133, 20.5)]],
    ['B-within-one-gop', [long(10.3, 11.2)]],
    ['C-multi', [long(4.5, 9.5), long(14.2, 16.1)]],
    ['D-start-on-key', [long(9.0, 19.0)]],
  ];
  for (const [fname, src] of Object.entries(S)) {
    const ids = frameIds(src);
    const gray = grayFrames(src);
    const sp = pcm(src);
    const on = beepOnsets(sp);
    const vp = ffprobeVideo(src);
    const biases: number[] = [];
    for (let i = 0; i < ids.length; i += FPS) {
      const cand = on.reduce((b, x) => (Math.abs(x - vp.pts[i]) < Math.abs(b - vp.pts[i]) ? x : b), Infinity);
      if (Math.abs(cand - vp.pts[i]) < 0.2) biases.push(cand - vp.pts[i]);
    }
    const bias = median(biases);
    for (const [cn, rg] of cases) {
      try {
        await runCase(`${fname.replace('.', '-')}_${cn}`, src, vp.pts, gray, bias, rg);
      } catch (e) {
        rows.push({ name: `${fname}_${cn}`, mode: 'ERROR', segs: '', startErr: [], endErr: [], frames: '', contiguous: false, decodeErrors: '', minPsnrRe: '', copyIdentical: '', avSyncMs: '', clickRatio: '', smartMs: 0, bytes: 0, shots: [], pass: false, notes: [String((e as Error).message).slice(0, 400)] });
      }
    }
  }
  // 回退：10-bit H.265、open-GOP H.265、VFR 不在此列；回退必须给原因，并且仍然能导出
  const fb: [string, string, Parameters<typeof gen>[1]][] = [
    ['h265-10bit.mp4', '10-bit', { dur: 12, vcodec: 'libx265', pix: 'yuv420p10le', vargs: ['-preset', 'veryfast', '-x265-params', 'keyint=60:min-keyint=60:scenecut=0:log-level=error', '-tag:v', 'hvc1'] }],
    ['h265-open-gop.mp4', 'open-GOP', { dur: 40, vcodec: 'libx265', vargs: ['-preset', 'veryfast', '-x265-params', 'keyint=60:min-keyint=60:scenecut=0:bframes=3:open-gop=1:log-level=error', '-tag:v', 'hvc1'] }],
    ['vp9.webm', '容器', { dur: 12, vcodec: 'libvpx-vp9', acodec: 'libopus', vargs: ['-g', '60', '-b:v', '1M'] }],
  ];
  const fbRows: { name: string; active: boolean; reason: string; exported: boolean }[] = [];
  for (const [f, , o] of fb) {
    const p = path.join(work, f);
    gen(p, o);
    const info = await probeMedia(FF, p);
    const plan = await planLossless(FF, p, info, { ranges: [long(3.3, 36.2)], smart: true });
    const o2 = path.join(work, 'fb_' + f);
    let exported = false;
    try {
      const r = await exportLossless(FF, p, o2, plan);
      exported = fs.statSync(r.filePath).size > 0;
    } catch {}
    fbRows.push({ name: f, active: !!plan.smart?.active, reason: plan.smart?.reason ?? '', exported });
  }
  const speed: any[] = [];
  if (SPEED) {
    for (const [fname, o] of [
      ['h264-5min.mp4', { dur: 300, vargs: ['-preset', 'veryfast', '-g', '90', '-bf', '3', '-profile:v', 'high'] }],
      ['h265-5min.mp4', { dur: 300, vcodec: 'libx265', vargs: ['-preset', 'veryfast', '-x265-params', 'keyint=90:min-keyint=90:scenecut=0:bframes=3:open-gop=0:log-level=error', '-tag:v', 'hvc1'] }],
    ] as [string, Parameters<typeof gen>[1]][]) {
      const p = path.join(work, fname);
      gen(p, o);
      const info = await probeMedia(FF, p);
      const rg = [long(61.4133, 241.5)];
      const mk = (ext: string) => path.join(work, `sp_${Math.random().toString(36).slice(2, 6)}${ext}`);
      const time = async (fn: () => Promise<any>) => {
        const t = Date.now();
        const r = await fn();
        return { ms: Date.now() - t, bytes: r.bytes as number };
      };
      const smart = await time(async () => {
        const r = await exportLossless(FF, p, mk('.mp4'), await planLossless(FF, p, info, { ranges: rg, smart: true }));
        assert.ok(!r.plan.smartFallback, 'speed run fell back: ' + r.plan.smartFallback);
        return r;
      });
      const plain = await time(async () => exportLossless(FF, p, mk('.mp4'), await planLossless(FF, p, info, { ranges: rg })));
      const norm = await time(() => renderClip(FF, p, mk('.mp4'), { aspect: 'origin', start: rg[0].start, end: rg[0].end, quality: 'medium' }));
      speed.push({ name: fname, rangeSec: rg[0].end - rg[0].start, smart, plain, normal: norm, smartVsNormal: +(norm.ms / smart.ms).toFixed(1) });
    }
  }
  console.log(JSON.stringify({ rows, fallbacks: fbRows, speed }, null, 1));
  const bad = rows.filter((r) => !r.pass);
  const fbBad = fbRows.filter((r) => r.active || !r.reason || !r.exported);
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ rows, fallbacks: fbRows, speed }, null, 1));
  console.error(`\n${rows.length - bad.length}/${rows.length} cases pass; fallbacks ${fbRows.length - fbBad.length}/${fbRows.length} ok`);
  if (bad.length || fbBad.length) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    if (!argv.includes('--keep')) fs.rmSync(work, { recursive: true, force: true });
  });
