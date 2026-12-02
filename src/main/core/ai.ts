/**
 * AI 能力层 —— 通过 OpenAI 兼容接口做视频理解与内容生成
 */
import { chat, parseJson, type AiProviderConfig } from './llm.js';
import { CUT_SYSTEM_PROMPT, parseCutSuggestions } from '../../shared/aiCuts.js';
import type { AiCutSuggestionDto } from '../../shared/ipc.js';

export type AiTask =
  | 'titles'
  | 'hashtags'
  | 'summary'
  | 'subtitle_split'
  | 'subtitle_polish'
  | 'script'
  | 'freeform';

export interface AiContext {
  title?: string;
  author?: string;
  desc?: string;
  duration?: number;
  /** 视频转写文本（若有） */
  transcript?: string;
  /** 字幕行（用于 subtitle_polish） */
  subtitleLines?: { index: number; text: string }[];
  /** 用户额外要求 */
  instruction?: string;
}

const SYSTEM_PROMPTS: Record<AiTask, string> = {
  titles:
    '你是抖音内容运营专家。基于给定的视频信息，生成 5 个吸引人的中文标题。要求：每个标题 15 字以内、有钩子、不夸大、不使用违禁词。严格输出 JSON：{"titles": ["...", "..."]}',
  hashtags:
    '你是抖音内容运营专家。基于给定的视频信息生成话题标签。输出 8-12 个，包含 2-3 个大流量泛标签和 5-8 个精准垂类标签。严格输出 JSON：{"hashtags": ["..."]}',
  summary:
    '你是视频内容分析师。用 3-5 句话概括这条视频讲了什么、亮点在哪。输出 JSON：{"summary": "...", "highlights": ["..."]}',
  subtitle_split:
    '你是字幕编辑。根据给定的口播文本切成适合短视频的字幕行，每行不超过 18 个字，语义完整，不拆断词。保持原文措辞。严格输出 JSON：{"lines": [{"text": "...", "start": 0.0, "end": 1.5}]}。若原文没有时间信息，则按每行 2.5 秒均匀分配。',
  subtitle_polish:
    '你是字幕校对。给定的字幕行来自语音识别（ASR），存在同音字错别字、专有名词错误、标点缺失等问题。' +
    '请结合上下文修正错别字与专有名词、补全标点、规范断句，但**不要改变句子含义、不要增删信息、不要翻译**。' +
    '严格输出 JSON：{"lines": [{"index": 1, "text": "修正后的字幕"}]}。' +
    '必须输出与输入完全相同数量的行，index 与输入一一对应。',
  script:
    '你是短视频编导。基于给定的视频主题，输出一份可拍摄的口播脚本，包含开头钩子、主体 3 个要点、结尾互动引导。严格输出 JSON：{"hook": "...", "points": ["..."], "ending": "...", "fullScript": "..."}',
  freeform: '你是一个乐于助人的视频创作助手。',
};

export interface AiOutput {
  content: string;
}

export async function runAiTask(
  cfg: AiProviderConfig,
  task: AiTask,
  ctx: AiContext
): Promise<AiOutput> {
  const system = SYSTEM_PROMPTS[task] ?? SYSTEM_PROMPTS.freeform;

  const facts: string[] = [];
  if (ctx.title) facts.push(`视频标题：${ctx.title}`);
  if (ctx.author) facts.push(`作者：${ctx.author}`);
  if (ctx.desc) facts.push(`原描述：${ctx.desc}`);
  if (ctx.duration) facts.push(`时长：${Math.round(ctx.duration / 1000)} 秒`);
  if (ctx.transcript) facts.push(`口播内容：\n${ctx.transcript}`);
  if (ctx.subtitleLines?.length) {
    facts.push(
      `需要校对的字幕行（共 ${ctx.subtitleLines.length} 行）：\n` +
        ctx.subtitleLines.map((l) => `${l.index}. ${l.text}`).join('\n')
    );
  }
  if (ctx.instruction) facts.push(`额外要求：${ctx.instruction}`);

  const messages = [
    { role: 'system' as const, content: system },
    {
      role: 'user' as const,
      content: facts.length ? facts.join('\n') : '请基于你的通用知识给出一个可用的结果。',
    },
  ];

  const res = await chat(cfg, messages, { jsonMode: task !== 'freeform' });
  return { content: res.content };
}

/** 结构化任务：自动解析 JSON */
export async function runAiJson<T>(
  cfg: AiProviderConfig,
  task: AiTask,
  ctx: AiContext
): Promise<T> {
  const { content } = await runAiTask(cfg, task, ctx);
  return parseJson<T>(content);
}

/**
 * 「AI 建议删句」：把编号字幕发给模型，让它挑出口头禅、废话、重复、说错重来的句子。
 * 只返回建议，删不删由用户在界面上确认。
 */
export async function suggestCuts(cfg: AiProviderConfig, cues: { index: number; text: string }[]): Promise<AiCutSuggestionDto[]> {
  const messages = [
    { role: 'system' as const, content: CUT_SYSTEM_PROMPT },
    { role: 'user' as const, content: cues.map((c) => `${c.index}. ${c.text}`).join('\n') },
  ];
  const res = await chat(cfg, messages, { jsonMode: true });
  return parseCutSuggestions(res.content, new Set(cues.map((c) => c.index)));
}
