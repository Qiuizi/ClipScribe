import type { ProjectView } from '@shared/generated/ProjectView';
import type { HistoryStatus } from '@shared/generated/HistoryStatus';
import type { SessionReview } from '@shared/generated/SessionReview';
import type { TaskInfo } from '@shared/generated/TaskInfo';
import type { EditOp } from '@shared/generated/EditOp';
import type { Caption } from '@shared/generated/Caption';
import type { Clip } from '@shared/generated/Clip';
import type { ProjectSettings } from '@shared/generated/ProjectSettings';
import type { CaptionStyle } from '@shared/generated/CaptionStyle';
import type { Aspect } from '@shared/generated/Aspect';
import type { Quality } from '@shared/generated/Quality';
import type { CaptionSource } from '@shared/generated/CaptionSource';
import type { ClipOverlay } from '@shared/generated/ClipOverlay';
import type { TransitionKind } from '@shared/generated/TransitionKind';
import type { OverlayFit } from '@shared/generated/OverlayFit';
import type { HighlightInfo } from '@shared/generated/HighlightInfo';
import type { PreviewPlan } from '@shared/generated/PreviewPlan';
import type { PreviewPrepareResult } from '@shared/generated/PreviewPrepareResult';
import type { PreviewLayer } from '@shared/generated/PreviewLayer';
import type { PreviewMode } from '@shared/generated/PreviewMode';
import type { PreviewLayerKind } from '@shared/generated/PreviewLayerKind';
import type { RenderReport } from '@shared/generated/RenderReport';
import type { CheckIssue } from '@shared/generated/CheckIssue';
import type { CheckKind } from '@shared/generated/CheckKind';
import type { CheckSeverity } from '@shared/generated/CheckSeverity';

export type {
  ProjectView,
  HistoryStatus,
  SessionReview,
  TaskInfo,
  EditOp,
  Caption,
  Clip,
  ProjectSettings,
  CaptionStyle,
  Aspect,
  Quality,
  CaptionSource,
  ClipOverlay,
  TransitionKind,
  OverlayFit,
  HighlightInfo,
  PreviewPlan,
  PreviewPrepareResult,
  PreviewLayer,
  PreviewMode,
  PreviewLayerKind,
  RenderReport,
  CheckIssue,
  CheckKind,
  CheckSeverity,
};

export const TICKS_PER_SECOND = 254_016_000;

export function secToTick(seconds: number): number {
  return Math.max(0, Math.round(seconds * TICKS_PER_SECOND));
}

export function tickToSec(tick: number): number {
  return tick / TICKS_PER_SECOND;
}

export function fmtTime(tick: number, compact = false): string {
  const total = Math.max(0, tickToSec(tick));
  const m = Math.floor(total / 60);
  const s = Math.floor(total % 60);
  const tenths = Math.floor((total - Math.floor(total)) * 10);
  if (compact) return `${m}:${String(s).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${tenths}`;
}

export function clipDurationTick(clip: Pick<Clip, 'sourceInTick' | 'sourceOutTick' | 'speed'>): number {
  return Math.round((clip.sourceOutTick - clip.sourceInTick) / Math.max(0.01, clip.speed));
}

export function clipTimelineEnd(clip: Clip): number {
  return clip.timelineStartTick + clipDurationTick(clip);
}

export type ProjectSnapshot = {
  project: ProjectView;
  dirty: boolean;
  path: string | null;
  revision: number;
  history: HistoryStatus;
  projectId?: string;
};

export type AppErrorShape = {
  code: string;
  message: string;
  hint?: string | null;
  retryable?: boolean;
  details?: unknown;
};

export type Result<T> = { ok: true; data: T } | { ok: false; error: AppErrorShape };

export type SessionReviewLite = Omit<SessionReview, 'draft'> & {
  stale?: boolean;
  currentRevision?: number;
};

export type PendingEdit = {
  sessionId: string;
  projectId: string;
  review: SessionReviewLite;
  origin: 'ai' | 'mcp';
};

export type ChatToolTrace = {
  name: string;
  arguments: unknown;
  ok: boolean;
  result: unknown;
};

export type ChatTurn = { role: 'user' | 'assistant'; content: string };

export type ChatMessageUi = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  error?: AppErrorShape;
  toolCalls?: ChatToolTrace[];
  pendingCount?: number;
  busyNote?: string;
};

