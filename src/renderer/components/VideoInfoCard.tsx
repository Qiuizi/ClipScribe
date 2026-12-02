/**
 * 抖音作品信息。放在「AI 助手」页顶部，和下载原片一起。
 */
import { Download, Heart, MessageCircle, Share2, Star, User } from 'lucide-react';
import { Button } from './ui';
import type { VideoDetailDto } from '@shared/ipc';

function fmtCount(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}千`;
  return String(n);
}

function fmtDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function VideoInfoCard({
  detail,
  onDownload,
  downloading,
  downloaded,
}: {
  detail: VideoDetailDto;
  onDownload: () => void;
  downloading: boolean;
  downloaded: boolean;
}) {
  const qualities = [...new Set(detail.candidates.map((c) => c.quality).filter(Boolean))];

  return (
    <div className="border-b border-line px-4 py-3.5">
      <div className="flex gap-3">
        {detail.cover && <img src={detail.cover} alt="" className="h-[88px] w-[50px] shrink-0 rounded-md object-cover" />}
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-[13px] leading-relaxed text-fg">{detail.desc || '（无描述）'}</p>
          <p className="mt-1.5 text-[12.5px] font-medium text-fg">{detail.author || '未知作者'}</p>
        </div>
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-fg-subtle">
        <span className="inline-flex items-center gap-1">
          <User size={12} aria-hidden />
          {detail.author || '未知作者'}
        </span>
        <span className="inline-flex items-center gap-1">
          <Heart size={12} aria-hidden />
          {fmtCount(detail.stats.likes)}
        </span>
        <span className="inline-flex items-center gap-1">
          <MessageCircle size={12} aria-hidden />
          {fmtCount(detail.stats.comments)}
        </span>
        <span className="inline-flex items-center gap-1">
          <Star size={12} aria-hidden />
          {fmtCount(detail.stats.collects)}
        </span>
        <span className="inline-flex items-center gap-1">
          <Share2 size={12} aria-hidden />
          {fmtCount(detail.stats.shares)}
        </span>
        <span className="tnum">{fmtDuration(detail.duration)}</span>
      </div>
      {qualities.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {qualities.slice(0, 5).map((q) => (
            <span key={q} className="rounded bg-surface-3 px-1.5 py-0.5 text-[11px] text-fg-muted">
              {q.replace(/normal_/, '')}
            </span>
          ))}
        </div>
      )}
      <div className="mt-3 flex items-center justify-between gap-2">
        <span className="tnum text-[11.5px] text-fg-subtle">ID {detail.awemeId}</span>
        <Button variant={downloaded ? 'quiet' : 'primary'} size="sm" onClick={onDownload} loading={downloading} disabled={downloaded} icon={<Download size={14} aria-hidden />}>
          {downloaded ? '已下载' : '下载原片'}
        </Button>
      </div>
    </div>
  );
}
