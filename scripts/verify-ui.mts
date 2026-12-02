/**
 * UI 冒烟验证：用系统 Chrome 打开渲染层产物，检查关键 DOM 与样式是否落地
 * 无需 Electron 二进制
 *
 * 注意：ES module 在 file:// 下会被浏览器 CORS 策略拦截，
 * 因此这里用本地静态服务器提供产物（与 Electron loadFile 的渲染效果一致）。
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const ROOT = path.resolve('dist/renderer');

if (!fs.existsSync(path.join(ROOT, 'index.html'))) {
  console.error('renderer build missing:', ROOT);
  process.exit(2);
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  const file = path.join(ROOT, url === '/' ? 'index.html' : url);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end('not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise<void>((r) => server.listen(5399, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:5399/';

let failures = 0;
const check = (name: string, cond: boolean, extra = '') => {
  if (!cond) failures++;
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${extra ? ' — ' + extra : ''}`);
};

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

const errors: string[] = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

await page.goto(BASE);
await page.waitForTimeout(1200);

console.log('\n=== UI 冒烟 ===');
check('页面标题', (await page.title()) === 'ClipScribe', await page.title());

const text = await page.textContent('body') ?? '';
check('应用名渲染', text.includes('ClipScribe'));
check('链接输入框存在', (await page.locator('input[placeholder*="抖音链接"]').count()) > 0);
check('导入按钮存在', (await page.getByRole('button', { name: '导入', exact: true }).count()) > 0);
check('时间轴区域存在', (await page.getByTestId('timeline-track').count()) > 0);
check('统一导出按钮存在', (await page.getByRole('button', { name: '导出…', exact: true }).count()) > 0);
check('剪辑面板存在', text.includes('剪辑'));
check('AI 面板存在', text.includes('AI 助手'));
check('空状态引导', text.includes('打开音视频或粘贴抖音链接'));

// 样式落地检查
const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
check('暗色主题背景', bg === 'rgb(11, 13, 18)', bg);

const fontSize = await page.evaluate(() => getComputedStyle(document.body).fontSize);
check('基础字号 14px', fontSize === '14px', fontSize);

// 三栏布局
const cols = await page.evaluate(() => {
  const el = document.querySelector('section');
  return el ? getComputedStyle(el.parentElement as Element).gridTemplateColumns : '';
});
check('三栏网格布局', cols.split(' ').length === 3, cols);

// 交互：点击"设置"应打开弹窗
await page.getByRole('button', { name: /设置/ }).first().click();
await page.waitForTimeout(500);
const dialogText = (await page.textContent('body')) ?? '';
check('设置弹窗打开', dialogText.includes('DeepSeek API') && dialogText.includes('浏览器引擎'));
check('设置弹窗含 API Key 输入', (await page.locator('input[type="password"]').count()) > 0);

// 关闭
await page.keyboard.press('Escape');
await page.waitForTimeout(400);
check('Esc 关闭弹窗', !((await page.textContent('body')) ?? '').includes('浏览器引擎'));

// 交互：点击"AI 助手"tab 切换到对话
await page.getByRole('button', { name: /对话/ }).first().click();
await page.waitForTimeout(300);
check('切换到对话面板', ((await page.textContent('body')) ?? '').includes('让 DeepSeek 基于当前视频给出建议'));

// 交互：切换到字幕 tab（字幕样式区块仅在有字幕时渲染）
await page.getByRole('button', { name: /^字幕/ }).first().click();
await page.waitForTimeout(300);
const subsText = (await page.textContent('body')) ?? '';
check('切换到字幕面板', subsText.includes('导入 SRT') && subsText.includes('语音转写'));
check('空字幕提示', subsText.includes('导入 SRT 字幕，或用本地语音转写生成'));

// 交互：切换到任务 tab
await page.getByRole('button', { name: /^任务/ }).first().click();
await page.waitForTimeout(300);
check('切换到任务面板', ((await page.textContent('body')) ?? '').includes('暂无任务'));

// 截图
const shot = path.resolve('.verify/ui-smoke.png');
fs.mkdirSync(path.dirname(shot), { recursive: true });
await page.screenshot({ path: shot, fullPage: false });
console.log(`\n  截图: ${shot}`);

check('无控制台错误', errors.length === 0, errors.slice(0, 3).join(' | '));

await browser.close();
server.close();
console.log(`\n=== 结果：${failures === 0 ? '全部通过' : failures + ' 项失败'} ===\n`);
process.exit(failures > 0 ? 1 : 0);
