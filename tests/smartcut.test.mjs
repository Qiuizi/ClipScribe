import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { audioFilter, buildFrameTable, fpsRational, retimingArgs, parseAudioInfo, parseFramecrc, parseVideoInfo, planSmartSegment, smartConcatList, videoEncodeArgs } from '../src/main/core/smartcut.ts';
import { exportLossless, planLossless } from '../src/main/core/lossless.ts';

const ffmpeg = path.resolve('resources/ffmpeg/ffmpeg.exe');
const have = fs.existsSync(ffmpeg);

/** 造一份 framecrc：每个元素 [dts, pts, key]，时间基 1/30（一帧 = 1） */
function crc(rows) {
  const body = rows.map(([dts, pts, key], i) => `0, ${String(dts).padStart(6)}, ${String(pts).padStart(6)}, 1, ${1000 + i}, 0x${(0x1000 + i).toString(16)}${key ? '' : ', F=0x0'}`).join('\n');
  return `#format: frame checksums\n#version: 2\n#tb 0: 1/30\n#media_type 0: video\n${body}\n`;
}
/** 闭合 GOP，IBBP：显示顺序 0..N-1，每 gop 帧一个关键帧 */
function closedGop(n, gop) {
  const rows = [];
  let dts = -2;
  for (let g = 0; g < n; g += gop) {
    const e = Math.min(g + gop, n);
    rows.push([dts++, g, true]);
    const done = new Set([g]);
    for (let f = g + 3; f < e; f += 3) {
      rows.push([dts++, f, false]);
      done.add(f);
      for (let b = f - 2; b < f; b++) {
        rows.push([dts++, b, false]);
        done.add(b);
      }
    }
    for (let i = g + 1; i < e; i++) if (!done.has(i)) rows.push([dts++, i, false]);
  }
  return rows;
}
test('parseFramecrc reads dts/pts/key flags (no F column means a plain key frame)', () => {
  const { tb, packets } = parseFramecrc(crc([[-2, 0, true], [-1, 3, false], [0, 1, false]]));
  assert.ok(Math.abs(tb - 1 / 30) < 1e-12);
  assert.equal(packets.length, 3);
  assert.deepEqual(packets.map((p) => p.key), [true, false, false]);
  assert.ok(Math.abs(packets[1].pts - 0.1) < 1e-9);
  assert.ok(Math.abs(packets[0].dts + 2 / 30) < 1e-9);
  assert.equal(parseFramecrc('garbage').packets.length, 0);
  // 关键帧带别的标志位（如 DISCARD=0x10 | KEY=0x1）仍然是关键帧
  assert.equal(parseFramecrc('#tb 0: 1/30\n0, 0, 0, 1, 10, 0xaa, F=0x11\n0, 1, 1, 1, 10, 0xbb, F=0x10\n').packets.map((p) => p.key).join(), 'true,false');
});

test('buildFrameTable finds usable keyframes and flags open-GOP ones', () => {
  const t = buildFrameTable(parseFramecrc(crc(closedGop(30, 10))).packets);
  assert.equal(t.times.length, 30);
  assert.deepEqual(t.usable.map((u) => u.rank), [0, 10, 20]);
  assert.equal(t.openKeys, 0);
  assert.ok(Math.abs(t.frameDur - 1 / 30) < 1e-9);
  assert.equal(t.origin, 0);
  // open GOP：第二个关键帧（显示 9）后面还跟着显示在它之前的 B 帧（7、8），解码顺序 I0 P3 B1 B2 P6 B4 B5 I9 B7 B8 P12 B10 B11
  const order = [0, 3, 1, 2, 6, 4, 5, 9, 7, 8, 12, 10, 11];
  const to = buildFrameTable(parseFramecrc(crc(order.map((p, i) => [i - 2, p, i === 0 || i === 7]))).packets);
  assert.equal(to.openKeys, 1);
  assert.deepEqual(to.usable.map((u) => u.rank), [0], 'an open-GOP key is not a copy boundary');
});

test('origin: a sub-frame start offset (mkv B-frame delay) is moved out of the plan timeline', () => {
  const rows = closedGop(30, 10).map(([d, p, k]) => [d, p + 1, k]);
  const t = buildFrameTable(parseFramecrc(crc(rows)).packets);
  assert.ok(Math.abs(t.origin - 1 / 30) < 1e-9);
  const seg = planSmartSegment(t, 10 / 30, 20 / 30);
  assert.ok(Math.abs(seg.start - 10 / 30) < 1e-9, 'plan times are 0-based: ' + seg.start);
});

