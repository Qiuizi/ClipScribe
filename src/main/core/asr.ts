/**
 * 本地语音转写（ASR）—— 基于 whisper.cpp
 *
 * 为什么不走云端：DeepSeek 无 ASR 能力；本应用定位是本地优先，
 * 视频与音频不出本机。whisper.cpp 是社区最成熟的本地 ASR 方案（C/C++，
 * MIT 许可，模型本地推理）。
 *
 * 产物形态：一个独立 exe + ggml 模型 + 若干 dll，Electron 主进程直接 spawn。
 */
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface AsrSegment {
  id: number;
  start: number;
  end: number;
  text: string;
}

export interface AsrResult {
  language: string;
  segments: AsrSegment[];
  /** 原始 whisper 输出（stdout），便于排查 */
  raw: string;
}

export interface AsrOptions {
  /** whisper-cli.exe 路径 */
  cliPath: string;
  /** ggml 模型路径 */
  modelPath: string;
  /** 语言，'auto' 表示自动检测 */
  language?: string;
  /** 线程数，0 = 自动 */
  threads?: number;
  /** 是否翻译成英文（false = 保留原语言） */
  translate?: boolean;
  onProgress?: (pct: number) => void;
  signal?: AbortSignal;
}

/** 可下载的 ASR 模型清单 */
export interface AsrModelInfo {
  name: string;
  /** 展示用中文名 */
  label: string;
  /** 文件大小（字节） */
  size: number;
  sha256: string;
  /** 下载地址 */
  url: string;
  /** 质量说明 */
  note: string;
}

export const ASR_MODELS: AsrModelInfo[] = [
  {
    name: 'ggml-tiny.bin',
    label: 'tiny（最小，最快）',
    size: 77_691_713,
    sha256: 'be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin',
    note: '中文识别质量差，只适合判断有无语音',
  },
  {
    name: 'ggml-base.bin',
    label: 'base（轻量）',
    size: 147_951_465,
    sha256: '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin',
    note: '速度最快，同音字错误较多',
  },
  {
    name: 'ggml-small.bin',
    label: 'small（推荐）',
    size: 487_601_967,
    sha256: '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin',
    note: '中文识别明显更准，约为 base 的 3 倍耗时',
  },
];

/** 模型存放目录（用户数据目录，避免安装包体积膨胀） */
export function modelsDir(): string {
  if (process.env.CLIPSCRIBE_MODELS_DIR) return path.resolve(process.env.CLIPSCRIBE_MODELS_DIR);
  const base =
    process.env.LOCALAPPDATA && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'ClipScribe')
      : path.join(process.cwd(), '.clipscribe-data');
  return path.join(base, 'models');
}

/**
 * 下载 ASR 模型到用户数据目录。
 * 模型不入安装包（small 达 466MB，打进安装包会让包体膨胀到 600MB+），
 * 改为首次使用时按需下载 —— 与 SmartSub 等成熟工具的做法一致。
 */
export async function downloadModel(
  info: AsrModelInfo,
  onProgress?: (p: { received: number; total: number; percent: number }) => void,
  signal?: AbortSignal
): Promise<{ filePath: string; bytes: number }> {
  const dir = modelsDir();
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, info.name);
  const partial = dest + '.' + randomUUID() + '.part';
  const res = await fetch(info.url, { signal });
  if (!res.ok || !res.body) throw new Error('模型下载失败 HTTP ' + res.status);
  const hash = createHash('sha256');
  let received = 0;
  let last = 0;
  const meter = new Transform({ transform(chunk, _encoding, done) {
    received += chunk.length;
    hash.update(chunk);
    if (Date.now() - last > 300) {
      last = Date.now();
      onProgress?.({ received, total: info.size, percent: Math.min(99, received * 100 / info.size) });
    }
    done(null, chunk);
  } });
  try {
    await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), meter,
      fs.createWriteStream(partial, { flags: 'wx' }), { signal });
    if (received !== info.size || hash.digest('hex') !== info.sha256) throw new Error('模型完整性校验失败');
    await fs.promises.rename(partial, dest);
    onProgress?.({ received, total: info.size, percent: 100 });
    return { filePath: dest, bytes: received };
  } finally {
    await fs.promises.rm(partial, { force: true });
  }
}

/** 定位 whisper-cli.exe 与模型 */
export function detectAsr(): { cliPath: string | null; modelPath: string | null } {
  const candidates: string[] = [];

  // 应用内置（打包后位于 resources/app.asar.unpacked/resources/asr）
  const resourcesRoot = process.resourcesPath || '';
  candidates.push(path.join(resourcesRoot, 'app.asar.unpacked', 'resources', 'asr', 'whisper-cli.exe'));
  candidates.push(path.join(resourcesRoot, 'asr', 'whisper-cli.exe'));
  candidates.push(path.join(process.cwd(), 'resources', 'asr', 'whisper-cli.exe'));

  let cliPath: string | null = null;
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) {
        cliPath = c;
        break;
      }
    } catch {
      /* ignore */
    }
  }

  // 模型：优先用户数据目录（应用内下载），其次应用内置（开发态）
  const models = ASR_MODELS.slice().reverse();
  const modelRoots = [
    modelsDir(),
    path.join(process.env.LOCALAPPDATA || '', 'DouyinVideoVert', 'models'),
    path.join(resourcesRoot, 'app.asar.unpacked', 'resources', 'asr', 'models'),
    path.join(resourcesRoot, 'asr', 'models'),
    path.join(process.cwd(), 'resources', 'asr', 'models'),
  ];
  let modelPath: string | null = null;
  for (const root of modelRoots) {
    for (const { name, size } of models) {
      const p = path.join(root, name);
      try {
        if (fs.statSync(p).size === size) {
          modelPath = p;
          break;
        }
      } catch {
        /* ignore */
      }
    }
    if (modelPath) break;
  }

  return { cliPath, modelPath };
}

