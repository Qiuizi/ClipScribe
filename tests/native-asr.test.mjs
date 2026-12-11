
/** Optional local test fixture: set CLIPSCRIBE_TEST_MODEL to a whisper.cpp .bin model. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { extractAudio, transcribe } from '../src/main/core/asr.ts';

const cliPath = path.resolve('resources/asr/whisper-cli.exe');
const ffmpeg = path.resolve('resources/ffmpeg/ffmpeg.exe');
const modelPath = process.env.CLIPSCRIBE_TEST_MODEL || '';
const available = process.platform === 'win32' && [cliPath, ffmpeg, modelPath].every(file => file && fs.existsSync(file));
const source = path.resolve('tests/fixtures/English sample.wav');

test('a pre-cancelled ASR task does not start a process or create output', async () => {
  const signal = AbortSignal.abort();
  await assert.rejects(extractAudio('not-a-program', 'not-a-file', 'not-created/task.wav', signal), { name: 'AbortError' });
  await assert.rejects(transcribe('not-a-file', { cliPath: 'not-a-program', modelPath: 'invalid-model', signal }), { name: 'AbortError' });
  assert.equal(fs.existsSync('not-created/task.wav'), false);
});

test('native Whisper cancels after starting and leaves the source, prior sidecar and next run intact', { skip: !available }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-native-asr-'));
  try {
    const wav = path.join(dir, 'audio.wav');
    const unrelated = path.join(dir, 'audio.json');
    await extractAudio(ffmpeg, source, wav);
    fs.writeFileSync(unrelated, 'unrelated');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 120);
    try {
      await assert.rejects(transcribe(wav, { cliPath, modelPath, language: 'en', signal: ctl.signal }), { name: 'AbortError' });
    } finally {
      clearTimeout(timer);
    }
    assert.deepEqual(fs.readdirSync(dir).sort(), ['audio.json', 'audio.wav']);
    const progress = [];
    const result = await transcribe(wav, { cliPath, modelPath, language: 'en', onProgress: (pct) => progress.push(pct) });
    assert.equal(progress.at(-1), 100);
    assert.ok(progress.every((p, i) => p >= 0 && p <= 100 && (!i || p > progress[i - 1])));
    assert.equal(result.language, 'en');
    assert.ok(result.segments.some(s => s.text.trim()));
    assert.ok(result.raw.length <= 2000);
    assert.equal(fs.readFileSync(unrelated, 'utf8'), 'unrelated');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['audio.json', 'audio.wav']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
