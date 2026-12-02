/**
 * 打包版核心流程实机验证：导入 → 时间轴选段 → 导出 MP4 / 音频 / 文字
 * 用法：node scripts/verify-packaged-flow.cjs [--out <截图目录>]
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { _electron } = require('playwright-core');

function probe(ffmpeg, file) {
  const res = spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8' });
  const err = res.stderr || '';
  const m = err.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const lines = err.split(/\r?\n/);
  const v = lines.find((l) => /Stream #.*Video:/.test(l)) || '';
  const a = lines.find((l) => /Stream #.*Audio:/.test(l)) || '';
  return {
    duration: m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0,
    video: v.match(/Video:\s*(\w+)/)?.[1] || null,
    audio: a.match(/Audio:\s*(\w+)/)?.[1] || null,
    size: v.match(/(\d{2,5})x(\d{2,5})/)?.[0] || null,
  };
}

async function main() {
  const root = path.resolve(__dirname, '..');
  const outIdx = process.argv.indexOf('--out');
  const shots = outIdx > 0 ? path.resolve(process.argv[outIdx + 1]) : path.join(root, '.verify', 'packaged');
  fs.mkdirSync(shots, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-flow-'));
  const exe = path.join(root, 'release/win-unpacked/ClipScribe.exe');
  const ffmpeg = path.join(root, 'release/win-unpacked/resources/app.asar.unpacked/resources/ffmpeg/ffmpeg.exe');
  assert.ok(fs.existsSync(exe), exe);
  assert.ok(fs.existsSync(ffmpeg), ffmpeg);
  const report = { exe, ffmpeg, shots };

  // 测试素材：30s 1280x720 testsrc2 + 440Hz 音频；语音样例 mp4（English sample.wav）
  const src = path.join(work, 'clipscribe-demo.mp4');
  execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=30',
    '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=30', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-preset', 'veryfast', '-c:a', 'aac', src]);
  const speech = path.join(work, 'speech-sample.mp4');
  execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=0x1d2433:s=1280x720:r=25',
    '-i', path.join(root, 'tests/fixtures/English sample.wav'), '-shortest', '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-c:a', 'aac', speech]);
  report.source = probe(ffmpeg, src);
  report.speechSource = probe(ffmpeg, speech);

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (!env.CLIPSCRIBE_MODELS_DIR && fs.existsSync(path.join(root, 'resources/asr/models'))) {
    env.CLIPSCRIBE_MODELS_DIR = path.join(root, 'resources/asr/models');
  }
  report.modelsDir = env.CLIPSCRIBE_MODELS_DIR || null;

  const t0 = performance.now();
  const app = await _electron.launch({ executablePath: exe, args: ['--user-data-dir=' + path.join(work, 'profile')], env, timeout: 60000 });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(60000);
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      w.setSize(1440, 900);
      w.center();
    });
    const btn = (name) => page.getByRole('button', { name, exact: true });
    await page.getByText('把视频或音频拖进来', { exact: true }).waitFor();
    report.startupMs = Math.round(performance.now() - t0);
    report.title = await page.title();
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(shots, 'import.png') });

    const choose = async (file) => {
      await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, file);
      await btn('打开').first().click();
      await page.getByText(path.basename(file), { exact: true }).first().waitFor();
      await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 1);
      await page.waitForFunction(() => /选中 [\d.]+ 秒/.test(document.querySelector('[data-testid="timeline-selection-summary"]')?.textContent ?? ''));
    };
    const saveAs = (file) => app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, file);
    const summary = async () => (await page.getByTestId('timeline-selection-summary').textContent()).trim();
    const handleVal = async (id) => Number(await page.getByTestId(id).getAttribute('aria-valuenow'));

    // 1) 导入
    await choose(src);
    report.importSummary = await summary();
    assert.match(report.importSummary, /选中 30\.0 秒/);

    // 2) 时间轴选段：真实鼠标拖动两端手柄
    const track = await page.getByTestId('timeline-track').boundingBox();
    const drag = async (id, ratio) => {
      const b = await page.getByTestId(id).boundingBox();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down();
      await page.mouse.move(track.x + track.width * ratio, b.y + b.height / 2, { steps: 12 });
      await page.mouse.up();
      await page.waitForTimeout(150);
    };
    // 记录拖动期间的指针事件；偶发失败时把现场一起报出来
    await page.evaluate(() => {
      window.__dragEvents = [];
      for (const t of ['pointerdown', 'pointerup', 'pointercancel', 'lostpointercapture', 'dragstart']) {
        document.addEventListener(t, (e) => window.__dragEvents.push(`${t}:${e.target?.dataset?.testid || e.target?.tagName}@${Math.round(e.clientX || 0)}`), true);
      }
    });
    await drag('trim-start-handle', 0.2);
    await drag('trim-end-handle', 0.5);
    let inT = await handleVal('trim-start-handle');
    let outT = await handleVal('trim-end-handle');
    report.dragSelection = { in: inT, out: outT, summary: await summary() };
    const dragEvents = async () => JSON.stringify(await page.evaluate(() => window.__dragEvents));
    if (!(inT > 4.5 && inT < 7.5)) assert.fail('drag in ~6s, got ' + inT + ' events ' + (await dragEvents()));
    if (!(outT > 13.5 && outT < 16.5)) assert.fail('drag out ~15s, got ' + outT + ' events ' + (await dragEvents()));

    // 键盘 I / O：把播放头移到 8s 设入点、18s 设出点
    const seek = async (t) => { await page.evaluate((x) => { const v = document.querySelector('video'); v.currentTime = x; }, t); const mm = String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(Math.floor(t % 60)).padStart(2, '0'); await page.waitForFunction((s) => (document.querySelector('[data-testid="timeline-time"]')?.textContent ?? '').includes(s), mm); await page.waitForTimeout(300); };
    await seek(8); await page.keyboard.press('i');
    await seek(18); await page.keyboard.press('o');
    await page.waitForTimeout(200);
    inT = await handleVal('trim-start-handle');
    outT = await handleVal('trim-end-handle');
    report.keySelection = { in: inT, out: outT, summary: await summary() };
    assert.ok(Math.abs(inT - 8) < 0.3 && Math.abs(outT - 18) < 0.3, `I/O expected 8-18, got ${inT}-${outT}`);
    const expected = outT - inT;
    await page.screenshot({ path: path.join(shots, 'select.png') });

    // 3) 导出 MP4
    await btn('导出').click();
    const dlg = page.getByRole('dialog', { name: '导出' });
    await dlg.waitFor();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(shots, 'export.png') });
    const outMp4 = path.join(work, 'out clip.mp4');
    await saveAs(outMp4);
    await dlg.getByRole('button', { name: '导出 MP4…' }).click();
    await page.getByText(/^导出完成/).first().waitFor({ timeout: 180000 });
    await dlg.waitFor({ state: 'hidden' });
    const pm = probe(ffmpeg, outMp4);
    report.mp4 = { file: outMp4, bytes: fs.statSync(outMp4).size, ...pm };
    assert.ok(Math.abs(pm.duration - expected) < 0.35, `mp4 ${pm.duration} vs ${expected}`);
    assert.equal(pm.video, 'h264'); assert.equal(pm.audio, 'aac');

    // 4) 导出音频 WAV + MP3
    report.audio = {};
    for (const [label, ext, codec] of [['WAV (.wav)', 'wav', 'pcm_s16le'], ['MP3 (.mp3)', 'mp3', 'mp3']]) {
      await btn('导出').click();
      await dlg.waitFor();
      await dlg.getByRole('tab', { name: '音频' }).click();
      await dlg.getByRole('button', { name: new RegExp('^' + label.replace(/[().]/g, '\\$&')) }).click();
      const target = path.join(work, 'out audio.' + ext);
      await saveAs(target);
      const before = await page.getByText(/^导出完成/).count();
      await dlg.getByRole('button', { name: `导出 ${ext.toUpperCase()}…` }).click();
      await dlg.waitFor({ state: 'hidden', timeout: 180000 });
      assert.ok(fs.existsSync(target), target);
      const pa = probe(ffmpeg, target);
      report.audio[ext] = { file: target, bytes: fs.statSync(target).size, ...pa };
      assert.ok(Math.abs(pa.duration - expected) < 0.35, `${ext} ${pa.duration} vs ${expected}`);
      assert.equal(pa.video, null); assert.equal(pa.audio, codec);
      void before;
    }
    await page.screenshot({ path: path.join(shots, 'after-export.png') });

    // 5) 真实转写（语音样例）+ 字幕编辑 + 导出 SRT / TXT
    await choose(speech);
    await page.getByRole('tab', { name: /^字幕/ }).click();
    const asrBtn = btn('语音转写');
    report.asrEnabled = await asrBtn.isEnabled();
    if (report.asrEnabled) {
      const ta = performance.now();
      await asrBtn.click();
      await page.getByText(/转写完成.*条字幕/).first().waitFor({ timeout: 300000 });
      report.asr = { ms: Math.round(performance.now() - ta), cues: Number(((await page.locator('body').textContent()).match(/(\d+)\s*条字幕/) || [])[1] || 0) };
      await page.locator('button.truncate').first().click();
      const editor = page.locator('textarea').first();
      report.asr.firstCue = (await editor.inputValue()).trim();
      await editor.fill('Edited by packaged verification.');
    } else {
      const srt = path.join(work, 'manual.srt');
      fs.writeFileSync(srt, '1\n00:00:01,000 --> 00:00:03,000\nHELLO_CLIP\n', 'utf8');
      await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, srt);
      await btn('导入 SRT').click();
      await page.getByText('导入 1 条字幕', { exact: true }).waitFor();
    }
    await page.screenshot({ path: path.join(shots, 'transcript.png') });
    report.text = {};
    for (const [label, ext] of [['SRT 字幕', 'srt'], ['TXT 纯文本', 'txt']]) {
      await btn('导出').click();
      await dlg.waitFor();
      await dlg.getByRole('tab', { name: '文本' }).click();
      await dlg.getByRole('button', { name: new RegExp('^' + label) }).click();
      const target = path.join(work, 'out text.' + ext);
      await saveAs(target);
      await dlg.getByRole('button', { name: '导出文稿…' }).click();
      await page.getByText('已导出至 ' + target, { exact: true }).first().waitFor();
      const text = fs.readFileSync(target, 'utf8');
      report.text[ext] = { file: target, bytes: Buffer.byteLength(text), head: text.slice(0, 200) };
      if (report.asrEnabled) assert.ok(text.includes('Edited by packaged verification.'), ext);
      if (ext === 'srt') assert.match(text, /\d\d:\d\d:\d\d,\d{3} --> \d\d:\d\d:\d\d,\d{3}/);
    }
    await choose(src);
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(shots, 'hero.png') });
    report.ok = true;
  } finally {
    await app.close().catch(() => {});
    console.log(JSON.stringify(report, null, 2));
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
