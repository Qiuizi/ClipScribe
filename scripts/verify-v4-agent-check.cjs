/**
 * v4.0 Agent 审片自检验收（浏览器演示后端，无需 Tauri）：
 * - 审片自检卡片可见并运行
 * - 报告命中字幕溢出与响度偏差，并可一键转为变更单
 * - 应用变更单后重新审片，响度建议消失
 * - 截图归档到 docs/design/screenshots/v4-ui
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
    console.log('\n=== 4.0 审片自检卡片 ===');
    await page.goto(base);
    await page.locator('.cs-workspace.is-script').waitFor();
    const qa = page.locator('.cs-qa-card').first();
    await qa.waitFor();
    check('审片自检卡片可见', await qa.isVisible());
    check('初始状态为待检查', (await qa.getAttribute('data-qa-state')) === 'idle');
    await qa.getByRole('button', { name: /运行审片自检/ }).click();
    await page.waitForFunction(() => {
      const el = document.querySelector('.cs-qa-card');
      return el && ['issues', 'passed'].includes(el.getAttribute('data-qa-state') || '');
    });
    check('审片完成并给出结论', (await qa.getAttribute('data-qa-state')) === 'issues');
    const issueKinds = await qa.locator('.cs-qa-issue').evaluateAll((els) => els.map((el) => el.getAttribute('data-qa-kind')));
    check('命中字幕溢出', issueKinds.includes('subtitle_overflow'), JSON.stringify(issueKinds));
    check('命中响度偏差', issueKinds.includes('loudness_deviation'), JSON.stringify(issueKinds));
    check('报告展示修改建议', (await qa.locator('.cs-qa-issue small').first().innerText()).length > 4);
    await page.setViewportSize({ width: 1440, height: 1080 });
    await page.evaluate(() => { const body = document.querySelector('.cs-right-preview-wrap'); if (body) body.scrollTop = 0; });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, '03-qa-report.png') });

    console.log('\n=== 4.0 报告转为变更单 ===');
    const draftBtn = qa.getByRole('button', { name: /转为变更单/ });
    check('响度问题可一键转为变更单', (await draftBtn.count()) === 1);
    await draftBtn.click();
    const changeCard = page.locator('.cs-change-card').first();
    await changeCard.waitFor({ timeout: 5000 });
    check('右侧切到变更单并生成草稿', (await page.locator('.cs-right-tabs button.is-active').innerText()).includes('变更单'));
    const changeText = await changeCard.innerText();
    check('变更单包含响度统一设置', changeText.includes('响度') || changeText.includes('设置变更'), changeText.slice(0, 120));
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOTS, '04-qa-draft.png') });

    console.log('\n=== 4.0 应用变更单后重新审片 ===');
    await changeCard.getByRole('button', { name: /应用到工程/ }).click();
    await page.waitForFunction(() => document.querySelectorAll('.cs-change-card').length === 0);
    await page.locator('.cs-right-tabs').getByRole('tab', { name: /预览/ }).click();
    const qaAgain = page.locator('.cs-qa-card').first();
    await qaAgain.waitFor();
    await qaAgain.getByRole('button', { name: /运行审片自检/ }).click();
    await page.waitForFunction(() => {
      const el = document.querySelector('.cs-qa-card');
      return el && ['issues', 'passed'].includes(el.getAttribute('data-qa-state') || '');
    });
    const kindsAfter = await qaAgain.locator('.cs-qa-issue').evaluateAll((els) => els.map((el) => el.getAttribute('data-qa-kind')));
    check('重新审片后响度偏差消失', !kindsAfter.includes('loudness_deviation'), JSON.stringify(kindsAfter));
    check('字幕溢出仍提示手动精简', kindsAfter.includes('subtitle_overflow'), JSON.stringify(kindsAfter));
    await page.evaluate(() => { const body = document.querySelector('.cs-right-preview-wrap'); if (body) body.scrollTop = 0; });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, '05-qa-after.png') });

    console.log('\n=== 4.0 控制台错误 ===');
    check('无控制台错误', errors.length === 0, JSON.stringify(errors));
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\n=== Agent 审片自检验收${failures === 0 ? '全部通过' : `失败 ${failures} 项`} ===`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});