import {
  TICKS_PER_SECOND,
  clipDurationTick,
  clipTimelineEnd,
  type AiChatResult,
  type AppErrorShape,
  type AppSettings,
  type Caption,
  type Clip,
  type EditOp,
  type ProjectSnapshot,
  type ProjectView,
  type Result,
  type SessionReview,
  type SessionReviewLite,
  type TaskInfo,
} from './types';

/**
 * 浏览器演示后端：没有 Tauri 时让新界面可以独立预览与交互。
 * 真实桌面端不会加载这里的任何数据；所有操作仍以 Rust 网关为准。
 */

const TPS = TICKS_PER_SECOND;
const DEMO_PATH = 'demo://成都周末-第3稿.clipscribe.json';
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const now = () => new Date().toISOString();
let seq = 0;
const nextId = (prefix: string) => `${prefix}_demo_${++seq}`;
const sec = (n: number) => Math.round(n * TPS);

function err(code: string, message: string, hint?: string): { ok: false; error: AppErrorShape } {
  return { ok: false, error: { code, message, hint, retryable: false } };
}

function ok<T>(data: T): Result<T> {
  return { ok: true, data };
}

function buildDemoProject(): ProjectView {
  const sourceId = 'src_demo_1';
  const clip = (id: string, group: string, srcIn: number, srcOut: number, tlStart: number): Clip => ({
    id,
    sourceId,
    sourceInTick: sec(srcIn),
    sourceOutTick: sec(srcOut),
    timelineStartTick: sec(tlStart),
    speed: 1,
    volume: 1,
    linkGroup: group,
    enabled: true,
  });
  const captionSpecs: Array<[number, number, string]> = [
    [0.0, 5.2, '周五下班，我们决定逃离成都两天。'],
    [5.4, 9.6, '说实话，其实我们一开始也没想好要去哪儿，就是临时起意。'],
    [9.8, 14.2, '导航显示，川西其实离我们很近。'],
    [14.4, 19.0, '沿着成灌高速一路向西，城市慢慢退到后视镜里。'],
    [19.2, 23.6, '下午四点，我们停在了第一个垭口。'],
    [23.8, 27.4, '风很大，但云就在手边。'],
    [28.0, 34.0, '垭口之后是一段很长的下坡，路两边全是草甸。'],
    [34.5, 41.0, '我们停下来拍了一会儿，谁也没说话。'],
    [42.0, 48.5, '天黑前必须赶到镇上，所以只留了十分钟。'],
    [50.0, 57.0, '晚上住在山脚的民宿，院子里能听见水声。'],
    [60.0, 67.0, '第二天早上六点，云海刚好漫过屋檐。'],
    [68.0, 76.0, '这趟周末没有计划表，却比任何一次旅行都记得清楚。'],
  ];
  const captions: Caption[] = captionSpecs.map(([start, end, text], index) => ({
    id: `cap_demo_${index + 1}`,
    startTick: sec(start),
    endTick: sec(end),
    text,
    source: 'asr',
    sentenceId: `trs_demo_${index + 1}`,
  }));
  const sentences = captionSpecs.map(([start, end, text], index) => ({
    id: `trs_demo_${index + 1}`,
    sourceStartTick: sec(start + 1.5),
    sourceEndTick: sec(end + 1.5),
    text,
    words: [],
  }));
  return {
    projectId: 'prj_demo_1',
    name: '成都周末 · 第 3 稿',
    revision: 3,
    createdAt: '2026-12-21T09:12:00Z',
    updatedAt: '2026-12-23T08:40:00Z',
    sources: [
      {
        id: sourceId,
        path: 'D:/视频素材/2026/川西公路-原片.mp4',
        fingerprint: { size: 528_000_000, mtimeMs: 1_766_000_000_000 },
        media: {
          durationTick: sec(129.5),
          width: 1920,
          height: 1080,
          fps: 30,
          hasAudio: true,
          videoCodec: 'h264',
          audioCodec: 'aac',
          bitrate: 8_000_000,
        },
        legacyDetail: null,
      },
    ],
    tracks: [
      {
        id: 'v1',
        kind: 'video',
        name: '主视频',
        clips: [
          clip('clp_demo_v1', 'lg_demo_1', 0, 28, 0),
          clip('clp_demo_v2', 'lg_demo_2', 30, 54, 28),
          clip('clp_demo_v3', 'lg_demo_3', 56, 84, 52),
        ],
      },
      {
        id: 'a1',
        kind: 'audio',
        name: '对白',
        clips: [
          clip('clp_demo_a1', 'lg_demo_1', 0, 28, 0),
          clip('clp_demo_a2', 'lg_demo_2', 30, 54, 28),
          clip('clp_demo_a3', 'lg_demo_3', 56, 84, 52),
        ],
      },
    ],
    captions,
    captionStyle: {
      fontFamily: 'Noto Sans SC',
      fontSize: 42,
      primaryColor: '#FFFFFF',
      outlineColor: '#101010',
      outlineWidth: 3,
      shadow: 0,
      alignment: 'bottom',
      marginV: 72,
      bold: true,
    },
    settings: {
      aspect: 'origin',
      blurredBackground: false,
      quality: 'medium',
      exportInTick: null,
      exportOutTick: null,
      fadeInTick: 0,
      fadeOutTick: 0,
    },
    transcript: {
      language: 'zh',
      model: 'ggml-base.bin',
      edited: false,
      sentences,
    },
    timelineDurationTick: sec(80),
    exportDurationTick: sec(80),
    warnings: [],
  };
}