test('planSmartSegment: head / copy / tail split on usable keyframes', () => {
  const t = buildFrameTable(parseFramecrc(crc(closedGop(60, 10))).packets);
  const f = 1 / 30;
  // 帧 14（含 14.2 帧）到帧 44（不含）：头 14..20，拷贝 20..40，尾 40..44
  const s = planSmartSegment(t, 14.2 * f, 44 * f);
  assert.deepEqual(s.parts.map((p) => [p.kind, p.from, p.to]), [['head', 14, 20], ['copy', 20, 40], ['tail', 40, 44]]);
  assert.equal(s.frames, 30);
  assert.ok(Math.abs(s.start - 14 * f) < 1e-9 && Math.abs(s.end - 44 * f) < 1e-9, 'frame-exact start/end');
  assert.ok(s.reqStart - s.start >= 0 && s.reqStart - s.start < f, 'the start is at most one frame early');
  assert.equal(s.parts[1].dtsFrom !== undefined, true);
  // 入点正好在关键帧上：没有头；出点正好在关键帧上：没有尾
  assert.deepEqual(planSmartSegment(t, 20 * f, 40 * f).parts.map((p) => p.kind), ['copy']);
  assert.deepEqual(planSmartSegment(t, 20 * f, 44 * f).parts.map((p) => p.kind), ['copy', 'tail']);
  assert.deepEqual(planSmartSegment(t, 15 * f, 40 * f).parts.map((p) => p.kind), ['head', 'copy']);
  // 整段在一个 GOP 里：整段重编码，不拼接
  const one = planSmartSegment(t, 12 * f, 18 * f);
  assert.deepEqual(one.parts.map((p) => [p.kind, p.from, p.to]), [['all', 12, 18]]);
  // 跨过一个关键帧但中间拷贝为空（关键帧 20 只有一个）：也整段重编码
  assert.deepEqual(planSmartSegment(t, 18 * f, 25 * f).parts.map((p) => p.kind), ['all']);
  // 超出片尾：出点夹到最后一帧之后
  const tail = planSmartSegment(t, 50 * f, 999);
  assert.equal(tail.parts[tail.parts.length - 1].to, 60);
  assert.equal(planSmartSegment(t, 5, 6).frames, 1, 'a start beyond the last frame still maps to the last frame only');
});

test('planSmartSegment has no copy part when no keyframe is usable', () => {
  const t = buildFrameTable(parseFramecrc(crc(closedGop(30, 100))).packets);
  const s = planSmartSegment(t, 5 / 30, 25 / 30);
  assert.deepEqual(s.parts.map((p) => p.kind), ['all']);
});

const H264 = 'Stream #0:0[0x1](und): Video: h264 (High), 1 reference frame (avc1 / 0x31637661), yuv420p(tv, bt709, progressive, left), 1280x720 [SAR 1:1 DAR 16:9], 2820 kb/s, 30 fps, 30 tbr, 15360 tbn (default)';
const SPS264 = '[trace_headers @ 0x1] 24          level_idc                                            00011111 = 31\n[trace_headers @ 0x1] 45 max_num_ref_frames 00101 = 4\n[trace_headers @ 0x1] 178 max_num_reorder_frames 011 = 2\n[trace_headers @ 0x1] 10 entropy_coding_mode_flag 1 = 1\n';

test('parseVideoInfo: H.264 High 8-bit gets matched parameters', () => {
  const r = parseVideoInfo(H264, SPS264);
  assert.ok(r.params, r.reason);
  assert.deepEqual([r.params.codec, r.params.profile, r.params.level, r.params.pixFmt, r.params.width, r.params.height, r.params.fps, r.params.refs, r.params.reorder, r.params.cabac, r.params.tag], ['h264', 'high', 3.1, 'yuv420p', 1280, 720, 30, 4, 2, true, 'avc1']);
  assert.equal(r.params.range, 'tv');
  assert.equal(r.params.space, 'bt709');
  const args = videoEncodeArgs(r.params);
  const has = (a, b) => args.some((x, i) => x === a && args[i + 1] === b);
  assert.ok(has('-c:v', 'libx264') && has('-profile:v', 'high') && has('-level:v', '3.1') && has('-pix_fmt', 'yuv420p') && has('-colorspace', 'bt709') && has('-color_range', 'tv') && has('-refs', '4') && has('-bf', '2'));
});

