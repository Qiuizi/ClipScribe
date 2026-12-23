/**
 * v3 首次启动引导的浏览器冒烟验收（无需 Electron / Tauri）。
 * 用系统 Chrome 或 Edge 打开 dist/renderer，覆盖：
 * 1) 环境就绪态欢迎页；2) ?setup=missing 未配置态；3) 点击选择 FFmpeg 后热刷新；
 * 4) 设置 → 转写与输出里的 FFmpeg 状态与路径；并输出三张归档截图。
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
    console.log('\n=== v3 开剪前准备 · 就绪态 ===');
    await page.goto(base + '?welcome=1');
    await page.getByRole('heading', { name: '环境已就绪，导入素材就能开剪。' }).waitFor();
    check('显示 3/3 已就绪', await page.getByText('3/3 已就绪', { exact: true }).isVisible());
    check('FFmpeg 卡片就绪', (await page.getByRole('button', { name: '更换 FFmpeg', exact: true }).count()) === 1);
    check('转写卡片就绪', (await page.getByRole('button', { name: '更换模型', exact: true }).count()) === 1);
    check('AI 卡片就绪', (await page.getByRole('button', { name: '查看 AI 设置', exact: true }).count()) === 1);
    check('欢迎页主按钮可用', (await page.getByRole('button', { name: '导入视频，开始剪辑' }).count()) === 1);
    await page.locator('#cs-setup').scrollIntoViewIfNeeded();
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(SHOTS, '07-setup-ready.png') });

    console.log('\n=== v3 开剪前准备 · 未配置态 ===');
    await page.goto(base + '?welcome=1&setup=missing');
    await page.getByRole('heading', { name: '还差一步：一键补齐 FFmpeg 就能开始剪辑。' }).waitFor();
    check('显示 1/3 已就绪', await page.getByText('1/3 已就绪', { exact: true }).isVisible());
    check('主按钮改为先配置 FFmpeg', (await page.getByRole('button', { name: '先配置 FFmpeg', exact: true }).count()) === 1);
    check('显示必需缺失徽标', await page.getByText('必需 · 缺失', { exact: true }).isVisible());
    check('显示选择 ffmpeg.exe', (await page.getByRole('button', { name: '选择 ffmpeg.exe', exact: true }).count()) === 1);
    await page.locator('#cs-setup').scrollIntoViewIfNeeded();
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(SHOTS, '08-setup-missing.png') });

    // 未配置时点主按钮：被引导回准备卡片，而不是直接弹文件选择
    await page.getByRole('button', { name: '先配置 FFmpeg', exact: true }).click();
    await page.getByText(/先配置 FFmpeg：在下方「开剪前准备」里选择/).waitFor();

    // 选择 FFmpeg 后：演示后端保存并重新检测，FFmpeg 就绪；再选择模型补齐 3/3
    await page.getByRole('button', { name: '选择 ffmpeg.exe', exact: true }).click();
    await page.getByRole('heading', { name: '核心引擎就绪，转写与 AI 可按需配置。' }).waitFor();
    check('选择 FFmpeg 后 FFmpeg 就绪（2/3）', await page.getByText('2/3 已就绪', { exact: true }).isVisible());
    await page.getByRole('button', { name: '选择模型', exact: true }).click();
    await page.getByRole('heading', { name: '环境已就绪，导入素材就能开剪。' }).waitFor();
    check('再选择模型后变为 3/3 已就绪', await page.getByText('3/3 已就绪', { exact: true }).isVisible());

    console.log('\n=== v3 设置 · 转写与输出 ===');
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '设置' });
    await dialog.waitFor();
    await dialog.getByRole('button', { name: /转写与输出/ }).click();
    await dialog.getByText('FFmpeg 已就绪', { exact: true }).waitFor();
    const ffmpegInput = dialog.getByPlaceholder('留空则自动查找内置目录、环境变量与 PATH');
    check('设置页显示 FFmpeg 路径', (await ffmpegInput.inputValue()).includes('ffmpeg.exe'));
    check('设置页显示已识别转写模型', (await dialog.getByText(/已识别转写模型：.*ggml-(base|small)\.bin/).count()) === 1);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, '09-settings-local.png') });
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });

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
    check('900px 准备卡片仍可见', await page.locator('#cs-setup').isVisible());
    await page.setViewportSize({ width: 1440, height: 960 });

    console.log('\n=== 默认演示模式仍直接进入文稿剪辑室 ===');
    await page.goto(base);
    await page.locator('.cs-workspace.is-script').waitFor();
    check('演示工程默认打开', (await page.locator('.cs-script-doc').count()) === 1);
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