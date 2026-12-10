import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { PeakAccumulator, bucketize, getWaveform, normalizeBuckets } from '../src/main/core/waveform.ts';

const ffmpeg = path.resolve('resources/ffmpeg/ffmpeg.exe');
const haveFfmpeg = fs.existsSync(ffmpeg);
const s16 = (vals) => { const b = Buffer.alloc(vals.length * 2); vals.forEach((v, i) => b.writeInt16LE(v, i * 2)); return b; };

test('bucketize takes the max per bucket and normalises to 0..1', () => {
  assert.deepEqual(bucketize([0, 25, 50, 100], 2), [0.25, 1]);
  assert.deepEqual(bucketize([0, 0, 0, 0], 4), [0, 0, 0, 0]);
  const up = bucketize([10, 20], 5);
  assert.equal(up.length, 5);
  assert.ok(up.every((v) => v >= 0 && v <= 1));
  assert.equal(Math.max(...up), 1);
});

test('PeakAccumulator handles arbitrary chunking, odd bytes and negative samples', () => {
  const samples = [];
  for (let i = 0; i < 1000; i++) samples.push(i < 500 ? 0 : i % 2 ? -16000 : 8000);
  const whole = s16(samples);
  const a = new PeakAccumulator();
  a.push(whole);
  const b = new PeakAccumulator();
  for (let i = 0; i < whole.length; i += 7) b.push(whole.subarray(i, i + 7)); // 每块 7 字节，必然切在采样中间
  const ra = a.result(10);
  const rb = b.result(10);
  assert.deepEqual(rb, ra);
  assert.equal(ra.peaks.length, 10);
  assert.ok(ra.peaks.slice(0, 4).every((v) => v === 0));
  assert.equal(ra.peaks[9], 1);
  assert.equal(ra.duration, 1000 / 8000);
  assert.equal(new PeakAccumulator().result(10), null);
});

test('packed peaks preserve signed saturation and exact bucket boundaries across slabs', () => {
  const blocks = Array.from({ length: 4150 }, (_, i) => (i * 77) % 32000);
  blocks[4096] = 32768;
  const sampleCount = blocks.length * 100 - 57;
  const pcm = Buffer.alloc(sampleCount * 2 + 1);
  blocks.forEach((peak, i) => pcm.writeInt16LE(-peak, i * 200));
  const acc = new PeakAccumulator();
  for (let offset = 0; offset < pcm.length; offset += 8191) {
    acc.push(pcm.subarray(offset, offset + 8191));
    acc.push(Buffer.alloc(0));
  }
  assert.deepEqual(acc.result(4096), { peaks: bucketize(blocks, 4096), duration: sampleCount / 8000 });
});

test('normalizeBuckets validates and caps the bucket count', () => {
  assert.equal(normalizeBuckets(200), 200);
  assert.equal(normalizeBuckets(200.9), 200);
  assert.equal(normalizeBuckets(1e9), 4096);
  for (const bad of [0, -3, NaN, 'abc', undefined, null]) assert.equal(normalizeBuckets(bad), null);
});

test('getWaveform returns null for missing files, bad input and non-media files', async () => {
  assert.equal(await getWaveform(ffmpeg, path.join(os.tmpdir(), 'clipscribe-no-such-file.wav'), 100), null);
  assert.equal(await getWaveform(ffmpeg, '', 100), null);
  assert.equal(await getWaveform(ffmpeg, os.tmpdir(), 100), null);
  assert.equal(await getWaveform('', 'x.wav', 100), null);
  const tdir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-wave-'));
  after(() => fs.rmSync(tdir, { recursive: true, force: true }));
  const txt = path.join(tdir, 'fake.wav');
  fs.writeFileSync(txt, 'this is not audio');
  assert.equal(await getWaveform(ffmpeg, txt, 100), null);
  assert.equal(await getWaveform(path.join(os.tmpdir(), 'no-ffmpeg.exe'), txt, 100), null);
  assert.equal(await getWaveform(ffmpeg, txt, 0), null);
});

test('getWaveform decodes real audio, caches by path+mtime, and null for a video without audio', { skip: !haveFfmpeg && 'no bundled ffmpeg' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-wave-'));
  try {
    const wav = path.join(dir, 'half.wav');
    // 前 2 秒静音，后 2 秒 440Hz 正弦波
    const r = spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'aevalsrc=if(lt(t\\,2)\\,0\\,0.8*sin(2*PI*440*t)):d=4:s=44100', wav], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const w = await getWaveform(ffmpeg, wav, 40);
    assert.ok(w);
    assert.equal(w.peaks.length, 40);
    assert.ok(Math.abs(w.duration - 4) < 0.05, 'duration ' + w.duration);
    assert.ok(w.peaks.slice(0, 18).every((v) => v < 0.02), 'first half is silent');
    assert.ok(w.peaks.slice(22).every((v) => v > 0.9), 'second half is loud');
    assert.ok(w.peaks.every((v) => v >= 0 && v <= 1));
    assert.equal(await getWaveform(ffmpeg, wav, 40), w, 'second call hits the cache');
    assert.notEqual(await getWaveform(ffmpeg, wav, 41), w, 'different bucket count is a different entry');
    // 文件变了（mtime 变）就不能用旧缓存
    fs.writeFileSync(wav, fs.readFileSync(wav));
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(wav, later, later);
    assert.notEqual(await getWaveform(ffmpeg, wav, 40), w);

    const mp4 = path.join(dir, 'silent.mp4');
    const v = spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=1:r=10', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', mp4], { encoding: 'utf8' });
    if (v.status === 0) assert.equal(await getWaveform(ffmpeg, mp4, 40), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