test('parseVideoInfo: H.265 Main is supported; 10-bit, HDR, 4:2:2, other codecs and profiles fall back with a reason', () => {
  const hevc = 'Stream #0:0: Video: hevc (Main), 1 reference frame (hvc1 / 0x31637668), yuv420p(tv, progressive, left), 1920x1080 [SAR 1:1 DAR 16:9], 4000 kb/s, 25 fps, 25 tbr, 12800 tbn';
  const ok = parseVideoInfo(hevc, '[t] general_level_idc 01011101 = 93\n[t] sps_max_num_reorder_pics[0] 011 = 2\n');
  assert.ok(ok.params, ok.reason);
  assert.deepEqual([ok.params.codec, ok.params.level, ok.params.tag], ['hevc', 3.1, 'hvc1']);
  assert.ok(videoEncodeArgs(ok.params).includes('libx265'));
  assert.ok(videoEncodeArgs(ok.params).join(' ').includes('level-idc=31'));
  const reason = (line, sps = SPS264) => parseVideoInfo(line, sps).reason;
  assert.match(reason(hevc.replace('hevc (Main)', 'hevc (Main 10)').replace('yuv420p(', 'yuv420p10le(')), /10le|profile|8-bit/);
  assert.match(reason(H264.replace('yuv420p(', 'yuv422p(')), /非 8-bit 4:2:0/);
  assert.match(reason(H264.replace('(tv, bt709', '(tv, bt2020nc/bt2020/smpte2084')), /HDR/);
  assert.match(reason(H264.replace('h264 (High)', 'vp9 (Profile 0)')), /H\.264 \/ H\.265/);
  assert.match(reason(H264.replace('h264 (High)', 'h264 (High 10)')), /profile/);
  assert.match(reason(H264, 'nothing'), /level/);
});

test('parseAudioInfo maps the source codec to an encoder and refuses unknown ones', () => {
  const a = parseAudioInfo('Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 127 kb/s (default)');
  assert.deepEqual([a.codec, a.encoder, a.sampleRate, a.channels, a.bitrate, a.streams], ['aac', 'aac', 48000, 2, 127000, 1]);
  assert.equal(parseAudioInfo('Stream #0:1: Audio: opus, 48000 Hz, 5.1(side), fltp').channels, 6);
  assert.equal(parseAudioInfo('Stream #0:1: Audio: wmav2 (a[1][0][0] / 0x0161), 44100 Hz, stereo, fltp, 128 kb/s').encoder, '');
  assert.equal(parseAudioInfo('Stream #0:1: Audio: aac, 48000 Hz, mono\nStream #0:2: Audio: aac, 48000 Hz, mono').streams, 2);
  assert.equal(parseAudioInfo('Stream #0:0: Video: h264'), null);
});

test('audio is cut on the exact frame boundaries in one filter graph (no per-segment seams)', () => {
  assert.equal(audioFilter([{ start: 10.5, end: 20.5 }], 8), '[1:a:0]atrim=start=2.500000:end=12.500000,asetpts=PTS-STARTPTS[aout]');
  const g = audioFilter([{ start: 10, end: 12 }, { start: 20, end: 22 }], 8);
  assert.ok(g.includes('concat=n=2:v=0:a=1[aout]') && g.includes('[a0][a1]') && g.includes('start=12.000000:end=14.000000'));
});

test('audio that starts after the cut-in is pushed back with silence so it stays in sync', () => {
  // 音频 1.2 秒才开始，区间从 0.5 秒起：补 700 ms 静音；区间起点在音频之后则不动
  assert.equal(audioFilter([{ start: 0.5, end: 4 }], 0, 1.2), '[1:a:0]atrim=start=0.500000:end=4.000000,asetpts=PTS-STARTPTS,adelay=700:all=1[aout]');
  assert.equal(audioFilter([{ start: 2, end: 4 }], 0, 1.2), '[1:a:0]atrim=start=2.000000:end=4.000000,asetpts=PTS-STARTPTS[aout]');
});

