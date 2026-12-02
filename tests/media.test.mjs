import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { MediaLibrary } from '../src/main/core/media-library.ts';
import { createFfmpegProgressParser, probeMedia, renderAudio, renderClip } from '../src/main/core/ffmpeg.ts';
import { clampClipRange, computeMarkIn, computeMarkOut, useApp } from '../src/renderer/store.ts';

function resolveFfmpeg() {
  const bundled = path.resolve('resources/ffmpeg/ffmpeg.exe');
  if (spawnSync(bundled, ['-version'], { encoding: 'utf8' }).status === 0) return bundled;
  if (spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).status === 0) return 'ffmpeg';
  return bundled;
}

const ffmpeg = resolveFfmpeg();
function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('preview streams suffix and clipped ranges, rejects invalid ranges and unknown media', async t => {
  const file = path.join(temporary(t), 'local.wav');
  fs.writeFileSync(file, '0123456789');
  const lib = new MediaLibrary();
  const url = lib.add(file);
  const request = range => lib.serve(new Request(url, { headers: { Range: range } }));
  const suffix = await request('bytes=-3');
  assert.equal(suffix.status, 206);
  assert.equal(await suffix.text(), '789');
  const tail = await request('bytes=8-90');
  assert.equal(tail.headers.get('Content-Range'), 'bytes 8-9/10');
  assert.equal(await tail.text(), '89');
  assert.equal((await request('bytes=10-')).status, 416);
  assert.equal((await request('bytes=-0')).status, 416);
  assert.equal((await lib.serve(new Request('media://local/unknown'))).status, 404);
});

test('changing source clears previous draft, preview and clip together', () => {
  const s = useApp.getState();
  s.replaceSource(null, 'A', 'a');
  s.setSubtitles([{ index: 1, start: 0, end: 1, text: 'old' }]);
  s.setOutput('old.mp4', 'old-url');
  s.setClip({ speed: 2 });
  s.replaceSource(null, 'B', 'b');
  assert.deepEqual(useApp.getState().subtitles, []);
  assert.equal(useApp.getState().sourcePath, 'B');
  assert.equal(useApp.getState().clip.speed, 1);
  assert.equal(useApp.getState().outputUrl, null);
});

test('FFmpeg renders a muted, blurred, 0.25x clip with timed subtitles', async t => {
  const dir = temporary(t);
  const source = path.join(dir, 'source.mp4');
  const target = path.join(dir, 'edited.mp4');
  execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=blue:s=160x96:r=20',
    '-f', 'lavfi', '-i', 'sine=f=440:r=16000', '-t', '2', '-c:v', 'libx264', '-c:a', 'aac', source]);
  const result = await renderClip(ffmpeg, source, target, { start: 0.5, end: 1.5,
    aspect: 'square', blurredBackground: true, speed: 0.25, volume: 0, quality: 'low',
    subtitles: [{ index: 1, start: 1, end: 1.4, text: 'CAPTION' }] });
  assert.ok(result.bytes > 0);
  const media = await probeMedia(ffmpeg, target);
  assert.equal(media.width, 1080);
  assert.ok(Math.abs(media.duration - 4) < 0.3, String(media.duration));
  const pcm = execFileSync(ffmpeg, ['-loglevel', 'error', '-i', target, '-vn', '-f', 's16le', 'pipe:1']);
  assert.ok(pcm.length && pcm.every(byte => byte === 0), 'nonzero audio in muted export');
  function brightPixels(time) {
    const rgb = execFileSync(ffmpeg, ['-loglevel', 'error', '-ss', time, '-i', target, '-frames:v', '1',
      '-vf', 'scale=270:270', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
    let bright = 0;
    for (let i = 0; i < rgb.length; i += 3) if (rgb[i] > 150 && rgb[i + 1] > 150) bright++;
    return bright;
  }
  assert.equal(brightPixels('0.7'), 0);
  assert.ok(brightPixels('2.5') > 10, 'caption missing on the retimed timeline');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['edited.mp4', 'source.mp4']);
  await assert.rejects(renderClip(ffmpeg, source, source, { aspect: 'origin' }));
  const prior = fs.readFileSync(target);
  await assert.rejects(renderClip(ffmpeg, source, target, { aspect: 'origin', start: 2, end: 1 }));
  assert.deepEqual(fs.readFileSync(target), prior);
});

test('invalid local recording fails during import', async t => {
  const file = path.join(temporary(t), 'broken.wav');
  fs.writeFileSync(file, 'invalid');
  await assert.rejects(probeMedia(ffmpeg, file));
});