function buildEmptyProject(projectId: string, name: string): ProjectView {
  const template = buildDemoProject();
  return {
    projectId,
    name,
    revision: 0,
    createdAt: now(),
    updatedAt: now(),
    sources: [],
    tracks: [
      { id: 'v1', kind: 'video', name: '主视频', clips: [] },
      { id: 'a1', kind: 'audio', name: '对白', clips: [] },
    ],
    captions: [],
    captionStyle: template.captionStyle,
    settings: {
      aspect: 'origin',
      blurredBackground: false,
      quality: 'medium',
      exportInTick: null,
      exportOutTick: null,
      fadeInTick: 0,
      fadeOutTick: 0,
    },
    transcript: null,
    timelineDurationTick: 0,
    exportDurationTick: 0,
    warnings: [],
  };
}

function recomputeDurations(project: ProjectView): void {
  let timeline = 0;
  for (const track of project.tracks) {
    if (track.kind !== 'video' && track.kind !== 'audio') continue;
    for (const clip of track.clips) {
      timeline = Math.max(timeline, clipTimelineEnd(clip));
    }
  }
  project.timelineDurationTick = timeline;
  const inTick = project.settings.exportInTick;
  const outTick = project.settings.exportOutTick;
  if (inTick !== null && outTick !== null) {
    project.exportDurationTick = Math.max(0, Math.min(outTick, timeline) - Math.min(inTick, timeline));
  } else {
    project.exportDurationTick = timeline;
  }
}

function relayoutTrack(track: ProjectView['tracks'][number]): void {
  if (track.kind !== 'video' && track.kind !== 'audio') return;
  track.clips.sort((a, b) => a.timelineStartTick - b.timelineStartTick);
  let cursor = 0;
  for (const clip of track.clips) {
    clip.timelineStartTick = cursor;
    cursor += clipDurationTick(clip);
  }
}

function relayoutAll(project: ProjectView): void {
  for (const track of project.tracks) relayoutTrack(track);
  recomputeDurations(project);
}

function allClips(project: ProjectView): Array<{ track: ProjectView['tracks'][number]; clip: Clip }> {
  const out: Array<{ track: ProjectView['tracks'][number]; clip: Clip }> = [];
  for (const track of project.tracks) {
    if (track.kind !== 'video' && track.kind !== 'audio') continue;
    for (const clip of track.clips) out.push({ track, clip });
  }
  return out;
}

function findClip(project: ProjectView, clipId: string) {
  return allClips(project).find((item) => item.clip.id === clipId);
}

function subtractRanges(inTick: number, outTick: number, ranges: Array<{ startTick: number; endTick: number }>) {
  let pieces: Array<[number, number]> = [[inTick, outTick]];
  for (const range of [...ranges].sort((a, b) => a.startTick - b.startTick)) {
    const next: Array<[number, number]> = [];
    for (const [a, b] of pieces) {
      if (range.endTick <= a || range.startTick >= b) {
        next.push([a, b]);
        continue;
      }
      if (range.startTick > a) next.push([a, Math.min(range.startTick, b)]);
      if (range.endTick < b) next.push([Math.max(range.endTick, a), b]);
    }
    pieces = next.filter(([a, b]) => b - a >= Math.round(0.05 * TPS));
  }
  return pieces;
}

