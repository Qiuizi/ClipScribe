/**
 * 导出面板：视频 / 音频 / 文稿一次只选一个格式。逻辑仍走 onExportMedia / onExportText。
 */
import { useEffect, useState } from 'react';
import { Copy } from 'lucide-react';
import { mapSegmentsToClip } from '@shared/exportFormat';
import { mapCuesToRanges, rangesDuration } from '@shared/edit';
import type {
  ApiResult,
  ClipOptionsDto,
  LosslessPlanDto,
  ExportCategory,
  MediaExportPreset,
  MediaInfoDto,
  SubtitleCueDto,
  TextExportScope,
  TranscriptFormat,
} from '@shared/ipc';
import { clampClipRange } from '../store';
import { Button, SegmentedControl } from './ui';
import { fmtTimeDec } from './VideoPlayer';

type FormatId = 'mp4' | 'mp3' | 'm4a' | 'wav' | TranscriptFormat;

const ASPECT_LABELS: Record<ClipOptionsDto['aspect'], string> = {
  origin: '原始比例',
  vertical: '竖屏 9:16',
  horizontal: '横屏 16:9',
  square: '方形 1:1',
};

const QUALITY_LABEL: Record<NonNullable<ClipOptionsDto['quality']>, string> = {
  high: '高 CRF 18 / 192k',
  medium: '中 CRF 22 / 128k',
  low: '低 CRF 26 / 96k',
};

function initialFormat(tab: ExportCategory, textFormat?: TranscriptFormat): FormatId {
  if (tab === 'audio') return 'mp3';
  if (tab === 'text') return textFormat ?? 'srt';
  return 'mp4';
}

const fmtSec = (n: number) => `${n.toFixed(2)}s`;

/**
 * 无损快速导出：ffmpeg -c copy，不重新编码，保持原容器。
 * 只有主进程提供了 exportLossless 时才显示；切点会贴到前一个关键帧，这里把实际切点先告诉用户。
 */
