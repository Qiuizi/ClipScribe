/**
 * 统一导出对话框 —— 视频 (MP4) / 音频 (MP3, M4A, WAV) / 文本 (TXT, SRT, Markdown, AI Markdown)
 */
import { useEffect, useState } from 'react';
import { Copy, FileText, Film, Music, Save, X } from 'lucide-react';
import { mapSegmentsToClip } from '@shared/exportFormat';
import { mapCuesToRanges, rangesDuration } from '@shared/edit';
import type {
  AudioExportPreset,
  ClipOptionsDto,
  ExportCategory,
  MediaExportPreset,
  MediaInfoDto,
  SubtitleCueDto,
  TextExportScope,
  TranscriptFormat,
} from '@shared/ipc';
import { clampClipRange } from '../store';
import { Badge, Button, SegmentedControl } from './ui';
import { fmtTimeDec } from './VideoPlayer';

const AUDIO_FORMATS: { value: AudioExportPreset; label: string; desc: string }[] = [
  { value: 'mp3', label: 'MP3 (.mp3)', desc: 'MP3 通用音频，兼容性最好' },
  { value: 'm4a', label: 'M4A (.m4a)', desc: 'AAC 编码，体积小、音质均衡' },
  { value: 'wav', label: 'WAV (.wav)', desc: '16 位 PCM 无损波形，适合二次剪辑' },
];

const TEXT_FORMATS: { value: TranscriptFormat; label: string; ext: string }[] = [
  { value: 'txt', label: 'TXT 纯文本', ext: '.txt' },
  { value: 'srt', label: 'SRT 字幕', ext: '.srt' },
  { value: 'markdown', label: 'Markdown', ext: '.md' },
  { value: 'aiMarkdown', label: 'AI Markdown', ext: '.ai.md' },
];

const ASPECT_LABELS: Record<ClipOptionsDto['aspect'], string> = {
  origin: '原始比例',
  vertical: '竖屏 9:16',
  horizontal: '横屏 16:9',
  square: '方形 1:1',
};