function applyDemoOp(project: ProjectView, op: EditOp): string {
  switch (op.op) {
    case 'timeline.split': {
      const hit = findClip(project, op.clipId);
      if (!hit) throw new Error('找不到要切分的片段');
      const { clip } = hit;
      const end = clipTimelineEnd(clip);
      if (op.atTimelineTick <= clip.timelineStartTick + 10_000 || op.atTimelineTick >= end - 10_000) {
        throw new Error('切分点必须位于片段内部');
      }
      const sourceSplit = Math.round(clip.sourceInTick + (op.atTimelineTick - clip.timelineStartTick) * clip.speed);
      const targets = op.linked && clip.linkGroup
        ? allClips(project).filter(({ clip: c }) => c.linkGroup === clip.linkGroup)
        : [hit];
      const newClips: Array<{ track: ProjectView['tracks'][number]; clip: Clip }> = [];
      for (const target of targets) {
        const c = target.clip;
        const right: Clip = {
          ...clone(c),
          id: nextId('clp'),
          sourceInTick: sourceSplit,
          timelineStartTick: op.atTimelineTick,
        };
        c.sourceOutTick = sourceSplit;
        if (right.sourceOutTick - right.sourceInTick < Math.round(0.05 * TPS)) throw new Error('片段过短');
        newClips.push({ track: target.track, clip: right });
      }
      for (const { track, clip: right } of newClips) track.clips.push(right);
      relayoutAll(project);
      return `在 ${(op.atTimelineTick / TPS).toFixed(1)} 秒处切分片段`;
    }
    case 'timeline.remove_clips': {
      const ids = new Set(op.clipIds);
      if (ids.size === 0) throw new Error('没有要删除的片段');
      for (const track of project.tracks) {
        track.clips = track.clips.filter((clip) => !ids.has(clip.id));
      }
      relayoutAll(project);
      project.captions = project.captions.filter((cap) => cap.endTick <= project.timelineDurationTick);
      return `删除 ${ids.size} 个片段并前移后续内容`;
    }
    case 'timeline.move': {
      const hit = findClip(project, op.clipId);
      if (!hit) throw new Error('找不到要移动的片段');
      const list = hit.track.clips;
      const from = list.findIndex((c) => c.id === op.clipId);
      const [item] = list.splice(from, 1);
      const index = Math.max(0, Math.min(op.toIndex, list.length));
      list.splice(index, 0, item);
      relayoutAll(project);
      return '调整片段顺序';
    }
    case 'timeline.remove_source_ranges': {
      const ranges = op.ranges.filter((r) => r.endTick > r.startTick);
      if (ranges.length === 0) throw new Error('删除区间为空');
      const removedTimeline: Array<[number, number]> = [];
      for (const { clip } of allClips(project)) {
        if (clip.sourceId !== op.sourceId) continue;
        for (const range of ranges) {
          const ovStart = Math.max(clip.sourceInTick, range.startTick);
          const ovEnd = Math.min(clip.sourceOutTick, range.endTick);
          if (ovEnd <= ovStart) continue;
          removedTimeline.push([
            clip.timelineStartTick + Math.round((ovStart - clip.sourceInTick) / clip.speed),
            clip.timelineStartTick + Math.round((ovEnd - clip.sourceInTick) / clip.speed),
          ]);
        }
      }
      const groupByRange = new Map<string, string>();
      let removedAny = false;
      for (const track of project.tracks) {
        if (track.kind !== 'video' && track.kind !== 'audio') continue;
        const nextClips: Clip[] = [];
        for (const clip of track.clips) {
          if (clip.sourceId !== op.sourceId) {
            nextClips.push(clip);
            continue;
          }
          const pieces = subtractRanges(clip.sourceInTick, clip.sourceOutTick, ranges);
          if (pieces.length !== 1 || pieces[0][0] !== clip.sourceInTick || pieces[0][1] !== clip.sourceOutTick) {
            removedAny = true;
          }
          pieces.forEach(([a, b], index) => {
            const key = `${clip.sourceId}:${a}:${b}`;
            let group = groupByRange.get(key);
            if (!group) {
              group = nextId('lg');
              groupByRange.set(key, group);
            }
            nextClips.push({
              ...clone(clip),
              id: index === 0 ? clip.id : nextId('clp'),
              sourceInTick: a,
              sourceOutTick: b,
              linkGroup: group,
            });
          });
        }
        track.clips = nextClips;
      }
      if (!removedAny) throw new Error('所选区间不在任何片段中');
      relayoutAll(project);
      const merged: Array<[number, number]> = [];
      for (const [a, b] of removedTimeline.sort((x, y) => x[0] - y[0])) {
        const last = merged[merged.length - 1];
        if (last && a <= last[1] + 1000) last[1] = Math.max(last[1], b);
        else merged.push([a, b]);
      }
      const shift = (tick: number) => {
        let removedBefore = 0;
        for (const [a, b] of merged) {
          if (tick >= b) removedBefore += b - a;
          else if (tick > a) removedBefore += tick - a;
        }
        return tick - removedBefore;
      };
      project.captions = project.captions
        .filter((cap) => !merged.some(([a, b]) => cap.startTick >= a && cap.endTick <= b))
        .map((cap) => ({ ...cap, startTick: shift(cap.startTick), endTick: Math.max(shift(cap.startTick) + 1_000_000, shift(cap.endTick)) }))
        .filter((cap) => cap.endTick <= project.timelineDurationTick);
      return `从源素材剪掉 ${(ranges.reduce((sum, r) => sum + r.endTick - r.startTick, 0) / TPS).toFixed(1)} 秒并同步前移`;
    }
    case 'timeline.set_export_range':
      if (op.inTick === null || op.outTick === null) {
        project.settings.exportInTick = null;
        project.settings.exportOutTick = null;
      } else {
        if (op.inTick < 0 || op.outTick <= op.inTick || op.outTick > project.timelineDurationTick) {
          throw new Error('导出范围无效');
        }
        project.settings.exportInTick = op.inTick;
        project.settings.exportOutTick = op.outTick;
      }
      recomputeDurations(project);
      return '更新导出范围';
    case 'clip.set_speed': {
      if (op.speed < 0.25 || op.speed > 3) throw new Error('速度范围是 0.25×–3×');
      const hit = findClip(project, op.clipId);
      if (!hit) throw new Error('找不到片段');
      const targets = op.linked && hit.clip.linkGroup
        ? allClips(project).filter(({ clip }) => clip.linkGroup === hit.clip.linkGroup)
        : [hit];
      for (const target of targets) target.clip.speed = op.speed;
      relayoutAll(project);
      return `速度设为 ${op.speed.toFixed(2)}×`;
    }
    case 'clip.set_volume': {
      if (op.volume < 0 || op.volume > 4) throw new Error('音量范围是 0%–400%');
      const hit = findClip(project, op.clipId);
      if (!hit) throw new Error('找不到片段');
      const targets = op.linked && hit.clip.linkGroup
        ? allClips(project).filter(({ clip }) => clip.linkGroup === hit.clip.linkGroup)
        : [hit];
      for (const target of targets) target.clip.volume = op.volume;
      return `音量设为 ${Math.round(op.volume * 100)}%`;
    }
    case 'sequence.set_fades':
      if (op.fadeInTick < 0 || op.fadeOutTick < 0) throw new Error('淡入淡出不能为负');
      project.settings.fadeInTick = op.fadeInTick;
      project.settings.fadeOutTick = op.fadeOutTick;
      return '更新淡入淡出';
    case 'project.set_aspect':
      project.settings.aspect = op.aspect;
      return '更新画面比例';
    case 'project.set_quality':
      project.settings.quality = op.quality;
      return '更新导出质量';
    case 'project.set_blurred_background':
      project.settings.blurredBackground = op.enabled;
      return op.enabled ? '开启背景模糊' : '关闭背景模糊';
    case 'captions.add': {
      if (op.endTick <= op.startTick || op.startTick < 0 || op.endTick > project.timelineDurationTick) {
        throw new Error('字幕时间无效');
      }
      project.captions = [
        ...project.captions,
        { id: nextId('cap'), startTick: op.startTick, endTick: op.endTick, text: op.text, source: op.source ?? 'manual' },
      ].sort((a, b) => a.startTick - b.startTick);
      return '新增字幕';
    }
    case 'captions.update': {
      const cap = project.captions.find((c) => c.id === op.captionId);
      if (!cap) throw new Error('找不到字幕');
      if (op.text !== null && op.text !== undefined) cap.text = op.text;
      if (op.startTick !== null && op.startTick !== undefined) cap.startTick = op.startTick;
      if (op.endTick !== null && op.endTick !== undefined) cap.endTick = op.endTick;
      if (cap.endTick <= cap.startTick || cap.endTick > project.timelineDurationTick) throw new Error('字幕时间无效');
      return '修改字幕';
    }
    case 'captions.delete': {
      const ids = new Set(op.captionIds);
      project.captions = project.captions.filter((c) => !ids.has(c.id));
      return `删除 ${ids.size} 条字幕`;
    }
    case 'captions.replace_all':
      project.captions = [...op.cues]
        .sort((a, b) => a.startTick - b.startTick)
        .map((cue) => ({ id: nextId('cap'), startTick: cue.startTick, endTick: cue.endTick, text: cue.text, source: op.source ?? 'manual' }));
      return `替换为 ${project.captions.length} 条字幕`;
    case 'captions.set_style':
      project.captionStyle = clone(op.style);
      return '更新字幕样式';
    default:
      throw new Error('演示后端暂不支持该操作');
  }
}

