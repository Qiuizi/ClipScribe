import type {
  AiChatResult,
  AiStatus,
  AppErrorShape,
  McpStatus,
  Result,
} from './types';
import { demoAiChat, demoExecute, getDemoBackend } from './demo';

type Native = {
  core: {
    invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
    convertFileSrc(path: string): string;
  };
  event: {
    listen<T>(event: string, cb: (event: { payload: T }) => void): Promise<() => void>;
  };
};

function native(): Native | undefined {
  return (window as unknown as { __TAURI__?: Native }).__TAURI__;
}

export const isDesktop = Boolean(native());

function normalizeError(error: unknown): AppErrorShape {
  if (error && typeof error === 'object' && 'code' in error && 'message' in error) {
    return error as AppErrorShape;
  }
  return {
    code: 'INTERNAL',
    message: error instanceof Error ? error.message : String(error),
    retryable: false,
  };
}

/** 统一网关调用：桌面端走 Rust 网关，浏览器里走演示后端。 */
export async function gw<T = unknown>(command: string, payload: Record<string, unknown> = {}): Promise<Result<T>> {
  const tauri = native();
  if (!tauri) {
    return demoExecute(command, payload) as Promise<Result<T>>;
  }
  try {
    const response = await tauri.core.invoke<{ ok: boolean; data?: T; error?: AppErrorShape }>('gateway_execute', {
      request: { command, payload },
    });
    if (response?.ok) return { ok: true, data: response.data as T };
    return { ok: false, error: response?.error ?? { code: 'INTERNAL', message: '网关返回失败但缺少错误详情' } };
  } catch (error) {
    return { ok: false, error: normalizeError(error) };
  }
}

export async function aiChat(payload: {
  projectId?: string;
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  skillId?: string | null;
}): Promise<Result<AiChatResult>> {
  const tauri = native();
  if (!tauri) return demoAiChat(payload);
  try {
    const response = await tauri.core.invoke<{ ok: boolean; data?: AiChatResult; error?: AppErrorShape }>('ai_chat', {
      payload,
    });
    if (response?.ok) return { ok: true, data: response.data as AiChatResult };
    return { ok: false, error: response?.error ?? { code: 'AI', message: 'AI 返回失败' } };
  } catch (error) {
    return { ok: false, error: normalizeError(error) };
  }
}

export async function aiStatus(): Promise<Result<AiStatus>> {
  const tauri = native();
  if (!tauri) {
    const backend = getDemoBackend();
    const s = backend.settings;
    return {
      ok: true,
      data: {
        hasApiKey: s.hasApiKey,
        baseUrl: s.ai.baseUrl,
        model: s.ai.model,
        ready: s.hasApiKey && Boolean(s.ai.baseUrl && s.ai.model),
      },
    };
  }
  try {
    const response = await tauri.core.invoke<{ ok: boolean; data?: AiStatus; error?: AppErrorShape }>('ai_status');
    if (response?.ok) return { ok: true, data: response.data as AiStatus };
    return { ok: false, error: response?.error ?? { code: 'AI', message: '读取 AI 状态失败' } };
  } catch (error) {
    return { ok: false, error: normalizeError(error) };
  }
}

export async function mcpStatus(): Promise<Result<McpStatus>> {
  const tauri = native();
  if (!tauri) {
    return {
      ok: true,
      data: {
        running: true,
        url: 'http://127.0.0.1:47821/mcp',
        port: 47821,
        token: 'demo-token-not-real',
        configPath: 'C:/Users/you/AppData/Local/cn.qiuizi.clipscribe.rust/mcp.json',
        stdioCommand: 'clipscribe-mcp',
        allowedCommands: ['app.capabilities', 'project.view', 'project.summary', 'captions.export', 'history.status', 'edit.begin', 'edit.apply_ops', 'edit.review', 'edit.discard', 'media.inspect', 'media.filmstrip', 'render.capture', 'render.check', 'highlights.suggest', 'ai.skills'],
        clientConfig: {
          mcpServers: {
            clipscribe: {
              command: 'clipscribe-mcp',
              args: ['--url', 'http://127.0.0.1:47821/mcp', '--token', 'demo-token-not-real'],
            },
          },
        },
      },
    };
  }
  try {
    const response = await tauri.core.invoke<{ ok: boolean; data?: McpStatus; error?: AppErrorShape }>('mcp_status');
    if (response?.ok) return { ok: true, data: response.data as McpStatus };
    return { ok: false, error: response?.error ?? { code: 'INTERNAL', message: '读取 MCP 状态失败' } };
  } catch (error) {
    return { ok: false, error: normalizeError(error) };
  }
}

