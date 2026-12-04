import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { detectSilence } from '../src/main/core/silence.ts';
import { getKeyframes } from '../src/main/core/lossless.ts';
import { checkForUpdate } from '../src/main/core/update.ts';

const works = (bin) => spawnSync(bin, ['-version']).status === 0;
const bundled = path.resolve('resources/ffmpeg/ffmpeg.exe');
const ffmpeg = fs.existsSync(bundled) && works(bundled) ? bundled : works('ffmpeg') ? 'ffmpeg' : null;
const skip = ffmpeg ? false : 'ffmpeg not available';

/** 10 秒：0–2 响，2–4 静音，4–7 响，7–7.3 静音（短于 0.5 秒），7.3–8.5 响，8.5–10 静音 */
function makeClip(dir, withVideo) {
  const out = path.join(dir, withVideo ? 'speech.mp4' : 'speech.wav');
  const expr = 'between(t,2,4)+between(t,7,7.3)+gte(t,8.5)';
  const args = ['-loglevel', 'error', '-y'];
  if (withVideo) args.push('-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=10');
  args.push('-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=10', '-af', `volume=0:enable='${expr}'`);
  if (withVideo) args.push('-c:v', 'libx264', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest');
  args.push(out);
  const r = spawnSync(ffmpeg, args, { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return out;
}

test('detectSilence finds the quiet stretches and honours min duration', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-sil-'));
  try {
    const f = makeClip(dir, true);
    const r = await detectSilence(ffmpeg, f, 10, { noiseDb: -35, minDur: 0.5 });
    assert.equal(r.hasAudio, true);
    assert.equal(r.ranges.length, 2, JSON.stringify(r.ranges));
    assert.ok(Math.abs(r.ranges[0].start - 2) < 0.1 && Math.abs(r.ranges[0].end - 4) < 0.1, JSON.stringify(r.ranges[0]));
    assert.ok(Math.abs(r.ranges[1].start - 8.5) < 0.1 && Math.abs(r.ranges[1].end - 10) < 0.1, JSON.stringify(r.ranges[1]));
    const short = await detectSilence(ffmpeg, f, 10, { noiseDb: -35, minDur: 0.2 });
    assert.equal(short.ranges.length, 3, 'a 0.3 s gap shows up when min duration is lowered: ' + JSON.stringify(short.ranges));
    const none = await detectSilence(ffmpeg, f, 10, { noiseDb: -35, minDur: 5 });
    assert.equal(none.ranges.length, 0);
    const kf = await getKeyframes(ffmpeg, f);
    assert.ok(kf.length >= 9 && Math.abs(kf[1] - 1) < 0.05, 'keyframes every second: ' + kf.join(','));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('detectSilence reports a file without audio instead of failing', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-sil-'));
  try {
    const f = path.join(dir, 'video-only.mp4');
    const r = spawnSync(ffmpeg, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=10:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f]);
    assert.equal(r.status, 0);
    const res = await detectSilence(ffmpeg, f, 2, {});
    assert.equal(res.hasAudio, false);
    assert.deepEqual(res.ranges, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('checkForUpdate: newer, current, and every failure mode is silent (null)', async () => {
  const ok = (json) => async () => ({ ok: true, status: 200, json: async () => json });
  const rel = { tag_name: 'v0.6.0', html_url: 'https://github.com/Qiuizi/ClipScribe/releases/tag/v0.6.0' };
  assert.equal((await checkForUpdate('0.5.0', { fetchImpl: ok(rel) }))?.newer, true);
  assert.equal((await checkForUpdate('0.6.0', { fetchImpl: ok(rel) }))?.newer, false);
  assert.equal(await checkForUpdate('0.5.0', { fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({}) }) }), null, 'rate limited');
  assert.equal(await checkForUpdate('0.5.0', { fetchImpl: async () => { throw new Error('ENOTFOUND'); } }), null, 'offline');
  assert.equal(await checkForUpdate('0.5.0', { fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } }) }), null, 'garbage body');
  assert.equal(await checkForUpdate('0.5.0', { fetchImpl: ok({ message: 'Not Found' }) }), null, 'no release yet');
  const hang = (_u, init) => new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))));
  const t0 = Date.now();
  assert.equal(await checkForUpdate('0.5.0', { fetchImpl: hang, timeoutMs: 50 }), null, 'timeout');
  assert.ok(Date.now() - t0 < 2000);
});
