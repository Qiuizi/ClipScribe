import type { SubtitleCueDto } from "./ipc.js";

type TranscriptSegment = Pick<SubtitleCueDto, "start" | "end" | "text">;

export interface TranscriptMetadata {
  source?: string;
  language?: string;
  durationSeconds?: number;
  model?: string;
}

/**
 * 将原片坐标系字幕/分段映射到剪辑选区 [start, end] 与倍速 speed 的成片坐标系。
 * 烧录字幕与「跟随剪辑选区」文稿导出共用此换算。
 */
export function mapSegmentsToClip<T extends { start: number; end: number; text: string }>(
  segments: T[],
  start: number,
  end: number,
  speed = 1,
): T[] {
  if (!(end > start) || !(speed > 0)) return [];
  return segments
    .filter((segment) => segment.end > start && segment.start < end)
    .map((segment) => ({
      ...segment,
      start: Math.max(0, segment.start - start) / speed,
      end: Math.max(0, Math.min(end, segment.end) - start) / speed,
    }));
}

const rightLatin = /[\p{Script=Latin}\d.!?]$/u;
const leftLatin = /^[\p{Script=Latin}\d]/u;

export function makeTranscriptText(segments: TranscriptSegment[]): string {
  const chunks: string[] = [];
  let tail = "";
  for (const { text } of segments) {
    if (!text) continue;
    if (rightLatin.test(tail) && leftLatin.test(text)) chunks.push(" ");
    chunks.push(text);
    // Only the last code point (at most two UTF-16 units) can affect spacing.
    // A short tail also handles a surrogate pair split across imported cues.
    tail = text.length >= 4 ? text.slice(-4) : (tail + text).slice(-4);
  }
  return chunks.join("").trim();
}

export function srtTimestamp(seconds: number): string {
  const milliseconds = Math.max(0, Math.round(seconds * 1000));
  const hours = Math.floor(milliseconds / 3_600_000);
  const minutes = Math.floor((milliseconds % 3_600_000) / 60_000);
  const secondsPart = Math.floor((milliseconds % 60_000) / 1000);
  const millisPart = milliseconds % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secondsPart).padStart(2, "0")},${String(millisPart).padStart(3, "0")}`;
}

export function makeSrt(segments: TranscriptSegment[]): string {
  const blocks: string[] = [];
  for (const segment of segments) {
    const text = segment.text.trim();
    if (!text) continue;
    const start = Math.max(0, segment.start);
    const end = Math.max(start, segment.end);
    blocks.push((blocks.length + 1) + "\n" + srtTimestamp(start) + " --> " + srtTimestamp(end) + "\n" + text.replace(/\r?\n/g, " "));
  }
  return blocks.join("\n\n");
}

function metadataValue(value: string | undefined): string | undefined {
  const normalized = value?.replace(/[\r\n]+/g, " ").trim();
  return normalized || undefined;
}

function languageCode(language: string | undefined): string | undefined {
  const normalized = metadataValue(language);
  if (!normalized || normalized.toLowerCase() === "auto") return undefined;
  return normalized.toLowerCase();
}

function languageName(language: string | undefined): string | undefined {
  const code = languageCode(language);
  if (!code) return undefined;
  if (code === "zh" || code.startsWith("zh-") || code === "chinese") return "中文";
  if (code === "en" || code.startsWith("en-") || code === "english") return "英文";
  return metadataValue(language);
}

function validDuration(seconds: number | undefined): number | undefined {
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
    ? seconds
    : undefined;
}

function formatDuration(seconds: number, alwaysHours = false): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = total % 60;
  if (alwaysHours || hours > 0) {
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
  }
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

function segmentTime(seconds: number): string {
  const total = Math.max(0, Number.isFinite(seconds) ? Math.floor(seconds) : 0);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = total % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

function nonEmptySegments(segments: TranscriptSegment[]): TranscriptSegment[] {
  return segments.filter((segment) => segment.text.trim().length > 0);
}

export function makeMarkdownTranscript(
  segments: TranscriptSegment[],
  metadata: TranscriptMetadata,
): string {
  const details: string[] = [];
  const source = metadataValue(metadata.source);
  const language = languageName(metadata.language);
  const duration = validDuration(metadata.durationSeconds);
  const model = metadataValue(metadata.model);

  if (source) details.push(`- 文件：${source}`);
  if (language) details.push(`- 语言：${language}`);
  if (duration) details.push(`- 时长：${formatDuration(duration)}`);
  if (model) details.push(`- 转写模型：${model}`);

  const body = nonEmptySegments(segments).map((segment) => segment.text).join("\n\n");
  const header = ["# 转写记录", ""];
  if (details.length > 0) header.push(...details, "");
  header.push("## 转写内容", "");
  return `${header.join("\n")}\n${body}`;
}

export function makeAiReadableMarkdown(
  segments: TranscriptSegment[],
  metadata: TranscriptMetadata,
): string {
  const details: string[] = [];
  const source = metadataValue(metadata.source);
  const language = languageCode(metadata.language);
  const duration = validDuration(metadata.durationSeconds);

  if (source) details.push(`- Source: ${source}`);
  if (language) details.push(`- Language: ${language}`);
  if (duration) details.push(`- Duration: ${formatDuration(duration, true)}`);
  details.push("- Generated by: ClipScribe");

  const transcript = nonEmptySegments(segments)
    .map((segment) => `### [${segmentTime(segment.start)}]\n${segment.text}`)
    .join("\n\n");

  return ["# Audio Transcript", "", "## Metadata", ...details, "", "## Transcript", "", transcript].join("\n");
}
