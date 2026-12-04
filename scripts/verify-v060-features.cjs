/**
 * v0.6.0 新功能实机验证（打包版，不动真实鼠标，全部键盘按键 / 按钮点击 / 输入框输入）：
 *  1) ? 打开快捷键一览，内容 = 注册表里的全部快捷键；再按 ? / Esc 关闭
 *  2) [ / ] 与按钮跳到上 / 下一个关键帧；G 聚焦「跳转」输入框，输入时间回车跳转；错误输入不生效
 *  3) 入点 / 出点输入框手敲时间，超出范围会夹到片长
 *  4) 静音自动分段：检测 → 时间轴出现静音条纹、分割成 4 段 → 撤销 / 重做 → 一键删除全部静音 → 导出 SRT 字幕重映射、MP4 时长
 *  5) 启动检查新版本（本机假 Release 接口）：非打扰式提示、打开 Release 页（只调用被替换的 openExternal）、忽略后不再提示
 *  6) 设置里关闭后不再联网；联网失败 / 限流时静默
 * 用法：node scripts/verify-v060-features.cjs [--out <截图目录>]
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync, spawnSync } = require('node:child_process');
const { _electron } = require('playwright-core');

const probeDuration = (ffmpeg, file) => {
  const err = spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8' }).stderr || '';
  const m = err.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0;
};

/** 本机假 GitHub Releases：/latest 返回 v99.0.0，/limited 返回 403，其它 404 */
function startMockReleases() {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/latest') return res.end(JSON.stringify({ tag_name: 'v99.0.0', name: 'ClipScribe 99.0.0', html_url: 'https://github.com/Qiuizi/ClipScribe/releases/tag/v99.0.0', draft: false, prerelease: false }));
    if (req.url === '/limited') { res.statusCode = 403; return res.end('{"message":"API rate limit exceeded"}'); }
    res.statusCode = 404;
    res.end('{}');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, hits, port: server.address().port })));
}

