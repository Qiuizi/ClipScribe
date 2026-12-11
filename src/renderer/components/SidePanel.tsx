/**
 * 左栏：素材、字幕、链接。
 */
import type { ReactNode } from 'react';
import { FileClock, Film, FolderOpen, Link2, Subtitles } from 'lucide-react';
import { PROJECT_EXT } from '@shared/project';
import type { RecentProjectDto } from '@shared/ipc';
import { Button, Tabs } from './ui';

export function SidePanel({
  tab,
  onTab,
  subtitleCount,
  onOpenFile,
  recentProjects,
  autosaved,
  onOpenProject,
  onRestore,
  link,
  subtitles,
  localOnly = false,
}: {
  tab: 'media' | 'sub' | 'link';
  onTab: (tab: 'media' | 'sub' | 'link') => void;
  subtitleCount: number;
  onOpenFile: () => void;
  recentProjects: RecentProjectDto[];
  autosaved: { text: string; savedAt: number } | null;
  onOpenProject: (path?: string) => void;
  onRestore: () => void;
  link: ReactNode;
  subtitles: ReactNode;
  localOnly?: boolean;
}) {
  return (
    <aside data-testid="side-panel" className="flex min-h-0 min-w-0 flex-col border-r border-line bg-surface">
      <Tabs
        label="素材栏"
        value={tab}
        onChange={onTab}
        tabs={[
          { value: 'media', label: '素材', icon: <Film size={15} aria-hidden /> },
          { value: 'sub', label: '字幕', count: subtitleCount, icon: <Subtitles size={15} aria-hidden /> },
          ...(!localOnly ? [{ value: 'link' as const, label: '链接', icon: <Link2 size={15} aria-hidden /> }] : []),
        ]}
      />
      <div className={tab === 'media' ? 'min-h-0 flex-1 overflow-y-auto' : 'hidden'} role="tabpanel">
        <div className="border-b border-line px-4 py-3">
          <Button variant="primary" className="w-full" icon={<FolderOpen size={15} aria-hidden />} onClick={onOpenFile}>
            打开音视频文件
          </Button>
          <p className="mt-2 text-[12px] leading-relaxed text-fg-subtle">也可以把文件拖进窗口。松开即可导入。</p>
        </div>
        <ol className="grid gap-3 border-b border-line px-4 py-3 text-[13px]">
          {[
            ['1', '导入', localOnly ? '拖进窗口或打开本地音视频' : '拖进窗口、打开文件，或粘贴视频链接和分享文案'],
            ['2', '选段', '在下方时间轴拖动两端手柄，或在播放头处按 I / O'],
            ['3', '导出', '点右上角「导出」，选视频、音频或文字'],
          ].map(([n, title, desc]) => (
            <li key={n}>
              <span className="tnum font-semibold text-accent">{n}</span>
              <h3 className="ml-2 inline font-semibold">{title}</h3>
              <p className="mt-1 text-[12px] leading-relaxed text-fg-subtle">{desc}</p>
            </li>
          ))}
        </ol>
        <div className="px-4 py-3" data-testid="recent-projects">
          <div className="mb-2 flex items-center gap-1.5 text-[12px] text-fg-subtle">
            <FileClock size={13} aria-hidden />
            最近项目
          </div>
          {autosaved && (
            <button
              type="button"
              className="mb-2 w-full rounded-md border border-accent-line px-3 py-1.5 text-left text-[13px] whitespace-nowrap hover:bg-surface-2"
              onClick={onRestore}
              title={'自动保存于 ' + new Date(autosaved.savedAt).toLocaleString()}
            >
              恢复上次未保存的编辑
            </button>
          )}
          <div className="flex flex-col gap-1.5">
            {recentProjects.map((r) => (
              <button
                key={r.path}
                type="button"
                className="truncate rounded-md border border-line px-3 py-1.5 text-left text-[13px] text-fg-muted hover:bg-surface-2 hover:text-fg"
                title={r.path}
                onClick={() => onOpenProject(r.path)}
              >
                {r.name}.{PROJECT_EXT}
              </button>
            ))}
            {recentProjects.length === 0 && !autosaved && <p className="text-[12px] text-fg-subtle">还没有保存过的项目</p>}
          </div>
        </div>
        <p className="px-4 pb-4 text-[12px] leading-relaxed text-fg-subtle">
          <b className="mr-1 font-medium text-fg-muted">视频</b>MP4 MOV M4V WebM MKV AVI
          <br />
          <b className="mr-1 font-medium text-fg-muted">音频</b>MP3 M4A WAV FLAC OGG Opus AAC WMA AIFF
          <br />
          <b className="mr-1 font-medium text-fg-muted">字幕</b>SRT
        </p>
      </div>
      <div className={tab === 'sub' ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : 'hidden'} role="tabpanel">
        {subtitles}
      </div>
      <div className={tab === 'link' ? 'min-h-0 flex-1 overflow-y-auto' : 'hidden'} role="tabpanel">
        <div className="px-4 py-3">{link}</div>
      </div>
    </aside>
  );
}
