const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron } = require('playwright-core');

async function main() {
  const root = path.resolve(__dirname, '..');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-desktop-'));
  const packaged = process.argv.includes('--packaged');
  const env = { ...process.env, CLIPSCRIBE_MODELS_DIR: process.env.CLIPSCRIBE_MODELS_DIR || path.join(root, 'resources/asr/models') };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({
    executablePath: packaged ? path.join(root, 'release/win-unpacked/ClipScribe.exe') : require('electron'),
    args: [...(packaged ? [] : [root]), '--user-data-dir=' + path.join(work, 'profile')],
    env, cwd: root, timeout: 45000,
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(90000);
    const button = name => page.getByRole('button', { name, exact: true });
    await button('打开音视频').waitFor();
    assert.equal(await page.title(), 'ClipScribe');
    const ff = await page.evaluate(() => window.api.settings.detectFfmpeg());
    assert.ok(ff && fs.existsSync(ff.path), 'native preload missing');
    const fakeKey = 'clipscribe-test-credential';
    const view = await page.evaluate(async key => {
      const cfg = await window.api.settings.get();
      return window.api.settings.set({ deepseek: { ...cfg.deepseek, apiKey: key } });
    }, fakeKey);
    assert.ok(view.deepseek.apiKey && view.deepseek.apiKey !== fakeKey);
    const profile = await app.evaluate(({ app }) => app.getPath('userData'));
    assert.ok(!fs.readFileSync(path.join(profile, 'settings.json'), 'utf8').includes(fakeKey));
    const engine = process.argv.includes('--faster') ? 'faster' : 'cpp';
    if (engine === 'faster') {
      assert.ok(env.CLIPSCRIBE_PYTHON && env.CLIPSCRIBE_MODEL, 'Set CLIPSCRIBE_PYTHON and CLIPSCRIBE_MODEL');
      await page.evaluate(() => window.api.settings.set({ asrEngine: 'faster' }));
      await page.reload();
    }
    const chinese = process.argv.includes('--zh');
    const recording = path.join(root, 'tests/fixtures', chinese ? '中文 sample.wav' : 'English sample.wav');
    const media = path.join(work, 'sample.mp4');
    execFileSync(ff.path, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=blue:s=320x240:r=20',
      '-i', recording, '-shortest', '-c:v', 'libx264', '-c:a', 'aac', media]);
    async function choose(file) {
      await app.evaluate(({ dialog }, file) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
      }, file);
      await button('打开音视频').click();
      await page.getByText(path.basename(file), { exact: true }).waitFor();
    }
    async function saveAs(file) {
      await app.evaluate(({ dialog }, file) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
      }, file);
    }
    await choose(recording);
    if (chinese) await page.locator('select').filter({ has: page.locator('option[value="zh"]') }).selectOption('zh');
    await button('语音转写').click();
    await button('取消转写').click();
    await page.getByText('转写已取消', { exact: true }).waitFor();
    await choose(media);
    await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 1);
    await button('语音转写').click();
    await page.getByText(/转写完成.*条字幕/).waitFor();
    const first = page.locator('button.truncate').first();
    await first.click();
    const editor = page.locator('textarea').first();
    const original = await editor.inputValue();
    assert.ok((chinese ? /[\u3400-\u9fff]/ : /[a-z]{2}/i).test(original), original);
    await editor.fill('Edited transcript from the same timeline.');
    const formats = page.locator('select').filter({ has: page.locator('option[value="aiMarkdown"]') });
    for (const [kind, ext] of [['srt','srt'], ['txt','txt'], ['markdown','md'], ['aiMarkdown','ai.md']]) {
      await formats.selectOption(kind);
      const target = path.join(work, 'export.' + ext);
      await saveAs(target);
      await button('导出').click();
      await page.getByText('已导出至 ' + target, { exact: true }).waitFor();
      const text = fs.readFileSync(target, 'utf8');
      assert.ok(text.includes('Edited transcript from the same timeline.'), kind);
      if (kind === 'srt') assert.ok(text.includes(' --> '));
      if (kind === 'aiMarkdown') assert.ok(text.includes('### ['));
    }
    const target = path.join(work, 'with-subtitles.mp4');
    await saveAs(target);
    await button('渲染导出').click();
    await page.getByText(/渲染完成.*MB/).waitFor();
    assert.ok(fs.statSync(target).size > 0);
    await choose(recording);
    assert.equal(await page.locator('button.truncate').count(), 0);
    assert.equal(await button('渲染导出').isDisabled(), true);
    console.log(JSON.stringify({ packaged, engine, recognized: original.trim(), formats: 4,
      cancelledAndRetried: true, renderBytes: fs.statSync(target).size, clearedOnSwitch: true }));
  } finally {
    await app.close();
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