async function main() {
  const root = path.resolve(__dirname, '..');
  const outIdx = process.argv.indexOf('--out');
  const shots = outIdx > 0 ? path.resolve(process.argv[outIdx + 1]) : path.join(root, '.verify', 'v060');
  fs.mkdirSync(shots, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-v060-'));
  const rel = process.env.CLIPSCRIBE_RELEASE_DIR || 'release';
  const exe = path.join(root, rel, 'win-unpacked/ClipScribe.exe');
  const ffmpeg = path.join(root, rel, 'win-unpacked/resources/app.asar.unpacked/resources/ffmpeg/ffmpeg.exe');
  assert.ok(fs.existsSync(exe), exe);
  const report = { steps: {} };
  const step = (k, v) => { report.steps[k] = v; console.error('[v060] ' + k + ' ' + JSON.stringify(v)); };
  const shot = (page, name) => page.screenshot({ path: path.join(shots, name) });

  // 12 秒：0–3 响，3–5.5 静音，5.5–9 响，9–12 静音；每秒一个关键帧
  const src = path.join(work, 'speech-gaps.mp4');
  execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=12', '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=12',
    '-af', "volume=0:enable='between(t,3,5.5)+gte(t,9)'", '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-g', '30', '-keyint_min', '30', '-sc_threshold', '0', '-c:a', 'aac', src]);
  const srt = path.join(work, 'speech-gaps.srt');
  fs.writeFileSync(srt, ['1\n00:00:01,000 --> 00:00:02,000\nFIRST_LINE\n', '2\n00:00:06,000 --> 00:00:07,000\nSECOND_LINE\n', '3\n00:00:10,000 --> 00:00:11,000\nIN_SILENCE\n'].join('\n'), 'utf8');

  const mock = await startMockReleases();
  const base = `http://127.0.0.1:${mock.port}`;
  const env0 = { ...process.env };
  delete env0.ELECTRON_RUN_AS_NODE;
  const launch = async (profile, updateUrl) => {
    const env = { ...env0, CLIPSCRIBE_UPDATE_URL: updateUrl };
    const app = await _electron.launch({ executablePath: exe, args: ['--user-data-dir=' + profile], env, timeout: 60000 });
    const page = await app.firstWindow();
    page.setDefaultTimeout(30000);
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(1440, 900); w.center(); });
    await page.getByText('把视频或音频拖进来', { exact: true }).waitFor();
    await app.evaluate(({ shell }) => { globalThis.__opened = []; shell.openExternal = async (u) => { globalThis.__opened.push(u); }; });
    return { app, page };
  };
  const profile = path.join(work, 'profile');
  const btn = (page, name) => page.getByRole('button', { name, exact: true });
  const chips = (page) => page.getByTestId('segment-chip').evaluateAll((els) => els.map((e) => [Number(e.dataset.start), Number(e.dataset.end)]));
  const waitChips = (page, n) => page.waitForFunction((k) => document.querySelectorAll('[data-testid="segment-chip"]').length === k, n);
  const waitBands = (page, n) => page.waitForFunction((k) => document.querySelectorAll('[data-testid="timeline-silence"]').length === k, n);
  const videoTime = (page) => page.evaluate(() => document.querySelector('video').currentTime);
  const waitTime = (page, t, tol = 0.06) => page.waitForFunction(([x, e]) => Math.abs(document.querySelector('video').currentTime - x) < e, [t, tol]);
  const blurAll = (page) => page.evaluate(() => document.activeElement?.blur?.());
  const summary = async (page) => (await page.getByTestId('timeline-selection-summary').textContent()).trim();

  let { app, page } = await launch(profile, base + '/latest');
  try {
    await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, src);
    await btn(page, '打开').first().click();
    await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 1);
    await page.waitForFunction(() => /选中 12\.0 秒/.test(document.querySelector('[data-testid="timeline-selection-summary"]')?.textContent ?? ''));
    await page.getByRole('tab', { name: /^字幕(?!样式)/ }).click();
    await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, srt);
    await btn(page, '导入 SRT').click();
    await page.getByText('导入 3 条字幕', { exact: true }).waitFor();

    // ── 1) 快捷键一览 ──
    await blurAll(page);
    await page.keyboard.press('?');
    const dlg = page.getByTestId('shortcuts-dialog');
    await dlg.waitFor();
    const listed = await dlg.locator('[data-shortcut]').evaluateAll((els) => els.map((e) => e.dataset.shortcut));
    const text = await dlg.textContent();
    assert.equal(listed.length, 22, 'registry has 22 shortcuts: ' + listed.join(','));
    for (const needle of ['跳到上一个关键帧', '跳到下一个关键帧', '输入时间并跳转', '在播放头处分割', '撤销']) assert.ok(text.includes(needle), needle);
    await shot(page, 'shortcuts.png');
    await page.keyboard.press('?');
    await dlg.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: /快捷键/ }).first().click();
    await dlg.waitFor();
    await page.keyboard.press('Escape');
    await dlg.waitFor({ state: 'hidden' });
    step('shortcutsDialog', { listed: listed.length, openedBy: ['?', 'button'], closedBy: ['?', 'Esc'] });

    // ── 2) 关键帧跳转 + 输入时间跳转 ──
    await page.waitForFunction(() => !document.querySelector('[data-testid="next-keyframe"]')?.disabled);
    await page.evaluate(() => { document.querySelector('video').currentTime = 3.4; });
    await waitTime(page, 3.4, 0.05);
    await page.waitForTimeout(300);
    await blurAll(page);
    await page.keyboard.press(']');
    await waitTime(page, 4);
    await page.keyboard.press('[');
    await waitTime(page, 3);
    await page.keyboard.press('[');
    await waitTime(page, 2);
    await btn(page, '下一个关键帧').click();
    await waitTime(page, 3);
    await btn(page, '上一个关键帧').click();
    await waitTime(page, 2);
    step('keyframeJump', { keys: '[ ]', buttons: 'prev/next', landed: [4, 3, 2, 3, 2] });
    await page.keyboard.press('g');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'goto-time-input');
    await page.keyboard.type('0:07.5');
    await page.keyboard.press('Enter');
    await waitTime(page, 7.5);
    await page.keyboard.press('g');
    await page.keyboard.type('banana');
    await page.keyboard.press('Enter');
    assert.equal(await page.getByTestId('goto-time').getAttribute('aria-invalid'), 'true');
    await page.keyboard.press('Escape');
    assert.ok(Math.abs((await videoTime(page)) - 7.5) < 0.06, 'bad input must not move the playhead');
    await page.keyboard.press('g');
    await page.keyboard.type('99');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('video').currentTime > 11.9);
    step('gotoTime', { typed: ['0:07.5 → 7.5s', 'banana → rejected', '99 → clamped to end'] });

    // ── 3) 手敲入点 / 出点 ──
    await page.getByTestId('in-time').fill('2.5');
    await page.getByTestId('in-time').press('Enter');
    await page.getByTestId('out-time').fill('0:09');
    await page.getByTestId('out-time').press('Enter');
    await page.waitForFunction(() => /选中 6\.5 秒/.test(document.querySelector('[data-testid="timeline-selection-summary"]')?.textContent ?? ''));
    step('inOutTyped', { in: '2.5', out: '0:09', summary: await summary(page) });
    await page.getByTestId('in-time').fill('0');
    await page.getByTestId('in-time').press('Enter');
    await page.getByTestId('out-time').fill('1:00');
    await page.getByTestId('out-time').press('Enter');
    await page.waitForFunction(() => /选中 12\.0 秒/.test(document.querySelector('[data-testid="timeline-selection-summary"]')?.textContent ?? ''));
    await blurAll(page);

    // ── 4) 静音自动分段 ──
    await page.getByTestId('silence-noise').fill('-35');
    await page.getByTestId('silence-mindur').fill('0.5');
    await page.getByTestId('silence-detect').click();
    await waitChips(page, 4);
    await waitBands(page, 2);
    const split = await chips(page);
    assert.deepEqual(split.map(([a, b]) => [+a.toFixed(1), +b.toFixed(1)]).slice(0, 3).map(([a]) => Math.round(a * 2) / 2), [0, 3, 5.5]);
    assert.equal(await page.getByTestId('silence-count').textContent(), '2');
    await shot(page, 'silence.png');
    step('silenceSplit', { chips: split, bands: 2, note: (await page.getByTestId('silence-note').textContent()).trim() });
    await page.keyboard.press('Control+z');
    await waitChips(page, 1);
    await waitBands(page, 0);
    await page.keyboard.press('Control+Shift+z');
    await waitChips(page, 4);
    await waitBands(page, 2);
    step('silenceUndoRedo', { undo: '1 chip / 0 bands', redo: '4 chips / 2 bands' });
    // 调高最短时长：只剩 9–12 的 3 秒静音？（3–5.5 是 2.5 秒）→ 先撤销再用 3 秒测试可调参数
    await page.keyboard.press('Control+z');
    await waitChips(page, 1);
    await page.getByTestId('silence-mindur').fill('2.8');
    await page.getByTestId('silence-detect').click();
    await waitChips(page, 2);
    await waitBands(page, 1);
    step('silenceParamsAdjustable', { minDur: 2.8, chips: (await chips(page)).length, bands: 1 });
    await page.keyboard.press('Control+z');
    await waitChips(page, 1);
    await page.getByTestId('silence-mindur').fill('0.5');
    await page.getByTestId('silence-detect').click();
    await waitChips(page, 4);
    // 单段删除
    await page.getByTestId('silence-delete-one').first().click();
    await waitChips(page, 3);
    await waitBands(page, 1);
    await page.keyboard.press('Control+z');
    await waitChips(page, 4);
    await waitBands(page, 2);
    // 一键删全部
    await page.getByTestId('silence-delete-all').click();
    await waitChips(page, 2);
    await waitBands(page, 0);
    await page.waitForFunction(() => /成片 6\.5 秒 · 2 段/.test(document.querySelector('[data-testid="timeline-selection-summary"]')?.textContent ?? ''));
    await shot(page, 'silence-deleted.png');
    step('silenceDeleteAll', { chips: await chips(page), summary: await summary(page) });
    // 导出 SRT / MP4
    const saveAs = (file) => app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, file);
    const exp = page.getByRole('region', { name: '导出' });
    await btn(page, '导出').click();
    await exp.waitFor();
    await exp.getByRole('radio', { name: 'SRT 字幕', exact: true }).click();
    await exp.getByRole('tab', { name: '跟随剪辑选区' }).click();
    const srtOut = path.join(work, 'out.srt');
    await saveAs(srtOut);
    await exp.getByRole('button', { name: '导出文稿…' }).click();
    await page.getByText('已导出至 ' + srtOut, { exact: true }).first().waitFor();
    await page.keyboard.press('Escape');
    const srtText = fs.readFileSync(srtOut, 'utf8');
    assert.ok(srtText.includes('FIRST_LINE') && srtText.includes('SECOND_LINE'));
    assert.ok(!srtText.includes('IN_SILENCE'), 'cue inside deleted silence must be dropped');
    // 静音边界是 ffmpeg 报的（AAC 起始延迟使它在 3.008 / 5.504 附近），所以 6.0 − 2.496 ≈ 3.504
    assert.match(srtText, /00:00:03,50\d --> 00:00:04,50\d\s+SECOND_LINE/, 'SECOND_LINE shifts earlier by the removed silence: ' + srtText);
    await btn(page, '导出').click();
    await exp.waitFor();
    const mp4Out = path.join(work, 'out.mp4');
    await saveAs(mp4Out);
    await exp.getByRole('button', { name: '导出 MP4…' }).click();
    await exp.waitFor({ state: 'hidden', timeout: 180000 });
    const dur = probeDuration(ffmpeg, mp4Out);
    assert.ok(Math.abs(dur - 6.5) < 0.4, 'mp4 duration ' + dur);
    step('silenceExport', { srtShifted: (/(\d\d:\d\d:\d\d,\d+) --> [^\n]*\s+SECOND_LINE/.exec(srtText) || [])[1], droppedCue: 'IN_SILENCE', mp4Duration: +dur.toFixed(2) });

    // ── 5) 新版本提示 ──
    const banner = page.getByTestId('update-banner');
    await banner.waitFor({ timeout: 15000 });
    assert.match(await banner.textContent(), /发现新版本 99\.0\.0/);
    await shot(page, 'update-banner.png');
    assert.ok(mock.hits.includes('/latest'));
    await banner.getByRole('button', { name: '打开 Release 页' }).click();
    await banner.waitFor({ state: 'hidden' });
    const opened = await app.evaluate(() => globalThis.__opened);
    assert.deepEqual(opened, ['https://github.com/Qiuizi/ClipScribe/releases/tag/v99.0.0']);
    step('updateBanner', { shown: true, opened });

    // ── 6) 设置里关闭 ──
    await page.getByRole('button', { name: '设置', exact: true }).first().click();
    const cb = page.getByTestId('settings-check-updates');
    await cb.waitFor();
    assert.equal(await cb.isChecked(), true);
    await shot(page, 'settings-update.png');
    await cb.uncheck();
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByText('设置已保存', { exact: true }).waitFor();
    await app.close();
    app = null;

    const hitsBefore = mock.hits.length;
    ({ app, page } = await launch(profile, base + '/latest'));
    await page.waitForTimeout(6000);
    assert.equal(await page.getByTestId('update-banner').count(), 0);
    assert.equal(mock.hits.length, hitsBefore, 'with the switch off the app must not call the release API');
    step('updateCheckOff', { requests: 0 });
    await app.close();
    app = null;

    // 联网失败 / 限流：安静，不提示、不弹错
    for (const [name, url] of [['rateLimited', base + '/limited'], ['unreachable', 'http://127.0.0.1:9/latest'], ['notFound', base + '/nope']]) {
      ({ app, page } = await launch(path.join(work, 'profile-' + name), url));
      await page.waitForTimeout(5500);
      assert.equal(await page.getByTestId('update-banner').count(), 0, name);
      assert.equal(await page.locator('.fade-up', { hasText: /更新|失败|错误/ }).count(), 0, name + ' must not toast');
      await app.close();
      app = null;
    }
    step('updateCheckSilentOnFailure', { cases: ['403 rate limit', 'connection refused', '404'] });
  } finally {
    if (app) await app.close().catch(() => undefined);
    mock.server.close();
    fs.writeFileSync(path.join(shots, 'v060-features-report.json'), JSON.stringify(report, null, 2));
    fs.rmSync(work, { recursive: true, force: true });
  }
  console.log('[v060] ALL PASSED');
}

main().catch((e) => { console.error(e); process.exit(1); });
