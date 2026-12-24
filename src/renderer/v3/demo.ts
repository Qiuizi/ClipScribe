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
  type PreviewLayer,
  type PreviewPlan,
  type PreviewPrepareResult,
  type RenderReport,
  type CheckIssue,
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
    audioFadeInTick: 0,
    audioFadeOutTick: 0,
    overlay: null,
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
      transition: 'none',
      transitionDurationTick: sec(0.5),
      duckMusic: true,
      loudnessNormalize: false,
      voiceDenoise: false,
      highlight: null,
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
      transition: 'none',
      transitionDurationTick: sec(0.5),
      duckMusic: true,
      loudnessNormalize: false,
      voiceDenoise: false,
      highlight: null,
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
    case 'track.add': {
      const kind = op.kind;
      const existing = project.tracks.filter((t) => t.kind === kind).length;
      const id = nextId(kind === 'video' ? 'v_aux' : 'a_aux');
      project.tracks.push({ id, kind, name: op.name || (kind === 'video' ? 'B-roll' : '音乐'), clips: [] });
      return `新建${kind === 'video' ? '视频' : '音频'}辅助轨（第 ${existing + 1} 条）`;
    }
    case 'clip.add': {
      const track = project.tracks.find((t) => t.id === op.trackId);
      if (!track) throw new Error('找不到目标轨道');
      if (op.sourceOutTick <= op.sourceInTick) throw new Error('片段时长无效');
      if ((track.kind === 'video' || track.kind === 'audio') && track.clips.length > 0) {
        track.clips.push({
          id: nextId('clp'),
          sourceId: op.sourceId,
          sourceInTick: op.sourceInTick,
          sourceOutTick: op.sourceOutTick,
          timelineStartTick: op.timelineStartTick,
          speed: op.speed ?? 1,
          volume: op.volume ?? 1,
          linkGroup: null,
          enabled: true,
          audioFadeInTick: op.audioFadeInTick ?? 0,
          audioFadeOutTick: op.audioFadeOutTick ?? 0,
          overlay: op.overlay ?? null,
        });
      } else {
        track.clips.push({
          id: nextId('clp'),
          sourceId: op.sourceId,
          sourceInTick: op.sourceInTick,
          sourceOutTick: op.sourceOutTick,
          timelineStartTick: op.timelineStartTick,
          speed: op.speed ?? 1,
          volume: op.volume ?? 1,
          linkGroup: null,
          enabled: true,
          audioFadeInTick: op.audioFadeInTick ?? 0,
          audioFadeOutTick: op.audioFadeOutTick ?? 0,
          overlay: op.overlay ?? null,
        });
      }
      recomputeDurations(project);
      return '向轨道添加片段';
    }
    case 'clip.set_audio': {
      const hit = findClip(project, op.clipId);
      if (!hit) throw new Error('找不到片段');
      if (op.volume !== null && op.volume !== undefined) {
        if (op.volume < 0 || op.volume > 4) throw new Error('音量范围是 0%–400%');
        hit.clip.volume = op.volume;
      }
      if (op.audioFadeInTick !== null && op.audioFadeInTick !== undefined) hit.clip.audioFadeInTick = Math.max(0, op.audioFadeInTick);
      if (op.audioFadeOutTick !== null && op.audioFadeOutTick !== undefined) hit.clip.audioFadeOutTick = Math.max(0, op.audioFadeOutTick);
      return '更新片段音频参数';
    }
    case 'clip.set_overlay': {
      const hit = findClip(project, op.clipId);
      if (!hit) throw new Error('找不到片段');
      hit.clip.overlay = op.overlay ? clone(op.overlay) : null;
      return op.overlay ? '设置画中画几何' : '取消画中画';
    }
    case 'sequence.set_transition': {
      const duration = op.durationTick ?? project.settings.transitionDurationTick;
      if (duration < 0 || duration > sec(5)) throw new Error('转场时长范围为 0–5 秒');
      project.settings.transition = op.transition;
      project.settings.transitionDurationTick = duration;
      return op.transition === 'none' ? '关闭转场' : '更新转场效果';
    }
    case 'project.set_audio_processing': {
      if (op.voiceDenoise !== null && op.voiceDenoise !== undefined) project.settings.voiceDenoise = op.voiceDenoise;
      if (op.loudnessNormalize !== null && op.loudnessNormalize !== undefined) project.settings.loudnessNormalize = op.loudnessNormalize;
      if (op.duckMusic !== null && op.duckMusic !== undefined) project.settings.duckMusic = op.duckMusic;
      return '更新音频处理';
    }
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
    'transition', 'transitionDurationTick', 'duckMusic', 'loudnessNormalize', 'voiceDenoise', 'highlight',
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

