
/** Compare the current media core with an unchanged ClipScribe checkout:
 * node --expose-gc --import tsx scripts/bench-media-pipeline.mts <baseline-checkout>
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PeakAccumulator, getWaveform } from '../src/main/core/waveform.ts';
import { ThumbnailService } from '../src/main/core/thumbnails.ts';

const baseline = process.argv[2];
if (!baseline || !global.gc) throw new Error('Usage: node --expose-gc --import tsx scripts/bench-media-pipeline.mts <baseline-worktree>');
const oldWave = await import(pathToFileURL(path.join(path.resolve(baseline), 'src/main/core/waveform.ts')).href);
const oldThumb = await import(pathToFileURL(path.join(path.resolve(baseline), 'src/main/core/thumbnails.ts')).href);
const ffmpeg = path.resolve('resources/ffmpeg', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');

function median(xs: number[]) { return xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)]; }
const mediaMs = (m: number) => Math.round(m * 100) / 100;
const totalSamples = 3600 * 8_000;
const pcm = Buffer.alloc(65_535);
for (let i = 0; i + 1 < pcm.length; i += 2) pcm.writeInt16LE((i * 1327) % 65536 - 32768, i);

function wave(ctor: typeof PeakAccumulator, bytes: number) {
  global.gc!();
  const before = process.memoryUsage();
  const a = new ctor();
  const start = performance.now();
  for (let i = 0; i < bytes; i += pcm.length) a.push(pcm.subarray(0, Math.min(pcm.length, bytes - i)));
  const out = a.result(4096);
  const elapsed = performance.now() - start;
  global.gc!();
  const after = process.memoryUsage();
  assert.equal(a.samples, bytes / 2);
  return {
    elapsed,
    heapKiB: (after.heapUsed - before.heapUsed) / 1024,
    buffersKiB: (after.arrayBuffers - before.arrayBuffers) / 1024,
    retainedKiB: (after.heapUsed + after.arrayBuffers - before.heapUsed - before.arrayBuffers) / 1024,
    result: out,
  };
}

const versions = [
  { name: 'baseline', wave: oldWave.PeakAccumulator, real: oldWave.getWaveform, thumb: oldThumb.ThumbnailService },
  { name: 'current', wave: PeakAccumulator, real: getWaveform, thumb: ThumbnailService },
];
const stats = Object.fromEntries(versions.map((v) => [v.name, { cpu: [] as number[], bytes: [] as number[], heaps: [] as number[], buffers: [] as number[], decode: [] as number[], delay: [] as number[], prune: [] as number[] }]));
for (const v of versions) wave(v.wave, totalSamples * 2);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-bench-media-'));
try {
  const wav = path.join(dir, 'identical.wav');
  const gen = spawnSync(ffmpeg, ['-v','error','-y','-f','lavfi','-i','sine=f=440:d=180:r=48000', wav], {encoding:'utf8'});
  assert.equal(gen.status, 0, gen.stderr);
  const cache = path.join(dir, 'thumbnail-cache');
  const fakeInput = path.join(dir, 'cache-hit-input.mp4');
  fs.writeFileSync(fakeInput, 'The warm cache path is independent of the source bytes.');
  const {createHash} = await import('node:crypto');
  const inputStat = fs.statSync(fakeInput);
  const cacheKey = createHash('sha1').update(fakeInput + '|' + inputStat.mtimeMs + '|' + inputStat.size + '|t|1|48').digest('hex').slice(0,24);
  const cachedFrames = path.join(cache, cacheKey);
  fs.mkdirSync(cachedFrames, { recursive: true });
  fs.writeFileSync(path.join(cachedFrames,'.done'), '');
  for (let i = 1; i <= 1000; i++) fs.writeFileSync(path.join(cachedFrames, 'f' + String(i).padStart(5,'0') + '.jpg'), Buffer.from([255,216,255,217]));
  for (let i = 1; i <= 3000; i++) fs.writeFileSync(path.join(cache, 'other-' + i + '.jpg'), '');
  for (let round = 0; round < 5; round++) {
    let waveformA, decodedA;
    // Alternate pair order to reduce warm-up / boost / cache effects.
    for (const v of (round % 2 ? [...versions].reverse() : versions)) {
      const r = wave(v.wave, totalSamples * 2);
      if (waveformA) assert.deepEqual(r.result, waveformA); else waveformA = r.result;
      stats[v.name].cpu.push(r.elapsed);
      stats[v.name].bytes.push(r.retainedKiB);
      stats[v.name].heaps.push(r.heapKiB);
      stats[v.name].buffers.push(r.buffersKiB);
      const decStart = performance.now();
      const dec = await v.real(ffmpeg, wav, 4096, { noCache: true });
      stats[v.name].decode.push(performance.now() - decStart);
      assert.ok(dec);
      if (decodedA) assert.deepEqual(dec, decodedA); else decodedA = dec;
      const sample = new v.thumb(cache);
      const sweepStart = performance.now();
      const mainLoop = new Promise<number>((resolve) => setImmediate(() => resolve(performance.now() - sweepStart)));
      await sample.prune();
      stats[v.name].prune.push(performance.now() - sweepStart);
      stats[v.name].delay.push(await mainLoop);
    }
  }
  for (const v of versions) {
    const instance = new v.thumb(cache);
    const seen = new Set();
    for (let repeat = 0; repeat < 30; repeat++) {
      const result = await instance.getThumbnails(ffmpeg, fakeInput, { intervalSec: 1, height: 48 });
      assert.equal(result?.urls.length, 1000);
      for (const url of result.urls) seen.add(url);
    }
    const s = stats[v.name];
    console.log(JSON.stringify({ build:v.name, wave1HourPeakMs:mediaMs(median(s.cpu)), wave1HourRetainedKiB:Math.round(median(s.bytes)), wave1HourHeapKiB:Math.round(median(s.heaps)), wave1HourArrayBuffersKiB:Math.round(median(s.buffers)), waveFfmpeg3MinutesMs:mediaMs(median(s.decode)), thumbnailPruneTotalMs:mediaMs(median(s.prune)), thumbnailSetImmediateDelayMs:mediaMs(median(s.delay)), thumbnailUrlCount30Reloads:seen.size }));
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