test('parseVideoInfo reads the phone display rotation of the video stream only', () => {
  const head = H264 + '\n    Metadata:\n      handler_name    : VideoHandle\n    Side data:\n      displaymatrix: rotation of -90.00 degrees\n  Stream #0:1[0x2](und): Audio: aac (LC), 44100 Hz, stereo, fltp, 128 kb/s';
  assert.equal(parseVideoInfo(head, SPS264).params.rotation, -90);
  assert.equal(parseVideoInfo(H264, SPS264).params.rotation, 0);
  const audioOnlyMatrix = H264 + '\n  Stream #0:1: Audio: aac, 44100 Hz, stereo\n    Side data:\n      displaymatrix: rotation of 90.00 degrees';
  assert.equal(parseVideoInfo(audioOnlyMatrix, SPS264).params.rotation, 0);
});

test('smart concat list carries exact durations and escapes paths', () => {
  const t = smartConcatList([{ file: "C:\\tmp\\it's\\a.ts", duration: 1.5 }, { file: 'C:\\tmp\\b.ts', duration: 0.033333 }]);
  assert.equal(t, "file 'C:/tmp/it'\\''s/a.ts'\nduration 1.500000\nfile 'C:/tmp/b.ts'\nduration 0.033333\n");
});

/** 编码帧号：左上角 16 个方块，每块一位 */
const ID_VF = "geq=lum='if(lt(Y,16)*lt(X,256),255*bitand(floor(N/pow(2,floor(X/16))),1),lum(X,Y))':cb='cb(X,Y)':cr='cr(X,Y)'";
function ids(file) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0:v:0', '-vf', 'crop=256:16:0:0,scale=16:1:flags=area,format=gray', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 28 });
  assert.equal(r.status, 0);
  const out = [];
  for (let i = 0; i + 16 <= r.stdout.length; i += 16) {
    let v = 0;
    for (let b = 0; b < 16; b++) if (r.stdout[i + b] > 128) v |= 1 << b;
    out.push(v);
  }
  return out;
}

