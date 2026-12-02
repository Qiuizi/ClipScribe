/**
 * 「AI 建议删句」的提示词和结果解析（纯函数，方便单测）
 */
import type { AiCutSuggestionDto } from './ipc.js';

export const CUT_SYSTEM_PROMPT =
  '你是视频剪辑助理。下面是一段视频的字幕，每行前面是序号。' +
  '请找出适合剪掉的句子：口头禅和填充词（嗯、啊、那个、就是说）、与前文重复的内容、说错后重说的废句、和主题无关的闲聊。' +
  '保守一点，拿不准的不要选，不要选择承载主要信息的句子。' +
  '严格输出 JSON：{"delete": [{"index": 序号, "reason": "十个字以内的中文理由"}]}，没有可删的就输出 {"delete": []}。';

/** 解析模型输出；只保留存在的序号，去重并按序号排序 */
export function parseCutSuggestions(content: string, valid: Set<number>): AiCutSuggestionDto[] {
  let s = content.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  let raw: unknown;
  try {
    raw = JSON.parse(s);
  } catch {
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a < 0 || b <= a) throw new Error('AI 返回的不是 JSON，换个模型再试');
    raw = JSON.parse(s.slice(a, b + 1));
  }
  const list = Array.isArray(raw) ? raw : (raw as { delete?: unknown })?.delete;
  if (!Array.isArray(list)) throw new Error('AI 返回的格式不对，换个模型再试');
  const seen = new Map<number, AiCutSuggestionDto>();
  for (const item of list) {
    const index = typeof item === 'number' ? item : Number((item as { index?: unknown })?.index);
    if (!Number.isInteger(index) || !valid.has(index) || seen.has(index)) continue;
    const reason = typeof item === 'object' && item && typeof (item as { reason?: unknown }).reason === 'string' ? (item as { reason: string }).reason.slice(0, 40) : '';
    seen.set(index, { index, reason });
  }
  return [...seen.values()].sort((a, b) => a.index - b.index);
}
