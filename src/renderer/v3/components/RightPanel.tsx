import {
  Bot,
  ClipboardCheck,
  Download,
  MonitorPlay,
  SlidersHorizontal,
} from 'lucide-react';
import { exportDuration, fmtTime } from '../types';
import { useEditor, type RightTab } from '../store';
import { PreviewPane } from './PreviewPane';
import { QaPanel } from './QaPanel';
import { Inspector } from './Inspector';
import { AiChatPanel, ChangesPanel } from './AiPanels';

export function RightPanel({ variant = 'script' }: { variant?: 'script' | 'stage' }) {
  const snapshot = useEditor((s) => s.snapshot);
  const rightTab = useEditor((s) => s.rightTab);
  const setRightTab = useEditor((s) => s.setRightTab);
  const pendingCount = useEditor((s) => s.pendingEdits.length);
  const setExportOpen = useEditor((s) => s.setExportOpen);

  if (!snapshot) return null;
  const project = snapshot.project;
  const isStage = variant === 'stage';

  const tabs: Array<{ id: RightTab; label: string; icon: typeof MonitorPlay; badge?: number }> = isStage
    ? [
        { id: 'ai', label: 'AI 搭档', icon: Bot },
        { id: 'changes', label: '变更单', icon: ClipboardCheck, badge: pendingCount },
        { id: 'preview', label: '画面', icon: SlidersHorizontal },
      ]
    : [
        { id: 'preview', label: '预览', icon: MonitorPlay },
        { id: 'ai', label: 'AI 搭档', icon: Bot },
        { id: 'changes', label: '变更单', icon: ClipboardCheck, badge: pendingCount },
      ];

  return (
    <aside className={`cs-right-panel ${isStage ? 'is-stage' : ''}`} aria-label={isStage ? '副驾面板' : '预览与 AI 面板'}>
      <div className="cs-right-tabs" role="tablist">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={rightTab === tab.id}
              className={rightTab === tab.id ? 'is-active' : ''}
              onClick={() => setRightTab(tab.id)}
            >
              <Icon size={15} />
              <span>{tab.label}</span>
              {tab.badge ? <i className="cs-tab-count">{tab.badge}</i> : null}
            </button>
          );
        })}
      </div>

      <div className="cs-right-body">
        {rightTab === 'preview' ? (
          isStage ? (
            <>
              <div className="cs-panel-heading">
                <strong>检查器</strong>
                <small>调整画幅、字幕样式与片段速度 / 音量</small>
              </div>
              <QaPanel />
              <Inspector project={project} />
            </>
          ) : (
            <div className="cs-right-preview-wrap">
              <PreviewPane />
              <QaPanel />
              <Inspector project={project} />
            </div>
          )
        ) : null}

        {rightTab === 'ai' ? <AiChatPanel /> : null}
        {rightTab === 'changes' ? <ChangesPanel /> : null}
      </div>

      {!isStage ? (
        <div className="cs-right-export">
          <div>
            <span>成片时长</span>
            <strong>{fmtTime(exportDuration(project), true)}</strong>
          </div>
          <button type="button" className="cs-primary-btn" onClick={() => setExportOpen(true)} disabled={project.timelineDurationTick <= 0}>
            <Download size={15} />
            导出成片
          </button>
        </div>
      ) : null}
    </aside>
  );
}