test('smart export on real files: frame-exact range, middle copied, audio kept (H.264 mp4 / H.265 mp4 / H.264 mkv)', { skip: !have && 'bundled ffmpeg not found', timeout: 240_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-smart-test-'));
  try {
    const mk = (name, v, extra = []) => {
      const f = path.join(dir, name);
      const r = spawnSync(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=s=640x360:r=30:d=9,${ID_VF},format=yuv420p`, '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=9', '-c:v', ...v, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', ...extra, f], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      return f;
    };
    const files = [
      mk('a.mp4', ['libx264', '-preset', 'ultrafast', '-g', '60', '-bf', '2']),
      mk('b.mp4', ['libx265', '-preset', 'ultrafast', '-x265-params', 'keyint=60:min-keyint=60:scenecut=0:bframes=2:open-gop=0:log-level=error', '-tag:v', 'hvc1']),
      mk('c.mkv', ['libx264', '-preset', 'ultrafast', '-g', '60', '-bf', '2']),
    ];
    for (const src of files) {
      const info = { duration: 9, videoCodec: 'h264', hasAudio: true };
      const plan = await planLossless(ffmpeg, src, info, { ranges: [{ start: 1.5, end: 7.4 }], smart: true });
      assert.ok(plan.smart?.active, `${path.basename(src)}: ${plan.smart?.reason}`);
      assert.ok(plan.smart.copiedFrames > 0 && plan.smart.reencodedFrames > 0 && plan.smart.reencodedFrames < 90);
      const out = path.join(dir, 'out_' + path.basename(src));
      const r = await exportLossless(ffmpeg, src, out, plan);
      assert.ok(!r.plan.smartFallback, r.plan.smartFallback);
      const got = ids(out);
      const want = [];
      for (let i = 45; i < 222; i++) want.push(i); // 1.5s*30 = 45；7.4s → 第 222 帧（不含）
      // mkv 的时间轴从第一帧的 pts 起算，允许首尾各差一帧
      assert.ok(Math.abs(got.length - want.length) <= 1, `${path.basename(src)} frames ${got.length} vs ${want.length}`);
      assert.ok(Math.abs(got[0] - 45) <= 1 && Math.abs(got[got.length - 1] + 1 - 222) <= 1, `${path.basename(src)} range ${got[0]}..${got[got.length - 1]}`);
      assert.ok(got.every((v, i) => i === 0 || v === got[i - 1] + 1), 'frame ids are contiguous (no dropped / repeated frames at the seams)');
      const dec = spawnSync(ffmpeg, ['-hide_banner', '-v', 'error', '-i', out, '-f', 'null', '-'], { encoding: 'utf8' });
      assert.equal(dec.stderr.trim(), '', 'decodes without errors');
      const probe = spawnSync(ffmpeg, ['-hide_banner', '-i', out], { encoding: 'utf8' }).stderr;
      assert.match(probe, /Audio: aac/);
      assert.match(probe, /Video: (h264|hevc)/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('smart export falls back to plain lossless with a reason for unsupported sources', { skip: !have && 'bundled ffmpeg not found', timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-smart-fb-'));
  try {
    const f = path.join(dir, 'ten.mp4');
    const r = spawnSync(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=6', '-c:v', 'libx265', '-pix_fmt', 'yuv420p10le', '-preset', 'ultrafast', '-x265-params', 'keyint=30:min-keyint=30:scenecut=0:log-level=error', f], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const plan = await planLossless(ffmpeg, f, { duration: 6, videoCodec: 'hevc', hasAudio: false }, { ranges: [{ start: 1.2, end: 4.4 }], smart: true });
    assert.equal(plan.supported, true);
    assert.equal(plan.smart.active, false);
    assert.equal(plan.smart.requested, true);
    assert.match(plan.smart.reason, /10le|8-bit/);
    assert.ok(plan.segments[0].snapped || plan.segments[0].start <= 1.2, 'plain plan snaps to a keyframe');
    const out = await exportLossless(ffmpeg, f, path.join(dir, 'o.mp4'), plan);
    assert.ok(out.bytes > 0);
    // 没勾智能：和原来一样，没有 smart 字段
    const plain = await planLossless(ffmpeg, f, { duration: 6, videoCodec: 'hevc', hasAudio: false }, { ranges: [{ start: 1.2, end: 4.4 }] });
    assert.equal(plain.smart, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cfr detection: millisecond-rounded constant rate counts as CFR, phone VFR does not', () => {
  const mk = (ptsList) => buildFrameTable(ptsList.map((pts, i) => ({ dts: pts, pts, dur: 1 / 30, size: 1000 + i, key: i === 0 })));
  const ms = Array.from({ length: 90 }, (_, i) => Math.round((i * 1000) / 30) / 1000);
  assert.equal(mk(ms).cfr, true, 'mkv-style 33/34 ms steps');
  const vfr = [0, 0.0333, 0.0667, 0.1, 0.1417, 0.1833, 0.2167, 0.25, 0.3, 0.3333];
  assert.equal(mk(vfr).cfr, false, 'iPhone-style 33/42 ms steps');
  assert.equal(mk([0]).cfr, true);
});

test('retimingArgs: CFR keeps ffmpeg defaults; VFR keeps source timestamps and repairs the x264 VUI frame rate', () => {
  const v = { codec: 'h264', fps: 30 };
  assert.deepEqual(retimingArgs(v, true), { timing: [], timingBsf: [] });
  assert.deepEqual(retimingArgs(v, false), { timing: ['-enc_time_base:v', '1/90000'], timingBsf: ['-bsf:v', 'h264_metadata=tick_rate=60/1'] });
  assert.deepEqual(retimingArgs({ codec: 'h264', fps: 29.97 }, false).timingBsf, ['-bsf:v', 'h264_metadata=tick_rate=60000/1001']);
  assert.deepEqual(retimingArgs({ codec: 'hevc', fps: 30 }, false), { timing: ['-enc_time_base:v', '1/90000'], timingBsf: [] });
  assert.deepEqual(retimingArgs({ codec: 'h264', fps: 0 }, false).timingBsf, []);
});

test('fpsRational maps NTSC rates to /1001 and others to plain fractions', () => {
  assert.deepEqual(fpsRational(29.97), [30000, 1001]);
  assert.deepEqual(fpsRational(23.976), [24000, 1001]);
  assert.deepEqual(fpsRational(59.94), [60000, 1001]);
  assert.deepEqual(fpsRational(30), [30, 1]);
  assert.deepEqual(fpsRational(25), [25, 1]);
  assert.deepEqual(fpsRational(12.5), [1250, 100]);
});
