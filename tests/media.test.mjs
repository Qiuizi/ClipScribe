import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { MediaLibrary } from '../src/main/core/media-library.ts';
import { probeMedia, renderClip } from '../src/main/core/ffmpeg.ts';
import { useApp } from '../src/renderer/store.ts';

const ffmpeg = path.resolve('resources/ffmpeg/ffmpeg.exe');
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
