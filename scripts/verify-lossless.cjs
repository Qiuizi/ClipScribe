/**
 * 打包版无损快速导出实机验证：
 *  1. 5 分钟 720p H.264 素材 → 界面选 3 分钟区间 → 导出面板里勾「无损快速导出」→ 先看到实际切点 → 导出
 *     对照普通导出的耗时、体积；检查 -c copy（编码不变）、时长、旁挂 SRT 已按实际切点重映射
 *  2. 多片段（主进程接口）：两段 copy 后 concat，时长 = 两段实际长度之和
 *  3. 纯音频（M4A）无损导出
 *  4. AVI 导入 → 预览代理（userData/cache/proxy）能播，导出仍用原片
 * 用法：node scripts/verify-lossless.cjs [--out <截图目录>]
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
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

async function main() {
  const root = path.resolve(__dirname, '..');
  const outIdx = process.argv.indexOf('--out');
  const shots = outIdx > 0 ? path.resolve(process.argv[outIdx + 1]) : path.join(root, '.verify', 'lossless');
  fs.mkdirSync(shots, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-ll-'));
  const rel = process.env.CLIPSCRIBE_RELEASE_DIR || 'release';
  const exe = path.join(root, rel, 'win-unpacked/ClipScribe.exe');
  const ffmpeg = path.join(root, rel, 'win-unpacked/resources/app.asar.unpacked/resources/ffmpeg/ffmpeg.exe');
  assert.ok(fs.existsSync(exe), exe);
  const report = { exe, shots };
  const log = (k, v) => { report[k] = v; console.error('[lossless] ' + k + ' ' + JSON.stringify(v)); };

  const tg = performance.now();
  const src = path.join(work, 'long-demo.mp4');
  execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=300', '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=300',
    '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src]);
  log('source', { ...probe(ffmpeg, src), bytes: fs.statSync(src).size, generateMs: Math.round(performance.now() - tg) });
  const srt = path.join(work, 'long-demo.srt');
  fs.writeFileSync(srt, ['1\n00:00:50,000 --> 00:00:52,000\nBEFORE_RANGE\n', '2\n00:01:40,000 --> 00:01:42,000\nINSIDE_ONE\n', '3\n00:03:00,000 --> 00:03:02,000\nINSIDE_TWO\n', '4\n00:04:30,000 --> 00:04:32,000\nAFTER_RANGE\n'].join('\n'), 'utf8');
  const avi = path.join(work, 'legacy.avi');
  execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25:d=8', '-f', 'lavfi', '-i', 'sine=f=330:d=8', '-shortest', '-c:v', 'mpeg4', '-q:v', '5', '-g', '25', '-c:a', 'libmp3lame', avi]);
  const m4a = path.join(work, 'voice.m4a');
  execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=f=500:d=30', '-c:a', 'aac', m4a]);

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const profile = path.join(work, 'profile');
  const app = await _electron.launch({ executablePath: exe, args: ['--user-data-dir=' + profile], env, timeout: 60000 });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(60000);
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(1440, 900); w.center(); });
    const btn = (n) => page.getByRole('button', { name: n, exact: true });
    await page.getByText('把视频或音频拖进来', { exact: true }).waitFor();
    const openWith = (file) => app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, file);
    const saveAs = (file) => app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, file);
    const handleVal = async (id) => Number(await page.getByTestId(id).getAttribute('aria-valuenow'));
    const seek = async (t) => {
      await page.evaluate((x) => { document.querySelector('video').currentTime = x; }, t);
      await page.waitForFunction((x) => Math.abs(document.querySelector('video').currentTime - x) < 0.05, t);
      await page.waitForTimeout(300);
      await page.evaluate(() => document.activeElement?.blur?.());
    };
    const importFile = async (file) => {
      await openWith(file);
      await btn('打开').first().click();
      await page.getByText(path.basename(file), { exact: true }).first().waitFor();
      await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 1, null, { timeout: 120000 });
    };

    // 1) 长视频 + 字幕 + 区间 62s–242s
    await importFile(src);
    await page.waitForFunction(() => /选中 [\d.]+ 秒|选中/.test(document.querySelector('[data-testid="timeline-selection-summary"]')?.textContent ?? ''));
    await page.getByRole('tab', { name: /^字幕(?!样式)/ }).click();
    await openWith(srt);
    await btn('导入 SRT').click();
    await page.getByText('导入 4 条字幕', { exact: true }).waitFor();
    await seek(62.4); await page.keyboard.press('i');
    await seek(242); await page.keyboard.press('o');
    await page.waitForTimeout(300);
    const inT = await handleVal('trim-start-handle'); const outT = await handleVal('trim-end-handle');
    log('selection', { inT, outT });
    assert.ok(Math.abs(inT - 62.4) < 0.3 && Math.abs(outT - 242) < 0.3);
    await page.screenshot({ path: path.join(shots, 'hero.png') });

    await btn('导出').click();
    const dlg = page.getByRole('region', { name: '导出' });
    await dlg.waitFor();
    const slot = page.locator('[data-slot="lossless-fast-export"]');
    await slot.waitFor({ state: 'visible' });
    // 普通导出（计时）
    const normalOut = path.join(work, 'normal.mp4');
    await saveAs(normalOut);
    const tn = performance.now();
    await dlg.getByRole('button', { name: '导出 MP4…' }).click();
    await dlg.waitFor({ state: 'hidden', timeout: 600000 });
    const normalMs = Math.round(performance.now() - tn);
    const normal = { ms: normalMs, bytes: fs.statSync(normalOut).size, ...probe(ffmpeg, normalOut) };
    log('normalExport', normal);

    // 无损导出：勾选开关 → 先看到实际切点
    await btn('导出').click();
    await dlg.waitFor();
    await dlg.getByRole('radio', { name: 'MP4', exact: true }).click();
    await slot.getByRole('checkbox').first().check();
    const planBox = page.getByTestId('lossless-plan');
    await planBox.waitFor({ timeout: 60000 });
    const planText = (await planBox.textContent()).replace(/\s+/g, ' ');
    log('planShownBeforeExport', planText);
    assert.match(planText, /实际切点/);
    assert.match(planText, /入点比所选早/);
    await page.screenshot({ path: path.join(shots, 'lossless-panel.png') });
    const llOut = path.join(work, 'lossless.mp4');
    await saveAs(llOut);
    const tl = performance.now();
    await dlg.getByRole('button', { name: '无损导出…' }).click();
    await page.getByText(/^无损导出完成/).first().waitFor({ timeout: 600000 });
    const llMs = Math.round(performance.now() - tl);
    const ll = { ms: llMs, bytes: fs.statSync(llOut).size, ...probe(ffmpeg, llOut) };
    log('losslessExport', ll);
    const toast = (await page.getByText(/^无损导出完成.*实际/).first().textContent({ timeout: 15000 })) || '';
    log('toast', toast);
    assert.equal(ll.video, 'h264'); assert.equal(ll.audio, 'aac');
    const m = /实际 ([\d.]+)–([\d.]+)s/.exec(toast);
    assert.ok(m, 'toast shows aligned cut: ' + toast);
    const alignedStart = Number(m[1]);
    assert.ok(alignedStart <= inT + 0.01 && inT - alignedStart < 2.2, `aligned start ${alignedStart} vs requested ${inT} (gop 2s)`);
    assert.ok(Math.abs(ll.duration - (outT - alignedStart)) < 0.5, `lossless duration ${ll.duration} vs ${outT - alignedStart}`);
    assert.ok(Math.abs(normal.duration - (outT - inT)) < 0.4);
    // 旁挂 SRT：按实际切点重映射
    const sidecar = path.join(work, 'lossless.srt');
    assert.ok(fs.existsSync(sidecar), 'sidecar srt');
    const sc = fs.readFileSync(sidecar, 'utf8');
    log('sidecarSrt', sc);
    assert.ok(sc.includes('INSIDE_ONE') && sc.includes('INSIDE_TWO') && !sc.includes('BEFORE_RANGE') && !sc.includes('AFTER_RANGE'));
    const t1 = /(\d+):(\d+):(\d+),(\d+) --> .*\nINSIDE_ONE/.exec(sc);
    const first = +t1[1] * 3600 + +t1[2] * 60 + +t1[3] + +t1[4] / 1000;
    assert.ok(Math.abs(first - (100 - alignedStart)) < 0.05, `cue remap ${first} vs ${100 - alignedStart}`);
    log('speedup', { normalMs, losslessMs: llMs, factor: Number((normalMs / Math.max(1, llMs)).toFixed(1)) });
    assert.ok(llMs < normalMs, 'lossless should be faster');

    // 1b) 智能模式：无损开关下的子选项 → 先看到精确切点 → 导出，时长误差 ≤ 1 帧
    await btn('导出').click();
    await dlg.waitFor();
    await dlg.getByRole('radio', { name: 'MP4', exact: true }).click();
    await slot.getByRole('checkbox').first().check();
    const smartOpt = page.getByTestId('smart-cut-option');
    await smartOpt.waitFor();
    await smartOpt.getByRole('checkbox').check();
    const smartSummary = page.getByTestId('smart-cut-summary');
    await smartSummary.waitFor({ timeout: 60000 });
    const smartPlanText = ((await page.getByTestId('lossless-plan').textContent()) || '').replace(/\s+/g, ' ');
    log('smartPlanShownBeforeExport', smartPlanText);
    assert.match(smartPlanText, /精确到帧/);
    assert.match(smartPlanText, /重编码 \d+ 帧/);
    assert.match(smartPlanText, /原样拷贝 \d+ 帧/);
    assert.doesNotMatch(smartPlanText, /入点比所选早/);
    await page.screenshot({ path: path.join(shots, 'smart-panel.png') });
    const smartOut = path.join(work, 'smart.mp4');
    await saveAs(smartOut);
    const ts = performance.now();
    await dlg.getByRole('button', { name: '智能无损导出…' }).click();
    const smartToast = (await page.getByText(/^智能无损导出完成（/).first().textContent({ timeout: 600000 })) || '';
    const smartMs = Math.round(performance.now() - ts);
    const sm = { ms: smartMs, bytes: fs.statSync(smartOut).size, ...probe(ffmpeg, smartOut) };
    log('smartExport', sm);
    log('smartToast', smartToast);
    const sm2 = /实际 ([\d.]+)–([\d.]+)s/.exec(smartToast);
    assert.ok(sm2, 'smart toast shows exact cut: ' + smartToast);
    assert.ok(Math.abs(Number(sm2[1]) - inT) <= 1 / 30 + 0.002, `smart start ${sm2[1]} vs requested ${inT} (≤ 1 frame)`);
    assert.ok(Math.abs(Number(sm2[2]) - outT) <= 1 / 30 + 0.002, `smart end ${sm2[2]} vs requested ${outT} (≤ 1 frame)`);
    assert.ok(Math.abs(sm.duration - (outT - inT)) <= 2 / 30 + 0.01, `smart duration ${sm.duration} vs ${outT - inT}`);
    assert.equal(sm.video, 'h264'); assert.equal(sm.audio, 'aac');
    assert.ok(fs.existsSync(path.join(work, 'smart.srt')), 'sidecar srt for smart export');
    log('smartSpeed', { normalMs, losslessMs: llMs, smartMs, smartVsNormal: Number((normalMs / Math.max(1, smartMs)).toFixed(1)) });
    assert.ok(smartMs < normalMs, 'smart should be faster than a full re-encode');

    // 2) 多片段（主进程接口）
    const multiOut = path.join(work, 'multi.mp4');
    await saveAs(multiOut);
    const tm = performance.now();
    const multi = await page.evaluate((f) => window.api.media.exportLossless(f, { aspect: 'origin', ranges: [{ start: 31, end: 61.5 }, { start: 130, end: 160 }] }), src);
    assert.ok(multi.ok && multi.data, JSON.stringify(multi));
    const mp = probe(ffmpeg, multiOut);
    const expectMulti = multi.data.plan.segments.reduce((s, g) => s + (g.end - g.start), 0);
    log('multiSegment', { ms: Math.round(performance.now() - tm), plan: multi.data.plan.segments.map((g) => [g.start, g.end]), duration: mp.duration, expected: expectMulti, ...mp });
    assert.ok(Math.abs(mp.duration - expectMulti) < 0.6, `multi ${mp.duration} vs ${expectMulti}`);
    assert.equal(mp.video, 'h264');

    // 3) 纯音频 M4A
    await importFile(m4a).catch(() => {});
    await page.waitForTimeout(500);
    const m4aOut = path.join(work, 'voice-cut.m4a');
    await saveAs(m4aOut);
    const au = await page.evaluate((f) => window.api.media.exportLossless(f, { aspect: 'origin', start: 5, end: 15 }), m4a);
    assert.ok(au.ok && au.data, JSON.stringify(au));
    const ap = probe(ffmpeg, m4aOut);
    log('audioM4a', { ...ap, plan: au.data.plan.segments });
    assert.equal(ap.audio, 'aac'); assert.equal(ap.video, null);
    assert.ok(Math.abs(ap.duration - 10) < 0.3);

    // 4) AVI → 预览代理
    const t4 = performance.now();
    await importFile(avi);
    const prev = await page.evaluate(() => { const v = document.querySelector('video'); return { src: v.currentSrc.slice(0, 20), ready: v.readyState, err: v.error?.code ?? null, w: v.videoWidth, d: v.duration }; });
    log('aviPreview', { ...prev, ms: Math.round(performance.now() - t4) });
    assert.ok(prev.ready >= 1 && !prev.err && prev.w > 0 && prev.d > 7, JSON.stringify(prev));
    const proxyDir = path.join(profile, 'cache', 'proxy');
    const proxies = fs.existsSync(proxyDir) ? fs.readdirSync(proxyDir) : [];
    log('proxyCache', proxies.map((n) => [n, fs.statSync(path.join(proxyDir, n)).size]));
    assert.ok(proxies.some((n) => n.endsWith('.mp4')), 'proxy file in cache');
    await page.screenshot({ path: path.join(shots, 'avi-proxy.png') });
    // 导出仍用原片：无损导出 AVI 保持 .avi
    const aviOut = path.join(work, 'legacy-cut.avi');
    await saveAs(aviOut);
    const ar = await page.evaluate((f) => window.api.media.exportLossless(f, { aspect: 'origin', start: 2, end: 6 }), avi);
    assert.ok(ar.ok && ar.data, JSON.stringify(ar));
    log('aviLossless', { ...probe(ffmpeg, aviOut) });
    assert.equal(probe(ffmpeg, aviOut).video, 'mpeg4');
    report.ok = true;
  } finally {
    await app.close().catch(() => {});
    fs.writeFileSync(path.join(shots, 'lossless-report.json'), JSON.stringify(report, null, 2));
    fs.rmSync(work, { recursive: true, force: true });
  }
  console.log(JSON.stringify(report, null, 2));
}
main().catch((e) => { console.error(e); process.exit(1); });