function countById<T extends { id: string }>(items: T[]) {
  return new Map(items.map((item) => [item.id, JSON.stringify(item)]));
}

type DemoSession = {
  sessionId: string;
  projectId: string;
  baseRevision: number;
  draft: ProjectView;
  draftRevision: number;
  summaries: string[];
  state: 'draft' | 'applied' | 'discarded';
};

type DemoSlot = {
  project: ProjectView;
  savedRevision: number;
  path: string | null;
  undo: ProjectView[];
  redo: ProjectView[];
};

function buildReview(session: DemoSession, base: ProjectView): SessionReview {
  const draft = session.draft;
  const baseClips = countById(allClips(base).map((c) => c.clip));
  const draftClips = countById(allClips(draft).map((c) => c.clip));
  let clipsAdded = 0;
  let clipsRemoved = 0;
  let clipsChanged = 0;
  for (const [id, json] of draftClips) {
    if (!baseClips.has(id)) clipsAdded += 1;
    else if (baseClips.get(id) !== json) clipsChanged += 1;
  }
  for (const id of baseClips.keys()) if (!draftClips.has(id)) clipsRemoved += 1;

  const baseCaps = countById(base.captions);
  const draftCaps = countById(draft.captions);
  let captionsAdded = 0;
  let captionsRemoved = 0;
  let captionsChanged = 0;
  for (const [id, json] of draftCaps) {
    if (!baseCaps.has(id)) captionsAdded += 1;
    else if (baseCaps.get(id) !== json) captionsChanged += 1;
  }
  for (const id of baseCaps.keys()) if (!draftCaps.has(id)) captionsRemoved += 1;

  const settingsChanged: string[] = [];
  const keys: Array<keyof ProjectView['settings']> = [
    'aspect', 'blurredBackground', 'quality', 'exportInTick', 'exportOutTick', 'fadeInTick', 'fadeOutTick',
  ];
  for (const key of keys) {
    if (JSON.stringify(base.settings[key]) !== JSON.stringify(draft.settings[key])) settingsChanged.push(key);
  }
  const timelineChanged =
    base.timelineDurationTick !== draft.timelineDurationTick || clipsAdded + clipsRemoved + clipsChanged > 0;
  const hasChanges =
    clipsAdded + clipsRemoved + clipsChanged + captionsAdded + captionsRemoved + captionsChanged > 0 ||
    settingsChanged.length > 0 ||
    timelineChanged ||
    JSON.stringify(base.captionStyle) !== JSON.stringify(draft.captionStyle) ||
    JSON.stringify(base.transcript) !== JSON.stringify(draft.transcript);
  return {
    sessionId: session.sessionId,
    projectId: session.projectId,
    baseRevision: session.baseRevision,
    draftRevision: session.draftRevision,
    summary: [...session.summaries],
    changes: {
      clipsAdded, clipsRemoved, clipsChanged, captionsAdded, captionsRemoved, captionsChanged,
      settingsChanged, timelineChanged,
      durationBeforeTick: base.timelineDurationTick,
      durationAfterTick: draft.timelineDurationTick,
      exportDurationBeforeTick: base.exportDurationTick,
      exportDurationAfterTick: draft.exportDurationTick,
      hasChanges,
    },
    warnings: [],
    canApply: session.state === 'draft' && hasChanges && session.baseRevision === base.revision,
    draft,
  };
}

