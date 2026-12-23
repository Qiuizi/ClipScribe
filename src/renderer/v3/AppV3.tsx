import { useEffect } from 'react';
import { LoaderCircle } from 'lucide-react';
import { TICKS_PER_SECOND, exportBounds, type TaskInfo } from './types';
import { useEditor } from './store';
import { listenEvent } from './api';
import { LeftRail, TopBar, Welcome } from './components/Shell';
import { ScriptWorkspace } from './components/ScriptWorkspace';
import { StageWorkspace } from './components/StageWorkspace';
import { RightPanel } from './components/RightPanel';
import { MediaView, VersionsView } from './components/ExtraViews';
import { ToastHost } from './components/ui';
import { ExportModal, SettingsModal, ShortcutsModal } from './components/Modals';
import { HighlightsModal } from './components/HighlightsModal';
import type { SetupProgress } from './types';

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

export function AppV3() {
  const booted = useEditor((s) => s.booted);
  const loading = useEditor((s) => s.loading);
  const snapshot = useEditor((s) => s.snapshot);
  const view = useEditor((s) => s.view);
  const playing = useEditor((s) => s.playing);
  const leftRailOpen = useEditor((s) => s.leftRailOpen);
  const boot = useEditor((s) => s.boot);
  const handleTaskEvent = useEditor((s) => s.handleTaskEvent);
  const handleProjectEvent = useEditor((s) => s.handleProjectEvent);
  const handleMcpSessionEvent = useEditor((s) => s.handleMcpSessionEvent);

  useEffect(() => {
    void boot();
  }, [boot]);

  // 订阅 Rust 后端事件：任务进度、工程变化、外部 MCP 起草
  useEffect(() => {
    let disposed = false;
    const cleanups: Array<() => void> = [];
    (async () => {
      const offTask = await listenEvent<TaskInfo>('clipscribe://task', (task) => {
        useEditor.getState().handleTaskEvent(task);
      });
      const offProject = await listenEvent<{ projectId?: string; revision?: number; reason?: string }>(
        'clipscribe://project-changed',
        (payload) => useEditor.getState().handleProjectEvent(payload),
      );
      const offMcp = await listenEvent<{ sessionId?: string; projectId?: string; command?: string }>(
        'clipscribe://mcp-session',
        (payload) => void useEditor.getState().handleMcpSessionEvent(payload),
      );
      const offDrop = await listenEvent<string>('clipscribe-drop', (path) => {
        if (typeof path === 'string' && path) void useEditor.getState().importFromDrop(path);
      });
      const offSetup = await listenEvent<SetupProgress>('clipscribe://setup-progress', (payload) => {
        useEditor.getState().handleSetupProgress(payload);
      });
      if (disposed) {
        offTask();
        offProject();
        offMcp();
        offDrop();
        offSetup();
      } else {
        cleanups.push(offTask, offProject, offMcp, offDrop, offSetup);
      }
    })();
    return () => {
      disposed = true;
      for (const off of cleanups) off();
    };
  }, [handleTaskEvent, handleProjectEvent, handleMcpSessionEvent]);

  // 预览播放时钟：以时间线 tick 为唯一时钟，避免 video 与时间线漂移
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const delta = Math.min(120, now - last);
      last = now;
      const state = useEditor.getState();
      const proj = state.snapshot?.project;
      if (!state.playing || !proj) return;
      const { inTick, outTick } = exportBounds(proj);
      const total = proj.timelineDurationTick;
      const end = outTick > inTick ? outTick : total;
      const next = state.currentTick + (delta / 1000) * TICKS_PER_SECOND;
      if (next >= end) {
        state.setTick(end);
        state.setPlaying(false);
        return;
      }
      state.setTick(next);
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [playing]);

  // 全局快捷键
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const state = useEditor.getState();
      if (event.key === 'Escape') {
        if (state.shortcutsOpen) state.setShortcutsOpen(false);
        else if (state.exportOpen) state.setExportOpen(false);
        else if (state.highlightOpen) state.setHighlightOpen(false);
        else if (state.settingsOpen) state.setSettingsOpen(false);
        else if (state.leftRailOpen) state.toggleLeftRail();
        else if (state.playing) state.setPlaying(false);
        return;
      }
      if (isTypingTarget(event.target)) return;
      const mod = event.ctrlKey || event.metaKey;
      if (mod && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void state.saveProject(false);
        return;
      }
      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) void state.redo();
        else void state.undo();
        return;
      }
      if (mod && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        void state.redo();
        return;
      }
      if (mod || event.altKey) return;
      if (event.key === ' ' && state.snapshot) {
        event.preventDefault();
        state.togglePlay();
      } else if (event.key === '1' && state.snapshot) {
        state.setView('script');
      } else if (event.key === '2' && state.snapshot) {
        state.setView('stage');
      } else if (event.key === '?') {
        state.setShortcutsOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div className={`cs-app view-${view} ${snapshot ? 'has-project' : 'is-welcome'}`}>
      <LeftRail />
      {leftRailOpen ? <div className="cs-rail-backdrop" onClick={() => useEditor.getState().toggleLeftRail()} /> : null}

      <div className="cs-shell">
        <TopBar onOpenSettings={() => useEditor.getState().setSettingsOpen(true, 'ai')} />
        {loading ? (
          <div className="cs-loading-bar" role="progressbar" aria-label="正在载入">
            <span />
          </div>
        ) : null}

        <div className="cs-main">
          {!booted && !snapshot ? (
            <div className="cs-splash">
              <span className="cs-brand-mark is-large">C</span>
              <LoaderCircle size={18} className="cs-spin" />
              <p>正在打开 ClipScribe…</p>
            </div>
          ) : !snapshot ? (
            <Welcome />
          ) : view === 'script' ? (
            <div className="cs-workspace is-script">
              <ScriptWorkspace />
              <RightPanel variant="script" />
            </div>
          ) : view === 'stage' ? (
            <div className="cs-workspace is-stage">
              <StageWorkspace />
              <RightPanel variant="stage" />
            </div>
          ) : view === 'media' ? (
            <MediaView />
          ) : (
            <VersionsView />
          )}
        </div>
      </div>

      <SettingsModal />
      <ExportModal />
      <HighlightsModal />
      <ShortcutsModal />
      <ToastHost />
    </div>
  );
}