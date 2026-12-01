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
      setTimeout(() => res.destroy(), 80);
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