function LosslessExportSlot({
  applicable,
  blockedReason,
  enabled,
  onChange,
  smart,
  onSmartChange,
  sourcePath,
  clip,
  ranges,
}: {
  applicable: boolean;
  /** 开了倍速/画幅/音量时无损模式不适用（淡入淡出和字幕烧录不会挡住无损，只是不生效，见下面的说明文字） */
  blockedReason: string | null;
  enabled: boolean;
  onChange: (v: boolean) => void;
  smart: boolean;
  onSmartChange: (v: boolean) => void;
  sourcePath: string | null;
  clip: ClipOptionsDto;
  ranges?: { start: number; end: number }[];
}) {
  const media = typeof window === 'undefined' ? undefined : window.api?.media;
  const available = typeof media?.exportLossless === 'function' && typeof media?.losslessPlan === 'function';
  const [plan, setPlan] = useState<LosslessPlanDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rangesKey = ranges ? JSON.stringify(ranges) : '';
  const active = available && applicable && !blockedReason && enabled && !!sourcePath;

  useEffect(() => {
    setPlan(null);
    setError(null);
    if (!active || !sourcePath) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      void (media!.losslessPlan!(sourcePath, { start: clip.start, end: clip.end, ranges, smart }) as Promise<ApiResult<LosslessPlanDto>>).then((res) => {
        if (!alive) return;
        if (res.ok) setPlan(res.data);
        else setError(res.error);
      });
    }, 150);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, sourcePath, clip.start, clip.end, rangesKey, smart]);

  if (!available) {
    return <div data-testid="lossless-export-slot" data-slot="lossless-fast-export" hidden />;
  }
  const usable = applicable && !blockedReason;
  return (
    <div data-testid="lossless-export-slot" data-slot="lossless-fast-export" className="border-t border-line px-4 py-3">
      <label className={`flex items-center gap-2 text-[13px] ${usable ? '' : 'opacity-60'}`}>
        <input type="checkbox" checked={usable && enabled} disabled={!usable} onChange={(e) => onChange(e.target.checked)} />
        无损快速导出
      </label>
      <p className="mt-1 text-[12px] text-fg-subtle">
        {!applicable
          ? '只对视频导出和纯音频素材的导出有效。'
          : blockedReason
            ? blockedReason
            : '默认切点会贴到前一个关键帧，画面不重新编码，保持原来的格式；淡入淡出和字幕烧录不会应用（字幕另存为 SRT）。'}
      </p>
      <label className={`mt-2 ml-5 flex items-center gap-2 text-[13px] ${usable && enabled ? '' : 'opacity-60'}`} data-testid="smart-cut-option">
        <input type="checkbox" checked={usable && enabled && smart} disabled={!usable || !enabled} onChange={(e) => onSmartChange(e.target.checked)} />
        智能模式（切点精确到帧）
      </label>
      {usable && enabled && smart && (
        <p className="mt-1 ml-5 text-[12px] text-fg-subtle">
          只重新编码入点到下一个关键帧、上一个关键帧到出点这两小段，中间原样拷贝；音频整段重编码以避免接缝。H.264 / H.265 的 mp4、mov、mkv 可用，不满足条件时自动回退到普通无损并说明原因。
        </p>
      )}
      {active && error && <p className="mt-1 text-[12px] text-danger">{error}</p>}
      {active && plan && !plan.supported && <p className="mt-1 text-[12px] text-danger">{plan.reason}</p>}
      {active && plan && plan.supported && plan.smart && !plan.smart.active && (
        <p className="mt-1 ml-5 text-[12px] text-fg" data-testid="smart-cut-fallback">智能模式不可用：{plan.smart.reason}</p>
      )}
      {active && plan && plan.supported && (
        <dl className="mt-2 grid grid-cols-[52px_minmax(0,1fr)] gap-x-2 gap-y-1 text-[12px]" data-testid="lossless-plan">
          <dt className="text-fg-subtle">实际切点</dt>
          <dd className="text-right text-fg">
            {plan.segments.map((s, i) => (
              <div key={i} className="tnum">
                {fmtSec(s.start)} – {fmtSec(s.end)}
                {plan.smart?.active ? `（精确到帧，误差 < ${plan.smart.frameDur.toFixed(3)}s）` : s.snapped && s.shift > 0.005 ? `（入点比所选早 ${s.shift.toFixed(2)}s）` : ''}
              </div>
            ))}
          </dd>
          <dt className="text-fg-subtle">成片</dt>
          <dd className="text-right text-fg tnum">
            {plan.ext.toUpperCase()}，约 {plan.duration.toFixed(1)} 秒
          </dd>
          {plan.smart?.active && (
            <>
              <dt className="text-fg-subtle">智能</dt>
              <dd className="text-right text-fg tnum" data-testid="smart-cut-summary">
                重编码 {plan.smart.reencodedFrames} 帧（{plan.smart.codec === 'hevc' ? 'H.265' : 'H.264'} {plan.smart.profile} L{plan.smart.level}），原样拷贝 {plan.smart.copiedFrames} 帧
              </dd>
            </>
          )}
        </dl>
      )}
    </div>
  );
}

function isText(format: FormatId): format is TranscriptFormat {
  return format === 'txt' || format === 'srt' || format === 'markdown' || format === 'aiMarkdown';
}