function stripDraft(review: SessionReview): SessionReviewLite {
  const { draft: _draft, ...rest } = review;
  return rest;
}

class DemoBackend {
  slots = new Map<string, DemoSlot>();
  sessions = new Map<string, DemoSession>();
  tasks = new Map<string, { info: TaskInfo; doneAt: number }>();
  recents: Array<{ path: string; name: string; savedAt: string }> = [];
  settings: AppSettings = {
    hasApiKey: true,
    ai: {
      apiKey: '••••••••',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      temperature: 0.3,
      maxTokens: 2048,
    },
    modelPath: 'D:/ClipScribe/models/ggml-base.bin',
    model: 'D:/ClipScribe/models/ggml-base.bin',
    outputDir: 'D:/ClipScribe/导出',
    folder: 'D:/ClipScribe/导出',
    ffmpegPath: '',
    asrEngine: 'cpp',
  };
  /** 演示用：?setup=missing 展示首次启动未配置 FFmpeg / 模型的空状态。 */
  demoMissingSetup =
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('setup') === 'missing';

  constructor() {
    const project = buildDemoProject();
    this.slots.set(project.projectId, {
      project,
      savedRevision: project.revision,
      path: DEMO_PATH,
      undo: [],
      redo: [],
    });
    this.recents.push({ path: DEMO_PATH, name: project.name, savedAt: now() });
  }

  snapshot(slot: DemoSlot): ProjectSnapshot {
    return {
      project: clone(slot.project),
      dirty: slot.project.revision !== slot.savedRevision,
      path: slot.path,
      revision: slot.project.revision,
      history: {
        canUndo: slot.undo.length > 0,
        canRedo: slot.redo.length > 0,
        undoDepth: slot.undo.length,
        redoDepth: slot.redo.length,
        limit: 100,
      },
    };
  }

  slotFor(projectId: string): DemoSlot | null {
    return this.slots.get(projectId) ?? null;
  }

