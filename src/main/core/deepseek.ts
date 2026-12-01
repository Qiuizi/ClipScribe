/**
 * DeepSeek API 客户端（OpenAI 兼容协议）
 *
 * 用途：
 *  - 视频内容理解与脚本生成
 *  - 字幕断句与纠错
 *  - 标题 / 话题标签生成
 */

export interface DeepSeekConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  temperature: number;
  maxTokens: number;
}

export const DEFAULT_DEEPSEEK_CONFIG: DeepSeekConfig = {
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
export async function testConnection(cfg: DeepSeekConfig): Promise<{ ok: boolean; message: string; latencyMs: number }> {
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
  cfg: DeepSeekConfig,
  messages: ChatMessage[],
  opts: { signal?: AbortSignal; jsonMode?: boolean } = {}
): Promise<ChatResult> {
  if (!cfg.apiKey) throw new Error('未配置 DeepSeek API Key');

  const body: Record<string, unknown> = {
    model: cfg.model || DEFAULT_DEEPSEEK_CONFIG.model,
    messages,
    temperature: cfg.temperature ?? 0.7,
    max_tokens: cfg.maxTokens ?? 4096,
    stream: false,
  };
  if (opts.jsonMode) body.response_format = { type: 'json_object' };

  const base = (cfg.baseUrl || DEFAULT_DEEPSEEK_CONFIG.baseUrl).replace(/\/+$/, '');
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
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
    throw new Error(`DeepSeek 请求失败: ${msg}`);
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