export function ExportPanel({
  open,
  initialTab,
  initialTextFormat,
  onClose,
  sourcePath,
  media,
  duration,
  clip,
  ranges,
  subtitles,
  exporting,
  outputDir,
  onChangeDir,
  onExportMedia,
  onExportText,
}: {
  open: boolean;
  initialTab: ExportCategory;
  initialTextFormat?: TranscriptFormat;
  onClose: () => void;
  sourcePath: string | null;
  media: MediaInfoDto | null;
  duration: number;
  clip: ClipOptionsDto;
  ranges?: { start: number; end: number }[];
  subtitles: SubtitleCueDto[];
  exporting: boolean;
  outputDir?: string;
  onChangeDir?: () => void;
  onExportMedia: (category: 'video' | 'audio', preset: MediaExportPreset, lossless?: boolean, smart?: boolean) => Promise<void>;
  onExportText: (format: TranscriptFormat, scope: TextExportScope, copyOnly?: boolean) => Promise<void>;
}) {
  const [format, setFormat] = useState<FormatId>(() => initialFormat(initialTab, initialTextFormat));
  const [textScope, setTextScope] = useState<TextExportScope>('full');
  const [lossless, setLossless] = useState(false);
  const [smart, setSmart] = useState(false);

  useEffect(() => {
    if (!open) return;
    setFormat(initialFormat(initialTab, initialTextFormat));
    setTextScope('full');
  }, [open, initialTab, initialTextFormat]);

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [open, onClose]);

  if (!open) return null;

  const hasVideo = !!sourcePath && !!media?.videoCodec;
  const hasAudio = !!sourcePath && !!media?.hasAudio;
  const hasTranscript = subtitles.length > 0;
  const videoReason = !sourcePath ? '请先导入音视频素材' : !media?.videoCodec ? '素材没有视频轨' : null;
  const audioReason = !sourcePath ? '请先导入音视频素材' : !media?.hasAudio ? '素材没有音轨' : null;
  const textReason = !hasTranscript ? '先转写或导入 SRT' : null;

  const { start, end } = clampClipRange(clip.start, clip.end, duration);
  const speed = clip.speed ?? 1;
  const volume = clip.volume ?? 1;
  const selectedDuration = ranges ? rangesDuration(ranges) : Math.max(0, end - start);
  const outputDuration = speed > 0 ? selectedDuration / speed : selectedDuration;
  const blocked = format === 'mp4' ? videoReason : isText(format) ? textReason : audioReason;

  const losslessOk = typeof window !== 'undefined' && typeof window.api?.media?.exportLossless === 'function'
    && !isText(format) && (format === 'mp4' ? hasVideo : !media?.videoCodec && hasAudio)
    && speed === 1 && clip.aspect === 'origin' && volume === 1;
  const useLossless = lossless && losslessOk;
  const exportLabel = useLossless ? (smart ? '智能无损导出…' : '无损导出…') :
    format === 'mp4' ? '导出 MP4…' : format === 'mp3' ? '导出 MP3…' : format === 'm4a' ? '导出 M4A…' : format === 'wav' ? '导出 WAV…' : '导出文稿…';

  const radio = (id: FormatId, label: string, extra?: string) => {
    const on = format === id;
    return (
      <button
        key={id}
        type="button"
        role="radio"
        aria-checked={on}
        aria-label={label}
        onClick={() => setFormat(id)}
        className={`flex h-[30px] shrink-0 items-center justify-center gap-1.5 rounded-md px-2.5 whitespace-nowrap ${
          on ? 'bg-accent-soft text-fg shadow-[inset_0_0_0_1.5px_var(--accent)]' : 'bg-surface-2 text-fg-muted'
        }`}
      >
        <span>{label}</span>
        {extra && <small className="tnum text-[12px] text-fg-subtle">{extra}</small>}
      </button>
    );
  };

  return (
    <div role="region" aria-label="导出" className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <h2 className="text-[13px] font-semibold">格式</h2>
        <span className="text-[12px] text-fg-subtle">UTF-8 文稿，FFmpeg 编码</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <section className="border-b border-line px-4 py-3">
          <div className="grid grid-cols-[36px_minmax(0,1fr)] items-start gap-2">
            <span className="pt-1.5 text-[12px] text-fg-subtle">视频</span>
            <div role="radiogroup" aria-label="视频" className="grid gap-1">
              {radio('mp4', 'MP4', hasAudio ? 'H.264 + AAC' : 'H.264')}
            </div>
          </div>
          <div className="mt-2 grid grid-cols-[36px_minmax(0,1fr)] items-start gap-2">
            <span className="pt-1.5 text-[12px] text-fg-subtle">音频</span>
            <div role="radiogroup" aria-label="音频" className="grid grid-cols-3 gap-1">
              {radio('mp3', 'MP3')}
              {radio('m4a', 'M4A')}
              {radio('wav', 'WAV')}
            </div>
          </div>
          <div className="mt-2 grid grid-cols-[36px_minmax(0,1fr)] items-start gap-2">
            <span className="pt-1.5 text-[12px] text-fg-subtle">文稿</span>
            <div role="radiogroup" aria-label="文稿" className="grid grid-cols-2 gap-1">
              {radio('txt', 'TXT 纯文本')}
              {radio('srt', 'SRT 字幕')}
              {radio('markdown', 'Markdown')}
              {radio('aiMarkdown', 'AI Markdown')}
            </div>
          </div>
          {isText(format) && !textReason && (
            <div className="mt-3">
              <SegmentedControl
                value={textScope}
                onChange={setTextScope}
                options={[
                  { value: 'full', label: '原片全文' },
                  { value: 'clip', label: '跟随剪辑选区' },
                ]}
              />
            </div>
          )}
        </section>

        <section className="px-4 py-3">
          <h3 className="mb-2 text-[13px] font-semibold">这次会导出</h3>
          {blocked ? (
            <p className="text-[13px] text-fg-muted">{blocked}</p>
          ) : (
            <dl className="grid grid-cols-[52px_minmax(0,1fr)] gap-x-2 gap-y-1 text-[12px]">
              <dt className="text-fg-subtle">片段</dt>
              <dd className="text-right text-fg">
                {ranges && ranges.length > 1 ? `${ranges.length} 段，按成片顺序拼接` : '1 段'}
              </dd>
              <dt className="text-fg-subtle">区间</dt>
              <dd className="text-right text-fg">
                <span className="tnum">{fmtTimeDec(start)}</span>
                {' – '}
                <span className="tnum">{fmtTimeDec(end)}</span>
              </dd>
              <dt className="text-fg-subtle">画面</dt>
              <dd className="text-right text-fg">
                {format === 'mp4' ? `${ASPECT_LABELS[clip.aspect]}，` : ''}
                <span className="tnum">{speed.toFixed(1)}×</span>
                {format === 'mp4' ? `，淡入淡出 ${clip.fadeIn ?? 0} 秒 / ${clip.fadeOut ?? 0} 秒` : ''}
              </dd>
              {!isText(format) && (
                <>
                  <dt className="text-fg-subtle">声音</dt>
                  <dd className="text-right text-fg">
                    {!hasAudio
                      ? '无音轨'
                      : volume === 0
                        ? '0%（有音轨，将输出静音音频文件）'
                        : `导出音量 ${Math.round(volume * 100)}%`}
                  </dd>
                </>
              )}
              {format === 'mp4' && (
                <>
                  <dt className="text-fg-subtle">字幕</dt>
                  <dd className="text-right text-fg">
                    {subtitles.length > 0
                      ? `烧录 ${(ranges ? mapCuesToRanges(subtitles, ranges, speed) : mapSegmentsToClip(subtitles, start, end, speed)).length} 条${ranges && ranges.length > 1 ? '，跟着片段走' : ''}`
                      : '无字幕（不烧录）'}
                  </dd>
                  <dt className="text-fg-subtle">质量</dt>
                  <dd className="text-right text-fg">{QUALITY_LABEL[clip.quality ?? 'medium']}</dd>
                </>
              )}
              {isText(format) && (
                <>
                  <dt className="text-fg-subtle">范围</dt>
                  <dd className="text-right text-fg">{textScope === 'full' ? `原片全文 ${subtitles.length} 条` : `跟随剪辑，成片 ${outputDuration.toFixed(1)} 秒`}</dd>
                </>
              )}
            </dl>
          )}
        </section>
        <LosslessExportSlot
          applicable={!isText(format) && (format === 'mp4' ? hasVideo : !!sourcePath && !media?.videoCodec && hasAudio)}
          blockedReason={
            speed !== 1 || clip.aspect !== 'origin' || volume !== 1
              ? '已设置倍速、画幅或音量，这些必须重新编码，无损模式不可用。'
              : null
          }
          enabled={lossless}
          onChange={setLossless}
          smart={smart}
          onSmartChange={setSmart}
          sourcePath={sourcePath}
          clip={clip}
          ranges={ranges}
        />
      </div>
      <footer className="border-t border-line px-4 py-3">
        <div className="flex gap-2">
          {isText(format) && (
            <Button variant="secondary" icon={<Copy size={14} aria-hidden />} disabled={!!textReason || exporting} onClick={() => void onExportText(format, textScope, true)}>
              复制
            </Button>
          )}
          <Button
            variant="primary"
            className="h-[34px] w-full"
            disabled={!!blocked || exporting || (format === 'mp4' && !hasVideo) || (!isText(format) && format !== 'mp4' && !hasAudio)}
            loading={exporting}
            onClick={() => {
              if (format === 'mp4') void onExportMedia('video', 'mp4', useLossless, useLossless && smart);
              else if (!isText(format)) void onExportMedia('audio', format, useLossless, useLossless && smart);
              else void onExportText(format, textScope, false);
            }}
          >
            {exportLabel}
          </Button>
        </div>
        <div className="mt-2 flex items-center gap-2 text-[12px] text-fg-subtle">
          <span className="min-w-0 flex-1 truncate" title={outputDir || '下载/ClipScribe'}>
            {outputDir || '下载/ClipScribe'}
          </span>
          {onChangeDir && (
            <button type="button" className="shrink-0 text-fg-muted hover:text-fg" onClick={onChangeDir}>
              更改
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}
