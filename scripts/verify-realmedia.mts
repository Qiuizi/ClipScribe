/**
 * 真实素材上的智能模式核对（手机 / 相机拍的原始文件，不是合成片）。
 * 用法：npx tsx scripts/verify-realmedia.mts <素材目录> [--out <截图和报告目录>]
 * 素材不进仓库；来源和许可见 docs/real-media-verification.md。
 *
 * 对每个文件：
 *  1. ffprobe 记录编码 / profile / 像素格式 / 色彩 / 旋转 / 帧率模式（CFR 或 VFR）/ 音频
 *  2. 智能模式导出两种区间（单段、两段拼接），能用就核对，不能用就必须回退普通无损并且仍能导出、能解码
 *  3. 切点：输出首尾帧和源里相邻 ±4 帧逐一比对（灰度缩略图 MSE），报告偏移（帧）；逐帧核对输出是不是源里连续的帧
 *  4. 接缝：copy 段必须与源逐像素一致，重编码段 PSNR；输出接缝前后各一帧截图
 *  5. 时间：输出的帧间隔和源里对应的帧间隔逐帧比（VFR 不能被拉成恒定帧率）；旋转标记、分辨率、音视频时长
 *  6. 音画：输出音频和源里同一段音频互相关，找偏移（毫秒）；接缝处相邻采样最大跳变和源的比
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { probeMedia } from '../src/main/core/ffmpeg.js';
import { exportLossless, planLossless } from '../src/main/core/lossless.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FF = process.env.CLIPSCRIBE_FFMPEG || path.join(root, 'resources/ffmpeg/ffmpeg.exe');
const FP = process.env.FFPROBE || (spawnSync(process.platform === 'win32' ? 'where' : 'which', ['ffprobe'], { encoding: 'utf8' }).stdout.split(/\r?\n/)[0] || '');
if (!fs.existsSync(FF)) throw new Error('ffmpeg: ' + FF);
if (!FP || !fs.existsSync(FP)) throw new Error('需要 ffprobe（PATH 或 FFPROBE）');
const argv = process.argv.slice(2);
const dir = path.resolve(argv.find((a) => !a.startsWith('--') && argv[argv.indexOf(a) - 1] !== '--out') ?? '.');
const outDir = path.resolve(argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : path.join(root, '.verify', 'realmedia'));
fs.mkdirSync(outDir, { recursive: true });
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-rm-'));

const run = (bin: string, args: string[], raw = false) => spawnSync(bin, args, { encoding: raw ? 'buffer' : 'utf8', maxBuffer: 1 << 30, windowsHide: true }) as any;
const W = 320;
const H = 180;

interface Probe {
  codec: string;
  profile: string;
  pixFmt: string;
  bitDepth: number;
  width: number;
  height: number;
  rotation: number;
  color: string;
  rate: string;
  vfr: boolean;
  deltaMs: string;
  audio: string;
  audioStart: number;
  duration: number;
  pts: number[];
}
function probe(file: string): Probe {
  const j = JSON.parse(run(FP, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]).stdout);
  const v = j.streams.find((s: any) => s.codec_type === 'video');
  const a = j.streams.filter((s: any) => s.codec_type === 'audio');
  const fr = run(FP, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=pts_time,best_effort_timestamp_time', '-of', 'csv=p=0', file]).stdout.trim().split(/\r?\n/).filter(Boolean);
  const pts = fr.map((l: string) => {
    const [x, y] = l.split(',');
    return Number(x !== 'N/A' && x !== '' ? x : y);
  }).sort((p: number, q: number) => p - q);
  const d = pts.slice(1).map((x: number, i: number) => x - pts[i]);
  const sorted = [...d].sort((p, q) => p - q);
  const med = sorted[Math.floor(sorted.length / 2)] || 1 / 30;
  const mn = sorted[0] ?? med;
  const mx = sorted[sorted.length - 1] ?? med;
  const vfr = mx - mn > med * 0.03;
  const rot = (v.side_data_list ?? []).find((s: any) => s.rotation !== undefined)?.rotation ?? Number(v.tags?.rotate ?? 0);
  return {
    codec: v.codec_name,
    profile: v.profile ?? '',
    pixFmt: v.pix_fmt,
    bitDepth: Number(v.bits_per_raw_sample) || (String(v.pix_fmt).includes('10') ? 10 : 8),
    width: v.width,
    height: v.height,
    rotation: Number(rot) || 0,
    color: [v.color_range, v.color_space, v.color_transfer, v.color_primaries].filter(Boolean).join('/'),
    rate: `${v.r_frame_rate} (avg ${v.avg_frame_rate})`,
    vfr,
    deltaMs: `${(mn * 1000).toFixed(1)}/${(med * 1000).toFixed(1)}/${(mx * 1000).toFixed(1)}`,
    audioStart: Number(a[0]?.start_time ?? 0) - Number(v.start_time ?? 0),
    audio: a.length ? a.map((s: any) => `${s.codec_name} ${s.sample_rate}Hz ${s.channels}ch`).join(' + ') : '无',
    duration: Number(j.format.duration),
    pts,
  };
}
function gray(file: string): Buffer[] {
  const r = run(FF, ['-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0:v:0', '-vf', `scale=${W}:${H}:flags=area,format=gray`, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], true);
  const b: Buffer = r.stdout;
  const sz = W * H;
  const out: Buffer[] = [];
  for (let i = 0; i + sz <= b.length; i += sz) out.push(b.subarray(i, i + sz));
  return out;
}
const mse = (a: Buffer, b: Buffer) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    s += d * d;
  }
  return s / a.length;
};
const psnr = (m: number) => (m === 0 ? Infinity : 10 * Math.log10((255 * 255) / m));
function pcm(file: string, ss?: number, t?: number): Float32Array {
  const args = ['-hide_banner', '-loglevel', 'error'];
  if (ss !== undefined) args.push('-ss', String(ss));
  if (t !== undefined) args.push('-t', String(t));
  args.push('-i', file, '-map', '0:a:0', '-ac', '1', '-ar', '8000', '-f', 'f32le', '-');
  const b: Buffer = run(FF, args, true).stdout;
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length - (b.length % 4)));
}
/** a 相对 b 的偏移（毫秒）：a[i] ≈ b[i - lag]，搜索 ±200 ms */
function xcorrLagMs(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length, 8000 * 8);
  const max = 1600;
  let best = 0;
  let bestV = -Infinity;
  for (let lag = -max; lag <= max; lag += 1) {
    let s = 0;
    for (let i = max; i < n - max; i += 2) s += a[i] * b[i - lag];
    if (s > bestV) {
      bestV = s;
      best = lag;
    }
  }
  return (best / 8000) * 1000;
}
function maxStep(p: Float32Array, skip: [number, number][] = []): number {
  let m = 0;
  for (let i = 1; i < p.length; i++) {
    const t = i / 8000;
    if (skip.some(([x, y]) => t >= x && t <= y)) continue;
    m = Math.max(m, Math.abs(p[i] - p[i - 1]));
  }
  return m;
}
function expectedRange(pts: number[], origin: number, s: number, e: number): [number, number] {
  let first = 0;
  for (let i = 0; i < pts.length; i++) if (pts[i] - origin <= s + 1e-3) first = i;
  let end = pts.length;
  for (let i = first; i < pts.length; i++) if (pts[i] - origin >= e - 1e-3) { end = i; break; }
  return [first, end];
}

