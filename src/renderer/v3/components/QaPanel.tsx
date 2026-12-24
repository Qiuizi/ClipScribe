import { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  FilePlus2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { fmtTime, type RenderReport } from '../types';
import { gw } from '../api';
import { useEditor } from '../store';

const KIND_LABEL: Record<string, string> = {
  black_frame: '黑场',
  long_silence: '长静音',
  audio_clipping: '音频削波',
  loudness_deviation: '响度偏差',
  subtitle_overflow: '字幕溢出',
  empty_track: '空轨道',
  duration_mismatch: '时长偏差',
};

export function QaPanel() {
  const snapshot = useEditor((s) => s.snapshot);
  const lastExportPath = useEditor((s) => s.lastExportPath);
  const convertReportToDraft = useEditor((s) => s.convertReportToDraft);
  const notify = useEditor((s) => s.notify);
  const [report, setReport] = useState<RenderReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [draftBusy, setDraftBusy] = useState(false);
  const projectId = snapshot?.project.projectId ?? null;
  const revision = snapshot?.revision ?? 0;

  useEffect(() => {
    setReport(null);
    setBusy(false);
    setDraftBusy(false);
  }, [projectId, revision]);

  if (!snapshot || !projectId) return null;
  const project = snapshot.project;
  const isDemoProject = !lastExportPath;

  const runCheck = async () => {
    if (busy) return;
    setBusy(true);
    const payload: Record<string, unknown> = { projectId };
    if (lastExportPath) payload.mediaPath = lastExportPath;
    const res = await gw<RenderReport>('render.check', payload);
    setBusy(false);
    if (!res.ok) {
      notify('error', `审片失败：${res.error.message}${res.error.hint ? ` · ${res.error.hint}` : ''}`);
      return;
    }
    setReport(res.data);
  };

  const canDraft =
    Boolean(report) &&
    !report?.passed &&
    report!.issues.some(
      (issue) =>
        (issue.kind === 'audio_clipping' || issue.kind === 'loudness_deviation') &&
        issue.severity !== 'info',
    ) &&
    !project.settings.loudnessNormalize;

  const makeDraft = async () => {
    if (!report || draftBusy) return;
    setDraftBusy(true);
    await convertReportToDraft(report);
    setDraftBusy(false);
  };

  return (
    <section
      className="cs-qa-card"
      aria-label="审片自检"
      data-qa-state={report ? (report.passed ? 'passed' : 'issues') : busy ? 'checking' : 'idle'}
    >
      <div className="cs-qa-head">
        <span className="cs-qa-title">
          <ShieldCheck size={15} />
          <strong>审片自检</strong>
        </span>
        <button type="button" className="cs-qa-run" onClick={() => void runCheck()} disabled={busy}>
          <RefreshCw size={12} className={busy ? 'is-spinning' : ''} />
          {busy ? '审片中…' : report ? '重新审片' : '运行审片自检'}
        </button>
      </div>

      {!report && !busy ? (
        <p className="cs-qa-sub">
          检查黑场、长静音、削波、响度、字幕溢出与空轨
          {lastExportPath ? ' · 将检查刚导出的成片' : isDemoProject ? ' · 静态检查' : ''}
        </p>
      ) : null}
      {busy && !report ? <div className="cs-qa-loading">正在检查画面与声音…</div> : null}

      {report ? (
        <div className="cs-qa-result">
          <div className={`cs-qa-status ${report.passed ? 'is-pass' : 'is-issues'}`}>
            {report.passed ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
            <div>
              <strong>{report.passed ? '审片通过' : `发现 ${report.issues.length} 项可改进点`}</strong>
              <small>{report.summary}</small>
            </div>
          </div>

          {report.issues.length > 0 ? (
            <ul className="cs-qa-issues">
              {report.issues.map((issue, index) => (
                <li
                  key={`${issue.kind}-${issue.startTick ?? 'x'}-${index}`}
                  className={`cs-qa-issue is-${issue.severity}`}
                  data-qa-kind={issue.kind}
                >
                  {issue.severity === 'error' ? <AlertCircle size={14} /> : <AlertTriangle size={14} />}
                  <div>
                    <p>
                      <em>{KIND_LABEL[issue.kind] ?? issue.kind}</em>
                      {issue.message}
                      {issue.startTick != null && issue.endTick != null ? (
                        <span className="cs-qa-time">
                          {fmtTime(issue.startTick, true)}–{fmtTime(issue.endTick, true)}
                        </span>
                      ) : null}
                    </p>
                    <small>{issue.suggestion}</small>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}

          <div className="cs-qa-media">
            {report.mediaPath
              ? `已检查成片：${report.mediaPath.split(/[\\/]/).pop()}`
              : '仅工程检查 · 导出后再次运行可检查成片音画'}
          </div>

          {canDraft ? (
            <div className="cs-qa-actions">
              <button
                type="button"
                className="cs-qa-primary"
                onClick={() => void makeDraft()}
                disabled={draftBusy}
              >
                <FilePlus2 size={13} />
                {draftBusy ? '生成中…' : '转为变更单'}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}