test('10-26s at 2x speed exports ~8s MP4, MP3, M4A, WAV with synced subtitles at 1-2s', async t => {
  const dir = temporary(t);
  const src60 = path.join(dir, 'source60.mp4');
  execFileSync(ffmpeg, [
    '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=blue:s=320x240:r=20',
    '-f', 'lavfi', '-i', 'sine=f=440:r=48000',
    '-t', '60', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', src60,
  ]);

  const clipOpts = {
    start: 10,
    end: 26,
    aspect: 'square',
    blurredBackground: false,
    speed: 2,
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    quality: 'low',
    subtitles: [{ index: 1, start: 12, end: 14, text: 'SYNCED' }],
  };

  const mp4 = path.join(dir, 'clip.mp4');
  const mp4Res = await renderClip(ffmpeg, src60, mp4, clipOpts);
  assert.ok(mp4Res.bytes > 0);
  const mp4Info = await probeMedia(ffmpeg, mp4);
  assert.equal(mp4Info.videoCodec, 'h264');
  assert.equal(mp4Info.audioCodec, 'aac');
  assert.ok(Math.abs(mp4Info.duration - 8) < 0.35, `unexpected MP4 duration: ${mp4Info.duration}`);

  function brightPixels(file, time) {
    const rgb = execFileSync(ffmpeg, [
      '-loglevel', 'error', '-ss', time, '-i', file, '-frames:v', '1',
      '-vf', 'scale=270:270', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
    ]);
    let bright = 0;
    for (let i = 0; i < rgb.length; i += 3) if (rgb[i] > 150 && rgb[i + 1] > 150) bright++;
    return bright;
  }
  assert.equal(brightPixels(mp4, '0.4'), 0);
  assert.ok(brightPixels(mp4, '1.5') > 10, 'subtitle missing at retimed 1.5s');
  assert.equal(brightPixels(mp4, '2.6'), 0);

  for (const [preset, expectedCodec] of [['mp3', 'mp3'], ['m4a', 'aac'], ['wav', 'pcm_s16le']]) {
    const out = path.join(dir, `clip.${preset}`);
    const res = await renderAudio(ffmpeg, src60, out, preset, clipOpts);
    assert.ok(res.bytes > 0);
    const info = await probeMedia(ffmpeg, out);
    assert.equal(info.videoCodec, '', `${preset} should not contain video`);
    assert.equal(info.hasAudio, true);
    assert.equal(info.audioCodec, expectedCodec);
    assert.ok(Math.abs(info.duration - 8) < 0.35, `unexpected ${preset} duration: ${info.duration}`);
    const pcm = execFileSync(ffmpeg, ['-loglevel', 'error', '-i', out, '-f', 's16le', 'pipe:1']);
    assert.ok(pcm.length > 10000, `${preset} failed PCM decode`);
  }
});

test('pure audio clip, silent video vs zero-volume audio, and cover-art audio probing', async t => {
  const dir = temporary(t);
  const audioSrc = path.join(dir, 'voice.wav');
  execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=f=520:r=48000', '-t', '10', audioSrc]);

  const audioMp3 = path.join(dir, 'voice.mp3');
  await renderAudio(ffmpeg, audioSrc, audioMp3, 'mp3', { aspect: 'origin', start: 2, end: 8, speed: 2, volume: 0.8, quality: 'low' });
  const mp3Info = await probeMedia(ffmpeg, audioMp3);
  assert.equal(mp3Info.videoCodec, '');
  assert.equal(mp3Info.hasAudio, true);
  assert.ok(Math.abs(mp3Info.duration - 3) < 0.35, String(mp3Info.duration));

  // 带封面的 MP3 不应被误判为有视频轨
  const coverJpg = path.join(dir, 'cover.jpg');
  const coverMp3 = path.join(dir, 'with-cover.mp3');
  execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=red:s=64x64', '-frames:v', '1', coverJpg]);
  execFileSync(ffmpeg, [
    '-loglevel', 'error', '-i', audioMp3, '-i', coverJpg,
    '-map', '0:0', '-map', '1:0', '-c', 'copy', '-id3v2_version', '3', '-metadata:s:v', 'title=Album cover', coverMp3,
  ]);
  const coverInfo = await probeMedia(ffmpeg, coverMp3);
  assert.equal(coverInfo.videoCodec, '');
  assert.equal(coverInfo.hasAudio, true);

  // 有音轨但导出音量为 0：允许导出静音音频
  const mutedWav = path.join(dir, 'muted.wav');
  await renderAudio(ffmpeg, audioSrc, mutedWav, 'wav', { aspect: 'origin', start: 0, end: 2, speed: 2, volume: 0 });
  const pcm = execFileSync(ffmpeg, ['-loglevel', 'error', '-i', mutedWav, '-f', 's16le', 'pipe:1']);
  assert.ok(pcm.length > 0 && pcm.every(b => b === 0), 'nonzero sample in zero-volume audio export');

  // 无音轨视频：视频可导出，音频导出拒绝并保留既有目标文件
  const silentMp4 = path.join(dir, 'silent.mp4');
  execFileSync(ffmpeg, [
    '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=green:s=160x96:r=15',
    '-t', '2', '-c:v', 'libx264', silentMp4,
  ]);
  const silentVideoOut = path.join(dir, 'silent_out.mp4');
  await renderClip(ffmpeg, silentMp4, silentVideoOut, { aspect: 'origin', start: 0, end: 1, quality: 'low' });
  const silentOutInfo = await probeMedia(ffmpeg, silentVideoOut);
  assert.equal(silentOutInfo.videoCodec, 'h264');
  assert.equal(silentOutInfo.hasAudio, false);

  const sentinel = Buffer.from('keep-intact');
  const protectedWav = path.join(dir, 'protected.wav');
  fs.writeFileSync(protectedWav, sentinel);
  await assert.rejects(renderAudio(ffmpeg, silentMp4, protectedWav, 'wav', { aspect: 'origin' }), /没有音频轨道/);
  assert.deepEqual(fs.readFileSync(protectedWav), sentinel);
});

