/**
 * 打包版链接导入实机验证：粘贴真实公开链接 → yt-dlp 下载 → 选段 → 转写 → 导出 SRT 和 MP4。
 * 需要联网。下载的视频和导出文件放在临时目录，结束后删除（--keep 保留）。
 *
 * 用法：
 *   node scripts/verify-link-import.cjs [--out <截图目录>] [--unpacked <win-unpacked 目录>] [--keep] [--cancel <链接>] [--bad <链接>] <链接> [<链接> ...]
 * 每条链接单独报告成功或失败原因，不会因为一条失败就中断。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { _electron } = require('playwright-core');

function probe(ffmpeg, file) {
  const err = spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8' }).stderr || '';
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

function args() {
  const a = process.argv.slice(2);
  const o = { urls: [], out: null, keep: false, cancel: null, bad: [], unpacked: null };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--out') o.out = a[++i];
    else if (a[i] === '--keep') o.keep = true;
    else if (a[i] === '--cancel') o.cancel = a[++i];
    else if (a[i] === '--unpacked') o.unpacked = a[++i];
    else if (a[i] === '--bad') o.bad.push(a[++i]);
    else o.urls.push(a[i]);
  }
  return o;
}

async function main() {
  const opt = args();
  const root = path.resolve(__dirname, '..');
  const shots = path.resolve(opt.out || path.join(root, '.verify', 'link-import'));
  fs.mkdirSync(shots, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-link-'));
  const unpacked = path.resolve(opt.unpacked || path.join(root, 'release/win-unpacked'));
  const exe = path.join(unpacked, 'ClipScribe.exe');
  const ffmpeg = path.join(unpacked, 'resources/app.asar.unpacked/resources/ffmpeg/ffmpeg.exe');
  const profile = path.join(work, 'profile');
  fs.mkdirSync(profile, { recursive: true });
  // 输出目录指向临时目录：下载的视频也会放在这里，结束一起删掉
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ outputDir: work }), 'utf8');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (!env.CLIPSCRIBE_MODELS_DIR && fs.existsSync(path.join(root, 'resources/asr/models'))) {
    env.CLIPSCRIBE_MODELS_DIR = path.join(root, 'resources/asr/models');
  }
  const reportFile = path.join(shots, 'report.json');
  const save = () => fs.writeFileSync(reportFile, JSON.stringify(report, null, 2), 'utf8');
  const report = { exe, ytdlp: path.join(unpacked, 'resources/yt-dlp/yt-dlp.exe'), results: [] };
  report.ytdlpExists = fs.existsSync(report.ytdlp);

  const appLog = path.join(shots, 'app.log');
  fs.writeFileSync(appLog, '', 'utf8');
  if (!env.CLIPSCRIBE_YTDLP_LOG) env.CLIPSCRIBE_YTDLP_LOG = path.join(shots, 'yt-dlp.log');
  const alog = (t) => fs.appendFileSync(appLog, new Date().toISOString() + ' ' + t + '\n', 'utf8');
  const app = await _electron.launch({ executablePath: exe, args: ['--user-data-dir=' + profile], env, timeout: 60000 });
  app.process().stdout?.on('data', (d) => alog('[main] ' + String(d).trimEnd()));
  app.process().stderr?.on('data', (d) => alog('[main:err] ' + String(d).trimEnd()));
  app.process().on('exit', (code, sig) => alog('[main] exit ' + code + ' ' + sig));
  try {
    const page = await app.firstWindow();
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') alog('[renderer:' + m.type() + '] ' + m.text()); });
    page.on('pageerror', (e) => alog('[renderer:pageerror] ' + e.message));
    page.on('crash', () => alog('[renderer] CRASH'));
    page.on('close', () => alog('[renderer] page closed'));
    page.setDefaultTimeout(60000);
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      w.setSize(1440, 900);
      w.center();
    });
    await page.getByText('把视频或音频拖进来', { exact: true }).waitFor();
    const btn = (name) => page.getByRole('button', { name, exact: true });
    const saveAs = (file) => app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, file);
    const dlDir = path.join(work, '链接下载');
    const leftovers = () => (fs.existsSync(dlDir) ? fs.readdirSync(dlDir) : []);

    // 打开一个链接输入框：空状态里直接有；导入过素材后用标题栏「粘贴链接」
    const linkInput = async () => {
      const empty = page.getByText('把视频或音频拖进来', { exact: true });
      if (!(await empty.isVisible().catch(() => false))) {
        const pop = page.locator('header').getByRole('button', { name: '粘贴链接' });
        if ((await pop.getAttribute('aria-expanded')) !== 'true') await pop.click();
      }
      return page.getByLabel('视频链接').first();
    };
    // 元素不存在时立即返回空串，不要等默认的 60 秒超时
    const quickText = async (loc) => ((await loc.count().catch(() => 0)) ? ((await loc.first().textContent({ timeout: 1000 }).catch(() => '')) || '') : '');
    const errorText = async () => {
      const alert = page.getByRole('alert').first();
      if (!(await alert.isVisible().catch(() => false))) return '';
      return ((await alert.locator('span[title]').first().getAttribute('title').catch(() => '')) || '').trim();
    };

    const runImport = async (url, shotName) => {
      const input = await linkInput();
      await input.fill(url);
      await page.waitForTimeout(250);
      const chip = (await page.getByTestId('link-platform').first().textContent().catch(() => '')) || '';
      if (shotName) await page.screenshot({ path: path.join(shots, shotName + '-pasted.png') });
      const srcBefore = await page.evaluate(() => document.querySelector('video')?.currentSrc || '').catch(() => '');
      await page.getByRole('button', { name: '导入', exact: true }).first().click();
      const t0 = Date.now();
      const stages = new Set();
      let shotTaken = false;
      for (;;) {
        const stage = await quickText(page.getByTestId('link-stage'));
        if (stage) stages.add(stage.replace(/\d+%.*$/, '%'));
        if (!shotTaken && shotName && /\d+%/.test(stage)) {
          await page.screenshot({ path: path.join(shots, shotName + '-downloading.png') });
          shotTaken = true;
        }
        // 导入完成的提示只显示几秒；同时用「预览已换成新素材」判断，避免错过提示
        const done =
          (await page.getByText(/^导入完成/).first().isVisible().catch(() => false)) ||
          (await page.evaluate((before) => { const v = document.querySelector('video'); return !!v && !!v.currentSrc && v.currentSrc !== before; }, srcBefore).catch(() => false));
        if (done) return { ok: true, ms: Date.now() - t0, chip, stages: [...stages] };
        const err = await errorText();
        if (err) return { ok: false, ms: Date.now() - t0, chip, stages: [...stages], error: err };
        if (Date.now() - t0 > 8 * 60000) return { ok: false, ms: Date.now() - t0, chip, stages: [...stages], error: '超过 8 分钟没有完成' };
        await page.waitForTimeout(400);
      }
    };

    // 0) 错误提示
    for (const bad of opt.bad) {
      const r = await runImport(bad, null);
      report.results.push({ kind: 'bad-link', url: bad, ...r });
      save();
      await page.getByRole('button', { name: '关闭错误提示' }).click().catch(() => {});
    }

    // 1) 取消：开始下载后点取消，确认没有残留
    if (opt.cancel) {
      const input = await linkInput();
      await input.fill(opt.cancel);
      await page.getByRole('button', { name: '导入', exact: true }).first().click();
      const t0 = Date.now();
      let sawProgress = false;
      while (Date.now() - t0 < 120000) {
        const stage = await quickText(page.getByTestId('link-stage'));
        if (/\d+%/.test(stage)) { sawProgress = true; break; }
        await page.waitForTimeout(300);
      }
      await page.getByRole('button', { name: '取消', exact: true }).first().click();
      await page.getByText('已取消下载', { exact: true }).first().waitFor({ timeout: 30000 }).catch(() => {});
      const cancelled = await page.getByText('已取消下载', { exact: true }).first().isVisible().catch(() => false);
      await page.waitForTimeout(3000);
      report.results.push({ kind: 'cancel', url: opt.cancel, sawProgress, cancelled, leftovers: leftovers() });
      save();
    }

    // 2) 真实链接：导入 → 选段 → 转写 → 导出 SRT / MP4
    let n = 0;
    for (const url of opt.urls) {
      n += 1;
      const res = { kind: 'import', url };
      report.results.push(res);
      try {
        Object.assign(res, await runImport(url, n === 1 ? 'link' : null));
        save();
        if (!res.ok) {
          await page.getByRole('button', { name: '关闭错误提示' }).click().catch(() => {});
          continue;
        }
        const files = leftovers().filter((f) => !f.startsWith('.'));
        // yt-dlp 放在「链接下载」；抖音后备通路放在输出目录的其他子目录。取这次导入后最新的视频文件
        const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
          const p = path.join(d, e.name);
          if (e.isDirectory()) return e.name === 'profile' || e.name.startsWith('.') ? [] : walk(p);
          return /\.(mp4|mkv|webm|m4a|mp3)$/i.test(e.name) && !e.name.startsWith('out ') ? [p] : [];
        });
        const file = walk(work).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
        res.file = { name: path.basename(file), bytes: fs.statSync(file).size, ...probe(ffmpeg, file) };
        res.tempDirsLeft = files.length !== leftovers().length;
        await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 1, null, { timeout: 60000 });
        const dur = res.file.duration;

        // 选段：播放头移到 20% 设入点，再往后最多 10 秒设出点
        const seek = async (t) => {
          await page.evaluate((x) => { document.querySelector('video').currentTime = x; }, t);
          await page.waitForTimeout(500);
        };
        const inAt = Math.round(dur * 0.2 * 10) / 10;
        const outAt = Math.round(Math.min(dur - 0.5, inAt + 10) * 10) / 10;
        await page.locator('[data-testid="timeline-track"]').focus();
        await seek(inAt); await page.keyboard.press('i');
        await seek(outAt); await page.keyboard.press('o');
        await page.waitForTimeout(300);
        const inT = Number(await page.getByTestId('trim-start-handle').getAttribute('aria-valuenow'));
        const outT = Number(await page.getByTestId('trim-end-handle').getAttribute('aria-valuenow'));
        res.selection = { in: inT, out: outT, summary: (await page.getByTestId('timeline-selection-summary').textContent()).trim() };

        // 转写
        await page.getByRole('tab', { name: /^字幕/ }).click();
        const asrBtn = btn('语音转写');
        res.asrEnabled = await asrBtn.isEnabled().catch(() => false);
        if (res.asrEnabled) {
          const ta = Date.now();
          await asrBtn.click();
          let outcome = 'timeout';
          while (Date.now() - ta < 900000) {
            const doneMsg = page.getByText(/^转写完成/).first();
            if (await doneMsg.isVisible().catch(() => false)) { outcome = 'ok'; res.asrToast = ((await doneMsg.textContent({ timeout: 1000 }).catch(() => '')) || '').trim(); break; }
            const err = await errorText();
            if (err) { outcome = 'fail: ' + err; break; }
            await page.waitForTimeout(500);
          }
          const body = (await page.locator('body').textContent()) || '';
          res.asr = { outcome, ms: Date.now() - ta, cues: Number((body.match(/(\d+)\s*条字幕/) || [])[1] || 0) };
          const first = page.locator('button.truncate').first();
          if (await first.isVisible().catch(() => false)) res.asr.firstCue = ((await first.textContent()) || '').trim().slice(0, 80);
          if (!res.asr.cues) res.asr.panel = ((await page.locator('aside, [role="tabpanel"]').last().textContent().catch(() => '')) || '').replace(/\s+/g, ' ').trim().slice(0, 300);
        }
        if (n === 1) await page.screenshot({ path: path.join(shots, 'link-imported.png') });

        // 导出 SRT（原片全文）
        const dlg = page.getByRole('dialog', { name: '导出' });
        await btn('导出').click();
        await dlg.waitFor();
        await dlg.getByRole('tab', { name: '文本' }).click();
        // 没有字幕时文本页只有提示，没有格式按钮
        await dlg.getByRole('button', { name: /^SRT 字幕/ }).click({ timeout: 5000 }).catch(() => {});
        const srt = path.join(work, 'out ' + n + '.srt');
        await saveAs(srt);
        const exportText = dlg.getByRole('button', { name: '导出文稿…' });
        if (res.asr?.cues !== 0 && (await exportText.isEnabled().catch(() => false))) {
          await exportText.click();
          await page.getByText('已导出至 ' + srt, { exact: true }).first().waitFor({ timeout: 60000 }).catch(() => {});
        }
        if (fs.existsSync(srt)) {
          const text = fs.readFileSync(srt, 'utf8');
          res.srt = { bytes: Buffer.byteLength(text), cues: (text.match(/-->/g) || []).length, head: text.slice(0, 160) };
        } else {
          res.srt = { missing: true, reason: (await dlg.textContent().catch(() => '')).slice(0, 200) };
          await dlg.getByRole('button', { name: '取消', exact: true }).click({ timeout: 5000 }).catch(() => page.keyboard.press('Escape'));
        }
        await dlg.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});

        // 导出 MP4（选区）
        await btn('导出').click();
        await dlg.waitFor();
        await dlg.getByRole('tab', { name: '视频' }).click();
        const mp4 = path.join(work, 'out ' + n + '.mp4');
        await saveAs(mp4);
        await dlg.getByRole('button', { name: '导出 MP4…' }).click();
        await dlg.waitFor({ state: 'hidden', timeout: 600000 });
        await page.waitForTimeout(500);
        res.mp4 = fs.existsSync(mp4) ? { bytes: fs.statSync(mp4).size, ...probe(ffmpeg, mp4), expected: Math.round((outT - inT) * 100) / 100 } : { missing: true };
        save();
        res.mp4ok = !!res.mp4.duration && Math.abs(res.mp4.duration - (outT - inT)) < 0.5 && res.mp4.video === 'h264';
      } catch (e) {
        res.ok = false;
        res.error = (res.error ? res.error + ' | ' : '') + 'script: ' + e.message.split('\n')[0];
        await page.screenshot({ path: path.join(shots, 'error-' + n + '.png') }).catch(() => {});
      }
    }
    report.leftoversInDownloadDir = leftovers();
    save();
  } finally {
    await app.close().catch(() => {});
    if (!opt.keep) fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
    report.cleaned = !opt.keep && !fs.existsSync(work);
  }
  save();
  console.log(JSON.stringify(report, null, 2));
}

main().catch((e) => { console.error('FAIL', e); process.exit(1); });
