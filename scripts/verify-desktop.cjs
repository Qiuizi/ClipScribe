const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { _electron } = require('playwright-core');

function probeWithFfmpeg(ffmpegPath, filePath) {
  const res = spawnSync(ffmpegPath, ['-hide_banner', '-i', filePath], { encoding: 'utf8' });
  const stderr = res.stderr || '';
  const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const duration = durMatch ? Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3]) : 0;
  const lines = stderr.split(/\r?\n/);
  const videoLine = lines.find((l) => /Stream #\d+:\d+.*?: Video:/.test(l) && !/\(attached pic\)/i.test(l)) || '';
  const audioLine = lines.find((l) => /Stream #\d+:\d+.*?: Audio:/.test(l)) || '';
  return {
    duration,
    hasVideo: !!videoLine,
    hasAudio: !!audioLine,
    videoCodec: videoLine.match(/Video:\s*(\w+)/)?.[1] || '',
    audioCodec: audioLine.match(/Audio:\s*(\w+)/)?.[1] || '',
  };
}

function brightPixelsAt(ffmpegPath, filePath, timeSec) {
  const rgb = execFileSync(ffmpegPath, [
    '-loglevel', 'error', '-ss', String(timeSec), '-i', filePath, '-frames:v', '1',
    '-vf', 'scale=320:240', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
  ]);
  let bright = 0;
  for (let i = 0; i < rgb.length; i += 3) {
    if (rgb[i] > 150 && rgb[i + 1] > 150) bright++;
  }
  return bright;
}

async function main() {
  const root = path.resolve(__dirname, '..');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-desktop-'));
  const packaged = process.argv.includes('--packaged');
  const env = { ...process.env, CLIPSCRIBE_MODELS_DIR: process.env.CLIPSCRIBE_MODELS_DIR || path.join(root, 'resources/asr/models') };
  delete env.ELECTRON_RUN_AS_NODE;

  const tStart = performance.now();
  const app = await _electron.launch({
    executablePath: packaged ? path.join(root, 'release/win-unpacked/ClipScribe.exe') : require('electron'),
    args: [...(packaged ? [] : [root]), '--user-data-dir=' + path.join(work, 'profile')],
    env, cwd: root, timeout: 45000,
  });

  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(90000);
    const button = (name) => page.getByRole('button', { name, exact: true });
    await button('打开音视频').first().waitFor();
    const startupMs = Math.round(performance.now() - tStart);
    assert.equal(await page.title(), 'ClipScribe');

    // 无任务时不展示任务进度状态
    assert.ok(!(await page.getByTestId('bottom-task-bar').textContent()).includes('%'));

    const ff = await page.evaluate(() => window.api.settings.detectFfmpeg());
    assert.ok(ff && fs.existsSync(ff.path), 'native preload missing');

    // 设置加密脱敏校验
    const fakeKey = 'clipscribe-test-credential';
    const view = await page.evaluate(async (key) => {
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
      await button('打开音视频').first().waitFor();
    }

    const chinese = process.argv.includes('--zh');
    const recording = path.join(root, 'tests/fixtures', chinese ? '中文 sample.wav' : 'English sample.wav');
    const sampleMp4 = path.join(work, 'sample.mp4');
    execFileSync(ff.path, [
      '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=blue:s=320x240:r=20',
      '-i', recording, '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', sampleMp4,
    ]);

    // 准备 60s 音视频、10s 纯音频、2s 无音轨视频、损坏音频与测试 SRT
    const clipSrc60 = path.join(work, 'clip60.mp4');
    execFileSync(ff.path, [
      '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=blue:s=320x240:r=20',
      '-f', 'lavfi', '-i', 'sine=f=440:r=48000',
      '-t', '60', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', clipSrc60,
    ]);
    const pureWav10 = path.join(work, 'pure10.wav');
    execFileSync(ff.path, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=f=520:r=48000', '-t', '10', pureWav10]);
    const silentMp4 = path.join(work, 'silent2.mp4');
    execFileSync(ff.path, [
      '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=green:s=320x240:r=20',
      '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', silentMp4,
    ]);
    const brokenWav = path.join(work, 'broken.wav');
    fs.writeFileSync(brokenWav, 'not-a-valid-wave-file');
    const timedSrt = path.join(work, 'timed.srt');
    fs.writeFileSync(
      timedSrt,
      '1\n00:00:09,000 --> 00:00:11,000\nCROSSING_CUE\n\n' +
        '2\n00:00:12,000 --> 00:00:14,000\nORIGINAL_MIDDLE\n\n' +
        '3\n00:00:30,000 --> 00:00:32,000\nOUTSIDE_CUE\n',
      'utf8'
    );

    async function choose(file) {
      await app.evaluate(({ dialog }, f) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
      }, file);
      await button('打开音视频').first().click();
      await page.getByText(path.basename(file), { exact: true }).first().waitFor();
    }

    async function saveAs(file) {
      await app.evaluate(({ dialog }, f) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: f });
      }, file);
    }

    async function cancelSave() {
      await app.evaluate(({ dialog }) => {
        dialog.showSaveDialog = async () => ({ canceled: true, filePath: undefined });
      });
    }

    // 1) 保留现有 ASR 取消 + 转写 + 编辑 + 4 种文稿导出回归
    await choose(recording);
    if (chinese) await page.locator('select').filter({ has: page.locator('option[value="zh"]') }).selectOption('zh');
    await button('语音转写').click();
    // 未知总量的实时 ASR 任务：底部任务栏显示阶段/处理量，不显示百分比
    await page.waitForFunction(() => {
      const txt = document.querySelector('[data-testid="bottom-task-bar"]')?.textContent ?? '';
      return txt.length > 0 && !txt.includes('%');
    });
    await button('取消转写').click();
    await page.getByText('转写已取消', { exact: true }).first().waitFor();

    await choose(sampleMp4);
    await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 1);
    await button('语音转写').click();
    await page.getByText(/转写完成.*条字幕/).first().waitFor();

    const firstCue = page.locator('button.truncate').first();
    await firstCue.click();
    const editor = page.locator('textarea').first();
    const originalRecognized = await editor.inputValue();
    assert.ok((chinese ? /[\u3400-\u9fff]/ : /[a-z]{2}/i).test(originalRecognized), originalRecognized);
    await editor.fill('Edited transcript from the same timeline.');

    const formatsSelect = page.locator('select').filter({ has: page.locator('option[value="aiMarkdown"]') });
    for (const [kind, label, ext] of [
      ['srt', 'SRT 字幕 .srt', 'srt'],
      ['txt', 'TXT 纯文本 .txt', 'txt'],
      ['markdown', 'Markdown .md', 'md'],
      ['aiMarkdown', 'AI Markdown .ai.md', 'ai.md'],
    ]) {
      await formatsSelect.selectOption(kind);
      await button('导出…').last().click();
      const dlg = page.getByRole('dialog', { name: '导出' });
      await dlg.waitFor();
      await dlg.getByRole('button', { name: label, exact: true }).click();
      const target = path.join(work, 'asr-export.' + ext);
      await saveAs(target);
      await dlg.getByRole('button', { name: '导出文稿…', exact: true }).click();
      await page.getByText('已导出至 ' + target, { exact: true }).waitFor();
      const text = fs.readFileSync(target, 'utf8');
      assert.ok(text.includes('Edited transcript from the same timeline.'), kind);
      if (kind === 'srt') assert.ok(text.includes(' --> '));
      if (kind === 'aiMarkdown') assert.ok(text.includes('### ['));
    }

    // 2) 60 秒样例时间轴交互（点击、拖动、键盘、双手柄、选区外寻点、10-26s @ 2x）
    await choose(clipSrc60);
    await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 1);
    await page.getByTestId('timeline-selection-summary').waitFor();
    assert.ok((await page.getByTestId('timeline-selection-summary').textContent()).includes('选中 60.0 秒'));

    // 导入 timed.srt 并编辑第 2 条字幕
    await app.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
    }, timedSrt);
    await button('导入 SRT').click();
    await page.getByText('导入 3 条字幕', { exact: true }).waitFor();
    await page.locator('button.truncate', { hasText: 'ORIGINAL_MIDDLE' }).click();
    await page.locator('textarea').first().fill('EDITED_MIDDLE');

    const track = page.getByTestId('timeline-track');
    const box = await track.boundingBox();
    assert.ok(box && box.width > 100);

    // 点击轨道 50% -> 约 30s
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height / 2);
    await page.waitForTimeout(120);
    let curT = await page.evaluate(() => document.querySelector('video')?.currentTime ?? 0);
    assert.ok(curT > 27 && curT < 33, `click seek expected ~30s, got ${curT}`);

    // 拖动播放头到 ~40% (24s)
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.65, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(120);
    curT = await page.evaluate(() => document.querySelector('video')?.currentTime ?? 0);
    assert.ok(curT > 36 && curT < 42, `drag seek expected ~39s, got ${curT}`);

    // 键盘左右微调播放头
    await track.focus();
    const beforeKey = await page.evaluate(() => document.querySelector('video')?.currentTime ?? 0);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(100);
    const afterKey = await page.evaluate(() => document.querySelector('video')?.currentTime ?? 0);
    assert.ok(afterKey > beforeKey + 0.5, `keyboard ArrowRight failed: ${beforeKey} -> ${afterKey}`);

    // 拖动双手柄并核对侧栏输入框同步
    const startHandle = page.getByTestId('trim-start-handle');
    const endHandle = page.getByTestId('trim-end-handle');
    const sBox = await startHandle.boundingBox();
    const eBox = await endHandle.boundingBox();
    assert.ok(sBox && eBox);
    await page.mouse.move(sBox.x + sBox.width / 2, sBox.y + sBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * (10 / 60), box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    await page.mouse.move(eBox.x + eBox.width / 2, eBox.y + eBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * (26 / 60), box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();

    const inInput = page.locator('label', { hasText: '入点' }).locator('input[type="number"]');
    const outInput = page.locator('label', { hasText: '出点' }).locator('input[type="number"]');
    const draggedIn = Number(await inInput.inputValue());
    const draggedOut = Number(await outInput.inputValue());
    assert.ok(draggedIn > 7 && draggedIn < 13, `dragged in expected ~10, got ${draggedIn}`);
    assert.ok(draggedOut > 23 && draggedOut < 29, `dragged out expected ~26, got ${draggedOut}`);

    // 键盘 I / O 设点 + 文本框内不拦截 I / O / 空格
    await track.focus();
    await page.mouse.click(box.x + box.width * (12 / 60), box.y + box.height / 2);
    await page.keyboard.press('i');
    const markedIn = Number(await inInput.inputValue());
    assert.ok(markedIn > 10.5 && markedIn < 13.5, `I shortcut failed: ${markedIn}`);

    const cueTextarea = page.locator('textarea').first();
    await cueTextarea.click();
    await cueTextarea.type(' io ');
    assert.equal(Number(await inInput.inputValue()), markedIn, 'typing i/o in textarea must not change trim start');
    assert.equal(await page.evaluate(() => document.querySelector('video')?.paused), true, 'Space in textarea must not toggle play');

    // 精确设为 10..26s 与 2 倍速
    await inInput.fill('10');
    await outInput.fill('26');
    const speedSlider = page.locator('label', { hasText: '速度' }).locator('input[type="range"]');
    await speedSlider.fill('2');
    await speedSlider.dispatchEvent('change');
    // React range input 兼容：用原生 setter 触发 2 倍速
    await page.evaluate(() => {
      const el = [...document.querySelectorAll('label')].find((l) => l.textContent?.includes('速度'))?.querySelector('input[type="range"]');
      if (el) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, '2');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    await page.waitForFunction(() => document.querySelector('[data-testid="timeline-selection-summary"]')?.textContent?.includes('2× 后 8.0 秒'));

    // 选区外自由定位（去第 30 秒，不被拉回 10 秒）
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height / 2);
    await page.waitForTimeout(250);
    const outsideT = await page.evaluate(() => document.querySelector('video')?.currentTime ?? 0);
    assert.ok(outsideT > 27 && outsideT < 33, `playhead snapped back instead of staying near 30s: ${outsideT}`);

    // 选区预览
    await button('预览选区').click();
    await page.waitForTimeout(150);
    const previewT = await page.evaluate(() => document.querySelector('video')?.currentTime ?? 0);
    assert.ok(previewT >= 9.5 && previewT <= 13, `selection preview did not start near 10s: ${previewT}`);
    await button('停止预览').click();

    // 3) 统一导出 MP4 + 成片模式验证 + 真实 FFmpeg 回读
    await page.locator('[data-testid="bottom-task-bar"]').locator('..').getByRole('button', { name: '导出…', exact: true }).click();
    let exportDlg = page.getByRole('dialog', { name: '导出' });
    await exportDlg.waitFor();
    const outMp4 = path.join(work, 'edited-8s.mp4');
    await saveAs(outMp4);
    await exportDlg.getByRole('button', { name: '导出 MP4…', exact: true }).click();
    await exportDlg.waitFor({ state: 'hidden' });
    await page.getByText(/导出完成/).first().waitFor();

    // 应自动切到「上次导出」模式并显示约 8 秒时长
    await page.getByRole('tab', { name: '上次导出', exact: true }).waitFor();
    assert.equal(await page.getByRole('tab', { name: '上次导出', exact: true }).getAttribute('aria-selected'), 'true');
    await page.waitForFunction(() => document.querySelector('[data-testid="timeline-selection-summary"]')?.textContent?.includes('成片总时长 00:08.'));
    await page.getByRole('tab', { name: '原片', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="timeline-selection-summary"]')?.textContent?.includes('选中 16.0 秒'));

    const mp4Probe = probeWithFfmpeg(ff.path, outMp4);
    assert.equal(mp4Probe.videoCodec, 'h264');
    assert.equal(mp4Probe.audioCodec, 'aac');
    assert.ok(Math.abs(mp4Probe.duration - 8) < 0.4, `MP4 duration ${mp4Probe.duration}`);
    assert.equal(brightPixelsAt(ff.path, outMp4, 0.7), 0);
    assert.ok(brightPixelsAt(ff.path, outMp4, 1.5) > 10, 'burned subtitle missing at 1.5s');
    assert.equal(brightPixelsAt(ff.path, outMp4, 2.5), 0);

    // 4) 取消保存对话框不破坏已有目标文件
    const cancelSentinalPath = path.join(work, 'keep-existing.mp3');
    fs.writeFileSync(cancelSentinalPath, 'KEEP_EXISTING_TARGET');
    await page.locator('[data-testid="bottom-task-bar"]').locator('..').getByRole('button', { name: '导出…', exact: true }).click();
    exportDlg = page.getByRole('dialog', { name: '导出' });
    await exportDlg.getByRole('tab', { name: '音频', exact: true }).click();
    await cancelSave();
    await exportDlg.getByRole('button', { name: '导出 MP3…', exact: true }).click();
    await page.waitForTimeout(250);
    assert.equal(fs.readFileSync(cancelSentinalPath, 'utf8'), 'KEEP_EXISTING_TARGET');

    // 5) 分别导出 MP3、M4A、WAV 并用真实 FFmpeg 回读
    const audioResults = {};
    for (const [preset, label, expectedCodec] of [
      ['mp3', 'MP3 (.mp3)', 'mp3'],
      ['m4a', 'M4A (.m4a)', 'aac'],
      ['wav', 'WAV (.wav)', 'pcm_s16le'],
    ]) {
      const targetAudio = path.join(work, `edited-8s.${preset}`);
      await exportDlg.getByRole('button', { name: new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).click();
      await saveAs(targetAudio);
      await exportDlg.getByRole('button', { name: `导出 ${preset.toUpperCase()}…`, exact: true }).click();
      await exportDlg.waitFor({ state: 'hidden' });
      assert.ok(fs.existsSync(targetAudio), `${preset} missing on disk`);
      const info = probeWithFfmpeg(ff.path, targetAudio);
      assert.equal(info.hasVideo, false, `${preset} must not have video`);
      assert.equal(info.hasAudio, true);
      assert.equal(info.audioCodec, expectedCodec);
      assert.ok(Math.abs(info.duration - 8) < 0.4, `${preset} duration=${info.duration}`);
      const pcm = execFileSync(ff.path, ['-loglevel', 'error', '-i', targetAudio, '-f', 's16le', 'pipe:1']);
      assert.ok(pcm.length > 10000);
      audioResults[preset] = { bytes: fs.statSync(targetAudio).size, duration: Number(info.duration.toFixed(2)) };

      // 下一轮重新打开导出弹窗
      if (preset !== 'wav') {
        await page.locator('[data-testid="bottom-task-bar"]').locator('..').getByRole('button', { name: '导出…', exact: true }).click();
        exportDlg = page.getByRole('dialog', { name: '导出' });
        await exportDlg.getByRole('tab', { name: '音频', exact: true }).click();
      }
    }

    // 6) 文本页：原片全文 vs 跟随剪辑选区（验证 12..14s -> 1..2s & 跨边界 9..11s -> 0..0.5s & 8s 时长）
    await page.locator('[data-testid="bottom-task-bar"]').locator('..').getByRole('button', { name: '导出…', exact: true }).click();
    exportDlg = page.getByRole('dialog', { name: '导出' });
    await exportDlg.getByRole('tab', { name: '文本', exact: true }).click();

    const fullSrtPath = path.join(work, 'full.srt');
    await exportDlg.getByRole('button', { name: /SRT 字幕/ }).click();
    await saveAs(fullSrtPath);
    await exportDlg.getByRole('button', { name: '导出文稿…', exact: true }).click();
    await page.getByText('已导出至 ' + fullSrtPath, { exact: true }).waitFor();
    assert.ok(fs.readFileSync(fullSrtPath, 'utf8').includes('00:00:12,000 --> 00:00:14,000'));

    await page.locator('[data-testid="bottom-task-bar"]').locator('..').getByRole('button', { name: '导出…', exact: true }).click();
    exportDlg = page.getByRole('dialog', { name: '导出' });
    await exportDlg.getByRole('tab', { name: '文本', exact: true }).click();
    await exportDlg.getByRole('button', { name: '跟随剪辑选区', exact: true }).click();
    const clipSrtPath = path.join(work, 'clip.srt');
    await saveAs(clipSrtPath);
    await exportDlg.getByRole('button', { name: '导出文稿…', exact: true }).click();
    await page.getByText('已导出至 ' + clipSrtPath, { exact: true }).waitFor();
    const clipSrtText = fs.readFileSync(clipSrtPath, 'utf8');
    assert.ok(clipSrtText.includes('00:00:00,000 --> 00:00:00,500\nCROSSING_CUE'));
    assert.ok(clipSrtText.includes('00:00:01,000 --> 00:00:02,000\nEDITED_MIDDLE'));
    assert.ok(!clipSrtText.includes('OUTSIDE_CUE'));

    await page.locator('[data-testid="bottom-task-bar"]').locator('..').getByRole('button', { name: '导出…', exact: true }).click();
    exportDlg = page.getByRole('dialog', { name: '导出' });
    await exportDlg.getByRole('tab', { name: '文本', exact: true }).click();
    await exportDlg.getByRole('button', { name: '跟随剪辑选区', exact: true }).click();
    await exportDlg.getByRole('button', { name: 'Markdown .md', exact: true }).click();
    const clipMdPath = path.join(work, 'clip.md');
    await saveAs(clipMdPath);
    await exportDlg.getByRole('button', { name: '导出文稿…', exact: true }).click();
    await page.getByText('已导出至 ' + clipMdPath, { exact: true }).waitFor();
    assert.ok(fs.readFileSync(clipMdPath, 'utf8').includes('- 时长：00:08'));

    // 7) 轨道状态启用/禁用原因：无音轨视频 & 纯音频 & 失败保稿
    await choose(silentMp4);
    await page.locator('[data-testid="bottom-task-bar"]').locator('..').getByRole('button', { name: '导出…', exact: true }).click();
    exportDlg = page.getByRole('dialog', { name: '导出' });
    await exportDlg.getByRole('tab', { name: '音频', exact: true }).click();
    await exportDlg.getByText('素材没有音轨', { exact: true }).waitFor();
    assert.equal(await exportDlg.getByRole('button', { name: /导出 MP3…/ }).isDisabled(), true);
    await exportDlg.getByRole('button', { name: '取消', exact: true }).click();

    await choose(pureWav10);
    assert.equal(await page.locator('button.truncate').count(), 0);
    await page.locator('[data-testid="bottom-task-bar"]').locator('..').getByRole('button', { name: '导出…', exact: true }).click();
    exportDlg = page.getByRole('dialog', { name: '导出' });
    // 纯音频默认打开「音频」页
    assert.equal(await exportDlg.getByRole('tab', { name: '音频', exact: true }).getAttribute('aria-selected'), 'true');
    await exportDlg.getByRole('tab', { name: '视频', exact: true }).click();
    await exportDlg.getByText('素材没有视频轨', { exact: true }).waitFor();
    assert.equal(await exportDlg.getByRole('button', { name: '导出 MP4…', exact: true }).isDisabled(), true);
    await exportDlg.getByRole('tab', { name: '文本', exact: true }).click();
    await exportDlg.getByText('先转写或导入 SRT', { exact: true }).waitFor();
    await exportDlg.getByRole('button', { name: '取消', exact: true }).click();

    // 纯音频裁剪 + 导出音量=0 导出 WAV，验证纯音频可剪且零音量生成静音 WAV
    const pureAudioWavOut = path.join(work, 'pure-muted.wav');
    await page.locator('label', { hasText: '入点' }).locator('input[type="number"]').fill('2');
    await page.locator('label', { hasText: '出点' }).locator('input[type="number"]').fill('6');
    await page.locator('label', { hasText: '音量' }).locator('input[type="range"]').fill('0');
    await page.locator('[data-testid="bottom-task-bar"]').locator('..').getByRole('button', { name: '导出…', exact: true }).click();
    exportDlg = page.getByRole('dialog', { name: '导出' });
    await exportDlg.getByText(/0%（有音轨，将输出静音音频文件）/).waitFor();
    await exportDlg.getByRole('button', { name: /WAV \(\.wav\)/ }).click();
    await saveAs(pureAudioWavOut);
    await exportDlg.getByRole('button', { name: '导出 WAV…', exact: true }).click();
    await exportDlg.waitFor({ state: 'hidden' });
    assert.ok(fs.existsSync(pureAudioWavOut), 'pure-muted.wav missing on disk');
    const pureWavProbe = probeWithFfmpeg(ff.path, pureAudioWavOut);
    assert.equal(pureWavProbe.hasVideo, false);
    assert.equal(pureWavProbe.audioCodec, 'pcm_s16le');
    assert.ok(Math.abs(pureWavProbe.duration - 4) < 0.3, `pure audio wav duration=${pureWavProbe.duration}`);
    const pureZeroPcm = execFileSync(ff.path, ['-loglevel', 'error', '-i', pureAudioWavOut, '-f', 's16le', 'pipe:1']);
    assert.ok(pureZeroPcm.length > 0 && pureZeroPcm.every((b) => b === 0), 'expected all-zero PCM for volume=0 audio');

    // 8) 失败保留旧稿（坏本地文件 + 非抖音链接 + 模拟公网接口失败、迟到丢弃、重复提交与一次导入成功）
    await choose(pureWav10);
    // 同名素材重复打开时 choose() 可能提前返回；等新素材真正载入（选区重置为 10s）后再导入 SRT
    await page.waitForFunction(() => (document.querySelector('[data-testid="timeline-selection-summary"]')?.textContent ?? '').includes('选中 10.0 秒'));
    await app.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
    }, timedSrt);
    await button('导入 SRT').click();
    await page.getByText('导入 3 条字幕', { exact: true }).waitFor();

    // 拖入无效非抖音链接 -> 保留旧稿并提示「打开本地文件」
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.setData('text/uri-list', 'https://evil.com/video/7408653711063969563');
      document.querySelector('.bg-bg')?.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    });
    await page.getByRole('alert').getByRole('button', { name: '打开本地文件', exact: true }).waitFor();
    assert.equal(await page.locator('button.truncate').count(), 3);
    assert.ok((await page.getByTestId('timeline-selection-summary').textContent()).includes('10.0 秒'));

    // 导入损坏的本地文件 -> 保留旧稿
    await app.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
    }, brokenWav);
    await button('打开音视频').first().click();
    await page.getByRole('alert').getByText(/无法解码音视频文件/).waitFor();
    assert.equal(await page.locator('button.truncate').count(), 3);

    // 模拟抖音分享文案一次导入（本地 HTTP 服务替身）：
    // A. 失败保稿；B. 切换本地素材后忽略迟到链接结果；C. 粘贴整段分享文案重复点击只解析 1 次并成功替换
    const server = http.createServer((_req, res) => {
      const stat = fs.statSync(sampleMp4);
      res.writeHead(200, { 'Content-Length': stat.size, 'Content-Type': 'video/mp4', ETag: '"mock1"' });
      fs.createReadStream(sampleMp4).pipe(res);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const mockUrl = `http://127.0.0.1:${server.address().port}/mock.mp4`;
    try {
      await app.evaluate(({ ipcMain }, { url, localMp4, mediaInfo }) => {
        globalThis.__mockResolveCount = 0;
        ipcMain.removeHandler('douyin:resolve');
        ipcMain.handle('douyin:resolve', async (_e, input) => {
          globalThis.__mockResolveCount++;
          const text = String(input);
          if (text.includes('failLink')) {
            return { ok: false, error: '模拟作品不可访问（404）' };
          }
          if (text.includes('slowLink')) {
            await new Promise((r) => setTimeout(r, 700));
          } else {
            await new Promise((r) => setTimeout(r, 150));
          }
          return {
            ok: true,
            data: {
              awemeId: '7408653711063969563',
              desc: 'Mock Douyin Share Clip',
              author: 'MockAuthor',
              authorId: 'u1',
              duration: Math.round(mediaInfo.duration * 1000),
              cover: '',
              candidates: [{ quality: '1080p', bitrate: 1000, url, width: 320, height: 240, codec: 'h264' }],
              isImage: false,
              images: [],
              stats: { likes: 1, comments: 0, shares: 0, collects: 0 },
            },
          };
        });
        ipcMain.removeHandler('media:download');
        ipcMain.handle('media:download', async () => {
          const res = await fetch(url);
          const buf = Buffer.from(await res.arrayBuffer());
          return { ok: true, data: { filePath: localMp4, bytes: buf.length, media: mediaInfo } };
        });
      }, { url: mockUrl, localMp4: sampleMp4, mediaInfo: { ...probeWithFfmpeg(ff.path, sampleMp4), width: 320, height: 240, fps: 20, bitrate: 100000 } });

      const shareInput = page.locator('input[placeholder*="抖音链接"]');

      // A. 失败保稿
      await shareInput.fill('https://v.douyin.com/failLink/');
      await button('导入').click();
      await page.getByRole('alert').getByText(/模拟作品不可访问/).waitFor();
      assert.equal(await page.locator('button.truncate').count(), 3);

      // B. 切换本地素材后忽略迟到链接结果
      await shareInput.fill('https://v.douyin.com/slowLink/');
      await button('导入').click();
      await page.getByText('正在解析', { exact: true }).waitFor();
      await choose(silentMp4);
      await page.waitForTimeout(900);
      await page.getByText('silent2.mp4', { exact: true }).first().waitFor();
      assert.equal(await page.getByText('MockAuthor', { exact: true }).count(), 0);

      // C. 粘贴整段分享文案并快速双击「导入」-> 只触发 1 次解析并自动衔接替换旧素材
      const prevCount = await app.evaluate(() => globalThis.__mockResolveCount);
      await shareInput.fill('7.08 复制打开抖音，看看【测试】的作品 https://v.douyin.com/iRnB6xR/ 抖音');
      await page.evaluate(() => {
        const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === '导入');
        btn?.click();
        btn?.click();
      });
      await page.getByText('MockAuthor', { exact: true }).first().waitFor();
      await page.getByText('sample.mp4', { exact: true }).first().waitFor();
      const totalResolves = await app.evaluate(() => globalThis.__mockResolveCount);
      assert.equal(totalResolves - prevCount, 1, 'duplicate click should trigger exactly 1 resolve');
    } finally {
      server.close();
    }

    console.log(JSON.stringify({
      packaged,
      startupMs,
      engine,
      recognized: originalRecognized.trim(),
      timelineVerified: true,
      mp4: { bytes: fs.statSync(outMp4).size, duration: Number(mp4Probe.duration.toFixed(2)) },
      audio: audioResults,
      clipTextVerified: true,
      trackGuardsVerified: true,
      draftPreservedOnFailure: true,
    }));
  } finally {
    await app.close();
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