/** whisper-cli 需要输入音频文件；用 ffmpeg 抽成 16kHz 单声道 wav */
export async function extractAudio(
  ffmpegPath: string,
  videoPath: string,
  outWav: string,
  signal?: AbortSignal
): Promise<{ filePath: string }> {
  signal?.throwIfAborted();
  await fs.promises.mkdir(path.dirname(outWav), { recursive: true });
  signal?.throwIfAborted();
  const child = spawn(
    ffmpegPath,
    ['-y', '-nostdin', '-hide_banner', '-loglevel', 'error', '-i', videoPath, '-vn', '-ar', '16000', '-ac', '1', outWav],
    { windowsHide: true, signal, stdio: ['ignore', 'ignore', 'pipe'] }
  );
  let diagnostics = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    diagnostics = (diagnostics + chunk).slice(-400);
  });
  const { code, error } = await waitForChild(child);
  signal?.throwIfAborted();
  if (error) throw error;
  if (code !== 0) throw new Error('抽音轨失败: ' + diagnostics);
  return { filePath: outWav };
}

function waitForChild(child: ReturnType<typeof spawn>): Promise<{ code: number | null; error?: Error }> {
  return new Promise((resolve) => {
    let error: Error | undefined;
    child.on('error', (err) => { error = err; });
    // An abort reports an error before the child has closed its handles.
    child.once('close', (code) => resolve({ code, error }));
  });
}

/**
 * 执行转写。
 * 使用 `--output-json` 让 whisper 直接产出结构化 JSON，避免解析文本输出。
 */
export async function transcribe(
  audioPath: string,
  opts: AsrOptions
): Promise<AsrResult> {
  opts.signal?.throwIfAborted();
  const [cliFound, modelFound] = await Promise.all([
    fs.promises.stat(opts.cliPath).then(v => v.isFile(), () => false),
    fs.promises.stat(opts.modelPath).then(v => v.isFile(), () => false),
  ]);
  if (!cliFound) throw new Error('未找到 whisper-cli.exe: ' + opts.cliPath);
  if (!modelFound) throw new Error('未找到 ASR 模型: ' + opts.modelPath);
  opts.signal?.throwIfAborted();

  // A unique stem prevents cancelled/overlapping jobs from reading a stale sidecar.
  // It has no dot so older CLI builds cannot mistake the suffix for an extension.
  const outBase = path.join(path.dirname(audioPath), 'whisper_' + randomUUID());
  const args = ['-m', opts.modelPath, '-f', audioPath, '-l', opts.language && opts.language !== 'auto' ? opts.language : 'auto'];

  // whisper.cpp requires at least one thread.
  const threads = opts.threads && opts.threads > 0 ? opts.threads : Math.max(1, Math.floor(os.cpus().length / 2));
  args.push('-t', String(threads), '-oj', '-of', outBase);
  if (opts.translate) args.push('-tr');
  if (opts.onProgress) args.push('-pp');
  const candidates = [outBase + '.json', outBase + '.asr.json'];

  let stdoutTail = '';
  let stderrTail = '';
  let progressLine = '';
  let reported = -1;
  try {
    const proc = spawn(opts.cliPath, args, { windowsHide: true, signal: opts.signal, stdio: ['ignore', 'pipe', 'pipe'] });
    proc.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdoutTail = (stdoutTail + chunk).slice(-2000);

    });
    proc.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-400);
      if (!opts.onProgress) return;
      const lines = (progressLine + chunk).split(/[\r\n]+/);
      progressLine = (lines.pop() ?? '').slice(-256);
      for (const line of lines) {
        const match = /whisper_print_progress_callback:\s*progress\s*=\s*(\d+)%/.exec(line);
        if (!match) continue;
        const percent = Number(match[1]);
        if (percent <= reported || percent > 100) continue;
        reported = percent;
        opts.onProgress(percent);
      }
    });
    const { code, error } = await waitForChild(proc);
    opts.signal?.throwIfAborted();
    if (error) throw error;
    if (code !== 0) throw new Error('Whisper 转写失败 (exit ' + code + '): ' + stderrTail.trim());

    let encoded: string | undefined;
    for (const file of candidates) {
      try {
        encoded = await fs.promises.readFile(file, { encoding: 'utf8', signal: opts.signal });
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    }
    if (encoded === undefined) throw new Error('Whisper 未生成 JSON 输出');
    const parsed = JSON.parse(encoded);
    const segments: AsrSegment[] = (parsed.transcription ?? []).map((s: any, i: number) => ({
      id: i,
      start: Number(s.offsets?.from ?? 0) / 1000,
      end: Number(s.offsets?.to ?? 0) / 1000,
      text: String(s.text ?? ''),
    }));
    return { language: parsed.result?.language ?? 'unknown', segments, raw: stdoutTail };
  } finally {
    await Promise.all(candidates.map((file) => fs.promises.rm(file, { force: true }).catch(() => undefined)));
  }
}
