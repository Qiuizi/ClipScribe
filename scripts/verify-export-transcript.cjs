const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');

async function main() {
  const root = path.resolve(__dirname, '..');
  const dev = process.argv.includes('--dev');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-export-fix-'));
  const release = path.join(root, 'release', 'export-fix');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  assert.ok(env.CLIPSCRIBE_MODELS_DIR, 'point CLIPSCRIBE_MODELS_DIR at the local model for real ASR');
  const app = await _electron.launch({
    executablePath: dev ? require('electron') : path.join(release, 'win-unpacked', 'ClipScribe.exe'),
    args: [...(dev ? [root] : []), '--mute-audio', '--user-data-dir=' + path.join(work, 'profile')],
    env, cwd: root, timeout: 45000,
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(30000);
    const region = page.getByRole('region', { name: '导出' });
    const select = (name) => region.getByRole('radio', { name, exact: true });
    const button = (name) => region.getByRole('button', { name, exact: true });
    const choose = (file) => app.evaluate(({ dialog }, name) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [name] });
    }, file);
    const layout = async (width) => {
      const geometry = await region.evaluate((el, width) => {
        el.closest('.editor-workspace').style.setProperty('--cs-inspector-w', width + 'px');
        const box = (node) => node.getBoundingClientRect();
        const footer = el.querySelector('footer');
        const panel = box(footer);
        const over = [...footer.querySelectorAll('button'), ...el.querySelectorAll('[role=radio]')].filter((node) => {
          const rect = box(node);
          return rect.width > 0 && (rect.right > panel.right - 1 || rect.left < panel.left + 1 || node.scrollWidth > node.clientWidth + 1);
        }).map(node => node.textContent);
        return { width: panel.width, footerScroll: footer.scrollWidth, footerClient: footer.clientWidth, over, dpr: devicePixelRatio };
      }, width);
      assert.ok(Math.abs(geometry.width - width) <= 3, JSON.stringify(geometry));
      assert.deepEqual(geometry.over, []);
      assert.equal(geometry.footerScroll, geometry.footerClient);
      return geometry;
    };
    await page.getByRole('tab', { name: '导出', exact: true }).click();
    await select('SRT 字幕').click();
    await button('打开音视频').waitFor();
    assert.equal(await button('导出文稿…').count(), 0);
    assert.equal(await region.getByText('无损快速导出', { exact: true }).count(), 0);
    await layout(248);
    await layout(320);
    const wav = path.join(root, 'tests', 'fixtures', 'English sample.wav');
    await choose(wav);
    await button('打开音视频').click();
    await page.getByText('English sample.wav', { exact: true }).first().waitFor();
    await button('语音转文字').click();
    await region.getByRole('progressbar', { name: '转写进度' }).waitFor();
    await button('取消转写').click();
    await button('语音转文字').waitFor();
    assert.equal(await button('导出文稿…').count(), 0);
    await button('语音转文字').click();
    await region.getByRole('progressbar', { name: '转写进度' }).waitFor();
    await button('导出文稿…').waitFor({ timeout: 90000 });
    assert.ok(await button('导出文稿…').isEnabled());
    for (const label of ['SRT 字幕', 'TXT 纯文本', 'Markdown', 'AI Markdown']) {
      await select(label).click();
      assert.ok(await button('导出文稿…').isEnabled());
      const layoutResult = await layout(248);
      assert.ok(layoutResult.dpr > 0);
    }
    await layout(320);
    const dest = path.join(work, 'from-export-panel.srt');
    await select('SRT 字幕').click();
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, dest);
    await button('导出文稿…').click();
    await page.getByText('已导出至 ' + dest, { exact: true }).waitFor();
    const output = fs.readFileSync(dest, 'utf8');
    assert.match(output, / --> /);
    assert.match(output, /[a-z]{3}/i);

    await page.getByRole('tab', { name: '导出', exact: true }).click();
    await select('SRT 字幕').click();
    const srt = path.join(work, 'outside.srt');
    fs.writeFileSync(srt, '1\n00:09:00,000 --> 00:09:01,000\nOnly outside the selection\n');
    // Verify the direct import path in a fresh source (normally import stays in the transcript tab).
    await choose(wav);
    await page.getByRole('button', { name: '打开', exact: true }).first().click();
    await button('导入 SRT').waitFor();
    await choose(srt);
    await button('导入 SRT').click();
    await button('导出文稿…').waitFor();
    await region.getByRole('tab', { name: '跟随剪辑选区' }).click();
    assert.ok(await button('导出文稿…').isDisabled());
    await region.getByText(/剪辑选区内没有字幕/).waitFor();
    await region.getByRole('tab', { name: '原片全文' }).click();
    assert.ok(await button('导出文稿…').isEnabled());
    console.log(JSON.stringify({ ok: true, widths: [248, 320], dpr: await page.evaluate(() => devicePixelRatio), tested: ['open', 'asr progress and cancel', 'native retry', 'export SRT', 'import SRT', 'empty scope recovery'] }));
  } finally {
    await app.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
