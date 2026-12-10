import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ThumbnailService, clampHeight, clampInterval } from '../src/main/core/thumbnails.ts';

const ffmpeg = path.resolve('resources/ffmpeg/ffmpeg.exe');
const haveFfmpeg = fs.existsSync(ffmpeg);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cs-thumb-'));
const isJpeg = (file) => { const b = fs.readFileSync(file); return b[0] === 0xff && b[1] === 0xd8; };

function makeVideo(dir, name, seconds, audio = true) {
  const out = path.join(dir, name);
  const args = ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=size=320x180:rate=10:duration=${seconds}`];
  if (audio) args.push('-f', 'lavfi', '-i', `sine=frequency=300:duration=${seconds}`);
  args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', ...(audio ? ['-c:a', 'aac', '-shortest'] : ['-an']), out);
  const r = spawnSync(ffmpeg, args, { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return out;
}

test('parameter clamping', () => {
  assert.equal(clampInterval(5), 5);
  assert.equal(clampInterval(0.01), 0.25);
  assert.equal(clampInterval(99999), 600);
  assert.equal(clampHeight(48.4), 48);
  assert.equal(clampHeight(99999), 1080);
  for (const bad of [0, -1, NaN, 'x', undefined, null]) { assert.equal(clampInterval(bad), null); assert.equal(clampHeight(bad), null); }
});

test('returns null for bad input, missing files and non-video files', async () => {
  const dir = tmp();
  try {
    const svc = new ThumbnailService(path.join(dir, 'cache'));
    assert.equal(await svc.getThumbnails(ffmpeg, path.join(dir, 'nope.mp4'), { intervalSec: 1, height: 48 }), null);
    assert.equal(await svc.getThumbnails(ffmpeg, dir, { intervalSec: 1, height: 48 }), null);
    assert.equal(await svc.getThumbnails(ffmpeg, '', { intervalSec: 1, height: 48 }), null);
    assert.equal(await svc.getThumbnails(ffmpeg, 'x.mp4', { intervalSec: 0, height: 48 }), null);
    assert.equal(await svc.getThumbnails(ffmpeg, 'x.mp4', undefined), null);
    const fake = path.join(dir, 'fake.mp4');
    fs.writeFileSync(fake, 'not a video');
    assert.equal(await svc.getThumbnails(ffmpeg, fake, { intervalSec: 1, height: 48 }), null);
    assert.equal(await svc.getFrameAt(ffmpeg, fake, 1, 48), null);
    assert.equal(await svc.getFrameAt(ffmpeg, path.join(dir, 'nope.mp4'), 1, 48), null);
    assert.equal(await svc.getFrameAt(ffmpeg, fake, -1, 48), null);
    assert.equal(await svc.getFrameAt(ffmpeg, fake, 1, 0), null);
    assert.equal(await svc.getThumbnails(path.join(dir, 'no-ffmpeg.exe'), fake, { intervalSec: 1, height: 48 }), null);
    // 失败不留临时文件
    assert.deepEqual(fs.existsSync(svc.cacheDir) ? fs.readdirSync(svc.cacheDir) : [], []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('thumbnails: frames, times, cache by path+mtime, protocol serving', { skip: !haveFfmpeg && 'no bundled ffmpeg' }, async () => {
  const dir = tmp();
  try {
    const video = makeVideo(dir, 'a.mp4', 20);
    const svc = new ThumbnailService(path.join(dir, 'cache'));
    const t = await svc.getThumbnails(ffmpeg, video, { intervalSec: 5, height: 48 });
    assert.ok(t);
    assert.deepEqual(t.times, [0, 5, 10, 15]);
    assert.equal(t.urls.length, 4);
    assert.ok(t.urls.every((u) => /^media:\/\/thumb\/[0-9A-Za-z_-]{43}$/.test(u)));
    // 通过协议取回来是 JPEG
    const res = await svc.serve(new Request(t.urls[1]));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/jpeg');
    const body = Buffer.from(await res.arrayBuffer());
    assert.equal(body[0], 0xff);
    assert.equal(body[1], 0xd8);
    // 令牌不认识、host 不对、路径穿越都是 404
    assert.equal((await svc.serve(new Request('media://thumb/00000000-0000-0000-0000-000000000000'))).status, 404);
    assert.equal((await svc.serve(new Request(t.urls[0].replace('//thumb/', '//local/')))).status, 404);
    assert.equal((await svc.serve(new Request('media://thumb/..%2F..%2Fx'))).status, 404);
    // 命中缓存：不再生成（缓存目录内容和修改时间不变），帧数一致
    const before = fs.readdirSync(svc.cacheDir);
    const t2 = await svc.getThumbnails(ffmpeg, video, { intervalSec: 5, height: 48 });
    assert.deepEqual(fs.readdirSync(svc.cacheDir), before);
    assert.deepEqual(t2.times, t.times);
    assert.deepEqual(t2.urls, t.urls, 'cache hits reuse tokens');
    const head = await svc.serve(new Request(t.urls[1], { method: 'HEAD' }));
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get('content-length')), body.length);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    const anotherProcess = new ThumbnailService(svc.cacheDir);
    assert.equal((await anotherProcess.serve(new Request(t.urls[1]))).status, 404);
    // 参数不同是另一份缓存
    const t3 = await svc.getThumbnails(ffmpeg, video, { intervalSec: 10, height: 48 });
    assert.deepEqual(t3.times, [0, 10]);
    assert.equal(fs.readdirSync(svc.cacheDir).length, before.length + 1);
    // 文件变了（mtime 变）不能用旧缓存
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(video, later, later);
    await svc.getThumbnails(ffmpeg, video, { intervalSec: 5, height: 48 });
    assert.equal(fs.readdirSync(svc.cacheDir).length, before.length + 2);
    // 并发同一请求只生成一次
    const [x, y] = await Promise.all([svc.getThumbnails(ffmpeg, video, { intervalSec: 4, height: 32 }), svc.getThumbnails(ffmpeg, video, { intervalSec: 4, height: 32 })]);
    assert.deepEqual(x.times, y.times);
    // 没有临时目录残留
    assert.ok(fs.readdirSync(svc.cacheDir).every((n) => !n.startsWith('.tmp-')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('getFrameAt returns a cached JPEG at the requested height; no video stream gives null', { skip: !haveFfmpeg && 'no bundled ffmpeg' }, async () => {
  const dir = tmp();
  try {
    const video = makeVideo(dir, 'b.mp4', 10);
    const svc = new ThumbnailService(path.join(dir, 'cache'));
    const u = await svc.getFrameAt(ffmpeg, video, 3.5, 90);
    assert.match(u, /^media:\/\/thumb\//);
    const files = fs.readdirSync(svc.cacheDir);
    assert.equal(files.length, 1);
    const file = path.join(svc.cacheDir, files[0]);
    assert.ok(isJpeg(file));
    const size = spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8' }).stderr.match(/(\d+)x(\d+)/);
    assert.equal(Number(size[2]), 90);
    assert.equal(await svc.getFrameAt(ffmpeg, video, 3.5, 90), u);
    assert.equal(fs.readdirSync(svc.cacheDir).length, 1, 'cache hit');
    // 超出时长的帧：ffmpeg 没产出画面，返回 null
    assert.equal(await svc.getFrameAt(ffmpeg, video, 500, 90), null);
    // 纯音频文件没有视频流
    const wav = path.join(dir, 'a.wav');
    assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=d=2', wav]).status, 0);
    assert.equal(await svc.getThumbnails(ffmpeg, wav, { intervalSec: 1, height: 48 }), null);
    assert.equal(await svc.getFrameAt(ffmpeg, wav, 1, 48), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('LRU prune removes the least recently used entries first and keeps the newest', { skip: !haveFfmpeg && 'no bundled ffmpeg' }, async () => {
  const dir = tmp();
  try {
    const video = makeVideo(dir, 'c.mp4', 10);
    const svc = new ThumbnailService(path.join(dir, 'cache'), { maxBytes: 1 });
    // 上限只有 1 字节：每次生成后，只有这次刚生成的留下
    const firstUrl = await svc.getFrameAt(ffmpeg, video, 1, 48);
    assert.equal(fs.readdirSync(svc.cacheDir).length, 1);
    const first = fs.readdirSync(svc.cacheDir)[0];
    await svc.getFrameAt(ffmpeg, video, 2, 48);
    const left = fs.readdirSync(svc.cacheDir);
    assert.equal(left.length, 1);
    assert.notEqual(left[0], first);
    assert.equal((await svc.serve(new Request(firstUrl))).status, 404);
    // 上限放宽后：先用的先删
    const big = new ThumbnailService(path.join(dir, 'cache2'), { maxBytes: 1_000_000 });
    for (const s of [1, 2, 3]) await big.getFrameAt(ffmpeg, video, s, 48);
    const names = fs.readdirSync(big.cacheDir);
    assert.equal(names.length, 3);
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(path.join(big.cacheDir, names[0]), old, old);
    const total = big.cacheBytes();
    const small = new ThumbnailService(big.cacheDir, { maxBytes: total - 1 });
    await small.prune();
    const after = fs.readdirSync(big.cacheDir);
    assert.equal(after.length, 2);
    assert.ok(!after.includes(names[0]), 'the oldest entry was removed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