export async function pickPath(
  purpose: 'openProject' | 'saveProject' | 'saveVideo' | 'saveCaptions' | 'pickModel' | 'pickFfmpeg' | 'pickBroll' | 'pickMusic',
  suggested?: string,
): Promise<string | null> {
  const tauri = native();
  if (!tauri) {
    if (purpose === 'saveVideo') return 'D:/ClipScribe/导出/演示导出.mp4';
    if (purpose === 'saveCaptions') return 'D:/ClipScribe/导出/字幕.srt';
    if (purpose === 'saveProject') return 'D:/ClipScribe/成都周末-第4稿.clipscribe.json';
    if (purpose === 'pickModel') return 'D:/ClipScribe/models/ggml-small.bin';
    if (purpose === 'pickFfmpeg') return 'D:/ClipScribe/resources/ffmpeg/ffmpeg.exe';
    if (purpose === 'pickBroll') return 'D:/视频素材/2026/空镜-川西公路.mp4';
    if (purpose === 'pickMusic') return 'D:/音乐素材/轻音乐-山风.mp3';
    return null;
  }
  try {
    return await tauri.core.invoke<string | null>('pick_path', { purpose, suggested: suggested ?? null });
  } catch {
    return null;
  }
}

/** 旧的文件选择对话框命令（带媒体授权表），仅用于挑选本地媒体。 */
export async function pickMediaFile(): Promise<string | null> {
  const tauri = native();
  if (!tauri) return 'D:/视频素材/2026/周末新片.mp4';
  try {
    return await tauri.core.invoke<string | null>('pick_media');
  } catch {
    return null;
  }
}

/** 解析可播放的 asset 地址：桌面端先经过 Tauri 白名单检查。 */
export async function resolvePreviewUrl(path: string): Promise<string | null> {
  const tauri = native();
  if (!tauri) return null;
  try {
    const normalized = await tauri.core.invoke<string>('preview_media', { path });
    return tauri.core.convertFileSrc(normalized);
  } catch (error) {
    console.warn('[clipscribe] preview_media failed:', error);
    return null;
  }
}

export function convertFileSrc(path: string): string {
  const tauri = native();
  return tauri ? tauri.core.convertFileSrc(path) : path;
}

export async function listenEvent<T>(event: string, handler: (payload: T) => void): Promise<() => void> {
  const tauri = native();
  if (!tauri) return () => {};
  try {
    return await tauri.event.listen<T>(event, (e) => handler(e.payload));
  } catch (error) {
    console.warn('[clipscribe] listen failed:', event, error);
    return () => {};
  }
}

export async function revealPath(_path: string): Promise<void> {
  // 浏览器演示模式无文件系统；桌面端留给后续“在文件夹中显示”命令。
}

export type SetupDownloadResponse = {
  kind: 'ffmpeg' | 'model';
  path: string;
  version?: string | null;
  model?: string | null;
  bytes: number;
  message: string;
  settings?: unknown;
};

/** 一键下载 FFmpeg 或 Whisper 模型（仅桌面端 Tauri 可直接调用）。 */
export async function setupDownload(payload: {
  kind: 'ffmpeg' | 'model';
  mirror?: boolean;
  model?: 'tiny' | 'base' | 'small';
}): Promise<Result<SetupDownloadResponse>> {
  const tauri = native();
  if (!tauri) {
    return {
      ok: false,
      error: { code: 'DEMO_MODE', message: '浏览器演示模式不会真的下载', hint: '在桌面端可使用一键下载' },
    };
  }
  try {
    const data = await tauri.core.invoke<SetupDownloadResponse>('setup_download', {
      kind: payload.kind,
      mirror: payload.mirror ?? false,
      model: payload.model ?? null,
    });
    return { ok: true, data };
  } catch (error) {
    return { ok: false, error: normalizeError(error) };
  }
}

export async function setupCancelDownload(): Promise<void> {
  const tauri = native();
  if (!tauri) return;
  try {
    await tauri.core.invoke('setup_cancel_download');
  } catch (error) {
    console.warn('[clipscribe] setup_cancel_download failed:', error);
  }
}