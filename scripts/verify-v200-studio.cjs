const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron } = require('playwright-core');

async function main() {
  const root = path.resolve(__dirname, '..');
  const release = path.join(root, 'release', 'preview');
  const dev = process.argv.includes('--dev');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-v2-'));
  const video = path.join(work, 'timeline.mp4');
  const srt = path.join(work, 'review.srt');
  const saved = path.join(work, 'out.srt');
  const audio = path.join(root, 'tests', 'fixtures', 'English sample.wav');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const stamp = (ms) => new Date(ms).toISOString().slice(11, 23).replace('.', ',');
  fs.writeFileSync(srt, Array.from({ length: 100 }, (_, i) => [
    i + 1, stamp(i * 1000) + ' --> ' + stamp(i * 1000 + (i === 80 ? 1500 : 900)),
    (i === 80 || i === 81 ? 'Original term ' : 'Review row ') + (i + 1),
  ].join('\n')).join('\n\n'));
  execFileSync(path.join(root, 'resources/ffmpeg/ffmpeg.exe'), [
    '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x1d2838:s=160x90:r=8',
    '-t', '105', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', video,
  ]);
  const app = await _electron.launch({
    executablePath: dev ? require('electron') : path.join(release, 'win-unpacked', 'ClipScribe.exe'),
    args: [...(dev ? [root] : []), '--mute-audio', '--user-data-dir=' + path.join(work, 'profile')],
    env, cwd: root, timeout: 45000,
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(20000);
    const button = (name) => page.getByRole('button', { name, exact: true });
    const choose = (file) => app.evaluate(({ dialog }, name) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [name] });
    }, file);
    const open = async (file) => { await choose(file); await button('打开').first().click(); };
    const subtitleTab = () => page.getByRole('tab', { name: /^字幕(?!样式)/ }).click();
    const importSrt = async () => { await choose(srt); await button('导入 SRT').click(); };
    const position = async (time) => {
      await page.locator('video').evaluate((node, t) => { node.currentTime = t; }, time);
      await page.waitForFunction((t) => Math.abs(document.querySelector('video').currentTime - t) < 0.012, time);
    };

    await open(video);
    await page.waitForFunction(() => document.querySelector('video')?.readyState >= 1);
    await subtitleTab();
    await importSrt();
    const cue = page.getByTestId('cue-text');
    await cue.first().waitFor();
    assert.equal(await cue.count(), 80);
    await button('专注模式').click();
    assert.equal(await page.locator('[data-transcript-focus]').count(), 1);
    let widths = await page.locator('[data-transcript-focus]').evaluate((grid) => [...grid.children].map((el) => el.getBoundingClientRect().width));
    assert.ok(widths[0] >= 360 && widths[1] >= 400 && widths[2] === 0, JSON.stringify(widths));
    await button('跟随播放').click();
    await position(80.25);
    await page.locator('[data-playing-cue=true]').getByText('Original term 81').waitFor();
    await position(83.96); // silence shouldn't jump back to page one
    await page.waitForFunction(() => document.querySelectorAll('[data-playing-cue=true]').length === 0);
    assert.equal(await cue.first().textContent(), 'Original term 81');
    await button('检查字幕 · 2').isVisible().then((value) => assert.equal(value, false));
    await button('检查字幕').click();
    await button('检查字幕 · 2').waitFor();
    assert.equal(await page.getByText('时间重叠', { exact: true }).count(), 2);
    assert.equal(await cue.count(), 2);
    await button('检查字幕 · 2').click();

    await button('替换').click();
    await page.getByRole('textbox', { name: '查找原文' }).fill('Original term');
    await page.getByRole('textbox', { name: '替换文字' }).fill('Verified term');
    await page.getByRole('status').filter({ hasText: '2 句 · 2 处' }).waitFor();
    await button('替换全文').click();
    await page.getByRole('status').filter({ hasText: '已替换 2 处，可撤销' }).waitFor();
    await button('撤销').click();
    await button('替换').click(); // close panel
    const search = page.getByRole('searchbox', { name: '搜索字幕' });
    await search.fill('Original term');
    await cue.filter({ hasText: /Original term 81/ }).waitFor();
    assert.equal(await cue.count(), 2);
    await cue.filter({ hasText: /Original term 81/ }).click();
    const editor = page.getByRole('textbox', { name: '修改字幕文字' });
    await editor.evaluate((node) => node.setSelectionRange(8, 8));
    await position(80.75);
    await button('在播放头拆句').click();
    await page.getByRole('status').filter({ hasText: '已拆分' }).waitFor();
    assert.equal(await editor.inputValue(), 'Original');
    await button('合并下一句').click();
    await page.getByRole('status').filter({ hasText: '已合并' }).waitFor();
    assert.equal(await editor.inputValue(), 'Original\nterm 81');
    await button('撤销').click();
    assert.equal(await editor.inputValue(), 'Original');
    await button('撤销').click();
    assert.equal(await editor.inputValue(), 'Original term 81');

    await app.evaluate(({ dialog }, name) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: name }); }, saved);
    await button('导出 SRT').click();
    await page.getByText(/已导出至/).first().waitFor();
    const exported = fs.readFileSync(saved, 'utf8');
    assert.ok(exported.includes('Review row 100') && exported.includes('Original term 81'));
    assert.equal(await search.inputValue(), 'Original term');
    await search.fill('');
    await button('跟随播放').click();
    await position(80.25);
    await page.locator('[data-playing-cue=true]').waitFor();
    await page.screenshot({ path: path.join(release, 'Transcript-Studio.png') });
    await button('退出专注').click();
    assert.equal(await page.locator('[data-transcript-focus]').count(), 0);
    console.log('Verified focus, follow across a page boundary and silence, timing review, literal replacement, split/merge and undo, and full SRT export.');

    await open(audio);
    await page.getByText('English sample.wav', { exact: true }).first().waitFor({ timeout: 90000 });
    await page.waitForFunction(() => [...document.querySelectorAll('video, audio')].some((media) => media.readyState >= 1));
    await subtitleTab();
    await importSrt();
    await cue.first().waitFor();
    await page.getByRole('combobox', { name: /识别语言/ }).selectOption('en');
    const launch = button('重新转写');
    await launch.click();
    await page.getByTestId('transcription-progress').waitFor();
    await page.getByRole('status').filter({ hasText: '新转写已就绪' }).waitFor({ timeout: 90000 });
    assert.equal(await cue.first().textContent(), 'Review row 1');
    await button('替换为新转写').click();
    await page.getByText('已替换为新转写，可撤销', { exact: true }).first().waitFor();
    assert.notEqual(await cue.first().textContent(), 'Review row 1');
    await button('撤销').click();
    assert.equal(await cue.first().textContent(), 'Review row 1');
    console.log('Verified real English native transcription, progress surface, preservation until adoption, and undo.');
  } finally {
    await app.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
