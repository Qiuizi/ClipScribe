/**
 * v3.1 成片版浏览器验收（无需 Electron / Tauri）：
 * 一键下载模拟、示例成片、高光切片生成竖屏成片、多轨添加 B-roll/画中画/音乐、
 * Inspector 转场与音频处理、AI Skills 选择；并归档截图到 docs/design/screenshots/v3-ui。
 */
const { chromium } = require('playwright-core');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..', 'dist', 'renderer');
const SHOTS = path.resolve(__dirname, '..', 'docs', 'design', 'screenshots', 'v3-ui');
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

  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
    args: ['--no-sandbox'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push('pageerror: ' + error.message));
  fs.mkdirSync(SHOTS, { recursive: true });

  try {
    console.log('\n=== 3.1 开剪前准备 · 一键下载 ===');
    await page.goto(base + '?welcome=1&setup=missing');
    await page.getByRole('heading', { name: '还差一步：一键补齐 FFmpeg 就能开始剪辑。' }).waitFor();
    check('显示一键下载 FFmpeg', (await page.locator('#cs-download-ffmpeg').count()) === 1);
    check('显示一键下载模型', (await page.locator('#cs-download-model').count()) === 1);
    check('显示先看示例成片', (await page.locator('#cs-sample-btn').count()) === 1);
    await page.locator('#cs-setup').scrollIntoViewIfNeeded();
    await page.locator('#cs-download-ffmpeg').click();
    await page.locator('#cs-setup-progress').waitFor();
    await page.waitForTimeout(280);
    check('下载进度条出现', await page.locator('#cs-setup-progress .cs-setup-progress-bar').isVisible());
    check('下载中可取消', (await page.locator('#cs-cancel-download').count()) === 1);
    await page.screenshot({ path: path.join(SHOTS, '10-setup-downloading.png') });
    await page.getByRole('heading', { name: '核心引擎就绪，转写与 AI 可按需配置。' }).waitFor({ timeout: 5000 });
    check('FFmpeg 下载完成并刷新到 2/3', await page.getByText('2/3 已就绪', { exact: true }).isVisible());
    await page.locator('#cs-download-model').click();
    await page.getByRole('heading', { name: '环境已就绪，导入素材就能开剪。' }).waitFor({ timeout: 5000 });
    check('模型下载完成后 3/3 就绪', await page.getByText('3/3 已就绪', { exact: true }).isVisible());
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOTS, '11-setup-downloaded.png') });

    console.log('\n=== 3.1 示例成片 ===');
    await page.locator('#cs-sample-btn').click();
    await page.locator('.cs-workspace.is-script').waitFor();
    await page.getByText('ClipScribe 示例短片', { exact: true }).first().waitFor();
    check('示例工程已打开', (await page.locator('.cs-script-doc').innerText()).includes('示例短片') || (await page.locator('.cs-topbar').innerText()).includes('示例短片'));
    check('示例文稿含 7 句字幕', (await page.locator('.cs-sentence').count()) === 7, `${await page.locator('.cs-sentence').count()} 句`);
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(SHOTS, '12-sample-project.png') });

    console.log('\n=== 3.1 高光切片 → 竖屏成片 ===');
    const openHighlights = page.locator('#cs-open-highlights');
    await openHighlights.waitFor();
    check('文稿 toolbar 显示高光切片', (await openHighlights.innerText()).includes('高光切片'));
    await openHighlights.click();
    const hlDialog = page.getByRole('dialog', { name: /高光切片/ });
    await hlDialog.waitFor();
    await hlDialog.locator('.cs-highlight-card').first().waitFor({ timeout: 5000 });
    const cardCount = await hlDialog.locator('.cs-highlight-card').count();
    check('高光候选非空', cardCount >= 1, `${cardCount} 个候选`);
    check('候选展示评分与标题', (await hlDialog.locator('.cs-highlight-score').first().innerText()).includes('分'));
    check('默认 9:16 竖屏', await hlDialog.locator('.cs-highlight-aspect.is-active').innerText().then((t) => t.includes('9:16')));
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOTS, '13-highlights-modal.png') });
    await hlDialog.locator('#cs-highlight-generate').click();
    await page.locator('#cs-highlight-banner').waitFor({ timeout: 6000 });
    await hlDialog.waitFor({ state: 'hidden' });
    check('生成后显示高光成片横幅', (await page.locator('#cs-highlight-banner').innerText()).includes('高光成片'));
    check('高光成片带父工程来源', (await page.locator('#cs-highlight-banner').innerText()).includes('prj_demo_1'));
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(SHOTS, '14-highlight-result.png') });

    console.log('\n=== 3.1 剪辑台多轨：B-roll / 画中画 / 音乐 ===');
    await page.locator('.cs-top-tabs').getByRole('button', { name: '剪辑台' }).click();
    await page.locator('.cs-workspace.is-stage').waitFor();
    const toolbar = page.locator('.cs-timeline-toolbar');
    await toolbar.waitFor();
    check('工具栏有加 B-roll', (await toolbar.getByRole('button', { name: /加 B-roll/ }).count()) === 1);
    check('工具栏有画中画', (await toolbar.getByRole('button', { name: /画中画/ }).count()) === 1);
    check('工具栏有加音乐', (await toolbar.getByRole('button', { name: /加音乐/ }).count()) === 1);
    await toolbar.getByRole('button', { name: /加 B-roll/ }).click();
    await page.waitForTimeout(350);
    check('出现 B-roll 辅助视频轨', (await page.locator('.cs-track-head').allInnerTexts()).some((t) => t.includes('B-roll')));
    await toolbar.getByRole('button', { name: /画中画/ }).click();
    await page.waitForTimeout(350);
    check('出现画中画片段标记', (await page.locator('.cs-clip-badge.is-pip').count()) >= 1);
    await toolbar.getByRole('button', { name: /加音乐/ }).click();
    await page.waitForTimeout(350);
    check('出现 A2 音乐轨', (await page.locator('.cs-track-head').allInnerTexts()).some((t) => t.includes('音乐')));
    check('时间线底部显示已选音乐片段', (await page.locator('.cs-timeline-foot').innerText()).includes('音量 25%'));
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, '15-stage-multitrack.png') });

    console.log('\n=== 3.1 Inspector 转场与音频处理 ===');
    const rightTabs = page.locator('.cs-right-tabs');
    await rightTabs.getByRole('tab', { name: /画面/ }).click();
    const inspector = page.locator('.cs-inspector');
    await inspector.waitFor();
    await inspector.getByRole('button', { name: '声音' }).click();
    await inspector.getByText('整片音频处理').waitFor();
    check('声音页含人声降噪', (await inspector.getByRole('switch', { name: '人声降噪' }).count()) === 1);
    check('声音页含响度统一', (await inspector.getByRole('switch', { name: '响度统一' }).count()) === 1);
    check('声音页含音乐自动闪避', (await inspector.getByRole('switch', { name: '音乐自动闪避' }).count()) === 1);
    const duck = inspector.getByRole('switch', { name: '音乐自动闪避' });
    const before = await duck.getAttribute('aria-checked');
    await duck.click();
    await page.waitForTimeout(320);
    const after = await inspector.getByRole('switch', { name: '音乐自动闪避' }).getAttribute('aria-checked');
    check('切换音乐自动闪避会写回工程', before !== after, `${before} -> ${after}`);
    check('底部显示片段淡入淡出', (await inspector.innerText()).includes('片段淡入 / 淡出'));
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOTS, '16-inspector-audio.png') });
    await inspector.getByRole('button', { name: '画面' }).click();
    await inspector.getByText('片段转场').waitFor();
    await inspector.getByRole('button', { name: '黑场' }).click();
    await page.waitForTimeout(320);
    check('可切换片段转场为黑场', (await inspector.locator('.cs-segmented button.is-active').filter({ hasText: '黑场' }).count()) === 1);

    console.log('\n=== 3.1 AI Skills ===');
    await rightTabs.getByRole('tab', { name: /AI 搭档/ }).click();
    const skills = page.locator('#cs-ai-skills');
    await skills.waitFor({ timeout: 4000 });
    const skillCount = await skills.locator('.cs-ai-skill').count();
    check('AI 面板显示 8 个剪辑 Skills', skillCount === 8, `${skillCount} 个`);
    await skills.locator('[data-skill-id="oral-polish"]').click();
    check('点击 Skill 后高亮', await skills.locator('[data-skill-id="oral-polish"]').evaluate((el) => el.classList.contains('is-active')));
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOTS, '17-ai-skills.png') });

    console.log('\n=== 900px 窄屏无横向溢出 ===');
    await page.goto(base + '?welcome=1&setup=missing');
    await page.setViewportSize({ width: 900, height: 1000 });
    await page.locator('#cs-setup').scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    const overflow = await page.evaluate(() => {
      const nodes = [document.documentElement, document.body, document.querySelector('.cs-welcome'), document.querySelector('#cs-setup')];
      return nodes
        .filter((node) => node && node.scrollWidth > node.clientWidth + 1)
        .map((node) => `${node.id || node.className || node.tagName}: ${node.scrollWidth} > ${node.clientWidth}`);
    });
    check('900px 无横向溢出', overflow.length === 0, overflow.join('; '));
    check('无控制台错误', errors.length === 0, errors.slice(0, 3).join(' | '));
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }

  console.log(`\n=== 结果：${failures === 0 ? '全部通过' : failures + ' 项失败'} ===\n`);
  process.exit(failures > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});