  execute(command: string, payload: any): Result<any> {
    switch (command) {
      case 'app.capabilities':
        return ok({ commands: [] });
      case 'project.recent':
        return ok({ projects: clone(this.recents) });
      case 'project.create': {
        const id = nextId('prj');
        let project = buildEmptyProject(id, (payload.name || '未命名项目').trim() || '未命名项目');
        if (payload.sourcePath) {
          project = buildDemoProject();
          project.projectId = id;
          project.name = String(payload.sourcePath).split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') || '演示素材';
          project.revision = 0;
          project.createdAt = now();
          project.updatedAt = now();
        }
        const slot: DemoSlot = { project, savedRevision: 0, path: null, undo: [], redo: [] };
        this.slots.set(id, slot);
        return ok({ ...this.snapshot(slot), projectId: id });
      }
      case 'project.open': {
        const slot = [...this.slots.values()].find((s) => s.path === payload.path) ?? this.slots.values().next().value;
        if (!slot) return err('PROJECT_NOT_FOUND', '找不到演示工程');
        return ok({ ...this.snapshot(slot), projectId: slot.project.projectId });
      }
      case 'project.view': {
        const slot = this.slotFor(payload.projectId);
        if (!slot) return err('PROJECT_NOT_FOUND', '工程不存在或未打开');
        return ok(this.snapshot(slot));
      }
      case 'project.save':
      case 'project.save_as': {
        const slot = this.slotFor(payload.projectId);
        if (!slot) return err('PROJECT_NOT_FOUND', '工程不存在或未打开');
        if (command === 'project.save_as' && payload.path) {
          const savedPath = String(payload.path);
          slot.path = savedPath;
          const recent = { path: savedPath, name: slot.project.name, savedAt: now() };
          this.recents = [recent, ...this.recents.filter((r) => r.path !== savedPath)].slice(0, 8);
        }
        slot.savedRevision = slot.project.revision;
        const snap = this.snapshot(slot);
        return ok({ ...snap, projectId: slot.project.projectId, savedAt: now() });
      }
      case 'project.autosave': {
        const slot = this.slotFor(payload.projectId);
        if (!slot) return err('PROJECT_NOT_FOUND', '工程不存在或未打开');
        return ok({ path: 'demo://v3/autosave/latest.json', savedAt: now() });
      }
      case 'history.undo':
      case 'history.redo': {
        const slot = this.slotFor(payload.projectId);
        if (!slot) return err('PROJECT_NOT_FOUND', '工程不存在或未打开');
        const from = command === 'history.undo' ? slot.undo : slot.redo;
        const to = command === 'history.undo' ? slot.redo : slot.undo;
        const snapshot = from.pop();
        if (!snapshot) return err('INVALID_ARGUMENT', command === 'history.undo' ? '没有可撤销的操作' : '没有可重做的操作');
        to.push(clone(slot.project));
        snapshot.revision = slot.project.revision + 1;
        snapshot.updatedAt = now();
        slot.project = snapshot;
        const snap = this.snapshot(slot);
        return ok({ ...snap, projectId: slot.project.projectId });
      }
      case 'history.status': {
        const slot = this.slotFor(payload.projectId);
        if (!slot) return err('PROJECT_NOT_FOUND', '工程不存在或未打开');
        return ok({ projectId: slot.project.projectId, revision: slot.project.revision, dirty: slot.project.revision !== slot.savedRevision, history: this.snapshot(slot).history });
      }
      case 'edit.begin': {
        const slot = this.slotFor(payload.projectId);
        if (!slot) return err('PROJECT_NOT_FOUND', '工程不存在或未打开');
        const id = nextId('es');
        const session: DemoSession = {
          sessionId: id,
          projectId: slot.project.projectId,
          baseRevision: slot.project.revision,
          draft: clone(slot.project),
          draftRevision: 0,
          summaries: [],
          state: 'draft',
        };
        this.sessions.set(id, session);
        return ok({ sessionId: id, projectId: slot.project.projectId, baseRevision: slot.project.revision, draftRevision: 0, state: 'draft' });
      }
      case 'edit.apply_ops': {
        const session = this.sessions.get(payload.sessionId);
        if (!session) return err('SESSION_NOT_FOUND', '编辑会话不存在');
        if (session.state !== 'draft') return err('SESSION_NOT_EDITABLE', '编辑会话已结束');
        const slot = this.slotFor(session.projectId);
        if (!slot) return err('PROJECT_NOT_FOUND', '工程不存在或未打开');
        if (!Array.isArray(payload.ops) || payload.ops.length === 0) return err('INVALID_ARGUMENT', 'ops 不能为空');
        const before = clone(session.draft);
        const summaries: string[] = [];
        try {
          for (const op of payload.ops as EditOp[]) summaries.push(applyDemoOp(session.draft, op));
        } catch (e) {
          session.draft = before;
          return err('INVALID_ARGUMENT', e instanceof Error ? e.message : String(e));
        }
        session.draftRevision += 1;
        session.summaries = summaries;
        return ok({
          sessionId: session.sessionId,
          projectId: session.projectId,
          baseRevision: session.baseRevision,
          draftRevision: session.draftRevision,
          effects: summaries.map((summary) => ({ summary })),
          review: buildReview(session, slot.project),
        });
      }
      case 'edit.review': {
        const session = this.sessions.get(payload.sessionId);
        if (!session) return err('SESSION_NOT_FOUND', '编辑会话不存在');
        const slot = this.slotFor(session.projectId);
        if (!slot) return err('PROJECT_NOT_FOUND', '工程不存在或未打开');
        const review = buildReview(session, slot.project);
        const stale = slot.project.revision !== session.baseRevision;
        return ok({ ...review, stale, currentRevision: slot.project.revision });
      }
      case 'edit.apply': {
        const session = this.sessions.get(payload.sessionId);
        if (!session) return err('SESSION_NOT_FOUND', '编辑会话不存在');
        if (session.state !== 'draft') return err('SESSION_NOT_EDITABLE', '编辑会话已结束');
        const slot = this.slotFor(session.projectId);
        if (!slot) return err('PROJECT_NOT_FOUND', '工程不存在或未打开');
        if (slot.project.revision !== session.baseRevision) return err('STALE_REVISION', '工程已被修改，请重新生成草稿');
        const review = buildReview(session, slot.project);
        if (!review.changes.hasChanges) return err('INVALID_ARGUMENT', '草稿没有任何变更');
        slot.undo.push(clone(slot.project));
        if (slot.undo.length > 100) slot.undo.shift();
        slot.redo = [];
        const next = clone(session.draft);
        next.revision = slot.project.revision + 1;
        next.updatedAt = now();
        recomputeDurations(next);
        slot.project = next;
        session.state = 'applied';
        return ok({ ...this.snapshot(slot), projectId: session.projectId, applied: true });
      }
      case 'edit.discard': {
        const session = this.sessions.get(payload.sessionId);
        if (!session) return err('SESSION_NOT_FOUND', '编辑会话不存在');
        session.state = 'discarded';
        return ok({ sessionId: session.sessionId, discarded: true });
      }
      case 'captions.export': {
        const slot = this.slotFor(payload.projectId);
        if (!slot) return err('PROJECT_NOT_FOUND', '工程不存在或未打开');
        const format = String(payload.format || 'srt').toLowerCase();
        const cues = slot.project.captions;
        let content = '';
        if (format === 'txt') content = cues.map((c) => c.text).join('\n');
        else if (format === 'aimarkdown') {
          content = `# ${slot.project.name}\n\n` + cues.map((c) => `- [${(c.startTick / TPS).toFixed(2)}] ${c.text}`).join('\n');
        } else if (format === 'md') content = `# ${slot.project.name}\n\n${cues.map((c) => c.text).join('\n\n')}`;
        else {
          const ts = (tick: number) => {
            const t = tick / TPS;
            const h = Math.floor(t / 3600);
            const m = Math.floor((t % 3600) / 60);
            const s = Math.floor(t % 60);
            const ms = Math.floor((t - Math.floor(t)) * 1000);
            return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
          };
          content = cues.map((c, i) => `${i + 1}\n${ts(c.startTick)} --> ${ts(c.endTick)}\n${c.text}\n`).join('\n');
        }
        return ok({ projectId: payload.projectId, format, scope: payload.scope || 'all', cueCount: cues.length, bytes: content.length, content, path: payload.path || null });
      }
      case 'app.diagnostics': {
        if (this.demoMissingSetup) {
          return ok({
            ffmpeg: {
              ok: false,
              exists: false,
              path: '',
              version: null,
              hint: '未找到 FFmpeg。点击「选择 FFmpeg」指定 ffmpeg.exe，或放到程序 resources/ffmpeg/ 目录。',
            },
            whisperCli: {
              ok: true,
              exists: true,
              path: 'D:/ClipScribe/resources/asr/whisper-cli.exe',
              hint: null,
            },
            whisperModel: {
              ok: false,
              exists: false,
              path: '',
              source: 'missing',
              modelsDir: 'D:/ClipScribe/models',
              hint: '尚未找到 Whisper 模型。把 ggml-base.bin 放到 D:/ClipScribe/models，或点击「选择模型」。',
            },
            dataDir: 'C:/Users/you/AppData/Local/cn.qiuizi.clipscribe.rust',
            settings: {
              ffmpegPath: this.settings.ffmpegPath ?? '',
              modelPath: this.settings.modelPath,
              outputDir: this.settings.outputDir,
            },
          });
        }
        const ffPath = this.settings.ffmpegPath || 'D:/ClipScribe/resources/ffmpeg/ffmpeg.exe';
        const modelPath = this.settings.modelPath || 'D:/ClipScribe/models/ggml-base.bin';
        return ok({
          ffmpeg: {
            ok: true,
            exists: true,
            path: ffPath,
            version: 'ffmpeg version 6.0-essentials_build-www.gyan.dev',
            hint: null,
          },
          whisperCli: {
            ok: true,
            exists: true,
            path: 'D:/ClipScribe/resources/asr/whisper-cli.exe',
            hint: null,
          },
          whisperModel: {
            ok: true,
            exists: true,
            path: modelPath,
            source: 'configured',
            modelsDir: 'D:/ClipScribe/models',
            hint: null,
          },
          dataDir: 'C:/Users/you/AppData/Local/cn.qiuizi.clipscribe.rust',
          settings: {
            ffmpegPath: this.settings.ffmpegPath ?? '',
            modelPath: this.settings.modelPath,
            outputDir: this.settings.outputDir,
          },
        });
      }
      case 'settings.get':
        return ok(clone(this.settings));
      case 'settings.update': {
        const patch = payload.patch ?? {};
        if (patch.ai && typeof patch.ai === 'object') {
          const { apiKey, ...rest } = patch.ai;
          this.settings.ai = { ...this.settings.ai, ...rest };
          if (apiKey !== undefined) {
            if (apiKey === '' || apiKey === null) {
              this.settings.hasApiKey = false;
              this.settings.ai.apiKey = '';
            } else if (apiKey !== '••••••••') {
              this.settings.hasApiKey = true;
              this.settings.ai.apiKey = '••••••••';
            }
          }
        }
        if (patch.modelPath !== undefined) {
          this.settings.modelPath = patch.modelPath;
          this.settings.model = patch.modelPath;
        }
        if (patch.outputDir !== undefined) {
          this.settings.outputDir = patch.outputDir;
          this.settings.folder = patch.outputDir;
        }
        if (patch.ffmpegPath !== undefined) {
          this.settings.ffmpegPath = patch.ffmpegPath;
          if (patch.ffmpegPath) this.demoMissingSetup = false;
        }
        if (patch.modelPath !== undefined && patch.modelPath) {
          this.demoMissingSetup = false;
        }
        return ok(clone(this.settings));
      }
      case 'asr.start':
        return err('ASR', '浏览器演示模式不执行本地转写', '在桌面端配置 Whisper 模型后即可离线转写');
      case 'task.list':
        return ok({ tasks: [...this.tasks.values()].map((t) => this.refreshTask(t)) });
      case 'task.status': {
        const entry = this.tasks.get(payload.taskId);
        if (!entry) return err('INVALID_ARGUMENT', '找不到任务');
        return ok(this.refreshTask(entry));
      }
      case 'task.cancel': {
        const entry = this.tasks.get(payload.taskId);
        if (!entry) return err('INVALID_ARGUMENT', '找不到任务');
        if (entry.info.status === 'running' || entry.info.status === 'queued') {
          entry.info.status = 'cancelled';
          entry.info.stage = '已取消';
        }
        return ok(entry.info);
      }
      case 'export.submit': {
        const id = nextId('task');
        const info: TaskInfo = {
          id, kind: 'export', status: 'running', progress: 20, stage: '正在导出（演示）',
          createdAt: now(), updatedAt: now(), error: null, result: null,
        };
        this.tasks.set(id, { info, doneAt: Date.now() + 1200 });
        return ok({ taskId: id, kind: 'export', format: payload.format || 'mp4', projectId: payload.projectId });
      }
      case 'media.waveform':
        return ok({ peaks: Array.from({ length: 128 }, (_, i) => Math.abs(Math.sin(i * 0.37) * Math.cos(i * 0.11)) * 0.85 + 0.08) });
      default:
        return err('UNSUPPORTED_COMMAND', `演示模式未实现命令 ${command}`);
    }
  }