export type AiChatResult = {
  reply: string;
  toolCalls: ChatToolTrace[];
  pendingEdits: Array<{ sessionId: string; projectId: string; review: SessionReviewLite }>;
  steps: number;
  skillId?: string | null;
};

export type AiSkill = {
  id: string;
  name: string;
  description: string;
  prompt: string;
  icon: string;
};

export type HighlightCandidate = {
  candidateId: string;
  startTick: number;
  endTick: number;
  durationTick: number;
  score: number;
  title: string;
  coverText: string;
  hook: string;
  reasons: string[];
  previewText: string;
  captionCount: number;
};

export type HighlightsSuggestResult = {
  projectId: string;
  candidates: HighlightCandidate[];
  count: number;
  hasTranscript: boolean;
  captionCount: number;
};

export type CleanStats = {
  removedPauses: number;
  removedFillers: number;
  removedRetakes: number;
};

export type SetupProgress = {
  kind: 'ffmpeg' | 'model';
  status: 'downloading' | 'extracting' | 'done' | 'error' | 'cancelled';
  received: number;
  total: number | null;
  percent: number;
  message: string;
};

export type AiStatus = {
  hasApiKey: boolean;
  baseUrl: string;
  model: string;
  ready: boolean;
};

export type McpStatus = {
  running: boolean;
  port?: number;
  url?: string;
  token?: string;
  configPath: string;
  stdioCommand: string;
  allowedCommands: string[];
  clientConfig?: { mcpServers: Record<string, { command: string; args: string[] }> };
  hint?: string;
};

export type DiagnosticItem = {
  ok: boolean;
  exists?: boolean;
  path?: string;
  version?: string | null;
  source?: string;
  modelsDir?: string;
  hint?: string | null;
};

export type AppDiagnostics = {
  ffmpeg: DiagnosticItem;
  whisperCli: DiagnosticItem;
  whisperModel: DiagnosticItem;
  dataDir?: string;
  settings?: { ffmpegPath?: string; modelPath?: string; outputDir?: string };
};

export type RecentProject = { path: string; name: string; savedAt: string };

export type AppSettings = {
  hasApiKey: boolean;
  ai: { apiKey: string; baseUrl: string; model: string; temperature: number; maxTokens: number };
  modelPath: string;
  model: string;
  outputDir: string;
  folder: string;
  ffmpegPath: string;
  asrEngine?: string;
  [key: string]: unknown;
};

export function errorText(error: AppErrorShape): string {
  return error.hint ? `${error.message} · ${error.hint}` : error.message;
}

export function primaryVideoTrack(project: ProjectView) {
  return project.tracks.find((t) => t.kind === 'video') ?? project.tracks[0];
}

export function primaryAudioTrack(project: ProjectView) {
  return project.tracks.find((t) => t.kind === 'audio') ?? project.tracks[1];
}

/** 找到时间线 tick 所在的视频片段（没有则回退音频轨）。 */
export function clipAtTimelineTick(project: ProjectView, tick: number): { trackKind: string; clip: Clip } | null {
  const video = project.tracks.filter((t) => t.kind === 'video');
  const audio = project.tracks.filter((t) => t.kind === 'audio');
  for (const track of [...video, ...audio]) {
    for (const clip of track.clips) {
      if (!clip.enabled) continue;
      const end = clipTimelineEnd(clip);
      if (tick >= clip.timelineStartTick && tick < end) {
        return { trackKind: track.kind, clip };
      }
    }
  }
  return null;
}

/** 时间线 tick → 源素材秒数（用于 HTML 预览）。 */
export function timelineTickToSourceSec(project: ProjectView, tick: number): { sourceId: string; seconds: number; clip: Clip } | null {
  const hit = clipAtTimelineTick(project, tick);
  if (!hit) return null;
  const { clip } = hit;
  const seconds = (clip.sourceInTick + (tick - clip.timelineStartTick) * clip.speed) / TICKS_PER_SECOND;
  return { sourceId: clip.sourceId, seconds: Math.max(0, seconds), clip };
}

export function exportBounds(project: ProjectView): { inTick: number; outTick: number } {
  const total = project.timelineDurationTick;
  const inTick = Math.max(0, Math.min(project.settings.exportInTick ?? 0, total));
  const outTick = Math.max(inTick, Math.min(project.settings.exportOutTick ?? total, total));
  return { inTick, outTick };
}

export function exportDuration(project: ProjectView): number {
  const { inTick, outTick } = exportBounds(project);
  return Math.max(0, outTick - inTick);
}