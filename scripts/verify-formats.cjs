/**
 * 打包版多格式实测：每种格式 导入 → 预览能不能播 → 转写 → 普通导出 → 无损导出，并记录耗时。
 * 结果写到 <out>/formats-report.json，可用 `--only mkv,avi` 只跑部分格式。
 * 用法：node scripts/verify-formats.cjs [--out <目录>] [--only a,b]
 * 环境变量：CLIPSCRIBE_RELEASE_DIR（默认 release）、CLIPSCRIBE_MODELS_DIR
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
    video: (lines.find((l) => /Stream #.*Video:/.test(l)) || '').match(/Video:\s*([\w]+)/)?.[1] || null,
    audio: (lines.find((l) => /Stream #.*Audio:/.test(l)) || '').match(/Audio:\s*([\w]+)/)?.[1] || null,
  };
}

const V = (vc, extra = []) => ({ kind: 'video', vc, extra });
const FORMATS = {
  'mp4-h264': { ext: 'mp4', kind: 'video', args: ['-c:v', 'libx264', '-preset', 'veryfast', '-g', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac'] },
  'mp4-h265': { ext: 'mp4', kind: 'video', args: ['-c:v', 'libx265', '-preset', 'veryfast', '-x265-params', 'keyint=25:min-keyint=25:log-level=error', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', '-c:a', 'aac'] },
  mov: { ext: 'mov', kind: 'video', args: ['-c:v', 'libx264', '-preset', 'veryfast', '-g', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac'] },
  mkv: { ext: 'mkv', kind: 'video', args: ['-c:v', 'libx264', '-preset', 'veryfast', '-g', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac'] },
  avi: { ext: 'avi', kind: 'video', args: ['-c:v', 'mpeg4', '-q:v', '5', '-g', '25', '-c:a', 'libmp3lame'] },
  'webm-vp9': { ext: 'webm', kind: 'video', args: ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-g', '25', '-b:v', '600k', '-c:a', 'libopus'] },
  flv: { ext: 'flv', kind: 'video', args: ['-c:v', 'libx264', '-preset', 'veryfast', '-g', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac'] },
  mp3: { ext: 'mp3', kind: 'audio', args: ['-c:a', 'libmp3lame'] },
  wav: { ext: 'wav', kind: 'audio', args: ['-c:a', 'pcm_s16le'] },
  m4a: { ext: 'm4a', kind: 'audio', args: ['-c:a', 'aac'] },
  flac: { ext: 'flac', kind: 'audio', args: ['-c:a', 'flac'] },
  ogg: { ext: 'ogg', kind: 'audio', args: ['-c:a', 'libvorbis'] },
};

async function main() {
  const root = path.resolve(__dirname, '..');
  const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
  const out = path.resolve(arg('--out') || path.join(root, '.verify', 'formats'));
  fs.mkdirSync(out, { recursive: true });
  const only = (arg('--only') || '').split(',').filter(Boolean);
  const names = Object.keys(FORMATS).filter((k) => !only.length || only.includes(k));
  const rel = process.env.CLIPSCRIBE_RELEASE_DIR || 'release';
  const exe = path.join(root, rel, 'win-unpacked/ClipScribe.exe');
  const ffmpeg = path.join(root, rel, 'win-unpacked/resources/app.asar.unpacked/resources/ffmpeg/ffmpeg.exe');
  assert.ok(fs.existsSync(exe), exe);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-fmt-'));
  const speechWav = path.join(root, 'tests/fixtures/English sample.wav');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (!env.CLIPSCRIBE_MODELS_DIR && fs.existsSync(path.join(root, 'resources/asr/models'))) env.CLIPSCRIBE_MODELS_DIR = path.join(root, 'resources/asr/models');

  const results = {};
  const app = await _electron.launch({ executablePath: exe, args: ['--user-data-dir=' + path.join(work, 'profile')], env, timeout: 60000 });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(60000);
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(1440, 900); w.center(); });
    const btn = (n) => page.getByRole('button', { name: n, exact: true });
    await page.getByText('把视频或音频拖进来', { exact: true }).waitFor();
    const saveAs = (file) => app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, file);

    for (const name of names) {
      const spec = FORMATS[name];
      const r = (results[name] = { ext: spec.ext, kind: spec.kind });
      const src = path.join(work, `sample-${name}.${spec.ext}`);
      const inputs = spec.kind === 'video'
        ? ['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25', '-i', speechWav, '-shortest']
        : ['-i', speechWav];
      const g = spawnSync(ffmpeg, ['-loglevel', 'error', '-y', ...inputs, ...spec.args, src], { encoding: 'utf8' });
      if (g.status !== 0) { r.generate = 'fail: ' + g.stderr.slice(0, 300); continue; }
      Object.assign(r, { bytes: fs.statSync(src).size, ...probe(ffmpeg, src) });
      const t = (label, fn) => fn().then((v) => v, (e) => { r[label + 'Error'] = String(e.message || e).split('\n')[0].slice(0, 200); return null; });
      console.error(`[formats] ${name} ${JSON.stringify(r)}`);

      // 1) 导入 + 预览
      await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, src);
      const ti = performance.now();
      await btn('打开').first().click();
      r.imported = await t('import', async () => {
        await page.getByText(path.basename(src), { exact: true }).first().waitFor({ timeout: 20000 });
        return true;
      });
      r.importMs = Math.round(performance.now() - ti);
      if (!r.imported) { await page.reload().catch(() => {}); continue; }
      await page.waitForTimeout(2500);
      r.preview = await page.evaluate(() => {
        const v = document.querySelector('video, audio');
        if (!v) return { element: false };
        return { element: true, readyState: v.readyState, error: v.error ? v.error.code : null, width: v.videoWidth || 0, duration: Number.isFinite(v.duration) ? v.duration : null, src: String(v.currentSrc || '').slice(0, 40) };
      });
      r.previewPlayable = !!(r.preview.element && r.preview.readyState >= 1 && !r.preview.error && (spec.kind === 'audio' || r.preview.width > 0));
      await page.screenshot({ path: path.join(out, `${name}-import.png`) });

      // 2) 转写
      await page.getByRole('tab', { name: /^字幕(?!样式)/ }).click().catch(() => {});
      const asr = btn('语音转写');
      r.asrEnabled = await asr.isEnabled().catch(() => false);
      if (r.asrEnabled) {
        const ta = performance.now();
        await asr.click();
        r.asr = await t('asr', async () => {
          await page.getByText(/转写完成.*条字幕/).first().waitFor({ timeout: 240000 });
          return { ms: Math.round(performance.now() - ta), cues: Number(((await page.locator('body').textContent()).match(/(\d+)\s*条字幕/) || [])[1] || 0) };
        });
      }

      // 3) 普通导出（视频 → MP4，音频 → MP3），整段
      const normalExt = spec.kind === 'video' ? 'mp4' : 'mp3';
      await btn('导出').click();
      const dlg = page.getByRole('region', { name: '导出' });
      await dlg.waitFor();
      if (normalExt === 'mp3') await dlg.getByRole('radio', { name: 'MP3', exact: true }).click();
      const normalOut = path.join(work, `normal-${name}.${normalExt}`);
      await saveAs(normalOut);
      const tn = performance.now();
      await dlg.getByRole('button', { name: `导出 ${normalExt.toUpperCase()}…` }).click();
      r.normalExport = await t('normalExport', async () => {
        await dlg.waitFor({ state: 'hidden', timeout: 240000 });
        return { ms: Math.round(performance.now() - tn), ...probe(ffmpeg, normalOut), bytes: fs.statSync(normalOut).size };
      });
      if (await dlg.isVisible().catch(() => false)) await page.keyboard.press('Escape');

      // 4) 无损导出：直接走主进程的 exportLossless（保存框已被替换），切 1.2s–4.1s
      const llOut = path.join(work, `lossless-${name}.${spec.ext}`);
      await saveAs(llOut);
      const tl = performance.now();
      const ll = await page.evaluate(async ([file, ranges]) => {
        const api = window.api.media;
        if (!api.exportLossless) return { ok: false, error: 'no exportLossless' };
        const plan = await api.losslessPlan(file, { start: ranges[0], end: ranges[1] });
        const res = await api.exportLossless(file, { start: ranges[0], end: ranges[1], aspect: 'origin' });
        return { plan: plan.ok ? plan.data : plan, res };
      }, [src, [1.2, 4.1]]);
      r.lossless = { ms: Math.round(performance.now() - tl) };
      if (ll.res?.ok && ll.res.data) {
        const d = ll.res.data;
        Object.assign(r.lossless, { ok: true, ext: path.extname(d.filePath).slice(1), plan: d.plan.segments, engineMs: d.ms, ...probe(ffmpeg, d.filePath), bytes: d.bytes });
      } else {
        r.lossless.ok = false;
        r.lossless.error = ll.res?.error || ll.plan?.reason || ll.error || 'unknown';
        r.lossless.plan = ll.plan?.reason || null;
      }
      console.error(`[formats] ${name} done ${JSON.stringify({ previewPlayable: r.previewPlayable, asr: r.asr, normal: r.normalExport?.ms, lossless: r.lossless })}`);
    }
  } finally {
    await app.close().catch(() => {});
    fs.writeFileSync(path.join(out, 'formats-report.json'), JSON.stringify(results, null, 2));
    fs.rmSync(work, { recursive: true, force: true });
  }
  console.log(JSON.stringify(results, null, 2));
}
main().catch((e) => { console.error(e); process.exit(1); });