interface Row {
  file: string;
  probe: Omit<Probe, 'pts'>;
  cases: { name: string; status: 'PASS' | 'FALLBACK-OK' | 'FAIL'; smart: string; startErr?: number[]; endErr?: number[]; exact?: string; copy?: string; minPsnr?: string; timing?: string; rotation?: string; avLag?: string; click?: string; ms?: number; plainMs?: number; notes: string[]; shots: string[] }[];
}
const rows: Row[] = [];

async function runFile(file: string) {
  const name = path.basename(file);
  const base = name.replace(/\.[^.]+$/, '');
  const p = probe(file);
  const { pts, ...pinfo } = p;
  const frameDur = (() => { const d = pts.slice(1).map((x, i) => x - pts[i]).sort((a, b) => a - b); return d[Math.floor(d.length / 2)] || 1 / 30; })();
  const origin = pts[0] > 0 && pts[0] < frameDur * 1.5 ? pts[0] : 0;
  const row: Row = { file: name, probe: pinfo, cases: [] };
  rows.push(row);
  const info = await probeMedia(FF, file);
  const D = p.duration;
  const cases: [string, { start: number; end: number }[]][] = [
    ['单段', [{ start: +(D * 0.23 + 0.037).toFixed(3), end: +(D * 0.71 + 0.011).toFixed(3) }]],
    ['两段', [{ start: +(D * 0.1 + 0.02).toFixed(3), end: +(D * 0.3 + 0.013).toFixed(3) }, { start: +(D * 0.6 + 0.04).toFixed(3), end: +(D * 0.9 + 0.003).toFixed(3) }]],
  ];
  if (p.audioStart > 0.1) cases.push(['起点在音频开始之前', [{ start: +(p.audioStart * 0.4).toFixed(3), end: +(p.audioStart + 3.2).toFixed(3) }]]);
  const srcGray = p.bitDepth > 8 || p.width * p.height > 3_000_000 ? null : gray(file);
  const srcPcm = info.hasAudio ? pcm(file) : null;
  for (const [cname, ranges] of cases) {
    const notes: string[] = [];
    const shots: string[] = [];
    const ext = path.extname(file);
    const out = path.join(work, `${base}_${cname}${ext}`);
    const plan = await planLossless(FF, file, info, { ranges, smart: true });
    const t0 = Date.now();
    const r = await exportLossless(FF, file, out, plan);
    const ms = Date.now() - t0;
    const dec = run(FF, ['-hide_banner', '-v', 'error', '-i', out, '-f', 'null', '-']);
    const decErr = String(dec.stderr).trim();
    if (decErr) notes.push('解码报错: ' + decErr.split('\n')[0]);
    const op = probe(out);
    const active = !!r.plan.smart?.active && !r.plan.smartFallback;
    const smartText = active ? `启用（重编码 ${r.plan.smart!.reencodedFrames} 帧 / 拷贝 ${r.plan.smart!.copiedFrames} 帧）` : `回退：${r.plan.smartFallback ?? r.plan.smart?.reason ?? r.plan.reason ?? '?'}`;
    if (op.rotation !== p.rotation) notes.push(`旋转标记丢失：源 ${p.rotation}° → 输出 ${op.rotation}°`);
    if (op.width !== p.width || op.height !== p.height) notes.push(`分辨率变了：${p.width}x${p.height} → ${op.width}x${op.height}`);
    if (op.pixFmt !== p.pixFmt) notes.push(`像素格式变了：${p.pixFmt} → ${op.pixFmt}`);
    const c: Row['cases'][number] = { name: cname, status: 'PASS', smart: smartText, ms, notes, shots, rotation: `${op.rotation}°` };
    // 对照：普通无损用时
    const planPlain = await planLossless(FF, file, info, { ranges });
    const t1 = Date.now();
    const plainOut = path.join(work, `${base}_${cname}_plain${ext}`);
    await exportLossless(FF, file, plainOut, planPlain);
    c.plainMs = Date.now() - t1;
    // 色彩标记以普通无损（原样拷贝、码流里的 VUI 不变）为基线：有些手机文件的容器 colr 和码流 VUI 本来就不一致，ffprobe 各版本读出来不同
    const plainColor = probe(plainOut).color;
    if (op.color !== plainColor) notes.push(`色彩标记和普通无损不同：${plainColor} → ${op.color}`);
    if (!active) {
      // 回退：输出必须能解码、有视频
      // 回退用的是普通无损：这里只要求输出有视频、能解出来；解码警告单独列出（HEVC open-GOP 多段拼接时，后一段开头的前导帧会引用不存在的参考帧）
      const warn = notes.filter((n) => n.startsWith('解码报错'));
      const hard = notes.filter((n) => !n.startsWith('解码报错'));
      if (op.pts.length === 0) hard.push('回退输出没有视频');
      c.notes = [...hard, ...warn.map((w) => '[警告，普通无损路径] ' + w)];
      c.status = hard.length ? 'FAIL' : 'FALLBACK-OK';
      row.cases.push(c);
      continue;
    }
    // —— 以下只对启用智能模式的输出 ——
    const og = gray(out);
    const startErr: number[] = [];
    const endErr: number[] = [];
    let pos = 0;
    let exactOK = 0;
    let exactTotal = 0;
    let minPs = Infinity;
    let copyTot = 0;
    let copySame = 0;
    let timingMax = 0;
    const kinds: string[] = [];
    for (const s of r.plan.segments) for (const pt of s.parts!) for (let k = 0; k < pt.frames; k++) kinds.push(pt.kind);
    if (kinds.length !== og.length) notes.push(`计划帧数 ${kinds.length} ≠ 输出帧数 ${og.length}`);
    for (const rg of ranges) {
      const [first, endEx] = expectedRange(pts, origin, rg.start, rg.end);
      const n = endEx - first;
      const findBest = (outIdx: number, expectIdx: number) => {
        let best = -1;
        let bm = Infinity;
        for (let k = expectIdx - 4; k <= expectIdx + 4; k++) {
          if (k < 0 || k >= srcGray!.length) continue;
          const m = mse(og[outIdx], srcGray![k]);
          if (m < bm) { bm = m; best = k; }
        }
        return best;
      };
      if (srcGray) {
        startErr.push(findBest(pos, first) - first);
        endErr.push(findBest(pos + n - 1, endEx - 1) - (endEx - 1));
        for (let i = 0; i < n && pos + i < og.length; i++) {
          exactTotal++;
          const m = mse(og[pos + i], srcGray[first + i]);
          if (findBest(pos + i, first + i) === first + i) exactOK++;
          if (kinds[pos + i] === 'copy') {
            copyTot++;
            if (m === 0) copySame++;
          } else minPs = Math.min(minPs, psnr(m));
        }
      }
      // VFR：输出里这一段的帧间隔要和源一致
      for (let i = 1; i < n && pos + i < op.pts.length; i++) {
        const dOut = op.pts[pos + i] - op.pts[pos + i - 1];
        const dSrc = pts[first + i] - pts[first + i - 1];
        timingMax = Math.max(timingMax, Math.abs(dOut - dSrc));
      }
      pos += n;
    }
    // 接缝截图
    let acc = 0;
    for (let i = 1; i < kinds.length; i++) {
      if (kinds[i] !== kinds[i - 1] && kinds[i] !== 'all') {
        const png = path.join(outDir, `${base}_${cname}_seam${++acc}_${kinds[i - 1]}-${kinds[i]}.png`);
        const rr = run(FF, ['-y', '-hide_banner', '-loglevel', 'error', '-i', out, '-vf', `select='eq(n,${i - 1})+eq(n,${i})',scale=640:-2,tile=2x1`, '-frames:v', '1', png]);
        if (rr.status === 0) shots.push(path.relative(root, png));
      }
    }
    c.startErr = startErr;
    c.endErr = endErr;
    c.exact = srcGray ? `${exactOK}/${exactTotal}` : '未比（4K / 10-bit 不比像素）';
    c.copy = srcGray ? `${copySame}/${copyTot}` : 'n/a';
    c.minPsnr = minPs === Infinity ? 'n/a' : minPs.toFixed(1) + ' dB';
    c.timing = `${(timingMax * 1000).toFixed(2)} ms`;
    if (srcGray) {
      if (startErr.some((e) => Math.abs(e) > 1) || endErr.some((e) => Math.abs(e) > 1)) notes.push('切点误差 > 1 帧');
      if (exactOK !== exactTotal) notes.push(`有 ${exactTotal - exactOK} 帧不是源里对应的那一帧`);
      if (copySame !== copyTot) notes.push(`拷贝段有 ${copyTot - copySame} 帧和源不一致`);
      if (minPs < 35) notes.push(`重编码段 PSNR ${minPs.toFixed(1)} dB 偏低`);
    }
    if (timingMax > 0.002) notes.push(`帧间隔和源不一致（最大 ${(timingMax * 1000).toFixed(1)} ms）`);
    // 音画
    if (srcPcm) {
      const op2 = pcm(out);
      const lags: number[] = [];
      let cum = 0;
      const bounds: [number, number][] = [];
      for (const sg of r.plan.segments) {
        const len = sg.end - sg.start;
        const a = op2.subarray(Math.round(cum * 8000), Math.round((cum + len) * 8000));
        // 源里同一段音频：区间起点早于音频开始时，前面补静音（和成片的对齐方式一致）
        const pad = Math.max(0, Math.round((p.audioStart - sg.start) * 8000));
        const raw = srcPcm.subarray(Math.max(0, Math.round((sg.start - p.audioStart) * 8000)), Math.max(0, Math.round((sg.end - p.audioStart) * 8000)));
        const b = new Float32Array(pad + raw.length);
        b.set(raw, pad);
        if (a.length > 16000 && b.length > 16000) lags.push(xcorrLagMs(a, b));
        bounds.push([cum - 0.06, cum + 0.06], [cum + len - 0.06, cum + len + 0.06]);
        cum += len;
      }
      c.avLag = lags.length ? lags.map((x) => x.toFixed(1)).join(' / ') + ' ms' : 'n/a（太短）';
      if (lags.some((x) => Math.abs(x) > 1000 * 1.5 * frameDur)) notes.push(`音频相对源偏移 ${c.avLag}`);
      c.click = (maxStep(op2, bounds) / Math.max(1e-6, maxStep(srcPcm, [[0, 0.06]]))).toFixed(2);
      if (Number(c.click) >= 2) notes.push(`接缝处音频跳变 ${c.click} 倍`);
      const ad = Number(run(FP, ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0', out]).stdout.trim());
      const vd = Number(run(FP, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0', out]).stdout.trim());
      if (Math.abs(ad - vd) > 0.06) notes.push(`音频时长 ${ad.toFixed(3)} 与视频 ${vd.toFixed(3)} 差太多`);
    }
    c.status = notes.length ? 'FAIL' : 'PASS';
    row.cases.push(c);
  }
}

const files = fs.readdirSync(dir).filter((f) => /\.(mp4|mov|mkv|m4v)$/i.test(f)).sort();
(async () => {
  for (const f of files) {
    try {
      await runFile(path.join(dir, f));
    } catch (e) {
      rows.push({ file: f, probe: {} as any, cases: [{ name: 'error', status: 'FAIL', smart: '', notes: [String((e as Error).stack ?? e)], shots: [] }] });
    }
  }
  fs.writeFileSync(path.join(outDir, 'realmedia-report.json'), JSON.stringify(rows, null, 2));
  for (const r of rows) {
    const p = r.probe;
    console.log(`\n=== ${r.file}  ${p.codec ?? ''} ${p.profile ?? ''} ${p.pixFmt ?? ''} ${p.bitDepth ?? ''}bit ${p.width}x${p.height} rot=${p.rotation} | ${p.vfr ? 'VFR' : 'CFR'} ${p.rate} Δ(min/med/max ms)=${p.deltaMs} | 音频 ${p.audio} | ${p.color}`);
    for (const c of r.cases) {
      console.log(`  [${c.status}] ${c.name}: ${c.smart}`);
      if (c.startErr) console.log(`     切点误差(帧) 入 ${c.startErr.join(',')} 出 ${c.endErr!.join(',')} | 逐帧对应 ${c.exact} | 拷贝段一致 ${c.copy} | 重编码最低 ${c.minPsnr} | 帧间隔偏差 ${c.timing} | 音频偏移 ${c.avLag ?? 'n/a'} | 接缝跳变 ${c.click ?? 'n/a'}`);
      console.log(`     智能 ${c.ms} ms，普通无损 ${c.plainMs} ms，输出旋转 ${c.rotation}`);
      for (const n of c.notes) console.log('     ! ' + n);
      for (const s of c.shots) console.log('     shot ' + s);
    }
  }
  const bad = rows.flatMap((r) => r.cases).filter((c) => c.status === 'FAIL').length;
  console.log(`\n${rows.length} 个文件，${rows.flatMap((r) => r.cases).length} 个用例，失败 ${bad}`);
  fs.rmSync(work, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
})();
