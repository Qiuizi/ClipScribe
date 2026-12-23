import { useEffect, useRef, useState } from 'react';
import {
  Captions,
  Image as ImageIcon,
  LoaderCircle,
  RotateCcw,
  Scissors,
  Volume2,
} from 'lucide-react';
import {
  TICKS_PER_SECOND,
  clipAtTimelineTick,
  exportBounds,
  fmtTime,
  type Aspect,
  type CaptionStyle,
  type ProjectView,
  type Quality,
} from '../types';
import { linkedClipIds, useEditor } from '../store';
import { Segmented, Toggle } from './ui';

type SubTab = 'picture' | 'captions' | 'sound';

const ASPECTS: Array<{ value: Aspect; label: string }> = [
  { value: 'origin', label: '原画幅' },
  { value: 'vertical', label: '9:16' },
  { value: 'horizontal', label: '16:9' },
  { value: 'square', label: '1:1' },
];

const QUALITIES: Array<{ value: Quality; label: string }> = [
  { value: 'high', label: '高' },
  { value: 'medium', label: '中' },
  { value: 'low', label: '低' },
];

const TRANSITIONS: Array<{ value: ProjectView['settings']['transition']; label: string }> = [
  { value: 'none', label: '无转场' },
  { value: 'dip_to_black', label: '黑场' },
  { value: 'flash_white', label: '闪白' },
];

const ALIGNMENTS: Array<{ value: CaptionStyle['alignment']; label: string }> = [
  { value: 'bottom', label: '底部' },
  { value: 'middle', label: '居中' },
  { value: 'top', label: '顶部' },
];

