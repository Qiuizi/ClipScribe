/**
 * 打包版多片段编辑实机验证（不动真实鼠标，全部经 Playwright 注入事件）：
 * 分割 → 删中段 → 撤销/重做 → 导出 MP4/MP3/SRT 时长与字幕重映射 → 重排 → 按字幕文字剪
 * → 本机假 OpenAI 兼容接口跑「AI 建议删句」并确认 → API Key 落盘加密
 * → 保存项目 → 关掉重开 → 从最近项目打开，状态一致 → 自动保存写回项目文件
 * 用法：node scripts/verify-edit-flow.cjs [--out <截图目录>]
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync, spawnSync } = require('node:child_process');
const { _electron } = require('playwright-core');

function probe(ffmpeg, file) {
  const err = spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8' }).stderr || '';
  const m = err.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const lines = err.split(/\r?\n/);
  return {
    duration: m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0,
    video: (lines.find((l) => /Stream #.*Video:/.test(l)) || '').match(/Video:\s*(\w+)/)?.[1] || null,
    audio: (lines.find((l) => /Stream #.*Audio:/.test(l)) || '').match(/Audio:\s*(\w+)/)?.[1] || null,
  };
}

/** 本机假 AI：任何 /chat/completions 请求都建议删第 3 句 */
function startMockAi() {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      calls.push({ url: req.url, auth: req.headers.authorization || null, body });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: '```json\n{"delete":[{"index":3,"reason":"口头禅，没有信息量"}]}\n```' } }],
      }));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, calls, port: server.address().port })));
}

