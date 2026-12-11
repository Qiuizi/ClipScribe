/**
 * 右栏：剪辑、字幕样式、AI 助手、导出。
 */
import type { ReactNode } from 'react';
import { Tabs } from './ui';

export function Inspector({
  tab,
  onTab,
  clip,
  style,
  ai,
  exportPanel,
  localOnly = false,
}: {
  tab: 'clip' | 'style' | 'ai' | 'export';
  onTab: (tab: 'clip' | 'style' | 'ai' | 'export') => void;
  clip: ReactNode;
  style: ReactNode;
  ai: ReactNode;
  exportPanel: ReactNode;
  localOnly?: boolean;
}) {
  return (
    <aside className="flex min-h-0 min-w-0 flex-col border-l border-line bg-surface">
      <Tabs
        label="侧栏"
        value={tab}
        onChange={onTab}
        tabs={[
          { value: 'clip', label: '剪辑' },
          { value: 'style', label: '字幕样式' },
          ...(!localOnly ? [{ value: 'ai' as const, label: 'AI 助手' }] : []),
          { value: 'export', label: '导出' },
        ]}
      />
      <div className={tab === 'clip' ? 'min-h-0 flex-1 overflow-hidden' : 'hidden'} role="tabpanel">
        {clip}
      </div>
      <div className={tab === 'style' ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : 'hidden'} role="tabpanel">
        {style}
      </div>
      <div className={tab === 'ai' ? 'min-h-0 flex-1 overflow-y-auto' : 'hidden'} role="tabpanel">
        {ai}
      </div>
      <div className={tab === 'export' ? 'min-h-0 flex-1 overflow-hidden' : 'hidden'} role="tabpanel">
        {exportPanel}
      </div>
    </aside>
  );
}
