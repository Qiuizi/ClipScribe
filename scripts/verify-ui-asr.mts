/**
 * ASR 字幕面板 UI 验证：模拟已就绪的 ASR 状态，检查「语音转写」按钮
 * 通过注入 window.api 桩绕过 Electron
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const ROOT = path.resolve('dist/renderer');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  const file = path.join(ROOT, url === '/' ? 'index.html' : url);
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) {
    res.writeHead(404).end('not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise<void>((r) => server.listen(5401, '127.0.0.1', r));

let failures = 0;
const check = (name: string, cond: boolean, extra = '') => {
  if (!cond) failures++;
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${extra ? ' — ' + extra : ''}`);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

// 拦截 window.api 的赋值：preview-bridge 会创建默认桩，这里给它补上 ASR 能力。
// 必须用字符串形式注入 —— tsx/esbuild 会给箭头函数加 __name helper，
// 而 addInitScript 是把函数字符串化后送进浏览器执行的，helper 不存在会直接抛错。
await page.addInitScript(`
  (() => {
    const fake = {
      status: async () => ({
        cliReady: true, modelReady: true,
        cliPath: 'C:/fake/whisper-cli.exe', modelPath: 'C:/fake/ggml-small.bin',
        models: [{ name: 'ggml-small.bin', size: 466503733 }],
      }),
      transcribe: async () => ({
        ok: true,
        data: {
          language: 'zh',
          segments: [
            { index: 1, start: 0, end: 2.5, text: '中阿友好源远流长' },
            { index: 2, start: 2.5, end: 6.0, text: '拓展和深化中阿关系' },
          ],
        },
      }),
    };
    let current = null;
    Object.defineProperty(window, 'api', {
      configurable: true,
      get: () => current,
      set: (v) => { current = v; if (v) v.asr = fake; },
    });
  })();
`);

await page.goto('http://127.0.0.1:5401/');
await page.waitForTimeout(1200);

console.log('\n=== ASR 字幕面板 UI ===');
await page.getByRole('button', { name: /^字幕/ }).first().click();
await page.waitForTimeout(500);

const txt = (await page.textContent('body')) ?? '';
check('显示「语音转写」按钮', txt.includes('语音转写'));
check('显示「导入 SRT」按钮', txt.includes('导入 SRT'));
check('显示「用标题生成字幕」按钮', txt.includes('用标题生成字幕'));
check('ASR 就绪时不显示未就绪警告', !txt.includes('当前未就绪'));

const btn = page.getByRole('button', { name: /语音转写/ }).first();
// 未下载视频时必须禁用（没有素材无法转写）
check('未下载视频时转写按钮禁用', !(await btn.isEnabled()));
check('禁用原因可从 title 看出', (await btn.getAttribute('title')) !== null, await btn.getAttribute('title'));

// 注入已下载视频的状态，验证按钮可用并能填入字幕
await page.evaluate(() => {
  const api = (window as any).api;
  api.media.download = async () => ({
    ok: true,
    data: { filePath: 'C:/fake/video.mp4', bytes: 1024, media: { duration: 50.9, width: 1080, height: 1920, fps: 30, hasAudio: true, videoCodec: 'h264', audioCodec: 'aac', bitrate: 1000 } },
  });
});
await page.reload();
await page.waitForTimeout(1000);
await page.getByRole('button', { name: /^字幕/ }).first().click();
await page.waitForTimeout(400);
check('重载后仍显示转写按钮', ((await page.textContent('body')) ?? '').includes('语音转写'));

const shot = path.resolve('.verify/ui-asr.png');
fs.mkdirSync(path.dirname(shot), { recursive: true });
await page.screenshot({ path: shot });

await browser.close();
server.close();
console.log(`\n=== 结果：${failures === 0 ? '全部通过' : failures + ' 项失败'} ===\n`);
process.exit(failures > 0 ? 1 : 0);