async function main() {
  const root = path.resolve(__dirname, '..');
  const outIdx = process.argv.indexOf('--out');
  const shots = outIdx > 0 ? path.resolve(process.argv[outIdx + 1]) : path.join(root, '.verify', 'edit');
  fs.mkdirSync(shots, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-edit-'));
  const exe = path.join(root, process.env.CLIPSCRIBE_RELEASE_DIR || 'release', 'win-unpacked/ClipScribe.exe');
  const ffmpeg = path.join(root, process.env.CLIPSCRIBE_RELEASE_DIR || 'release', 'win-unpacked/resources/app.asar.unpacked/resources/ffmpeg/ffmpeg.exe');
  assert.ok(fs.existsSync(exe), exe);
  const report = { exe, shots, steps: {} };
  const step = (k, v) => { report.steps[k] = v; console.error('[edit-flow] ' + k + ' ' + JSON.stringify(v)); };

  const src = path.join(work, 'edit-demo.mp4');
  execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=30',
    '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=30', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-preset', 'veryfast', '-c:a', 'aac', src]);
  const srt = path.join(work, 'edit-demo.srt');
  fs.writeFileSync(srt, [
    '1\n00:00:01,000 --> 00:00:02,000\nFIRST_LINE\n',
    '2\n00:00:12,000 --> 00:00:13,000\nMIDDLE_LINE\n',
    '3\n00:00:22,000 --> 00:00:23,000\nUM_FILLER\n',
    '4\n00:00:25,000 --> 00:00:26,000\nLAST_LINE\n',
  ].join('\n'), 'utf8');

  const mock = await startMockAi();
  const profile = path.join(work, 'profile');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  const launch = async () => {
    const app = await _electron.launch({ executablePath: exe, args: ['--user-data-dir=' + profile], env, timeout: 60000 });
    const page = await app.firstWindow();
    page.setDefaultTimeout(30000);
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(1440, 900); w.center(); });
    await page.getByText('把视频或音频拖进来', { exact: true }).waitFor();
    return { app, page };
  };
  const helpers = (app, page) => {
    const btn = (name) => page.getByRole('button', { name, exact: true });
    const summary = async () => (await page.getByTestId('timeline-selection-summary').textContent()).trim();
    const chips = async () => page.getByTestId('segment-chip').evaluateAll((els) => els.map((e) => [Number(e.dataset.start), Number(e.dataset.end)]));
    const waitChips = (n) => page.waitForFunction((k) => document.querySelectorAll('[data-testid="segment-chip"]').length === k, n);
    const waitSummary = (re) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector('[data-testid="timeline-selection-summary"]')?.textContent ?? ''), re.source);
    const seek = async (t) => {
      await page.evaluate((x) => { document.querySelector('video').currentTime = x; }, t);
      await page.waitForFunction((x) => Math.abs(document.querySelector('video').currentTime - x) < 0.05, t);
      // 等界面自己的时间读数跟上（播放头状态是 timeupdate 之后才更新的），否则紧接着按 S 会按在旧位置上
      const mm = String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(Math.floor(t % 60)).padStart(2, '0');
      await page.waitForFunction((s) => (document.querySelector('[data-testid="timeline-time"]')?.textContent ?? '').includes(s), mm);
      await page.waitForTimeout(250);
      await page.evaluate(() => document.activeElement?.blur?.());
    };
    const saveAs = (file) => app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, file);
    const openWith = (file) => app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, file);
    const dlg = page.getByRole('region', { name: '导出' });
    const exportMedia = async (kind, file) => {
      await btn('导出').click();
      await dlg.waitFor();
      if (kind === 'mp3') {
        await dlg.getByRole('radio', { name: 'MP3', exact: true }).click();
      }
      await saveAs(file);
      await dlg.getByRole('button', { name: kind === 'mp3' ? '导出 MP3…' : '导出 MP4…' }).click();
      await dlg.waitFor({ state: 'hidden', timeout: 180000 });
      assert.ok(fs.existsSync(file), file);
      // 导出后会切到「上次导出」预览，切回原片继续剪
      await page.getByRole('button', { name: /切回原片裁剪/ }).click();
      await page.getByTestId('segment-strip').waitFor();
      return probe(ffmpeg, file);
    };
    const exportSrt = async (file) => {
      await btn('导出').click();
      await dlg.waitFor();
      await dlg.getByRole('radio', { name: 'SRT 字幕', exact: true }).click();
      await dlg.getByRole('tab', { name: '跟随剪辑选区' }).click();
      await saveAs(file);
      await dlg.getByRole('button', { name: '导出文稿…' }).click();
      await page.getByText('已导出至 ' + file, { exact: true }).first().waitFor();
      await page.keyboard.press('Escape');
      return fs.readFileSync(file, 'utf8');
    };
    return { btn, summary, chips, waitChips, waitSummary, seek, saveAs, openWith, exportMedia, exportSrt };
  };

  let { app, page } = await launch();
  let saved;
  try {
    let h = helpers(app, page);
    await h.openWith(src);
    await h.btn('打开').first().click();
    await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 1);
    await h.waitSummary(/选中 30\.0 秒/);
    await page.getByRole('tab', { name: /^字幕(?!样式)/ }).click();
    await h.openWith(srt);
    await h.btn('导入 SRT').click();
    await page.getByText('导入 4 条字幕', { exact: true }).waitFor();

    // 1) 播放头分割两刀（键盘 S + 按钮）→ 3 段
    await h.seek(10);
    await page.keyboard.press('s');
    await h.waitChips(2);
    await h.seek(20);
    await page.getByTestId('segment-strip').getByRole('button', { name: /^分割/ }).click();
    await h.waitChips(3);
    step('split', { chips: await h.chips(), summary: await h.summary() });
    await page.screenshot({ path: path.join(shots, 'split.png') });

    // 2) 选中中段并删除
    await page.getByTestId('segment-chip').nth(1).click();
    await page.keyboard.press('Delete');
    await h.waitChips(2);
    await h.waitSummary(/成片 20\.0 秒 · 2 段/);
    const afterDelete = await h.chips();
    assert.deepEqual(afterDelete.map(([a, b]) => [Math.round(a), Math.round(b)]), [[0, 10], [20, 30]]);
    step('deleteMiddle', { chips: afterDelete, summary: await h.summary() });

    // 3) 撤销 / 重做（快捷键 + 按钮）
    await page.keyboard.press('Control+z');
    await h.waitChips(3);
    await page.keyboard.press('Control+Shift+z');
    await h.waitChips(2);
    await h.btn('撤销').click();
    await h.waitChips(3);
    await h.btn('重做').click();
    await h.waitChips(2);
    step('undoRedo', { ok: true, summary: await h.summary() });

    // 4) 导出：MP4 / MP3 时长 = 20s，字幕重映射
    const mp4 = await h.exportMedia('mp4', path.join(work, 'cut.mp4'));
    assert.ok(Math.abs(mp4.duration - 20) < 0.4, 'mp4 ' + mp4.duration);
    assert.equal(mp4.video, 'h264');
    const mp3 = await h.exportMedia('mp3', path.join(work, 'cut.mp3'));
    assert.ok(Math.abs(mp3.duration - 20) < 0.4, 'mp3 ' + mp3.duration);
    const srtOut = await h.exportSrt(path.join(work, 'cut.srt'));
    assert.ok(!srtOut.includes('MIDDLE_LINE'), 'middle cue should be dropped');
    assert.match(srtOut, /00:00:15,000 --> 00:00:16,000\r?\nLAST_LINE/);
    step('exportDeleted', { mp4, mp3, srtHead: srtOut.slice(0, 160) });

    // 5) 重排：拖动第二段到最前（Playwright 合成拖放），失败再退回按钮
    const second = page.getByTestId('segment-chip').nth(1);
    await second.dragTo(page.getByTestId('segment-chip').nth(0));
    await page.waitForTimeout(300);
    let order = await h.chips();
    let reorderedBy = 'drag';
    if (Math.round(order[0][0]) !== 20) {
      reorderedBy = 'button';
      await page.getByTestId('segment-chip').nth(1).click();
      await h.btn('片段前移').click();
      await page.waitForTimeout(200);
      order = await h.chips();
    }
    assert.equal(Math.round(order[0][0]), 20, 'reorder ' + JSON.stringify(order));
    const srtReorder = await h.exportSrt(path.join(work, 'reorder.srt'));
    assert.match(srtReorder, /00:00:05,000 --> 00:00:06,000\r?\nLAST_LINE/);
    assert.match(srtReorder, /00:00:11,000 --> 00:00:12,000\r?\nFIRST_LINE/);
    const mp4r = await h.exportMedia('mp4', path.join(work, 'reorder.mp4'));
    assert.ok(Math.abs(mp4r.duration - 20) < 0.4, 'reorder mp4 ' + mp4r.duration);
    step('reorder', { by: reorderedBy, chips: order, mp4: mp4r });
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => Number(document.querySelector('[data-testid="segment-chip"]')?.dataset.start) < 1);

    // 6) 按字幕文字剪：剪掉 FIRST_LINE（1–2s）→ 成片 19s
    const firstRow = page.getByRole('button', { name: 'FIRST_LINE' }).locator('..');
    await firstRow.hover();
    await firstRow.getByRole('button', { name: '剪掉这句' }).click();
    await h.waitSummary(/成片 19\.0 秒/);
    step('textCut', { chips: await h.chips(), summary: await h.summary() });

    // 7) AI 模型：本机假接口 + 加密 Key
    await page.getByRole('button', { name: '设置' }).click();
    await page.getByLabel('API Key').fill('sk-verify-123456');
    await page.getByLabel('Base URL').fill(`http://127.0.0.1:${mock.port}/v1`);
    await page.getByLabel('模型名').fill('mock-model');
    await h.btn('保存').click();
    await page.getByLabel('Base URL').waitFor({ state: 'hidden' });
    const settingsRaw = fs.readFileSync(path.join(profile, 'settings.json'), 'utf8');
    const keyEncrypted = !settingsRaw.includes('sk-verify-123456');
    step('aiSettings', { keyEncrypted, protectedPrefix: settingsRaw.includes('protected:') });
    assert.ok(keyEncrypted, 'API key must not be stored in plain text');
    await h.btn('AI 建议删句').click();
    const sug = page.getByRole('dialog', { name: 'AI 建议删除的句子' });
    await sug.waitFor();
    assert.ok((await sug.textContent()).includes('UM_FILLER'));
    await page.screenshot({ path: path.join(shots, 'ai-suggest.png') });
    await sug.getByRole('button', { name: '删除选中的 1 句' }).click();
    await h.waitSummary(/成片 18\.0 秒/);
    assert.equal(mock.calls.length, 1);
    assert.equal(mock.calls[0].url, '/v1/chat/completions');
    assert.equal(mock.calls[0].auth, 'Bearer sk-verify-123456');
    step('aiSuggest', { calls: mock.calls.length, url: mock.calls[0].url, summary: await h.summary() });

    // 8) 保存项目
    const projectFile = path.join(work, '我的剪辑.clipscribe');
    await h.saveAs(projectFile);
    await page.keyboard.press('Control+s');
    await page.getByTestId('project-name').waitFor();
    const proj = JSON.parse(fs.readFileSync(projectFile, 'utf8'));
    saved = { chips: await h.chips(), summary: await h.summary(), cues: proj.subtitles.length, segs: proj.segments.length };
    step('saveProject', saved);
    await page.screenshot({ path: path.join(shots, 'edit-hero.png') });
  } catch (e) {
    await page.screenshot({ path: path.join(shots, 'fail-1.png') }).catch(() => {});
    report.failDom = await page.evaluate(() => document.body.innerText.slice(0, 1500)).catch(() => null);
    console.error(JSON.stringify(report, null, 2));
    throw e;
  } finally {
    await app.close().catch(() => {});
  }

  // 9) 关掉重开 → 最近项目打开
  ({ app, page } = await launch());
  try {
    const h = helpers(app, page);
    const recent = page.getByTestId('recent-projects').getByRole('button', { name: /我的剪辑\.clipscribe/ });
    await recent.click();
    await page.getByTestId('project-name').waitFor();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="segment-chip"]').length > 0);
    await h.waitSummary(/成片 18\.0 秒/);
    const reopened = { chips: await h.chips(), summary: await h.summary() };
    assert.deepEqual(reopened.chips, saved.chips);
    assert.equal(reopened.summary, saved.summary);
    await page.getByRole('tab', { name: /^字幕(?!样式)/ }).click();
    await page.getByTestId('cue-text').getByText('FIRST_LINE', { exact: true }).first().waitFor();
    step('reopen', reopened);
    // 自动保存：再分一刀，1.5s 后写回项目文件
    await h.seek(27);
    await page.keyboard.press('s');
    await page.waitForTimeout(2500);
    const proj2 = JSON.parse(fs.readFileSync(path.join(work, '我的剪辑.clipscribe'), 'utf8'));
    assert.equal(proj2.segments.length, saved.segs + 1, 'autosave segments');
    step('autosave', { segments: proj2.segments.length });
    await page.screenshot({ path: path.join(shots, 'reopen.png') });
    report.ok = true;
  } finally {
    await app.close().catch(() => {});
    mock.server.close();
    console.log(JSON.stringify(report, null, 2));
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => setTimeout(() => process.exit(), 500).unref());
