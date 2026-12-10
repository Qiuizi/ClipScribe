
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { execFileSync } = require('node:child_process');

async function main() {
  const root = path.resolve(__dirname, '..');
  const baseline = process.argv.includes('--baseline');
  const packagedExe = process.env.CLIPSCRIBE_VERIFY_EXE;
  const shot = process.env.CLIPSCRIBE_VERIFY_SCREENSHOT;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-transcript-'));
  const file = path.join(work, 'long.srt');
  const count = 10000;
  const stamp = (s) => [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((n) => String(n).padStart(2, '0')).join(':') + ',000';
  fs.writeFileSync(file, Array.from({ length: count }, (_, i) => (i + 1) + '\n' + stamp(i * 2) + ' --> ' + stamp(i * 2 + 1)
    + '\n' + (i === 9099 ? '晚安 Tail needle ' : '本地测试 Sample row ') + (i + 1) + '\n').join('\n'));

  const rows = [];
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  for (let run = 0; run < 3; run++) {
    const app = await _electron.launch({
      executablePath: packagedExe || require('electron'),
      args: [...(packagedExe ? [] : [root]), '--mute-audio', '--user-data-dir=' + path.join(work, String(run))],
      env, cwd: root, timeout: 45000,
    });
    try {
      const page = await app.firstWindow();
      const cue = page.getByTestId('cue-text');
      const importBtn = page.getByRole('button', { name: '导入 SRT', exact: true });
      await page.getByRole('tab', { name: /^字幕(?!样式)/ }).click();
      await app.evaluate(({ dialog }, local) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [local] });
      }, file);
      await importBtn.evaluate((button) => {
        button.addEventListener('click', () => {
          const start = performance.now();
          const observer = new MutationObserver(() => {
            if (!document.querySelector('[data-testid="cue-text"]')) return;
            observer.disconnect();
            // Force layout before end time so the measurement includes DOM work.
            document.querySelector('[data-testid="cue-text"]').getBoundingClientRect();
            window.__firstTranscriptMs = performance.now() - start;
          });
          observer.observe(document.body, { childList: true, subtree: true });
        }, { once: true, capture: true });
      });
      await importBtn.click();
      await page.waitForFunction(() => window.__firstTranscriptMs > 0);
      const info = await page.evaluate(() => ({
        ms: Math.round(window.__firstTranscriptMs),
        rows: document.querySelectorAll('[data-testid="cue-text"]').length,
        rowDom: [...document.querySelectorAll('.cue-row')].reduce((n, row) => n + row.getElementsByTagName('*').length + 1, 0),
      }));
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('HeapProfiler.collectGarbage');
      info.rendererJsHeapMiB = +((await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576).toFixed(2);
      await cdp.detach();
      rows.push(info);
      if (!baseline && run === 0 && shot) {
        fs.mkdirSync(path.dirname(shot), { recursive: true });
        await page.screenshot({ path: shot });
      }
      assert.equal(info.rows, baseline ? count : 80);
      if (!baseline) {
        const search = page.getByRole('searchbox', { name: '搜索字幕' });
        await page.getByRole('button', { name: '下一页字幕' }).click();
        assert.equal(await cue.first().textContent(), '本地测试 Sample row 81');
        await search.fill('晚安 tail NEEDLE');
        await cue.filter({ hasText: 'Tail needle 9100' }).waitFor();
        assert.equal(await cue.count(), 1);
        await cue.click();
        await page.locator('textarea').first().fill('Corrected transcript');
        assert.equal(await cue.first().textContent(), 'Corrected transcript');
        if (run === 0) {
          const txt = path.join(work, 'quick-export.txt');
          await app.evaluate(({ dialog }, local) => {
            globalThis.__clipTextSaveDialogs = 0;
            dialog.showSaveDialog = async () => {
              globalThis.__clipTextSaveDialogs += 1;
              return { canceled: false, filePath: local };
            };
          }, txt);
          await page.getByRole('button', { name: '导出 TXT', exact: true }).evaluate((btn) => {
            btn.click();
            btn.click();
          });
          await page.getByText(/已导出至/).first().waitFor();
          const exported = fs.readFileSync(txt, 'utf8');
          assert.ok(exported.includes('Corrected transcript') && exported.includes('Sample row 10000'));
          assert.equal(await app.evaluate(() => globalThis.__clipTextSaveDialogs), 1);
          assert.equal(await search.inputValue(), '晚安 tail NEEDLE');
        }
        await search.fill('missing utterance');
        await page.getByText('没有匹配的字幕', { exact: true }).waitFor();
        await search.fill('');
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="cue-text"]').length === 80);
        if (run === 0) {
          // A real local video makes source-seek and dense-track rendering observable end to end.
          const video = path.join(work, 'fixture.mp4');
          execFileSync(path.join(root, 'resources/ffmpeg/ffmpeg.exe'), [
            '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=blue:s=160x90:r=10',
            '-t', '12', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', video,
          ]);
          const denseSrt = path.join(work, 'dense.srt');
          const msStamp = (ms) => stamp(Math.floor(ms / 1000)).slice(0, -3) + String(ms % 1000).padStart(3, '0');
          fs.writeFileSync(denseSrt, Array.from({ length: 500 }, (_, i) => (i + 1) + '\n'
            + msStamp(i * 20) + ' --> ' + msStamp(i * 20 + 10) + '\n'
            + (i === 400 ? 'Precise source jump' : 'Dense cue ' + (i + 1)) + '\n').join('\n'));
          const choose = (local) => app.evaluate(({ dialog }, name) => {
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [name] });
          }, local);
          await choose(video);
          await page.getByRole('button', { name: '打开', exact: true }).first().click();
          await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 1);
          await page.getByRole('tab', { name: /^字幕(?!样式)/ }).click();
          await choose(denseSrt);
          await importBtn.click();
          await page.getByTestId('subtitle-density').waitFor();
          assert.ok(await page.locator('.tl-cue').count() <= 1, 'dense timeline uses one track graphic');
          await search.fill('Precise source jump');
          await cue.filter({ hasText: 'Precise source jump' }).waitFor();
          await page.getByRole('button', { name: '定位第 401 句', exact: true }).click();
          await page.waitForFunction(() => Math.abs((document.querySelector('video')?.currentTime ?? 0) - 8) < 0.01);
        }
      }
    } finally {
      await app.close();
    }
  }
  console.log(JSON.stringify({ baseline, count, rows,
    medianMs: rows.map((x) => x.ms).sort((a, b) => a - b)[1],
    medianRendererJsHeapMiB: rows.map((x) => x.rendererJsHeapMiB).sort((a, b) => a - b)[1],
  }));
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
