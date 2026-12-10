import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { downloadFile } from '../src/main/core/downloader.ts';

async function fixture(t, respond) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-http-'));
  const server = http.createServer(respond);
  // Some Windows configurations allocate ephemeral ports that Fetch reserves.
  // Use the high range, retrying if another process wins the bind.
  for (;;) {
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(20000 + Math.floor(Math.random() * 29000), '127.0.0.1', () => {
          server.off('error', reject);
          resolve();
        });
      });
      break;
    } catch (error) {
      if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error;
    }
  }
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { file: path.join(dir, 'source.mp4'), url: 'http://127.0.0.1:' + server.address().port + '/movie' };
}

test('an HTTP error keeps the existing complete media intact', async t => {
  const { file, url } = await fixture(t, (_req, res) => { res.writeHead(416); res.end(); });
  fs.writeFileSync(file, 'prior');
  await assert.rejects(downloadFile(url, file), /416/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'prior');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['source.mp4']);
});

test('retry appends the exact remainder and cache reuse requires server validation', async t => {
  const data = 'full-representation';
  let requests = 0;
  const headers = [];
  const { file, url } = await fixture(t, (req, res) => {
    headers.push(req.headers);
    requests++;
    if (requests === 1) {
      res.writeHead(200, { 'Content-Length': data.length, ETag: '"v1"' });
      res.write(data.slice(0, 4));
      // Wait for the client to persist its first bytes before simulating a drop.
      // A fixed 80 ms timer races FFmpeg-backed tests on busy Windows hosts.
      const started = Date.now();
      const check = () => {
        const dir = path.dirname(file);
        const partial = fs.readdirSync(dir).find(name => name.startsWith('source.mp4.') && name.endsWith('.part'));
        if (partial && fs.statSync(path.join(dir, partial), { throwIfNoEntry: false })?.size === 4) {
          res.destroy();
        } else if (Date.now() - started < 5000 && !res.destroyed) {
          setTimeout(check, 10);
        } else if (!res.destroyed) {
          res.destroy();
        }
      };
      setTimeout(check, 10);
    } else if (requests === 2) {
      res.writeHead(206, { 'Content-Range': 'bytes 4-18/19', 'Content-Length': 15, ETag: '"v1"' });
      res.end(data.slice(4));
    } else {
      res.writeHead(304, { ETag: '"v1"' });
      res.end();
    }
  });
  await downloadFile(url, file, { maxRetries: 1 });
  assert.equal(headers[1].range, 'bytes=4-');
  assert.equal(headers[1]['if-range'], '"v1"');
  assert.equal(fs.readFileSync(file, 'utf8'), data);
  assert.equal((await downloadFile(url, file)).skipped, true);
  assert.equal(headers[2]['if-none-match'], '"v1"');
});

test('a stalled stream is aborted, resumed once with Range, and finally reported as stalled', async t => {
  const data = 'abcdefghij';
  const ranges = [];
  const { file, url } = await fixture(t, (req, res) => {
    ranges.push(req.headers.range || '');
    const from = req.headers.range ? Number(/bytes=(\d+)-/.exec(req.headers.range)[1]) : 0;
    const head = { 'content-length': data.length - from, etag: '"v1"', 'accept-ranges': 'bytes' };
    if (from) { head['content-range'] = 'bytes ' + from + '-' + (data.length - 1) + '/' + data.length; res.writeHead(206, head); }
    else res.writeHead(200, head);
    res.write(data.slice(from, from + 4)); // 然后不再出数据
  });
  const t0 = Date.now();
  await assert.rejects(downloadFile(url, file, { stallMs: 300, maxRetries: 1 }), err => err.name === 'DownloadStalledError' && /停滞/.test(err.message));
  assert.ok(Date.now() - t0 < 5000);
  assert.equal(ranges.length, 2);
  assert.equal(ranges[0], '');
  assert.equal(ranges[1], 'bytes=4-');
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), []);
});

test('a stall that recovers on the retry completes with the exact bytes', async t => {
  const data = 'abcdefghij';
  let n = 0;
  const { file, url } = await fixture(t, (req, res) => {
    n++;
    const from = req.headers.range ? Number(/bytes=(\d+)-/.exec(req.headers.range)[1]) : 0;
    const head = { 'content-length': data.length - from, etag: '"v1"', 'accept-ranges': 'bytes' };
    if (from) { head['content-range'] = 'bytes ' + from + '-' + (data.length - 1) + '/' + data.length; res.writeHead(206, head); }
    else res.writeHead(200, head);
    if (n === 1) { res.write(data.slice(0, 4)); return; }
    res.end(data.slice(from));
  });
  const r = await downloadFile(url, file, { stallMs: 300, maxRetries: 1 });
  assert.equal(r.bytes, data.length);
  assert.equal(fs.readFileSync(file, 'utf8'), data);
});