function splitPhrases(startTick: number, endTick: number, text: string): Array<{ startTick: number; endTick: number; text: string }> {
  const clean = text.trim();
  const parts = clean
    .split(/(?<=[。！？!?；;，,、])/)
    .map((s) => s.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  for (const part of parts) {
    if (part.length <= 12) chunks.push(part);
    else {
      for (let i = 0; i < part.length; i += 8) chunks.push(part.slice(i, i + 8));
    }
  }
  if (chunks.length === 0) return [{ startTick, endTick, text: clean || '…' }];
  const totalChars = chunks.reduce((sum, c) => sum + c.length, 0) || 1;
  const span = Math.max(1, endTick - startTick);
  let cursor = startTick;
  return chunks.map((chunk, index) => {
    const isLast = index === chunks.length - 1;
    const len = isLast ? endTick - cursor : Math.max(1, Math.round((chunk.length / totalChars) * span));
    const item = { startTick: cursor, endTick: isLast ? endTick : Math.min(endTick, cursor + len), text: chunk };
    cursor = item.endTick;
    return item;
  });
}

function isDemoFiller(text: string): boolean {
  const stripped = text.replace(/[，。！？；：、,.!?;:\s]/g, '').replace(/嗯|呃|啊|额|那个|这个|就是说|然后呢|你知道吗|怎么说呢|对吧/g, '');
  return stripped.length === 0;
}

const DEMO_SKILLS = [
  { id: 'oral-polish', name: '口播精剪', description: '删停顿、口癖与重录，收紧节奏并生成短语字幕', prompt: '你是口播精剪师：优先删停顿、口癖和重录句，把长句拆成短句字幕。', icon: '✂️' },
  { id: 'interview-highlights', name: '访谈高光', description: '从长访谈里挑出观点最完整的片段，做成竖屏短片', prompt: '你是访谈高亮编辑：优先保留有冲突、有观点、有结论的完整回答。', icon: '🎙️' },
  { id: 'tutorial-clips', name: '教程切片', description: '按步骤拆分长教程，每条短片保留一个完整知识点', prompt: '你是教程切片编辑：每条成片只讲一个步骤，开头直接给结论。', icon: '📚' },
  { id: 'travel-vlog', name: '旅行 Vlog', description: '保留情绪与场景节奏，适合旅行和生活方式内容', prompt: '你是旅行 Vlog 编辑：保留氛围和场景转折，节奏舒缓但不要拖沓。', icon: '🌄' },
  { id: 'podcast-clips', name: '播客切片', description: '从长播客里挑出观点和金句，压成 3–5 条竖屏切片', prompt: '你是播客短视频编导：每条 20–60 秒，开头 3 秒给钩子，保留完整观点或金句。', icon: '🎧' },
  { id: 'product-review', name: '产品测评', description: '按痛点—展示—对比—结论压缩测评，保留参数与价格', prompt: '你是产品测评剪辑师：保留真实参数、价格与优缺点，剪掉重复开箱和口头禅。', icon: '🛍️' },
  { id: 'course-notes', name: '课程笔记', description: '把长课程整理成 3–5 分钟的知识点短片', prompt: '你是课程内容剪辑师：结论先行，按定义—步骤—例子—注意展开，删掉重复板书与调试。', icon: '📝' },
  { id: 'event-recap', name: '活动快剪', description: '按入场—高潮—收尾剪成 30–60 秒快剪', prompt: '你是活动快剪编导：开头 3 秒给最强画面，中段保留 2–3 个情绪高点，结尾落在合影或金句。', icon: '🎉' },
];

function buildSampleProject(projectId: string): ProjectView {
  const sourceId = 'src_sample';
  const secOf = (n: number) => sec(n);
  const boundaries = [0, 4.5, 9, 13.5, 18];
  const clipsFor = (kind: 'video' | 'audio', prefix: string): Clip[] =>
    boundaries.slice(0, -1).map((start, i) => ({
      id: `${prefix}_${i + 1}`,
      sourceId,
      sourceInTick: secOf(start),
      sourceOutTick: secOf(boundaries[i + 1]),
      timelineStartTick: secOf(start),
      speed: 1,
      volume: 1,
      linkGroup: `lg_sample_${i + 1}`,
      enabled: true,
      audioFadeInTick: 0,
      audioFadeOutTick: 0,
      overlay: null,
    }));
  const lines: Array<[number, number, string]> = [
    [0.1, 2.5, '周一早上，我们只有半天时间。'],
    [2.8, 5.3, '那就去城南的老街走一走。'],
    [5.6, 8.1, '第一个拐角，藏着一家开了二十年的面馆。'],
    [8.4, 10.9, '老板说，汤底要熬八个小时。'],
    [11.2, 13.3, '吃完沿着河堤慢慢走。'],
    [13.6, 15.7, '风很轻，什么也不用想。'],
    [16.0, 17.8, '如果你也只有半天，就把这条路线收藏起来。'],
  ];
  return {
    projectId,
    name: 'ClipScribe 示例短片',
    revision: 0,
    createdAt: now(),
    updatedAt: now(),
    sources: [
      {
        id: sourceId,
        path: 'D:/ClipScribe/samples/sample.mp4',
        fingerprint: { size: 758_000, mtimeMs: Date.now() },
        media: { durationTick: sec(18), width: 1280, height: 720, fps: 30, hasAudio: true, videoCodec: 'h264', audioCodec: 'aac', bitrate: 320_000 },
        legacyDetail: null,
      },
    ],
    tracks: [
      { id: 'v1', kind: 'video', name: '主视频', clips: clipsFor('video', 'clp_sample_v') },
      { id: 'a1', kind: 'audio', name: '对白', clips: clipsFor('audio', 'clp_sample_a') },
    ],
    captions: lines.map(([start, end, text], i) => ({
      id: `cap_sample_${i + 1}`,
      startTick: sec(start),
      endTick: sec(end),
      text,
      source: 'asr',
      sentenceId: `trs_sample_${i + 1}`,
    })),
    captionStyle: {
      fontFamily: 'Noto Sans SC', fontSize: 48, primaryColor: '#FFFFFF', outlineColor: '#101010',
      outlineWidth: 3, shadow: 0, alignment: 'bottom', marginV: 120, bold: true,
    },
    settings: {
      aspect: 'origin', blurredBackground: false, quality: 'medium', exportInTick: null, exportOutTick: null,
      fadeInTick: 0, fadeOutTick: 0, transition: 'dip_to_black', transitionDurationTick: sec(0.4),
      duckMusic: true, loudnessNormalize: true, voiceDenoise: true, highlight: null,
    },
    transcript: {
      language: 'zh', model: 'sample-script', edited: false,
      sentences: lines.map(([start, end, text], i) => ({
        id: `trs_sample_${i + 1}`, sourceStartTick: sec(start), sourceEndTick: sec(end), text, words: [],
      })),
    },
    timelineDurationTick: sec(18),
    exportDurationTick: sec(18),
    warnings: [],
  };
}

function freeSlot(track: ProjectView['tracks'][number], atTick: number, endTick: number): boolean {
  return !track.clips.some((c) => atTick < clipTimelineEnd(c) && endTick > c.timelineStartTick);
}

function demoSourceName(project: ProjectView, sourceId: string): string {
  const path = project.sources.find((s) => s.id === sourceId)?.path ?? '';
  const name = path.split(/[\\/]/).pop();
  return name && name.length > 0 ? name : sourceId;
}

function demoCaptionWeight(text: string): number {
  let weight = 0;
  for (const ch of text) {
    if (/\s/.test(ch)) weight += 0.35;
    else if ((ch.codePointAt(0) ?? 0) >= 0x2e80) weight += 1;
    else weight += 0.55;
  }
  return weight;
}

function demoCaptionLimit(aspect: string): number {
  if (aspect === 'vertical') return 12;
  if (aspect === 'square') return 16;
  return 24;
}

function buildDemoQaReport(project: ProjectView, mediaPath?: string): RenderReport {
  const issues: CheckIssue[] = [];
  const durationSeconds = Math.max(0, project.exportDurationTick) / TPS;
  if (project.timelineDurationTick <= 0) {
    issues.push({
      kind: 'empty_track',
      severity: 'error',
      startTick: null,
      endTick: null,
      trackId: null,
      message: '时间线为空，没有可导出的画面',
      suggestion: '先导入素材并把片段放到主视频轨，再重新审片',
    });
  }
  for (const track of project.tracks) {
    if (track.kind === 'text') continue;
    const enabled = track.clips.filter((c) => c.enabled).length;
    if (enabled === 0) {
      const label = track.kind === 'video' ? '视频' : track.kind === 'audio' ? '音频' : '叠加';
      issues.push({
        kind: 'empty_track',
        severity: 'warning',
        startTick: null,
        endTick: null,
        trackId: track.id,
        message: `${label}轨「${track.name}」没有可用片段`,
        suggestion: '补入片段，或在导出前把这条空轨当作预留轨忽略',
      });
    }
  }
  const limit = demoCaptionLimit(project.settings.aspect);
  project.captions.forEach((caption, index) => {
    const text = caption.text.trim();
    if (!text) return;
    const weight = demoCaptionWeight(text);
    const tooLong = weight > limit;
    const tooShort = caption.endTick - caption.startTick < Math.round(0.45 * TPS);
    if (!tooLong && !tooShort) return;
    const chars = [...text];
    const brief = chars.slice(0, 18).join('');
    const suffix = chars.length > 18 ? '…' : '';
    issues.push({
      kind: 'subtitle_overflow',
      severity: 'warning',
      startTick: caption.startTick,
      endTick: caption.endTick,
      trackId: null,
      message: tooLong
        ? `字幕 #${index + 1}「${brief}${suffix}」预计超出一行（约 ${weight.toFixed(1)} 字宽，上限 ${limit}）`
        : `字幕 #${index + 1}「${brief}${suffix}」显示时间过短（不足 0.45 秒）`,
      suggestion: '精简这句字幕、拆成两句，或适当延长显示时间',
    });
  });
  if (!project.settings.loudnessNormalize && project.timelineDurationTick > 0) {
    issues.push({
      kind: 'loudness_deviation',
      severity: 'warning',
      startTick: null,
      endTick: null,
      trackId: null,
      message: '整体响度约 -17.6 LUFS，偏离目标 -14 LUFS 超过 3 LU',
      suggestion: '在声音面板开启「响度统一」后重新导出',
    });
  }
  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.filter((i) => i.severity === 'warning').length;
  const passed = issues.length === 0;
  const summary = passed
    ? `审片通过：未发现黑场、长静音、削波、响度偏差、字幕溢出或空轨道问题（${durationSeconds.toFixed(1)}s）。`
    : `审片发现 ${errors} 个错误、${warnings} 个提醒，共 ${issues.length} 项问题，建议处理后重新导出。`;
  return {
    projectId: project.projectId,
    revision: project.revision,
    mediaPath: mediaPath ?? '',
    durationSeconds: Math.round(durationSeconds * 1000) / 1000,
    issues,
    passed,
    summary,
  };
}

function buildDemoPreviewPlan(
  project: ProjectView,
  revision: number,
  rawTick: number,
  rawChunkSeconds?: number,
): PreviewPlan {
  const duration = Math.max(0, project.timelineDurationTick);
  const chunkSeconds = Number.isFinite(Number(rawChunkSeconds))
    ? Math.max(2, Math.min(8, Number(rawChunkSeconds)))
    : 4;
  const chunkLen = Math.max(1, Math.round(chunkSeconds * TPS));
  const tick = duration > 0 ? Math.max(0, Math.min(rawTick || 0, duration - 1)) : 0;
  const chunkStartTick = duration > 0 ? Math.floor(tick / chunkLen) * chunkLen : 0;
  const chunkEndTick = duration > 0 ? Math.min(chunkStartTick + chunkLen, duration) : 0;
  const primaryTrack = project.tracks.find((t) => t.kind === 'video') ?? null;
  const orderedTracks = primaryTrack
    ? [primaryTrack, ...project.tracks.filter((t) => t.id !== primaryTrack.id)]
    : project.tracks;
  const layersFor = (kind: 'video' | 'audio'): PreviewLayer[] => {
    const out: PreviewLayer[] = [];
    for (const track of orderedTracks) {
      if (track.kind !== kind) continue;
      for (const clip of track.clips) {
        if (!clip.enabled) continue;
        const start = clip.timelineStartTick;
        const end = clipTimelineEnd(clip);
        if (tick < start || tick >= end) continue;
        const isPrimary = kind === 'video' && primaryTrack?.id === track.id;
        const isOverlay = Boolean(clip.overlay) || (kind === 'video' && !isPrimary);
        const label = clip.overlay
          ? track.name?.trim() || '画中画'
          : isPrimary
            ? demoSourceName(project, clip.sourceId)
            : track.name?.trim() || (kind === 'audio' ? '音频' : 'B-roll');
        out.push({
          trackId: track.id,
          trackName: track.name ?? '',
          clipId: clip.id,
          sourceId: clip.sourceId,
          label,
          kind,
          isOverlay,
          overlay: clip.overlay ?? null,
          startTick: start,
          endTick: end,
          volume: clip.volume,
        });
      }
    }
    return out;
  };
  const videoLayers = layersFor('video');
  const audioLayers = layersFor('audio');
  const settings = project.settings;
  const sourceDims = (() => {
    const firstClip = primaryTrack?.clips[0];
    const source =
      project.sources.find((s) => s.id === firstClip?.sourceId) ?? project.sources[0];
    const w = source?.media?.width ?? 0;
    const h = source?.media?.height ?? 0;
    return w > 0 && h > 0 ? { w, h } : { w: 1920, h: 1080 };
  })();
  const canvasWidth =
    settings.aspect === 'vertical' ? 1080 : settings.aspect === 'square' ? 1080 : settings.aspect === 'horizontal' ? 1920 : sourceDims.w - (sourceDims.w % 2);
  const canvasHeight =
    settings.aspect === 'vertical' ? 1920 : settings.aspect === 'square' ? 1080 : settings.aspect === 'horizontal' ? 1080 : sourceDims.h - (sourceDims.h % 2);
  const enabledClips = project.tracks.flatMap((t) => t.clips.filter((c) => c.enabled));
  const uniqueSources = new Set(enabledClips.map((c) => c.sourceId));
  const videoTrackCount = project.tracks.filter((t) => t.kind === 'video').length;
  const audioTrackCount = project.tracks.filter((t) => t.kind === 'audio').length;
  const hasMultitrack =
    uniqueSources.size > 1 ||
    enabledClips.some(
      (c) => Boolean(c.overlay) || c.audioFadeInTick > 0 || c.audioFadeOutTick > 0,
    ) ||
    videoTrackCount > 1 ||
    audioTrackCount > 1 ||
    settings.transition !== 'none' ||
    settings.voiceDenoise ||
    settings.loudnessNormalize;
  const caption = [...project.captions]
    .sort((a, b) => a.startTick - b.startTick || a.endTick - b.endTick)
    .find((c) => tick >= c.startTick && tick < c.endTick);
  const layerSig = [...videoLayers, ...audioLayers]
    .map((l) => `${l.trackId}:${l.clipId}:${l.label}:${l.overlay ? 'o' : 'p'}`)
    .join(',');
  return {
    projectId: project.projectId,
    revision,
    tick,
    chunkStartTick,
    chunkEndTick,
    chunkSeconds,
    timelineDurationTick: duration,
    aspect: settings.aspect,
    blurredBackground: Boolean(settings.blurredBackground),
    canvasWidth: Math.max(0, canvasWidth),
    canvasHeight: Math.max(0, canvasHeight),
    transition: settings.transition,
    duckMusic: Boolean(settings.duckMusic),
    loudnessNormalize: Boolean(settings.loudnessNormalize),
    voiceDenoise: Boolean(settings.voiceDenoise),
    hasMultitrack,
    videoLayers,
    audioLayers,
    activeCaption: caption?.text ?? null,
    cacheKey: `demo-${revision}-${chunkStartTick}-${chunkEndTick}-${settings.aspect}-${settings.blurredBackground ? 1 : 0}-${layerSig}`,
  };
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
  demoHasFfmpeg: boolean | null = null;
  demoHasModel: boolean | null = null;
  private ffmpegReady(): boolean {
    return this.demoHasFfmpeg ?? !this.demoMissingSetup;
  }
  private modelReady(): boolean {
    return this.demoHasModel ?? !this.demoMissingSetup;
  }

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
        const ffPath = this.settings.ffmpegPath || 'D:/ClipScribe/resources/ffmpeg/ffmpeg.exe';
        const modelPath = this.settings.modelPath || 'D:/ClipScribe/models/ggml-base.bin';
        const ffOk = this.ffmpegReady();
        const modelOk = this.modelReady();
        return ok({
          ffmpeg: {
            ok: ffOk,
            exists: ffOk,
            path: ffPath,
            version: ffOk ? 'ffmpeg version 6.0-essentials_build-www.gyan.dev' : null,
            hint: ffOk ? null : '未找到 FFmpeg。点击「一键下载 FFmpeg」或手动指定 ffmpeg.exe。',
          },
          whisperCli: {
            ok: true,
            exists: true,
            path: 'D:/ClipScribe/resources/asr/whisper-cli.exe',
            hint: null,
          },
          whisperModel: {
            ok: modelOk,
            exists: modelOk,
            path: modelPath,
            source: modelOk ? 'configured' : 'missing',
            modelsDir: 'D:/ClipScribe/models',
            hint: modelOk ? null : '尚未找到 Whisper 模型。点击「一键下载模型」或把 ggml-base.bin 放到 models 目录。',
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
          if (patch.ffmpegPath) this.demoHasFfmpeg = true;
        }
        if (patch.modelPath !== undefined && patch.modelPath) {
          this.demoHasModel = true;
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
      case 'ai.skills':
        return ok({
          skills: clone(DEMO_SKILLS),
          count: DEMO_SKILLS.length,
          builtinCount: DEMO_SKILLS.length,
          customCount: 0,
          directory: 'data/skills',
          format: 'skills/*.SKILL.md（front matter: id/name/icon/description + 正文为提示词）',
        });
      case 'app.sample_project': {
        const filePath = 'demo://samples/sample.clipscribe';
        const existing = [...this.slots.values()].find((s) => s.path === filePath);
        if (existing && !payload.regenerate) {
          return ok({
            ...this.snapshot(existing),
            projectId: existing.project.projectId,
            filePath,
            summary: '已打开内置示例短片：18 秒、7 句字幕、4 段转场。',
            reused: true,
          });
        }
        const id = existing?.project.projectId ?? nextId('prj');
        const project = buildSampleProject(id);
        const slot: DemoSlot = { project, savedRevision: 0, path: filePath, undo: [], redo: [] };
        this.slots.set(id, slot);
        this.recents = [{ path: filePath, name: project.name, savedAt: now() }, ...this.recents.filter((r) => r.path !== filePath)].slice(0, 8);
        return ok({
          ...this.snapshot(slot),
          projectId: id,
          filePath,
          summary: '示例短片已生成：18 秒 720p 画面与配乐，包含 7 句中文字幕。',
          reused: false,
        });
      }
      case 'highlights.suggest': {
        const slot = this.slotFor(payload.projectId);
        if (!slot) return err('PROJECT_NOT_FOUND', '工程不存在或未打开');
        const project = slot.project;
        const caps = project.captions;
        if (caps.length === 0) {
          return err('NO_CAPTIONS', '当前工程还没有字幕或转写，先完成本地转写再生成高光。');
        }
        const total = project.timelineDurationTick;
        const windows: Array<[number, number]> = [];
        const firstEnd = Math.min(total, sec(28));
        windows.push([0, firstEnd]);
        if (total > sec(20)) windows.push([Math.min(sec(24), total - sec(10)), Math.min(sec(54), total)]);
        if (total > sec(48)) windows.push([Math.max(0, total - sec(30)), total]);
        const seen = new Set<string>();
        const candidates = windows
          .map(([start, end], i) => {
            const key = `${start}:${end}`;
            if (seen.has(key) || end - start < sec(1)) return null;
            seen.add(key);
            const inside = caps.filter((c) => c.endTick > start && c.startTick < end);
            if (inside.length === 0) return null;
            const longest = [...inside].sort((a, b) => b.text.length - a.text.length)[0];
            const compactTitle = longest.text.replace(/[，。！？；：、,.!?;:\s]/g, '').slice(0, 18) || `高光片段 ${i + 1}`;
            const cover = compactTitle.slice(0, 10);
            const startAligned = Math.max(0, inside[0].startTick);
            const endAligned = Math.min(total, Math.max(inside[inside.length - 1].endTick, startAligned + 1));
            const duration = endAligned - startAligned;
            return {
              candidateId: `cand_demo_${i + 1}`,
              startTick: startAligned,
              endTick: endAligned,
              durationTick: duration,
              score: Math.round(92 - i * 7 + Math.min(6, inside.length)),
              title: compactTitle,
              coverText: cover,
              hook: inside[0].text.slice(0, 32),
              reasons: [i === 0 ? '开头有强钩子' : '信息密度高', `${inside.length} 句完整表达`, '句末完整'],
              previewText: inside.slice(0, 2).map((c) => c.text).join(' ').slice(0, 90),
              captionCount: inside.length,
            };
          })
          .filter((c): c is NonNullable<typeof c> => Boolean(c))
          .sort((a, b) => b.score - a.score)
          .slice(0, Number(payload.maxCandidates ?? 5));
        return ok({
          projectId: project.projectId,
          candidates,
          count: candidates.length,
          hasTranscript: Boolean(project.transcript || caps.length > 0),
          captionCount: caps.length,
        });
      }
      case 'highlights.create': {
        const slot = this.slotFor(payload.projectId);
        if (!slot) return err('PROJECT_NOT_FOUND', '工程不存在或未打开');
        const parent = slot.project;
        if (!Array.isArray(parent.captions) || parent.captions.length === 0) {
          return err('NO_CAPTIONS', '当前工程还没有字幕，无法生成高光成片');
        }
        const total = parent.timelineDurationTick;
        let start = Number(payload.startTick ?? 0);
        let end = Number(payload.endTick ?? 0);
        if (!end && payload.candidateId) {
          const startHint = String(payload.candidateId).match(/(\d+)$/);
          const idx = startHint ? Math.max(0, Number(startHint[1]) - 1) : 0;
          const ends = [Math.min(total, sec(28)), Math.min(total, sec(54)), total];
          const starts = [0, Math.min(sec(24), Math.max(0, total - sec(10))), Math.max(0, total - sec(30))];
          start = starts[Math.min(idx, starts.length - 1)];
          end = ends[Math.min(idx, ends.length - 1)];
        }
        if (end <= start) return err('INVALID_ARGUMENT', '高光时间范围无效');
        start = Math.max(0, Math.min(start, total));
        end = Math.max(start + 1, Math.min(end, total));
        const sourceId = parent.sources[0]?.id;
        if (!sourceId) return err('NO_SOURCE', '当前工程没有可用素材');
        const inside = parent.captions.filter((c) => c.endTick > start && c.startTick < end);
        if (inside.length === 0) return err('NO_CAPTIONS', '所选范围内没有字幕');
        let caps: Caption[] = inside.map((c, i) => ({
          ...clone(c),
          id: `cap_hl_${i + 1}`,
          startTick: Math.max(0, c.startTick - start),
          endTick: Math.min(end - start, c.endTick - start),
        }));
        let removedFillers = 0;
        if (payload.autoClean !== false) {
          const kept = caps.filter((c) => {
            if (isDemoFiller(c.text)) {
              removedFillers += 1;
              return false;
            }
            return true;
          });
          if (kept.length > 0) caps = kept;
        }
        if (payload.phraseCaptions !== false) {
          const next: Caption[] = [];
          let capSeq = 0;
          for (const cap of caps) {
            for (const piece of splitPhrases(cap.startTick, cap.endTick, cap.text)) {
              next.push({
                ...clone(cap),
                id: `cap_hl_p${++capSeq}`,
                startTick: piece.startTick,
                endTick: Math.max(piece.startTick + 1, piece.endTick),
                text: piece.text,
              });
            }
          }
          caps = next;
        }
        const firstCap = inside[0];
        const compactTitle = firstCap.text.replace(/[，。！？；：、,.!?;:\s]/g, '').slice(0, 18) || '高光成片';
        const title = String(payload.title || compactTitle);
        const aspect = String(payload.aspect || 'vertical') as ProjectView['settings']['aspect'];
        const blurredBackground = aspect === 'vertical' || aspect === 'square';
        const childStyle = clone(parent.captionStyle);
        if (aspect === 'vertical') {
          childStyle.fontSize = Math.max(childStyle.fontSize, 72);
          childStyle.marginV = 300;
          childStyle.bold = true;
        } else if (aspect === 'square') {
          childStyle.fontSize = Math.max(childStyle.fontSize, 64);
          childStyle.marginV = 240;
          childStyle.bold = true;
        }
        const dur = end - start;
        const newId = nextId('prj');
        const newProject: ProjectView = {
          projectId: newId,
          name: title,
          revision: 0,
          createdAt: now(),
          updatedAt: now(),
          sources: clone(parent.sources),
          tracks: [
            {
              id: 'v1', kind: 'video', name: '主视频',
              clips: [{
                id: nextId('clp'), sourceId, sourceInTick: start, sourceOutTick: end, timelineStartTick: 0,
                speed: 1, volume: 1, linkGroup: 'lg_hl_1', enabled: true,
                audioFadeInTick: 0, audioFadeOutTick: 0, overlay: null,
              }],
            },
            {
              id: 'a1', kind: 'audio', name: '对白',
              clips: [{
                id: nextId('clp'), sourceId, sourceInTick: start, sourceOutTick: end, timelineStartTick: 0,
                speed: 1, volume: 1, linkGroup: 'lg_hl_1', enabled: true,
                audioFadeInTick: 0, audioFadeOutTick: 0, overlay: null,
              }],
            },
          ],
          captions: caps,
          captionStyle: childStyle,
          settings: {
            ...clone(parent.settings),
            aspect,
            blurredBackground,
            exportInTick: null,
            exportOutTick: null,
            fadeInTick: 0,
            fadeOutTick: 0,
            transition: 'none',
            transitionDurationTick: sec(0.5),
            loudnessNormalize: false,
            voiceDenoise: false,
            duckMusic: true,
            highlight: {
              sourceProjectId: parent.projectId,
              candidateId: String(payload.candidateId || 'cand_demo_custom'),
              title,
              coverText: title.slice(0, 10),
              hook: firstCap.text.slice(0, 32),
              removedPauses: 0,
              removedFillers,
              removedRetakes: 0,
            },
          },
          transcript: parent.transcript
            ? {
                ...clone(parent.transcript),
                sentences: parent.transcript.sentences
                  .filter((s) => s.sourceEndTick > start && s.sourceStartTick < end)
                  .map((s) => clone(s)),
              }
            : null,
          timelineDurationTick: dur,
          exportDurationTick: dur,
          warnings: [],
        };
        const filePath = String(payload.savePath || `demo://highlights/${parent.projectId}.clipscribe`);
        const childSlot: DemoSlot = { project: newProject, savedRevision: 0, path: filePath, undo: [], redo: [] };
        this.slots.set(newId, childSlot);
        this.recents = [{ path: filePath, name: title, savedAt: now() }, ...this.recents.filter((r) => r.path !== filePath)].slice(0, 8);
        const clean = { removedPauses: 0, removedFillers, removedRetakes: 0 };
        const highlight = newProject.settings.highlight;
        return ok({
          ...this.snapshot(childSlot),
          projectId: newId,
          parentProjectId: parent.projectId,
          filePath,
          summary: `已生成竖屏高光《${title}》：清理 ${removedFillers} 处口癖，${caps.length} 条短语字幕，父工程保持不变。`,
          clean,
          highlight,
        });
      }
      case 'timeline.add_broll':
      case 'timeline.add_music': {
        const slot = this.slotFor(payload.projectId);
        if (!slot) return err('PROJECT_NOT_FOUND', '工程不存在或未打开');
        const isMusic = command === 'timeline.add_music';
        const before = clone(slot.project);
        const project = slot.project;
        let sourceId = payload.sourceId as string | undefined;
        if (!sourceId) {
          if (!payload.path) return err('INVALID_ARGUMENT', isMusic ? '缺少音乐文件路径' : '缺少 B-roll 素材路径');
          sourceId = nextId('src');
          project.sources.push({
            id: sourceId,
            path: String(payload.path),
            fingerprint: { size: 12_000_000, mtimeMs: Date.now() },
            media: {
              durationTick: sec(isMusic ? 30 : 20),
              width: isMusic ? 0 : 1920,
              height: isMusic ? 0 : 1080,
              fps: isMusic ? 0 : 30,
              hasAudio: true,
              videoCodec: isMusic ? '' : 'h264',
              audioCodec: 'aac',
              bitrate: 4_000_000,
            },
            legacyDetail: null,
          });
        }
        const alignedStart = Math.max(0, Math.min(Number(payload.atTick ?? 0), project.timelineDurationTick));
        if (isMusic) {
          const duration = Math.max(sec(2), Math.min(Number(payload.durationTick ?? sec(Math.min(30, Math.max(project.timelineDurationTick / TPS, 8)))), sec(60)));
          const overlayTrack = project.tracks.find((t) => t.kind === 'audio' && t.name !== '对白' && freeSlot(t, alignedStart, alignedStart + duration))
            ?? project.tracks.find((t) => t.kind === 'audio' && t.name !== '对白');
          let track = overlayTrack;
          if (!track || !freeSlot(track, alignedStart, alignedStart + duration)) {
            track = { id: nextId('a_aux'), kind: 'audio', name: '音乐', clips: [] };
            project.tracks.push(track);
          }
          const clip: Clip = {
            id: nextId('clp'), sourceId, sourceInTick: 0, sourceOutTick: duration, timelineStartTick: alignedStart,
            speed: 1, volume: Math.max(0, Math.min(1, Number(payload.volume ?? 0.25))), linkGroup: null, enabled: true,
            audioFadeInTick: Math.max(0, Number(payload.fadeInTick ?? sec(1))),
            audioFadeOutTick: Math.max(0, Number(payload.fadeOutTick ?? sec(1))),
            overlay: null,
          };
          track.clips.push(clip);
          track.clips.sort((a, b) => a.timelineStartTick - b.timelineStartTick);
          slot.undo.push(before);
          if (slot.undo.length > 100) slot.undo.shift();
          slot.redo = [];
          project.revision += 1;
          project.updatedAt = now();
          recomputeDurations(project);
          return ok({
            ...this.snapshot(slot), projectId: project.projectId,
            added: { clipId: clip.id, trackId: track.id, sourceId },
            summary: `已添加背景音乐到 ${track.name}，音量 25%，淡入淡出各 1 秒。`,
          });
        }
        const duration = Math.max(sec(1), Math.min(Number(payload.durationTick ?? sec(4)), sec(4)));
        const overlay = payload.overlay ? clone(payload.overlay) : null;
        const label = overlay ? '画中画' : 'B-roll';
        let track = project.tracks.find((t) => t.kind === 'video' && t.name !== '主视频' && freeSlot(t, alignedStart, alignedStart + duration));
        if (!track) {
          track = { id: nextId('v_aux'), kind: 'video', name: overlay ? '画中画' : 'B-roll', clips: [] };
          project.tracks.push(track);
        }
        const clip: Clip = {
          id: nextId('clp'), sourceId, sourceInTick: 0, sourceOutTick: duration, timelineStartTick: alignedStart,
          speed: 1, volume: 1, linkGroup: null, enabled: true,
          audioFadeInTick: 0, audioFadeOutTick: 0, overlay,
        };
        track.clips.push(clip);
        track.clips.sort((a, b) => a.timelineStartTick - b.timelineStartTick);
        slot.undo.push(before);
        if (slot.undo.length > 100) slot.undo.shift();
        slot.redo = [];
        project.revision += 1;
        project.updatedAt = now();
        recomputeDurations(project);
        return ok({
          ...this.snapshot(slot), projectId: project.projectId,
          added: { clipId: clip.id, trackId: track.id, sourceId },
          summary: overlay ? '已添加 4 秒画中画叠层（右上角 32%）。' : '已添加 4 秒全屏 B-roll 空镜。',
        });
      }
      case 'media.inspect': {
        const slot = this.slotFor(payload.projectId);
        if (!slot) return err('PROJECT_NOT_FOUND', '工程不存在或未打开');
        const project = slot.project;
        const source = project.sources.find((s) => s.id === payload.sourceId) ?? project.sources[0];
        if (!source) return err('NO_SOURCE', '当前工程没有素材');
        const dur = source.media?.durationTick ?? project.timelineDurationTick;
        const step = Math.max(sec(4), Math.round(dur / 5));
        const scenes = Array.from({ length: 5 }, (_, i) => ({ startTick: i * step, endTick: Math.min(dur, (i + 1) * step), score: 0.55 + i * 0.06 }));
        const silences = project.captions.slice(0, 3).map((cap) => ({ startTick: cap.endTick, endTick: Math.min(dur, cap.endTick + sec(0.4)) }));
        return ok({
          sourceId: source.id,
          path: source.path,
          durationTick: dur,
          durationSeconds: dur / TPS,
          scenes,
          silences,
          loudness: { integratedLufs: -17.6, truePeakDb: -1.4, lra: 6.2, targetLufs: -14 },
          thumbnails: [],
          summary: `已分析《${source.path.split(/[\\/]/).pop()}》：${scenes.length} 个镜头切点、${silences.length} 段停顿、综合响度 -17.6 LUFS（目标 -14）。`,
          warnings: ['当前 FFmpeg 构建不含 facedetect，未做人脸区域检测。'],
        });
      }
      case 'preview.plan': {
        const slot = this.slotFor(payload.projectId);
        if (!slot) return err('PROJECT_NOT_FOUND', '工程不存在或未打开');
        const plan = buildDemoPreviewPlan(
          slot.project,
          slot.project.revision,
          Number(payload.tick ?? 0),
          payload.chunkSeconds,
        );
        return ok(plan);
      }
      case 'preview.prepare': {
        const slot = this.slotFor(payload.projectId);
        if (!slot) return err('PROJECT_NOT_FOUND', '工程不存在或未打开');
        const plan = buildDemoPreviewPlan(
          slot.project,
          slot.project.revision,
          Number(payload.tick ?? 0),
          payload.chunkSeconds,
        );
        const result: PreviewPrepareResult = {
          mode: 'demo',
          plan,
          path: null,
          fromCache: true,
          renderMs: 0,
          reason: null,
        };
        return ok(result);
      }
      case 'render.check': {
        const slot = this.slotFor(payload.projectId);
        if (!slot) return err('PROJECT_NOT_FOUND', '工程不存在或未打开');
        const mediaPath = String(payload.mediaPath ?? '').trim();
        if (mediaPath) {
          return ok(buildDemoQaReport(slot.project, mediaPath));
        }
        return ok(buildDemoQaReport(slot.project));
      }
      case 'media.filmstrip': {
        const count = Math.max(1, Math.min(12, Number(payload.count ?? 6)));
        const label = String(payload.path ?? payload.sourceId ?? '演示素材');
        return ok({
          mediaPath: label,
          sheetPath: null,
          frames: [],
          summary: `浏览器演示不执行真实抽帧（请求 ${count} 帧）；桌面端由 Rust + FFmpeg 生成逐帧图与联系表。`,
        });
      }
      case 'render.capture': {
        const slot = this.slotFor(payload.projectId);
        if (!slot) return err('PROJECT_NOT_FOUND', '工程不存在或未打开');
        const ticks: number[] = Array.isArray(payload.ticks) ? payload.ticks : [Number(payload.tick ?? 0)];
        return ok({
          projectId: slot.project.projectId,
          revision: slot.project.revision,
          mediaPath: String(payload.path ?? ''),
          frames: [],
          summary: `浏览器演示不执行真实抓帧（请求 ${ticks.length} 帧）；桌面端会落盘到 qa-cache。`,
        });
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