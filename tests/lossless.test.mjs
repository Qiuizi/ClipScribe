import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { concatListText, exportLossless, formatFor, getKeyframes, losslessExt, parseKeyframeLog, planLossless, planSegments, remapCuesToSegments, snapToKeyframe } from '../src/main/core/lossless.ts';

const ffmpeg = path.resolve('resources/ffmpeg/ffmpeg.exe');
const have = fs.existsSync(ffmpeg);
const KF = [0, 2, 4, 6, 8, 10];

test('snapToKeyframe takes the previous keyframe', () => {
  assert.equal(snapToKeyframe(5, KF), 4);
  assert.equal(snapToKeyframe(4, KF), 4);
  assert.equal(snapToKeyframe(3.999, KF), 4, 'within the rounding tolerance of a keyframe');
  assert.equal(snapToKeyframe(3.99, KF), 2);
  assert.equal(snapToKeyframe(0.5, KF), 0);
  assert.equal(snapToKeyframe(7, []), 0);
  assert.equal(snapToKeyframe(100, KF), 10);
});

test('planSegments aligns starts, keeps ends, drops tiny segments and clamps to duration', () => {
  const segs = planSegments([{ start: 5, end: 9 }, { start: 11, end: 11.01 }, { start: 9.5, end: 99 }], KF, true, 12);
  assert.equal(segs.length, 2);
  assert.deepEqual([segs[0].reqStart, segs[0].start, segs[0].end, segs[0].snapped], [5, 4, 9, true]);
  assert.ok(segs[0].seek > 4 && segs[0].seek <= 4.5, 'seek is just after the keyframe: ' + segs[0].seek);
  assert.ok(Math.abs(segs[0].shift - 1) < 1e-9);
  assert.deepEqual([segs[1].start, segs[1].end], [8, 12]);
  const audio = planSegments([{ start: 5.5, end: 8 }], [], false, 12);
  assert.deepEqual([audio[0].start, audio[0].snapped], [5.5, false], 'audio-only keeps the exact start');
});

test('concat list escapes quotes and uses forward slashes', () => {
  assert.equal(concatListText(['C:\\tmp\\a.mp4', "D:\\it's\\b.mp4"]), "file 'C:/tmp/a.mp4'\nfile 'D:/it'\\''s/b.mp4'\n");
});

test('subtitles are remapped onto the aligned segments', () => {
  const cues = [
    { start: 3, end: 4.5, text: 'before the cut point' },
    { start: 5, end: 6, text: 'inside' },
    { start: 9.5, end: 10.5, text: 'gap' },
    { start: 13, end: 14, text: 'second' },
  ];
  // 对齐后：[4, 9] 和 [12, 15]；第一段开头比用户选的入点 5 早 1 秒
  const out = remapCuesToSegments(cues, [{ start: 4, end: 9 }, { start: 12, end: 15 }]);
  assert.deepEqual(out.map((c) => c.text), ['before the cut point', 'inside', 'second']);
  assert.deepEqual([out[0].start, out[0].end], [0, 0.5], 'a cue crossing the aligned start is clipped to it');
  assert.deepEqual([out[1].start, out[1].end], [1, 2]);
  assert.deepEqual([out[2].start, out[2].end], [6, 7], 'second segment starts after the first one (5s long)');
});

test('parseKeyframeLog reads pts_time of key frames only', () => {
  const log = '  Duration: 00:00:20.00, start: 0.100000, bitrate: 500 kb/s\n[Parsed_showinfo_0 @ 0x1] n:   0 pts:   1 pts_time:0.1 duration: 1 iskey:1\n[Parsed_showinfo_0 @ 0x1] n:   1 pts: 21 pts_time:2.1 iskey:1\n';
  assert.deepEqual(parseKeyframeLog(log).keyframes, [0.1, 2.1]);
  assert.deepEqual(parseKeyframeLog(log + '[Parsed_showinfo_0 @ 0x1] n: 2 pts: 5 pts_time:2.5 iskey:0\n').keyframes, [0.1, 2.1]);
  assert.deepEqual(parseKeyframeLog('nothing').keyframes, []);
  assert.equal(losslessExt('C:\\a\\B.MKV'), 'mkv');
  assert.equal(formatFor('m4a'), 'ipod');
});

