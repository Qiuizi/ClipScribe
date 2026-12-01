/**
 * 视频信息卡 —— 解析结果展示
 */
import { Download, Heart, MessageCircle, Share2, Star, User } from 'lucide-react';
import { Badge, Button } from './ui';
import type { VideoDetailDto } from '@shared/ipc';

function fmtCount(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}w`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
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
    <div className="panel overflow-hidden">
      <div className="flex gap-3.5 p-3.5">
        {detail.cover && (
          <img
            src={detail.cover}
            alt=""
            className="h-[104px] w-[58px] shrink-0 rounded-lg border border-border object-cover"
          />
        )}

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <p className="line-clamp-2 text-[13px] leading-relaxed text-fg">{detail.desc || '(无描述)'}</p>

          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11px] text-fg-subtle">
            <span className="inline-flex items-center gap-1.5">
              <User size={12} />
              {detail.author || '未知作者'}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Heart size={12} />
              {fmtCount(detail.stats.likes)}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <MessageCircle size={12} />
              {fmtCount(detail.stats.comments)}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Star size={12} />
              {fmtCount(detail.stats.collects)}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Share2 size={12} />
              {fmtCount(detail.stats.shares)}
            </span>
            <span className="font-mono">{fmtDuration(detail.duration)}</span>
          </div>

          {qualities.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {qualities.slice(0, 5).map((q) => (
                <Badge key={q} tone="neutral">
                  {q.replace(/normal_/, '')}
                </Badge>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border bg-surface-2/40 px-3.5 py-2.5">
        <span className="font-mono text-[11px] text-fg-subtle">ID {detail.awemeId}</span>
        <Button
          variant={downloaded ? 'secondary' : 'primary'}
          onClick={onDownload}
          loading={downloading}
          disabled={downloaded}
          icon={<Download size={14} />}
        >
          {downloaded ? '已下载' : '下载原片'}
        </Button>
      </div>
    </div>
  );
}