export function ExportDialog({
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
  /** 多片段时按顺序拼接的区间（已和入点/出点求交）；单段时不传 */
  ranges?: { start: number; end: number }[];
  subtitles: SubtitleCueDto[];
  exporting: boolean;
  onExportMedia: (category: 'video' | 'audio', preset: MediaExportPreset) => Promise<void>;
  onExportText: (format: TranscriptFormat, scope: TextExportScope, copyOnly?: boolean) => Promise<void>;
}) {
  const [tab, setTab] = useState<ExportCategory>(initialTab);
  const [audioPreset, setAudioPreset] = useState<AudioExportPreset>('mp3');
  const [textFormat, setTextFormat] = useState<TranscriptFormat>(initialTextFormat ?? 'srt');
  const [textScope, setTextScope] = useState<TextExportScope>('full');

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setAudioPreset('mp3');
    if (initialTextFormat) setTextFormat(initialTextFormat);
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

  const videoDisabledReason = !sourcePath ? '请先导入音视频素材' : !media?.videoCodec ? '素材没有视频轨' : null;
  const audioDisabledReason = !sourcePath ? '请先导入音视频素材' : !media?.hasAudio ? '素材没有音轨' : null;
  const textDisabledReason = !hasTranscript ? '先转写或导入 SRT' : null;

  const { start, end } = clampClipRange(clip.start, clip.end, duration);
  const speed = clip.speed ?? 1;
  const volume = clip.volume ?? 1;
  const selectedDuration = ranges ? rangesDuration(ranges) : Math.max(0, end - start);
  const outputDuration = speed > 0 ? selectedDuration / speed : selectedDuration;
  const mapClip = (cues: SubtitleCueDto[]) => (ranges ? mapCuesToRanges(cues, ranges, speed) : mapSegmentsToClip(cues, start, end, speed));

  const scopedCues = textScope === 'clip' ? mapClip(subtitles) : subtitles;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="导出"
    >
      <div className="fade-up flex max-h-[88vh] w-full max-w-[540px] flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl">
        <header className="flex items-center justify-between border-b border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <h2 className="text-[13px] font-semibold">导出</h2>
            <Badge tone="neutral">UTF-8 / FFmpeg</Badge>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-fg-subtle transition-colors hover:bg-surface-3 hover:text-fg"
            aria-label="关闭导出弹窗"
          >
            <X size={16} />
          </button>
        </header>

        <div className="border-b border-border px-4 py-2.5">
          <div className="grid grid-cols-3 gap-1.5" role="tablist" aria-label="导出类别">
            {[
              { key: 'video' as const, label: '视频', icon: <Film size={13} />, disabled: !!videoDisabledReason },
              { key: 'audio' as const, label: '音频', icon: <Music size={13} />, disabled: !!audioDisabledReason },
              { key: 'text' as const, label: '文本', icon: <FileText size={13} />, disabled: !!textDisabledReason },
            ].map((item) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={tab === item.key}
                onClick={() => setTab(item.key)}
                className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-md text-xs whitespace-nowrap ${
                  tab === item.key
                    ? 'border border-brand/40 bg-brand/15 text-fg'
                    : 'border border-border bg-surface-2 text-fg-muted hover:text-fg'
                } ${item.disabled ? 'opacity-65' : ''}`}
              >
                {item.icon}
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {tab === 'video' && (
            <>
              {videoDisabledReason ? (
                <div className="rounded-xl border border-warn/30 bg-warn/8 p-3.5 text-[12px] text-warn">
                  {videoDisabledReason}
                </div>
              ) : (
                <>
                  <div className="rounded-xl border border-border bg-surface-2 p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] font-medium text-fg">MP4 (.mp4)</span>
                      <Badge tone="brand">
                        H.264{media?.hasAudio ? ' + AAC' : '（无音轨，仅视频）'}
                      </Badge>
                    </div>
                    <p className="mt-1 text-[11px] text-fg-subtle">
                      应用当前裁剪选区、画幅、速度、导出音量、淡入淡出与字幕烧录设置。
                    </p>
                  </div>

                  <div className="space-y-1.5 rounded-xl border border-border bg-bg/50 p-3 text-[12px] text-fg-muted">
                    <div className="flex justify-between">
                      <span className="text-fg-subtle">裁剪区间</span>
                      <span className="font-mono">
                        {fmtTimeDec(start)} → {fmtTimeDec(end)}（原选区 {selectedDuration.toFixed(1)}s）
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-fg-subtle">画幅与速度</span>
                      <span className="font-mono">
                        {ASPECT_LABELS[clip.aspect]} · {speed}× · 预计成片 {outputDuration.toFixed(1)}s
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-fg-subtle">音轨与音量</span>
                      <span>
                        {!media?.hasAudio
                          ? '源素材无音轨（导出仅含视频轨）'
                          : volume === 0
                            ? '导出音量 0%（输出静音 AAC 音轨）'
                            : `导出音量 ${Math.round(volume * 100)}%`}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-fg-subtle">字幕烧录</span>
                      <span>
                        {subtitles.length > 0
                          ? `将按${ranges ? ` ${ranges.length} 个片段` : '选区'}与 ${speed}× 倍速烧录 ${mapClip(subtitles).length} 条字幕`
                          : '无字幕（不烧录）'}
                      </span>
                    </div>
                  </div>
                </>
              )}
            </>
          )}

          {tab === 'audio' && (
            <>
              {audioDisabledReason ? (
                <div className="rounded-xl border border-warn/30 bg-warn/8 p-3.5 text-[12px] text-warn">
                  {audioDisabledReason}
                </div>
              ) : (
                <>
                  <div className="space-y-2">
                    <div className="text-[11px] font-medium uppercase tracking-wider text-fg-subtle">音频格式</div>
                    <div className="space-y-1.5">
                      {AUDIO_FORMATS.map((f) => (
                        <button
                          key={f.value}
                          type="button"
                          onClick={() => setAudioPreset(f.value)}
                          className={`flex w-full items-center justify-between rounded-xl border px-3 py-2.5 text-left transition-colors ${
                            audioPreset === f.value
                              ? 'border-brand bg-brand/12 text-fg'
                              : 'border-border bg-surface-2 text-fg-muted hover:border-border-strong'
                          }`}
                        >
                          <div>
                            <div className="text-[13px] font-medium">{f.label}</div>
                            <div className="text-[11px] text-fg-subtle">{f.desc}</div>
                          </div>
                          {audioPreset === f.value && <Badge tone="brand">已选</Badge>}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5 rounded-xl border border-border bg-bg/50 p-3 text-[12px] text-fg-muted">
                    <div className="flex justify-between">
                      <span className="text-fg-subtle">裁剪区间</span>
                      <span className="font-mono">
                        {fmtTimeDec(start)} → {fmtTimeDec(end)}（原选区 {selectedDuration.toFixed(1)}s）
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-fg-subtle">速度与时长</span>
                      <span className="font-mono">
                        {speed}× · 预计音频 {outputDuration.toFixed(1)}s
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-fg-subtle">导出音量</span>
                      <span>
                        {volume === 0 ? '0%（有音轨，将输出静音音频文件）' : `${Math.round(volume * 100)}%`}
                      </span>
                    </div>
                  </div>
                </>
              )}
            </>
          )}

          {tab === 'text' && (
            <>
              {textDisabledReason ? (
                <div className="rounded-xl border border-warn/30 bg-warn/8 p-3.5 text-[12px] text-warn">
                  {textDisabledReason}
                </div>
              ) : (
                <>
                  <div className="space-y-2">
                    <div className="text-[11px] font-medium uppercase tracking-wider text-fg-subtle">文稿格式（UTF-8）</div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {TEXT_FORMATS.map((f) => (
                        <button
                          key={f.value}
                          type="button"
                          onClick={() => setTextFormat(f.value)}
                          className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left text-[12px] transition-colors ${
                            textFormat === f.value
                              ? 'border-brand bg-brand/12 text-fg'
                              : 'border-border bg-surface-2 text-fg-muted hover:border-border-strong'
                          }`}
                        >
                          <span>{f.label}</span>
                          <span className="font-mono text-[10px] text-fg-subtle">{f.ext}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="text-[11px] font-medium uppercase tracking-wider text-fg-subtle">时间范围</div>
                    <SegmentedControl
                      value={textScope}
                      onChange={setTextScope}
                      options={[
                        { value: 'full', label: '原片全文' },
                        { value: 'clip', label: '跟随剪辑选区' },
                      ]}
                    />
                    <p className="text-[11px] text-fg-subtle">
                      {textScope === 'full'
                        ? `保留原片完整时间轴，共 ${subtitles.length} 条字幕（时长 ${duration.toFixed(1)} 秒）。`
                        : ranges
                          ? `按 ${ranges.length} 个片段的拼接顺序与 ${speed}× 倍速映射时间轴（共 ${scopedCues.length} 条 · 成片时长 ${outputDuration.toFixed(1)} 秒）。`
                          : `按当前选区 [${fmtTimeDec(start)}, ${fmtTimeDec(end)}] 与 ${speed}× 倍速映射时间轴（共 ${scopedCues.length} 条 · 成片时长 ${outputDuration.toFixed(1)} 秒）。`}
                    </p>
                  </div>
                </>
              )}
            </>
          )}
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-border bg-surface-2/40 px-4 py-3">
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          {tab === 'video' && (
            <Button
              variant="primary"
              icon={<Save size={14} />}
              disabled={!hasVideo || exporting}
              loading={exporting}
              onClick={() => void onExportMedia('video', 'mp4')}
            >
              导出 MP4…
            </Button>
          )}
          {tab === 'audio' && (
            <Button
              variant="primary"
              icon={<Save size={14} />}
              disabled={!hasAudio || exporting}
              loading={exporting}
              onClick={() => void onExportMedia('audio', audioPreset)}
            >
              导出 {audioPreset.toUpperCase()}…
            </Button>
          )}
          {tab === 'text' && (
            <>
              <Button
                variant="secondary"
                icon={<Copy size={14} />}
                disabled={!hasTranscript}
                onClick={() => void onExportText(textFormat, textScope, true)}
              >
                复制
              </Button>
              <Button
                variant="primary"
                icon={<Save size={14} />}
                disabled={!hasTranscript}
                onClick={() => void onExportText(textFormat, textScope, false)}
              >
                导出文稿…
              </Button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