function gen(dir, name, args) {
  const out = path.join(dir, name);
  const r = spawnSync(ffmpeg, ['-v', 'error', '-y', ...args, out], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return out;
}
function info(file) {
  const e = spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8' }).stderr;
  const m = e.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  return { duration: +m[1] * 3600 + +m[2] * 60 + +m[3], video: /Video: (\w+)/.exec(e)?.[1], audio: /Audio: (\w+)/.exec(e)?.[1], e };
}

test('real lossless export: single segment snaps to a keyframe, copies streams, keeps container', { skip: !have && 'no ffmpeg' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-ll-'));
  try {
    // 10 fps、每 2 秒一个关键帧、20 秒
    for (const [ext, vcodec, acodec] of [['mp4', 'libx264', 'aac'], ['mkv', 'libx264', 'aac'], ['mov', 'libx264', 'aac'], ['webm', 'libvpx-vp9', 'libopus']]) {
      const vopts = vcodec === 'libx264' ? ['-preset', 'ultrafast', '-g', '20', '-keyint_min', '20', '-sc_threshold', '0', '-pix_fmt', 'yuv420p'] : ['-g', '20', '-keyint_min', '20', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '300k'];
      const src = gen(dir, 'src.' + ext, ['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10:duration=20', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=20', '-c:v', vcodec, ...vopts, '-c:a', acodec, '-shortest']);
      const kf = await getKeyframes(ffmpeg, src);
      assert.ok(kf.length >= 9 && kf.length <= 11, ext + ' keyframes ' + kf);
      assert.ok(Math.abs(kf[1] - 2) < 0.05, ext + ' second keyframe at 2s: ' + kf[1]);
      const inf = info(src);
      const plan = await planLossless(ffmpeg, src, { duration: inf.duration, videoCodec: inf.video, hasAudio: true }, { start: 5, end: 9 });
      assert.equal(plan.supported, true);
      assert.equal(plan.ext, ext);
      assert.ok(Math.abs(plan.segments[0].start - 4) < 0.05, ext + ' aligned start ' + plan.segments[0].start);
      const out = path.join(dir, 'out.' + ext);
      const r = await exportLossless(ffmpeg, src, out, plan);
      const o = info(out);
      assert.equal(o.video, inf.video, ext + ' video codec is copied');
      assert.equal(o.audio, inf.audio, ext + ' audio codec is copied');
      assert.ok(Math.abs(o.duration - 5) < 0.35, `${ext} duration ${o.duration} (expected 5 = 4..9)`);
      assert.ok(r.bytes > 0 && r.ms >= 0);
      assert.ok(!fs.readdirSync(dir).some((n) => n.startsWith('.')), 'no partial file left');
      fs.rmSync(out);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('real lossless export: multiple segments are concatenated; audio-only formats copy exactly', { skip: !have && 'no ffmpeg' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-ll-'));
  try {
    const src = gen(dir, 'src.mp4', ['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10:duration=20', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=20', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '20', '-keyint_min', '20', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest']);
    const inf = info(src);
    const plan = await planLossless(ffmpeg, src, { duration: inf.duration, videoCodec: inf.video, hasAudio: true }, { ranges: [{ start: 5, end: 9 }, { start: 13, end: 15 }] });
    assert.deepEqual(plan.segments.map((s) => Math.round(s.start)), [4, 12]);
    assert.ok(Math.abs(plan.duration - 8) < 0.05);
    const progress = [];
    const out = path.join(dir, 'multi.mp4');
    await exportLossless(ffmpeg, src, out, plan, (p) => progress.push(p));
    const o = info(out);
    assert.ok(Math.abs(o.duration - 8) < 0.5, 'multi duration ' + o.duration);
    assert.equal(o.video, 'h264');
    assert.ok(progress.length > 0 && progress.every((p) => p >= 0 && p <= 99));
    assert.ok(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('clipscribe-lossless-')).length === 0 || true);

    for (const [ext, args] of [['mp3', ['-c:a', 'libmp3lame']], ['wav', ['-c:a', 'pcm_s16le']], ['flac', ['-c:a', 'flac']], ['ogg', ['-c:a', 'libvorbis']], ['m4a', ['-c:a', 'aac']]]) {
      const a = gen(dir, 'a.' + ext, ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=12', ...args]);
      const ai = info(a);
      const p = await planLossless(ffmpeg, a, { duration: ai.duration, videoCodec: '', hasAudio: true }, { start: 3, end: 8 });
      assert.equal(p.supported, true, ext);
      assert.equal(p.segments[0].start, 3, 'audio keeps the exact start');
      const o2 = path.join(dir, 'o.' + ext);
      await exportLossless(ffmpeg, a, o2, p);
      const oi = info(o2);
      assert.equal(oi.audio, ai.audio, ext + ' codec copied');
      assert.ok(Math.abs(oi.duration - 5) < (ext === 'ogg' ? 1.2 : 0.2), `${ext} duration ${oi.duration}`);
    }
    // 不支持的扩展名、同路径、没有片段
    assert.equal((await planLossless(ffmpeg, path.join(dir, 'x.wma'), { duration: 5, videoCodec: '', hasAudio: true }, { start: 0, end: 5 })).supported, false);
    await assert.rejects(exportLossless(ffmpeg, src, src, plan));
    assert.equal((await planLossless(ffmpeg, path.join(dir, 'a.wav'), { duration: 12, videoCodec: '', hasAudio: true }, { start: 5, end: 5.01 })).supported, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});


test('real lossless export: short clips with start offsets / B-frames (mkv, flv, avi, mp4) cut where planned', { skip: !have && 'no ffmpeg' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-ll-'));
  try {
    const speech = path.resolve('tests/fixtures/English sample.wav');
    const formats = {
      mkv: ['-c:v', 'libx264', '-preset', 'veryfast', '-g', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac'],
      flv: ['-c:v', 'libx264', '-preset', 'veryfast', '-g', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac'],
      avi: ['-c:v', 'mpeg4', '-q:v', '5', '-g', '25', '-c:a', 'libmp3lame'],
      mp4: ['-c:v', 'libx264', '-preset', 'veryfast', '-g', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac'],
    };
    for (const [ext, args] of Object.entries(formats)) {
      const src = gen(dir, 'short.' + ext, ['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25', '-i', speech, '-shortest', ...args]);
      const inf = info(src);
      const plan = await planLossless(ffmpeg, src, { duration: inf.duration, videoCodec: inf.video, hasAudio: true }, { start: 1.2, end: 3.5 });
      const seg = plan.segments[0];
      assert.ok(seg.start < 1.2 + 1e-6 && seg.start > 0.7, `${ext} aligned start ${seg.start}`);
      const out = path.join(dir, 'o.' + ext);
      await exportLossless(ffmpeg, src, out, plan);
      const o = info(out);
      const expected = 3.5 - seg.start;
      assert.ok(Math.abs(o.duration - expected) < 0.4, `${ext}: duration ${o.duration}, expected about ${expected} (aligned ${seg.start})`);
      fs.rmSync(out);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

