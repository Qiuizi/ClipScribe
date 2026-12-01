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
export function extractAudio(
  ffmpegPath: string,
  videoPath: string,
  outWav: string,
  signal?: AbortSignal
): Promise<{ filePath: string }> {
  fs.mkdirSync(path.dirname(outWav), { recursive: true });
  return new Promise((resolve, reject) => {
    const p = spawn(
      ffmpegPath,
      ['-y', '-hide_banner', '-loglevel', 'error', '-i', videoPath, '-vn', '-ar', '16000', '-ac', '1', outWav],
      { windowsHide: true, signal }
    );
    let err = '';
    p.stderr.on('data', (d) => (err += d.toString()));
    p.on('error', reject);
    p.on('close', (code) => {
      if (code === 0 && fs.existsSync(outWav)) resolve({ filePath: outWav });
      else reject(new Error(`抽音轨失败: ${err.slice(-400)}`));
    });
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
  if (!fs.existsSync(opts.cliPath)) throw new Error(`未找到 whisper-cli.exe：${opts.cliPath}`);
  if (!fs.existsSync(opts.modelPath)) throw new Error(`未找到 ASR 模型：${opts.modelPath}`);

  // 输出文件：用无点号后缀，避免 whisper 把 ".asr" 当扩展名剥掉
  const outBase = audioPath.replace(/\.[^.]+$/, '') + '_asr';
  const args = ['-m', opts.modelPath, '-f', audioPath, '-l', opts.language && opts.language !== 'auto' ? opts.language : 'auto'];

  // 线程数：whisper.cpp 的 -t 0 会导致崩溃，必须 >= 1；默认取 CPU 核数的一半
  const threads = opts.threads && opts.threads > 0 ? opts.threads : Math.max(1, Math.floor(os.cpus().length / 2));
  args.push('-t', String(threads));

  args.push('-oj', '-of', outBase);
  if (opts.translate) args.push('-tr');
  opts.signal?.throwIfAborted();

  const proc = spawn(opts.cliPath, args, { windowsHide: true });

  let stdout = '';
  proc.stdout.on('data', (d) => {
    stdout += d.toString();
    // whisper-cli 会打印 [00:00:00.000 --> ...] 进度行，粗略换算百分比
    const m = d.toString().match(/\[(\d+):(\d+):(\d+\.\d+)/);
    if (m && opts.onProgress) {
      const sec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
      opts.onProgress(sec);
    }
  });
  proc.stderr.on('data', () => undefined);

  const onAbort = () => proc.kill();
  opts.signal?.addEventListener('abort', onAbort, { once: true });

  const code = await new Promise<number>((resolve) => {
    proc.on('error', () => resolve(-1));
    proc.on('close', (c) => resolve(c ?? -1));
  });
  opts.signal?.removeEventListener('abort', onAbort);

  if (code !== 0) {
    throw new Error(`whisper 转写失败 (exit ${code})`);
  }

  // whisper 不同版本对 -of 后缀的处理略有差异，逐个兜底查找
  const candidates = [outBase + '.json', outBase + '.asr.json', audioPath.replace(/\.[^.]+$/, '') + '.json'];
  const jsonPath = candidates.find((p) => fs.existsSync(p));
  if (!jsonPath) {
    throw new Error(`whisper 未生成 JSON 输出（查找：${candidates.join(', ')}）`);
  }
  const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const segments: AsrSegment[] = (parsed.transcription ?? []).map((s: any, i: number) => ({
    id: i,
    start: Number(s.offsets?.from ?? 0) / 1000,
    end: Number(s.offsets?.to ?? 0) / 1000,
    text: String(s.text ?? ''),
  }));

  try {
    fs.unlinkSync(jsonPath);
  } catch {
    /* ignore */
  }

  return { language: parsed.result?.language ?? 'unknown', segments, raw: stdout.slice(-2000) };
}