test('FFmpeg progress parser handles arbitrary chunk splits and invalid negative timestamps', () => {
  const events = [];
  const parser = createFfmpegProgressParser(8, (pct, sec) => events.push({ pct: Math.round(pct), sec }));
  const stream = [
    'out_time_us=-9223372036854775807\nprogress=continue\n',
    'out_time_us=2000000\nprogress=continue\n',
    'out_time_us=8000000\nprogress=end',
  ].join('');
  // 故意按 5 字符任意切块
  for (let i = 0; i < stream.length; i += 5) parser.push(stream.slice(i, i + 5));
  parser.flush();
  assert.deepEqual(events, [
    { pct: 25, sec: 2 },
    { pct: 99, sec: 8 },
  ]);
});

test('clip range clamping, I/O mark helpers, and output preview mode transitions', () => {
  assert.deepEqual(clampClipRange(-5, 90, 60), { start: 0, end: 60 });
  assert.deepEqual(computeMarkIn(10, 26, 60), { start: 10, end: 26 });
  assert.deepEqual(computeMarkIn(30, 26, 60), { start: 30, end: 60 });
  assert.deepEqual(computeMarkOut(20, 10, 60), { start: 10, end: 20 });
  assert.deepEqual(computeMarkOut(5, 10, 60), { start: 0, end: 5 });

  const s = useApp.getState();
  s.replaceSource(null, 'src.mp4', 'media://local/1', {
    duration: 60, width: 1080, height: 1920, fps: 30, hasAudio: true, videoCodec: 'h264', audioCodec: 'aac', bitrate: 1000,
  });
  assert.equal(useApp.getState().previewMode, 'source');
  assert.deepEqual([useApp.getState().clip.start, useApp.getState().clip.end], [0, 60]);
  s.setOutput('out.mp4', 'media://local/2', {
    duration: 8, width: 1080, height: 1920, fps: 30, hasAudio: true, videoCodec: 'h264', audioCodec: 'aac', bitrate: 1000,
  });
  assert.equal(useApp.getState().previewMode, 'output');
  s.setPreviewMode('source');
  assert.equal(useApp.getState().previewMode, 'source');
});

test('multi-segment export concatenates ranges in order with remapped subtitles (MP4 and MP3)', async t => {
  const dir = temporary(t);
  const src = path.join(dir, 'source30.mp4');
  execFileSync(ffmpeg, [
    '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=blue:s=320x240:r=20',
    '-f', 'lavfi', '-i', 'sine=f=440:r=48000',
    '-t', '30', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', src,
  ]);
  // 删掉中间一段、把最后一段挪到最前：20-24 + 0-5 + 10-12 = 11 秒
  const ranges = [{ start: 20, end: 24 }, { start: 0, end: 5 }, { start: 10, end: 12 }];
  const opts = {
    ranges,
    aspect: 'origin',
    speed: 1,
    volume: 1,
    quality: 'low',
    subtitles: [{ index: 1, start: 1, end: 2, text: 'MOVED' }],
  };
  const mp4 = path.join(dir, 'multi.mp4');
  await renderClip(ffmpeg, src, mp4, opts);
  const info = await probeMedia(ffmpeg, mp4);
  assert.ok(Math.abs(info.duration - 11) < 0.35, `unexpected multi-segment duration: ${info.duration}`);
  assert.equal(info.audioCodec, 'aac');
  function bright(file, time) {
    const rgb = execFileSync(ffmpeg, ['-loglevel', 'error', '-ss', time, '-i', file, '-frames:v', '1', '-vf', 'scale=160:120', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
    let c = 0;
    for (let i = 0; i < rgb.length; i += 3) if (rgb[i] > 150 && rgb[i + 1] > 150) c++;
    return c;
  }
  // 原片 1-2 秒的字幕在成片里落在 4+1=5 到 6 秒
  assert.equal(bright(mp4, '2.0'), 0);
  assert.ok(bright(mp4, '5.5') > 5, 'remapped subtitle missing at 5.5s');
  const mp3 = path.join(dir, 'multi.mp3');
  await renderAudio(ffmpeg, src, mp3, 'mp3', opts);
  const a = await probeMedia(ffmpeg, mp3);
  assert.ok(Math.abs(a.duration - 11) < 0.35, `unexpected multi-segment audio duration: ${a.duration}`);
});
