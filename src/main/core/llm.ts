/**
 * AI 模型接入层：任何 OpenAI 兼容的 /chat/completions 接口
 * （DeepSeek、OpenAI、通义千问兼容模式、Moonshot、本地 Ollama / LM Studio 等）。
 *
 * API Key 只在主进程里使用，落盘时用 Electron safeStorage 加密（见 settings.ts）。
 */

export interface AiProviderConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  temperature: number;
  maxTokens: number;
}

export const DEFAULT_AI_CONFIG: AiProviderConfig = {
  apiKey: '',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  temperature: 0.7,
  maxTokens: 4096,
};

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatResult {
  content: string;
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  model?: string;
}

/** 测活：发一个最小请求 */
export async function testConnection(cfg: AiProviderConfig): Promise<{ ok: boolean; message: string; latencyMs: number }> {
  const t0 = Date.now();
  try {
    const res = await chat(cfg, [
      { role: 'user', content: 'ping' },
    ]);
    return { ok: true, message: `连接成功，模型返回: ${res.content.slice(0, 40)}`, latencyMs: Date.now() - t0 };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e), latencyMs: Date.now() - t0 };
  }
}

export async function chat(
  cfg: AiProviderConfig,
  messages: ChatMessage[],
  opts: { signal?: AbortSignal; jsonMode?: boolean } = {}
): Promise<ChatResult> {
  const base = (cfg.baseUrl || DEFAULT_AI_CONFIG.baseUrl).replace(/\/+$/, '');
  // 本机的 Ollama / LM Studio 一般不需要 Key
  const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(base);
  if (!cfg.apiKey && !local) throw new Error('还没有配置 AI 模型的 API Key：在「设置 → AI 模型」里填写');

  const body: Record<string, unknown> = {
    model: cfg.model || DEFAULT_AI_CONFIG.model,
    messages,
    temperature: cfg.temperature ?? 0.7,
    max_tokens: cfg.maxTokens ?? 4096,
    stream: false,
  };
  if (opts.jsonMode) body.response_format = { type: 'json_object' };

  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
    },
    body: JSON.stringify(body),
    signal: opts.signal,
  });

  const text = await res.text();
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = JSON.parse(text);
      msg = j?.error?.message || j?.message || msg;
    } catch {
      msg = text.slice(0, 300) || msg;
    }
    throw new Error(`AI 模型请求失败：${msg}`);
  }

  const json = JSON.parse(text);
  const content: string = json?.choices?.[0]?.message?.content ?? '';
  return { content, usage: json?.usage, model: json?.model };
}

/** JSON 输出解析，容忍 markdown 代码块包裹 */
export function parseJson<T = unknown>(content: string): T {
  let s = content.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  try {
    return JSON.parse(s) as T;
  } catch {
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(s.slice(start, end + 1)) as T;
    throw new Error('模型输出不是合法 JSON');
  }
}