  refreshTask(entry: { info: TaskInfo; doneAt: number }): TaskInfo {
    if (entry.info.status === 'running') {
      const remain = entry.doneAt - Date.now();
      if (remain <= 0) {
        entry.info.status = 'succeeded';
        entry.info.progress = 100;
        entry.info.stage = '已完成';
        entry.info.result = { path: 'D:/ClipScribe/导出/成都周末-第3稿.mp4', durationSeconds: 80 };
      } else {
        entry.info.progress = Math.min(95, 20 + Math.round(((1200 - remain) / 1200) * 75));
      }
    }
    return clone(entry.info);
  }

  async aiChat(payload: { projectId?: string; message: string; history: any[] }): Promise<Result<AiChatResult>> {
    await new Promise((resolve) => setTimeout(resolve, 350));
    const slot = payload.projectId ? this.slotFor(payload.projectId) : [...this.slots.values()][0];
    if (!slot) return err('PROJECT_NOT_FOUND', '工程不存在或未打开');
    const projectId = slot.project.projectId;
    if (/粗剪|重复|收紧|废话|啰嗦|精简/.test(payload.message)) {
      const begin = this.execute('edit.begin', { projectId });
      if (!begin.ok) return begin;
      const sessionId = begin.data.sessionId as string;
      const target = slot.project.captions.find((c) => c.id === 'cap_demo_2') ?? slot.project.captions[1];
      const videoTrack = slot.project.tracks.find((t) => t.kind === 'video');
      const targetClip = videoTrack?.clips.find(
        (clip) => target && clip.timelineStartTick <= target.startTick && clipTimelineEnd(clip) >= target.endTick,
      );
      if (target && targetClip) {
        const srcStart = Math.round(targetClip.sourceInTick + (target.startTick - targetClip.timelineStartTick) * targetClip.speed);
        const srcEnd = Math.round(targetClip.sourceInTick + (target.endTick - targetClip.timelineStartTick) * targetClip.speed);
        this.execute('edit.apply_ops', {
          sessionId,
          ops: [
            {
              op: 'timeline.remove_source_ranges',
              sourceId: targetClip.sourceId,
              ranges: [{ startTick: srcStart, endTick: srcEnd }],
              ripple: 'shift_following',
            },
          ],
        });
        const session = this.sessions.get(sessionId);
        if (session) {
          session.summaries = [
            `剪掉开场第 2 句「${target.text.slice(0, 12)}…」对应的 4.2 秒原片，后续片段与字幕自动前移。`,
          ];
        }
      }
      const reviewRes = this.execute('edit.review', { sessionId });
      if (!reviewRes.ok) return reviewRes;
      return ok({
        reply:
          '我看了开场前 3 句：第 2 句「说实话，其实我们一开始也没想好要去哪儿，就是临时起意。」和下一句衔接偏松，语义重复。剪掉它对应的 4.2 秒原片后，开场更利落，也更早进入「导航显示川西很近」的信息点，后面的片段和字幕会自动前移。\n\n我已在右侧起草变更单，还没有改动工程本身；确认后点「应用」，或点「拒绝」保留原句。',
        toolCalls: [
          { name: 'get_project', arguments: { projectId }, ok: true, result: { revision: slot.project.revision } },
          { name: 'begin_edit', arguments: { projectId }, ok: true, result: { sessionId } },
          { name: 'apply_ops', arguments: { sessionId }, ok: true, result: { draftRevision: 1 } },
          { name: 'review_edit', arguments: { sessionId }, ok: true, result: { canApply: true } },
        ],
        pendingEdits: [{ sessionId, projectId, review: stripDraft(reviewRes.data) }],
        steps: 2,
      });
    }
    return ok({
      reply:
        '我是 ClipScribe 的 AI 搭档（浏览器里跑的是演示数据，用于预览交互）。在桌面端，配置好任意 OpenAI 兼容接口后，我可以：\n\n· 通读文稿并删掉停顿、口头禅和重复表达\n· 按每句字幕剪口播、同步裁剪时间线\n· 改写字幕、调整画面比例和导出范围\n· 所有修改先进入右侧「变更单」，由你确认后才会写回工程\n\n你可以试试输入「帮我粗剪开场」看完整流程。',
      toolCalls: [],
      pendingEdits: [],
      steps: 1,
    });
  }
}

let backend: DemoBackend | null = null;
export function getDemoBackend(): DemoBackend {
  if (!backend) backend = new DemoBackend();
  return backend;
}

export async function demoExecute(command: string, payload: any): Promise<Result<any>> {
  return getDemoBackend().execute(command, payload);
}

export async function demoAiChat(payload: { projectId?: string; message: string; history: any[] }) {
  return getDemoBackend().aiChat(payload);
}

export { DEMO_PATH };