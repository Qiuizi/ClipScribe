/**
 * 粘贴链接：空状态和标题栏「粘贴链接」弹层共用。
 * 哔哩哔哩、YouTube、抖音等链接都由 yt-dlp 下载到本机，下载完直接进入剪辑。
 */
import { useMemo, useState, type Ref } from 'react';
import { ClipboardPaste, KeyRound, Link2, X } from 'lucide-react';
import { extractMediaLink, platformLabel } from '@shared/mediaLink';
import type { LinkCookiesSettings } from '@shared/ipc';
import { SegmentedControl, Select } from './ui';

export function LinkField({
  value,
  onChange,
  onSubmit,
  onCancel,
  loading,
  stageLabel,
  progress,
  onPasteFromClipboard,
  autoFocus,
  cookies,
  onCookiesChange,
  onPickCookiesFile,
  inputRef,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  onCancel?: () => void;
  loading: boolean;
  stageLabel?: string | null;
  /** 0-100，未知时为 null */
  progress?: number | null;
  onPasteFromClipboard: () => void;
  autoFocus?: boolean;
  cookies?: LinkCookiesSettings;
  onCookiesChange?: (next: LinkCookiesSettings) => void;
  onPickCookiesFile?: () => void;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const [focused, setFocused] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const detected = useMemo(() => extractMediaLink(value), [value]);
  const chip = detected ? (detected.platform === 'other' ? detected.host.replace(/^www\./, '') : platformLabel(detected.platform)) : null;
  const cookieMode = cookies?.mode ?? 'none';

  return (
    <div>
      <div
        className={`relative flex h-10 items-center gap-2 overflow-hidden rounded-md bg-surface-2 pr-1 pl-3 shadow-[inset_0_0_0_1px_var(--line-strong)] ${
          focused ? 'shadow-[inset_0_0_0_1px_var(--accent),0_0_0_3px_var(--accent-soft)]' : ''
        }`}
      >
        <Link2 size={16} className={focused ? 'text-accent' : 'text-fg-subtle'} aria-hidden />
        <input
          ref={inputRef}
          value={value}
          autoFocus={autoFocus}
          aria-label="视频链接"
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !loading) onSubmit();
          }}
          placeholder="粘贴视频链接或分享文案（B站、YouTube、抖音…）"
          className="min-w-0 flex-1 bg-transparent text-[13.5px] text-fg placeholder:text-fg-subtle focus:outline-none"
          spellCheck={false}
        />
        {!loading && chip && (
          <span data-testid="link-platform" className="max-w-[30%] shrink-0 truncate rounded bg-surface-3 px-2 py-0.5 text-[12px] text-fg-muted">
            {chip}
          </span>
        )}
        {!loading && (
          <button
            type="button"
            onClick={onPasteFromClipboard}
            title="从剪贴板粘贴"
            aria-label="从剪贴板粘贴"
            className="rounded p-1.5 text-fg-subtle hover:bg-surface-3 hover:text-fg"
          >
            <ClipboardPaste size={15} aria-hidden />
          </button>
        )}
        {loading && onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex h-[30px] shrink-0 items-center gap-1 rounded-md bg-surface-3 px-3 text-[13px] font-medium text-fg shadow-[inset_0_0_0_1px_var(--line)]"
          >
            <X size={13} aria-hidden />
            取消
          </button>
        ) : (
          <button
            type="button"
            onClick={onSubmit}
            disabled={loading}
            className="h-[30px] shrink-0 rounded-md bg-surface-3 px-3 text-[13px] font-medium text-fg shadow-[inset_0_0_0_1px_var(--line)] disabled:opacity-45"
          >
            导入
          </button>
        )}
        {loading && (
          <div className="absolute right-0 bottom-0 left-0 h-[2px] bg-transparent" aria-hidden>
            {progress != null ? (
              <div data-testid="link-progress" className="h-full bg-accent transition-[width] duration-200" style={{ width: `${Math.max(2, progress)}%` }} />
            ) : (
              <div className="link-indeterminate h-full w-1/3 bg-accent" />
            )}
          </div>
        )}
      </div>
      {loading && stageLabel && (
        <ol className="mt-3 grid gap-0.5" aria-label="导入进度">
          {[
            { label: '解析链接', active: /解析/.test(stageLabel) },
            { label: '下载原片', active: /下载/.test(stageLabel) },
            { label: '准备预览', active: /预览|打开/.test(stageLabel) },
          ].map((step, index, all) => {
            const done = all.findIndex((s) => s.active) > index;
            return (
              <li
                key={step.label}
                className={`grid h-7 grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-2 text-[13px] ${
                  step.active ? 'text-fg' : done ? 'text-fg-muted' : 'text-fg-subtle'
                }`}
              >
                <span
                  className={`grid h-4 w-4 place-items-center rounded-full ${
                    step.active ? 'shadow-[inset_0_0_0_1.5px_var(--accent)]' : 'shadow-[inset_0_0_0_1.5px_var(--line-strong)]'
                  }`}
                  aria-hidden
                >
                  {done ? <span className="text-ok">✓</span> : step.active ? <span className="h-1.5 w-1.5 rounded-full bg-accent" /> : null}
                </span>
                {step.active ? (
                  <span data-testid="link-stage">{stageLabel}</span>
                ) : (
                  <span>{step.label}</span>
                )}
                <span className="tnum text-[12px]">{step.active && progress != null ? `${Math.round(progress)}%` : '\u200b'}</span>
              </li>
            );
          })}
        </ol>
      )}
      <div className="mt-2 flex items-start justify-between gap-3 text-[12px] text-fg-subtle">
        <p>支持哔哩哔哩、YouTube、抖音等网站，下载到本机后直接剪辑</p>
        {onCookiesChange && (
          <button
            type="button"
            className={`inline-flex shrink-0 items-center gap-1 hover:text-fg ${cookieMode !== 'none' ? 'text-accent' : ''}`}
            aria-expanded={loginOpen}
            onClick={() => setLoginOpen((v) => !v)}
          >
            <KeyRound size={12} aria-hidden />
            {cookieMode === 'none' ? '需要登录？' : '已设置登录'}
          </button>
        )}
      </div>
      {loginOpen && cookies && onCookiesChange && (
        <div className="mt-2 space-y-2.5 rounded-md bg-surface-2 p-3 shadow-[inset_0_0_0_1px_var(--line)]" data-testid="link-login">
          <p className="text-[12px] leading-relaxed text-fg-muted">
            会员、年龄限制或要求登录的视频，需要把你在浏览器里的登录状态（cookies）交给下载器。cookies 只在本机使用。
          </p>
          <SegmentedControl
            value={cookieMode}
            onChange={(mode) => onCookiesChange({ ...cookies, mode })}
            options={[
              { value: 'none', label: '不使用' },
              { value: 'browser', label: '从浏览器读取' },
              { value: 'file', label: 'cookies.txt' },
            ]}
          />
          {cookieMode === 'browser' && (
            <div className="space-y-1.5">
              <Select
                value={cookies.browser}
                onChange={(browser) => onCookiesChange({ ...cookies, browser })}
                options={[
                  { value: 'firefox', label: 'Firefox' },
                  { value: 'edge', label: 'Microsoft Edge' },
                  { value: 'chrome', label: 'Google Chrome' },
                ]}
              />
              <p className="text-[11.5px] leading-relaxed text-fg-subtle">
                新版 Chrome 和 Edge 对 cookies 做了额外加密，常常读不出来；读不出时请改用 Firefox，或导出 cookies.txt。
              </p>
            </div>
          )}
          {cookieMode === 'file' && (
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-[12px] text-fg-muted" title={cookies.file}>
                {cookies.file || '还没有选择文件'}
              </span>
              <button
                type="button"
                onClick={onPickCookiesFile}
                className="h-7 shrink-0 rounded-md bg-surface-3 px-2.5 text-[12.5px] text-fg shadow-[inset_0_0_0_1px_var(--line)]"
              >
                选择文件
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