function PictureInspector({ project }: { project: ProjectView }) {
  const applyOps = useEditor((s) => s.applyOps);
  const currentTick = useEditor((s) => s.currentTick);
  const seek = useEditor((s) => s.seek);
  const total = project.timelineDurationTick;
  const bounds = exportBounds(project);
  const fadeInSec = Math.round((project.settings.fadeInTick / TICKS_PER_SECOND) * 10) / 10;
  const fadeOutSec = Math.round((project.settings.fadeOutTick / TICKS_PER_SECOND) * 10) / 10;
  const [fadeIn, setFadeIn] = useState(fadeInSec);
  const [fadeOut, setFadeOut] = useState(fadeOutSec);
  const transitionSec = Math.round((project.settings.transitionDurationTick / TICKS_PER_SECOND) * 100) / 100;
  const [transDur, setTransDur] = useState(transitionSec);

  useEffect(() => setFadeIn(fadeInSec), [fadeInSec]);
  useEffect(() => setFadeOut(fadeOutSec), [fadeOutSec]);
  useEffect(() => setTransDur(transitionSec), [transitionSec]);

  const commitTransition = (transition: ProjectView['settings']['transition'], durationSec = transDur) => {
    const durationTick = Math.max(0, Math.min(5, durationSec)) * TICKS_PER_SECOND;
    void applyOps(
      [{ op: 'sequence.set_transition', transition, durationTick: Math.round(durationTick) }],
      transition === 'none' ? '已关闭片段转场' : `转场设为${transition === 'dip_to_black' ? '黑场' : '闪白'} ${durationSec.toFixed(1)}s`,
    );
  };

  const setRange = (inTick: number | null, outTick: number | null) =>
    void applyOps([{ op: 'timeline.set_export_range', inTick, outTick }], '导出范围已更新');

  const commitFades = () => {
    const fadeInTick = Math.max(0, Math.round(fadeIn * TICKS_PER_SECOND));
    const fadeOutTick = Math.max(0, Math.round(fadeOut * TICKS_PER_SECOND));
    if (fadeInTick === project.settings.fadeInTick && fadeOutTick === project.settings.fadeOutTick) return;
    void applyOps([{ op: 'sequence.set_fades', fadeInTick, fadeOutTick }], '淡入淡出已更新');
  };

  return (
    <div className="cs-inspector-section">
      <div className="cs-inspector-row">
        <div className="cs-inspector-label">画面比例</div>
        <div className="cs-aspect-grid">
          {ASPECTS.map((item) => (
            <button
              key={item.value}
              type="button"
              className={`cs-aspect-btn ${project.settings.aspect === item.value ? 'is-active' : ''}`}
              onClick={() =>
                void applyOps([{ op: 'project.set_aspect', aspect: item.value }], `画幅改为 ${item.label}`)
              }
            >
              <span className={`cs-aspect-shape is-${item.value}`} />
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="cs-inspector-row is-inline">
        <div>
          <div className="cs-inspector-label">竖屏背景模糊</div>
          <p className="cs-inspector-hint">横屏素材放到竖屏画布时，用模糊填充上下留白</p>
        </div>
        <Toggle
          checked={project.settings.blurredBackground}
          label="竖屏背景模糊"
          onChange={(value) =>
            void applyOps([{ op: 'project.set_blurred_background', enabled: value }], value ? '已开启背景模糊' : '已关闭背景模糊')
          }
        />
      </div>

      <div className="cs-inspector-row">
        <div className="cs-inspector-label">导出质量</div>
        <Segmented
          value={project.settings.quality}
          options={QUALITIES}
          onChange={(quality) => void applyOps([{ op: 'project.set_quality', quality }], '导出质量已更新')}
        />
      </div>

      <div className="cs-inspector-row">
        <div className="cs-inspector-label-row">
          <span className="cs-inspector-label">导出范围</span>
          <span className="cs-inspector-value">
            {fmtTime(bounds.inTick)} – {fmtTime(bounds.outTick)}（{fmtTime(bounds.outTick - bounds.inTick, true)}）
          </span>
        </div>
        <div className="cs-range-bar">
          <div
            className="cs-range-bar-fill"
            style={{
              left: `${total > 0 ? (bounds.inTick / total) * 100 : 0}%`,
              width: `${total > 0 ? ((bounds.outTick - bounds.inTick) / total) * 100 : 0}%`,
            }}
          />
        </div>
        <div className="cs-btn-row">
          <button
            type="button"
            className="cs-mini-btn"
            onClick={() => setRange(Math.min(currentTick, total), bounds.outTick > currentTick ? bounds.outTick : total)}
            disabled={total <= 0}
          >
            设入点 {fmtTime(currentTick, true)}
          </button>
          <button
            type="button"
            className="cs-mini-btn"
            onClick={() => setRange(bounds.inTick < currentTick ? bounds.inTick : 0, currentTick)}
            disabled={currentTick <= 0}
          >
            设出点 {fmtTime(currentTick, true)}
          </button>
          <button type="button" className="cs-mini-btn is-quiet" onClick={() => setRange(null, null)}>
            整片
          </button>
        </div>
        <div className="cs-range-quick">
          <button type="button" className="cs-link-btn" onClick={() => seek(bounds.inTick)}>跳到入点</button>
          <button type="button" className="cs-link-btn" onClick={() => seek(bounds.outTick)}>跳到出点</button>
        </div>
      </div>

      <div className="cs-inspector-row">
        <div className="cs-inspector-label-row">
          <span className="cs-inspector-label">淡入 / 淡出</span>
          <span className="cs-inspector-value">{fadeIn.toFixed(1)}s / {fadeOut.toFixed(1)}s</span>
        </div>
        <label className="cs-slider-line">
          <span>淡入</span>
          <input type="range" min={0} max={3} step={0.1} value={fadeIn} onChange={(e) => setFadeIn(Number(e.target.value))} onPointerUp={commitFades} onKeyUp={commitFades} />
        </label>
        <label className="cs-slider-line">
          <span>淡出</span>
          <input type="range" min={0} max={3} step={0.1} value={fadeOut} onChange={(e) => setFadeOut(Number(e.target.value))} onPointerUp={commitFades} onKeyUp={commitFades} />
        </label>
      </div>

      <div className="cs-inspector-row">
        <div className="cs-inspector-label-row">
          <span className="cs-inspector-label">片段转场</span>
          <span className="cs-inspector-value">{project.settings.transition === 'none' ? '关闭' : `${transDur.toFixed(1)}s`}</span>
        </div>
        <Segmented
          value={project.settings.transition}
          options={TRANSITIONS}
          onChange={(transition) => {
            setTransDur(transitionSec || 0.5);
            commitTransition(transition, transitionSec || 0.5);
          }}
        />
        <label className="cs-slider-line">
          <span>时长</span>
          <input
            type="range"
            min={0.1}
            max={2}
            step={0.1}
            value={transDur}
            disabled={project.settings.transition === 'none'}
            onChange={(e) => setTransDur(Number(e.target.value))}
            onPointerUp={() => commitTransition(project.settings.transition, transDur)}
            onKeyUp={() => commitTransition(project.settings.transition, transDur)}
          />
          <span>{transDur.toFixed(1)}s</span>
        </label>
        <p className="cs-inspector-hint">在主视频片段交界处加入黑场或闪白；多条辅助轨和字幕会自动跟随合成。</p>
      </div>
    </div>
  );
}

function CaptionStyleInspector({ project }: { project: ProjectView }) {
  const applyOps = useEditor((s) => s.applyOps);
  const [draft, setDraft] = useState<CaptionStyle>(project.captionStyle);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const key = JSON.stringify(project.captionStyle);

  useEffect(() => {
    setDraft(project.captionStyle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const commit = (next: CaptionStyle) => {
    if (JSON.stringify(next) === JSON.stringify(project.captionStyle)) return;
    void applyOps([{ op: 'captions.set_style', style: next }], '字幕样式已更新');
  };
  const patch = (p: Partial<CaptionStyle>) => setDraft((prev) => ({ ...prev, ...p }));
  const commitDraft = () => commit(draftRef.current);

  return (
    <div className="cs-inspector-section">
      <div className="cs-inspector-row">
        <div className="cs-inspector-label">字体大小</div>
        <label className="cs-slider-line">
          <input type="range" min={20} max={88} step={1} value={draft.fontSize} onChange={(e) => patch({ fontSize: Number(e.target.value) })} onPointerUp={commitDraft} onKeyUp={commitDraft} />
          <span>{draft.fontSize}px</span>
        </label>
      </div>
      <div className="cs-inspector-row is-inline">
        <div className="cs-inspector-label">加粗</div>
        <Toggle checked={draft.bold} label="字幕加粗" onChange={(bold) => { const next = { ...draft, bold }; setDraft(next); commit(next); }} />
      </div>
      <div className="cs-inspector-row">
        <div className="cs-inspector-label">对齐位置</div>
        <Segmented value={draft.alignment} options={ALIGNMENTS} onChange={(alignment) => { const next = { ...draft, alignment }; setDraft(next); commit(next); }} />
      </div>
      <div className="cs-inspector-row">
        <div className="cs-inspector-label">主色</div>
        <div className="cs-swatch-row">
          {['#FFFFFF', '#FFE08A', '#FFD166', '#F4F0E7', '#111111'].map((color) => (
            <button
              key={color}
              type="button"
              className={`cs-swatch ${draft.primaryColor.toUpperCase() === color.toUpperCase() ? 'is-active' : ''}`}
              style={{ background: color }}
              aria-label={`字幕颜色 ${color}`}
              onClick={() => { const next = { ...draft, primaryColor: color }; setDraft(next); commit(next); }}
            />
          ))}
          <input type="color" className="cs-color-input" value={draft.primaryColor} aria-label="自定义字幕颜色" onChange={(e) => patch({ primaryColor: e.target.value })} onBlur={commitDraft} />
        </div>
      </div>
      <div className="cs-inspector-row">
        <div className="cs-inspector-label">描边粗细</div>
        <label className="cs-slider-line">
          <input type="range" min={0} max={8} step={1} value={draft.outlineWidth} onChange={(e) => patch({ outlineWidth: Number(e.target.value) })} onPointerUp={commitDraft} onKeyUp={commitDraft} />
          <span>{draft.outlineWidth}px</span>
        </label>
      </div>
      <div className="cs-inspector-row">
        <div className="cs-inspector-label">安全边距</div>
        <label className="cs-slider-line">
          <input type="range" min={0} max={200} step={4} value={draft.marginV} onChange={(e) => patch({ marginV: Number(e.target.value) })} onPointerUp={commitDraft} onKeyUp={commitDraft} />
          <span>{draft.marginV}</span>
        </label>
      </div>
      <p className="cs-inspector-hint">样式修改会立即应用到成片字幕；预览画面同步更新。</p>
    </div>
  );
}

function SoundInspector({ project }: { project: ProjectView }) {
  const applyOps = useEditor((s) => s.applyOps);
  const currentTick = useEditor((s) => s.currentTick);
  const selectedClipId = useEditor((s) => s.selectedClipId);
  const [linked, setLinked] = useState(true);

  let target = selectedClipId
    ? project.tracks.flatMap((t) => t.clips).find((c) => c.id === selectedClipId) ?? null
    : null;
  if (!target) target = clipAtTimelineTick(project, currentTick)?.clip ?? null;

  const [volumePct, setVolumePct] = useState(Math.round((target?.volume ?? 1) * 100));
  const [speed, setSpeed] = useState(target?.speed ?? 1);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const fadeInSec = Math.round(((target?.audioFadeInTick ?? 0) / TICKS_PER_SECOND) * 10) / 10;
  const fadeOutSec = Math.round(((target?.audioFadeOutTick ?? 0) / TICKS_PER_SECOND) * 10) / 10;
  const [clipFadeIn, setClipFadeIn] = useState(fadeInSec);
  const [clipFadeOut, setClipFadeOut] = useState(fadeOutSec);

  useEffect(() => {
    setVolumePct(Math.round((target?.volume ?? 1) * 100));
    setSpeed(target?.speed ?? 1);
    setClipFadeIn(fadeInSec);
    setClipFadeOut(fadeOutSec);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.id, target?.volume, target?.speed, fadeInSec, fadeOutSec]);

  const commitClipFades = () => {
    if (!target) return;
    const inTick = Math.max(0, Math.round(clipFadeIn * TICKS_PER_SECOND));
    const outTick = Math.max(0, Math.round(clipFadeOut * TICKS_PER_SECOND));
    if (inTick === target.audioFadeInTick && outTick === target.audioFadeOutTick) return;
    void applyOps(
      [{ op: 'clip.set_audio', clipId: target.id, volume: null, audioFadeInTick: inTick, audioFadeOutTick: outTick }],
      `片段淡入 ${clipFadeIn.toFixed(1)}s / 淡出 ${clipFadeOut.toFixed(1)}s`,
    );
  };

  const setProcessing = (patch: Partial<{ voiceDenoise: boolean; loudnessNormalize: boolean; duckMusic: boolean }>, label: string) => {
    void applyOps(
      [{
        op: 'project.set_audio_processing',
        voiceDenoise: patch.voiceDenoise ?? null,
        loudnessNormalize: patch.loudnessNormalize ?? null,
        duckMusic: patch.duckMusic ?? null,
      }],
      label,
    );
  };

  if (!target) {
    return (
      <div className="cs-inspector-empty">
        <Volume2 size={22} />
        <p>时间线当前位置没有片段。把播放头移到片段上，或在剪辑台里点选一个片段后再调声音。</p>
      </div>
    );
  }

  const clipId = target.id;
  const groupSize = linkedClipIds(project, clipId).length;

  const applyVolume = (pct: number) => {
    const volume = Math.max(0, Math.min(4, pct / 100));
    setVolumePct(pct);
    if (Math.abs(volume - target!.volume) < 0.001) return;
    void applyOps([{ op: 'clip.set_volume', clipId, volume, linked }], `音量设为 ${pct}%`);
  };
  const commitVolume = () => applyVolume(volumePct);
  const commitSpeed = () => {
    const value = Math.max(0.25, Math.min(3, Math.round(speedRef.current * 20) / 20));
    if (Math.abs(value - target!.speed) < 0.001) return;
    void applyOps([{ op: 'clip.set_speed', clipId, speed: value, linked }], `速度设为 ${value.toFixed(2)}×`);
  };

  return (
    <div className="cs-inspector-section">
      <div className="cs-clip-card">
        <div className="cs-clip-card-head">
          <span>当前片段</span>
          <code>{clipId.slice(0, 12)}</code>
        </div>
        <div className="cs-clip-card-meta">
          <span>入点 {fmtTime(target.sourceInTick)}</span>
          <span>出点 {fmtTime(target.sourceOutTick)}</span>
          <span>{target.speed.toFixed(2)}×</span>
        </div>
      </div>

      <div className="cs-inspector-row">
        <div className="cs-inspector-label">整片音频处理</div>
        <div className="cs-audio-toggle-list">
          <div className="cs-inspector-row is-inline">
            <div>
              <div className="cs-inspector-label">人声降噪</div>
              <p className="cs-inspector-hint">用 afftdn 压低底噪，适合室内口播与访谈</p>
            </div>
            <Toggle
              checked={project.settings.voiceDenoise}
              label="人声降噪"
              onChange={(value) => setProcessing({ voiceDenoise: value }, value ? '已开启人声降噪' : '已关闭人声降噪')}
            />
          </div>
          <div className="cs-inspector-row is-inline">
            <div>
              <div className="cs-inspector-label">响度统一 -14 LUFS</div>
              <p className="cs-inspector-hint">导出时做两遍 loudnorm，对齐短视频平台响度</p>
            </div>
            <Toggle
              checked={project.settings.loudnessNormalize}
              label="响度统一"
              onChange={(value) => setProcessing({ loudnessNormalize: value }, value ? '已开启 -14 LUFS 响度统一' : '已关闭响度统一')}
            />
          </div>
          <div className="cs-inspector-row is-inline">
            <div>
              <div className="cs-inspector-label">音乐自动闪避</div>
              <p className="cs-inspector-hint">有人声对白时自动压低背景音乐（sidechain ducking）</p>
            </div>
            <Toggle
              checked={project.settings.duckMusic}
              label="音乐自动闪避"
              onChange={(value) => setProcessing({ duckMusic: value }, value ? '已开启音乐自动闪避' : '已关闭音乐自动闪避')}
            />
          </div>
        </div>
      </div>

      <div className="cs-inspector-row is-inline">
        <div>
          <div className="cs-inspector-label">联动片段</div>
          <p className="cs-inspector-hint">同时调整同组视频与音频（{groupSize} 个片段）</p>
        </div>
        <Toggle checked={linked} label="联动片段" onChange={setLinked} />
      </div>

      <div className="cs-inspector-row">
        <div className="cs-inspector-label-row">
          <span className="cs-inspector-label">音量</span>
          <span className="cs-inspector-value">{volumePct}%</span>
        </div>
        <label className="cs-slider-line">
          <input type="range" min={0} max={200} step={5} value={volumePct} onChange={(e) => setVolumePct(Number(e.target.value))} onPointerUp={commitVolume} onKeyUp={commitVolume} />
        </label>
        <div className="cs-range-quick">
          <button type="button" className="cs-link-btn" onClick={() => applyVolume(100)}>100%</button>
          <button type="button" className="cs-link-btn" onClick={() => applyVolume(0)}>静音</button>
        </div>
      </div>

      <div className="cs-inspector-row">
        <div className="cs-inspector-label-row">
          <span className="cs-inspector-label">速度</span>
          <span className="cs-inspector-value">{speed.toFixed(2)}×</span>
        </div>
        <label className="cs-slider-line">
          <input type="range" min={0.25} max={3} step={0.05} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} onPointerUp={commitSpeed} onKeyUp={commitSpeed} />
        </label>
        <div className="cs-btn-row">
          {[0.5, 1, 1.25, 1.5, 2].map((preset) => (
            <button
              key={preset}
              type="button"
              className={`cs-mini-btn ${Math.abs(speed - preset) < 0.001 ? 'is-active' : ''}`}
              onClick={() => {
                setSpeed(preset);
                speedRef.current = preset;
                const cur = target!;
                if (Math.abs(preset - cur.speed) >= 0.001) {
                  void applyOps([{ op: 'clip.set_speed', clipId, speed: preset, linked }], `速度设为 ${preset.toFixed(2)}×`);
                }
              }}
            >
              {preset}×
            </button>
          ))}
        </div>
      </div>

      <div className="cs-inspector-row">
        <div className="cs-inspector-label-row">
          <span className="cs-inspector-label">片段淡入 / 淡出</span>
          <span className="cs-inspector-value">{clipFadeIn.toFixed(1)}s / {clipFadeOut.toFixed(1)}s</span>
        </div>
        <label className="cs-slider-line">
          <span>淡入</span>
          <input type="range" min={0} max={3} step={0.1} value={clipFadeIn} onChange={(e) => setClipFadeIn(Number(e.target.value))} onPointerUp={commitClipFades} onKeyUp={commitClipFades} />
        </label>
        <label className="cs-slider-line">
          <span>淡出</span>
          <input type="range" min={0} max={3} step={0.1} value={clipFadeOut} onChange={(e) => setClipFadeOut(Number(e.target.value))} onPointerUp={commitClipFades} onKeyUp={commitClipFades} />
        </label>
      </div>

      <div className="cs-inspector-note">
        <Scissors size={14} />
        <span>速度变化会重新计算时间线时长；字幕与后续片段会保持在新的时间点。</span>
      </div>
      <div className="cs-inspector-note is-quiet">
        <RotateCcw size={14} />
        <span>需要撤销？按 Ctrl+Z 可回退上一步编辑。</span>
      </div>
    </div>
  );
}

export function Inspector({ project }: { project: ProjectView }) {
  const [tab, setTab] = useState<SubTab>('picture');
  const anyTaskRunning = useEditor((s) => s.tasks.some((t) => t.status === 'running' || t.status === 'queued'));
  const tabs: Array<{ id: SubTab; label: string; icon: typeof ImageIcon }> = [
    { id: 'picture', label: '画面', icon: ImageIcon },
    { id: 'captions', label: '字幕', icon: Captions },
    { id: 'sound', label: '声音', icon: Volume2 },
  ];
  return (
    <div className="cs-inspector">
      <div className="cs-inspector-tabs">
        {tabs.map((item) => {
          const Icon = item.icon;
          return (
            <button key={item.id} type="button" className={tab === item.id ? 'is-active' : ''} onClick={() => setTab(item.id)}>
              <Icon size={14} />
              {item.label}
            </button>
          );
        })}
        {anyTaskRunning ? <LoaderCircle size={14} className="cs-spin" /> : null}
      </div>
      <div className="cs-inspector-body">
        {tab === 'picture' ? <PictureInspector project={project} /> : null}
        {tab === 'captions' ? <CaptionStyleInspector project={project} /> : null}
        {tab === 'sound' ? <SoundInspector project={project} /> : null}
      </div>
    </div>
  );
}