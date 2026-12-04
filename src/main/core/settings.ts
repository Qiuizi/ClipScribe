/**
 * 应用配置持久化 + FFmpeg 定位
 */
import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import type { AppSettings } from '../../shared/ipc.js';

const DEFAULT_SETTINGS: AppSettings = {
  asrEngine: 'cpp',
  pythonPath: process.env.CLIPSCRIBE_PYTHON || '',
  modelPath: process.env.CLIPSCRIBE_MODEL || '',
  ai: {
    apiKey: '',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    temperature: 0.7,
    maxTokens: 4096,
  },
  outputDir: '',
  ffmpegPath: '',
  browserEngine: 'auto',
  linkCookies: { mode: 'none', browser: 'firefox', file: '' },
  checkUpdates: true,
};

function settingsFile(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

export function loadSettings(): AppSettings {
  try {
    const f = settingsFile();
    if (!fs.existsSync(f)) return { ...DEFAULT_SETTINGS };
    const raw = JSON.parse(fs.readFileSync(f, 'utf8')) as Partial<AppSettings> & { deepseek?: AppSettings['ai'] };
    // 0.2 及以前叫 deepseek，迁移到通用的 ai
    if (!raw.ai && raw.deepseek) raw.ai = raw.deepseek;
    delete raw.deepseek;
    if (raw.ai?.apiKey?.startsWith('protected:')) {
      raw.ai.apiKey = safeStorage.decryptString(Buffer.from(raw.ai.apiKey.slice(10), 'base64'));
    }
    return {
      ...DEFAULT_SETTINGS,
      ...raw,
      ai: { ...DEFAULT_SETTINGS.ai, ...(raw.ai ?? {}) },
      linkCookies: { ...DEFAULT_SETTINGS.linkCookies, ...(raw.linkCookies ?? {}) },
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

const KEY_PLACEHOLDER = '••••••••';
export function settingsForEditor(settings = loadSettings()): AppSettings {
  return { ...settings, ai: { ...settings.ai, apiKey: settings.ai.apiKey ? KEY_PLACEHOLDER : '' } };
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const cur = loadSettings();
  const next: AppSettings = {
    ...cur,
    ...patch,
    ai: { ...cur.ai, ...(patch.ai ?? {}) },
    linkCookies: { ...cur.linkCookies, ...(patch.linkCookies ?? {}) },
  };
  if (next.ai.apiKey === KEY_PLACEHOLDER) next.ai.apiKey = cur.ai.apiKey;
  const f = settingsFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const key = next.ai.apiKey;
  if (key && !safeStorage.isEncryptionAvailable()) throw new Error('系统凭据加密不可用，无法保存密钥');
  const apiKey = key ? 'protected:' + safeStorage.encryptString(key).toString('base64') : '';
  fs.writeFileSync(f + '.tmp', JSON.stringify({ ...next, ai: { ...next.ai, apiKey } }, null, 2), 'utf8');
  fs.renameSync(f + '.tmp', f);
  return next;
}

/**
 * 把 asar 内的路径重映射到 asar.unpacked 的真实磁盘路径。
 * 打包后应用代码在 app.asar 内，但 asar 内的文件不能被 spawn 执行，
 * 因此 ffmpeg 必须配置在 asarUnpack 中。
 */
function unAsar(p: string): string {
  if (!p.includes(`app.asar${path.sep}`)) return p;
  return p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}

function isUsableBinary(filePath: string): boolean {
  if (!filePath) return false;
  try {
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return false;
  } catch {
    return false;
  }
  // 仓库里的 ffmpeg.exe 是 Windows 二进制。Linux 上改用系统 ffmpeg，避免探测成功但无法执行。
  if (process.platform === 'win32') return true;
  if (filePath.toLowerCase().endsWith('.exe')) return false;
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function detectFfmpeg(explicit?: string): { path: string; source: string } | null {
  const candidates: [string, string][] = [];
  if (explicit) candidates.push([explicit, '用户设置']);
  if (process.env.FFMPEG_PATH) candidates.push([process.env.FFMPEG_PATH, '环境变量']);

  // 应用内置（打包后位于 resources/app.asar.unpacked/resources/ffmpeg）
  candidates.push([
    path.join(process.resourcesPath || '', 'app.asar.unpacked', 'resources', 'ffmpeg', 'ffmpeg.exe'),
    '应用内置',
  ]);
  candidates.push([path.join(process.resourcesPath || '', 'ffmpeg', 'ffmpeg.exe'), '应用内置']);
  candidates.push([path.join(app.getAppPath(), 'resources', 'ffmpeg', 'ffmpeg.exe'), '应用内置']);

  const pathName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    candidates.push([path.join(dir, pathName), '系统 PATH']);
  }

  for (const [raw, source] of candidates) {
    const p = unAsar(raw);
    if (isUsableBinary(p)) return { path: p, source };
  }
  return null;
}
