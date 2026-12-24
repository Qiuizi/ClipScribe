/**
 * v4.0 预览即成片验收（浏览器演示后端，无需 Tauri）：
 * - 默认单轨工程显示演示场景
 * - 添加 B-roll / 画中画后，PreviewPlan 驱动多轨演示合成层
 * - 撤销 / 重做后预览层跟随 revision 刷新
 * - 900px 无横向溢出、无控制台错误
 */
const { chromium } = require('playwright-core');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..', 'dist', 'renderer');
const SHOTS = path.resolve(__dirname, '..', 'docs', 'design', 'screenshots', 'v4-ui');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

if (!fs.existsSync(path.join(ROOT, 'index.html'))) {
  console.error('renderer build missing:', ROOT);
  process.exit(2);
}

const executablePath = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean).find((candidate) => fs.existsSync(candidate));

let failures = 0;
const check = (name, cond, extra = '') => {
  if (!cond) failures++;
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${extra ? ' — ' + extra : ''}`);
};

async function main() {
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
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', (error) => errors.push('pageerror: ' + error.message));
  fs.mkdirSync(SHOTS, { recursive: true });

  try {
    console.log('\n=== 4.0 默认单轨演示画面 ===');
    await page.goto(base);
    await page.locator('.cs-workspace.is-script').waitFor();
    const frame = page.locator('.cs-preview-frame').first();
    await frame.waitFor();
    await page.waitForTimeout(500);
    check('默认预览为演示场景', (await frame.getAttribute('data-preview-mode')) === 'demo-scene');
    check('默认无多轨合成徽标', (await page.locator('.cs-preview-mode-chip').count()) === 0);

    console.log('\n=== 4.0 剪辑台添加 B-roll → 多轨合成预览 ===');
    await page.locator('.cs-top-tabs').getByRole('button', { name: '剪辑台' }).click();
    await page.locator('.cs-workspace.is-stage').waitFor();
    const toolbar = page.locator('.cs-timeline-toolbar');
    await toolbar.waitFor();
    await toolbar.getByRole('button', { name: /加 B-roll/ }).click();
    await page.waitForTimeout(600);
    const stageFrame = page.locator('.cs-program-monitor .cs-preview-frame').first();
    await stageFrame.waitFor();
    check('添加 B-roll 后进入多轨合成预览', (await stageFrame.getAttribute('data-preview-mode')) === 'demo-multitrack');
    check('预览显示多轨合成徽标', (await page.locator('.cs-preview-mode-chip').first().innerText()).includes('多轨合成预览'));
    check('演示合成层出现 B-roll 画面', (await page.locator('.cs-demo-broll').count()) >= 1);
    check('预览计划报告 2 层视频', (await stageFrame.getAttribute('data-preview-layers')) === '2', `${await stageFrame.getAttribute('data-preview-layers')}`);
    check('字幕仍在合成画面中', (await page.locator('.cs-program-monitor [data-caption-overlay]').count()) >= 1);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, '01-preview-broll.png') });

    console.log('\n=== 4.0 添加画中画 → 叠加层 ===');
    await toolbar.getByRole('button', { name: /画中画/ }).click();
    await page.waitForTimeout(700);
    check('出现画中画合成层', (await page.locator('.cs-demo-pip[data-preview-layer="pip"]').count()) >= 1);
    check('画中画层位于画框内部', await page.locator('.cs-demo-pip').first().isVisible());
    check('多轨层数增加到 3', (await stageFrame.getAttribute('data-preview-layers')) === '3', `${await stageFrame.getAttribute('data-preview-layers')}`);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, '02-preview-pip.png') });

    console.log('\n=== 4.0 撤销 / 重做后预览层跟随 revision 刷新 ===');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(600);
    check('撤销后画中画合成层消失', (await page.locator('.cs-demo-pip').count()) === 0);
    check('撤销后 B-roll 合成层保留', (await page.locator('.cs-demo-broll').count()) >= 1);
    await page.keyboard.press('Control+y');
    await page.waitForTimeout(600);
    check('重做后画中画合成层恢复', (await page.locator('.cs-demo-pip').count()) >= 1);

    console.log('\n=== 4.0 900px 窄屏无溢出 ===');
    await page.setViewportSize({ width: 900, height: 800 });
    await page.waitForTimeout(400);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check('900px 无横向溢出', overflow <= 0, `overflow=${overflow}`);

    console.log('\n=== 4.0 控制台错误 ===');
    check('无控制台错误', errors.length === 0, JSON.stringify(errors));
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\n=== 预览即成片验收${failures === 0 ? '全部通过' : `失败 ${failures} 项`} ===`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});