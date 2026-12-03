/**
 * 用 Windows 打包版截取宣传页截图 → site/screenshots/darkroom-{import,select,export,hero,edit,link}.png
 * 截图为 CSS 像素尺寸（1x），避免高 DPI 屏幕产生过大文件。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron } = require('playwright-core');

(async () => {
  const root = path.resolve(__dirname, '..');
  const out = path.join(root, 'site/screenshots');
  const exe = path.join(root, 'release/win-unpacked/ClipScribe.exe');
  const ffmpeg = path.join(root, 'release/win-unpacked/resources/app.asar.unpacked/resources/ffmpeg/ffmpeg.exe');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-shots-'));
  const src = path.join(work, 'demo-clip.mp4');
  execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'gradients=s=1280x720:r=30:d=60:speed=0.02:c0=0x3b4cc0:c1=0xe86a92:c2=0xffc44d:c3=0x1d2433:nb_colors=4',
    '-f', 'lavfi', '-i', 'sine=f=330:r=48000:d=60', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-c:a', 'aac', src]);
  const srt = path.join(work, 'sample.srt');
  fs.writeFileSync(srt, [
    '1', '00:00:04,000 --> 00:00:09,000', 'Welcome to the demo clip.', '',
    '2', '00:00:12,000 --> 00:00:18,000', 'Pick a range on the timeline.', '',
    '3', '00:00:22,000 --> 00:00:28,000', 'Then export video, audio or text.', '',
  ].join('\n'), 'utf8');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ executablePath: exe, args: ['--user-data-dir=' + path.join(work, 'profile')], env, timeout: 60000 });
  try {
    const page = await app.firstWindow(); page.setDefaultTimeout(60000);
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setContentSize(1360, 840); w.center(); });
    const btn = (n) => page.getByRole('button', { name: n, exact: true });
    const shot = (n) => page.screenshot({ path: path.join(out, 'darkroom-' + n + '.png'), scale: 'css' });
    await page.getByText('把视频或音频拖进来', { exact: true }).waitFor();
    await page.waitForTimeout(800);
    await shot('import');
    const pick = (f) => app.evaluate(({ dialog }, x) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [x] }); }, f);
    await pick(src);
    await btn('打开').first().click();
    await page.getByText('demo-clip.mp4', { exact: true }).first().waitFor();
    await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2);
    await page.getByRole('tab', { name: /^字幕(?!样式)/ }).click();
    await pick(srt);
    await btn('导入 SRT').click();
    await page.getByText('导入 3 条字幕', { exact: true }).waitFor();
    // 选段：拖两端手柄到约 20% 和 50%，再用 I/O 精确到 12–32 秒
    const track = await page.getByTestId('timeline-track').boundingBox();
    const drag = async (id, ratio) => { const b = await page.getByTestId(id).boundingBox(); await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down(); await page.mouse.move(track.x + track.width * ratio, b.y + b.height / 2, { steps: 12 }); await page.mouse.up(); await page.waitForTimeout(150); };
    await drag('trim-start-handle', 0.2); await drag('trim-end-handle', 0.55);
    const seek = async (t) => {
      await page.evaluate((x) => { document.querySelector('video').currentTime = x; }, t);
      const mm = String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(Math.floor(t % 60)).padStart(2, '0');
      await page.waitForFunction((s) => (document.querySelector('[data-testid="timeline-time"]')?.textContent ?? '').includes(s), mm);
      await page.waitForTimeout(300);
    };
    await seek(12); await page.keyboard.press('i'); await seek(33); await page.keyboard.press('o'); await seek(16);
    await page.waitForTimeout(600);
    console.log('selection', (await page.getByTestId('timeline-selection-summary').textContent()).trim());
    await page.mouse.move(5, 5);
    await page.getByText('导入 3 条字幕', { exact: true }).waitFor({ state: 'hidden', timeout: 15000 }).catch(() => {});
    await shot('hero');
    await page.getByRole('button', { name: '缩放到选区' }).click().catch(() => {});
    await page.waitForTimeout(500);
    await shot('select');
    await btn('导出').click();
    const dlg = page.getByRole('region', { name: '导出' }); await dlg.waitFor(); await page.waitForTimeout(500);
    await shot('export');
    await page.keyboard.press('Escape');
    await dlg.waitFor({ state: 'hidden' });
    // 多片段：在 18s、26s 各分一刀，删掉中间一段；再按文字剪掉第 3 句
    await page.getByRole('button', { name: '适合窗口' }).click().catch(() => {});
    const blur = () => page.evaluate(() => document.activeElement?.blur?.());
    await seek(18); await blur(); await page.keyboard.press('s');
    await seek(26); await blur(); await page.keyboard.press('s');
    await page.getByTestId('segment-chip').nth(1).click();
    await page.keyboard.press('Delete');
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="segment-chip"]').length === 2);
    await page.getByRole('button', { name: 'Then export video, audio or text.' }).locator('..').getByRole('button', { name: '剪掉这句' }).click();
    await seek(30);
    await page.mouse.move(5, 5);
    await page.waitForTimeout(4500);
    console.log('edit', (await page.getByTestId('timeline-selection-summary').textContent()).trim());
    await shot('edit');
    // 链接入口：只把分享文案贴进输入框，不发起下载
    await page.getByRole('button', { name: /粘贴链接/ }).first().click();
    await page.getByLabel('视频链接').fill('【钱塘江冰冻潮汐树】 https://www.bilibili.com/video/BV1Hw411E77C/?share_source=copy_web');
    await page.waitForTimeout(500);
    await shot('link');
    console.log('ok');
  } finally { await app.close().catch(() => {}); fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); }
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
