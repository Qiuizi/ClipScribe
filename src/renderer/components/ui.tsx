/**
 * 通用 UI 原子组件。颜色只走语义令牌。
 */
import { useState, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';

export function Button({
  children,
  onClick,
  variant = 'quiet',
  size = 'md',
  disabled,
  loading,
  icon,
  className = '',
  title,
  type = 'button',
}: {
  children?: ReactNode;
  onClick?: () => void;
  variant?: 'primary' | 'quiet' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
  disabled?: boolean;
  loading?: boolean;
  icon?: ReactNode;
  className?: string;
  title?: string;
  type?: 'button' | 'submit';
}) {
  const sizes = size === 'sm' ? 'h-7 px-2.5 text-[12.5px]' : 'h-[30px] px-3 text-[13px]';
  const variants: Record<string, string> = {
    primary: 'bg-accent text-accent-ink font-semibold px-3.5',
    quiet: 'bg-surface-2 text-fg shadow-[inset_0_0_0_1px_var(--line)]',
    secondary: 'bg-surface-2 text-fg shadow-[inset_0_0_0_1px_var(--line)]',
    ghost: 'text-fg-muted hover:text-fg hover:bg-surface-2',
    danger: 'text-danger shadow-[inset_0_0_0_1px_var(--danger)]',
  };
  return (
    <button
      type={type}
      title={title}
      disabled={disabled || loading}
      onClick={onClick}
      className={`inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap select-none transition-colors duration-150 ease-[var(--ease)] disabled:cursor-not-allowed disabled:opacity-45 ${sizes} ${variants[variant]} ${className}`}
    >
      {loading ? <Loader2 size={14} className="animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <span className="text-[12.5px] text-fg-muted">{label}</span>
        {hint && <span className="text-[12px] text-fg-subtle">{hint}</span>}
      </div>
      {children}
    </label>
  );
}

const fieldClass =
  'h-9 w-full rounded-md bg-bg px-3 text-[13px] text-fg shadow-[inset_0_0_0_1px_var(--line-strong)] placeholder:text-fg-subtle';

export function Input({
  value,
  onChange,
  placeholder,
  type = 'text',
  mono,
  className = '',
  onKeyDown,
  ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  mono?: boolean;
  className?: string;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  ariaLabel?: string;
}) {
  return (
    <input
      aria-label={ariaLabel}
      type={type}
      value={value}
      placeholder={placeholder}
      onKeyDown={onKeyDown}
      onChange={(e) => onChange(e.target.value)}
      className={`${fieldClass} ${mono ? 'tnum text-[12.5px]' : ''} ${className}`}
    />
  );
}

export function Textarea({
  value,
  onChange,
  placeholder,
  rows = 4,
  'aria-label': ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  rows?: number;
  'aria-label'?: string;
}) {
  return (
    <textarea
      aria-label={ariaLabel}
      value={value}
      rows={rows}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      className="w-full resize-none rounded-md bg-bg px-3 py-2 text-[13.5px] leading-relaxed text-fg shadow-[inset_0_0_0_1px_var(--line-strong)] placeholder:text-fg-subtle"
    />
  );
}

export function Select<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as T)}
      className="h-8 w-full rounded-md bg-surface-2 px-2.5 text-[13px] text-fg shadow-[inset_0_0_0_1px_var(--line)]"
    >
      {options.map((o) => (
        <option key={o.value} value={o.value} className="bg-surface">
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" onClick={() => onChange(!checked)} className="flex w-full items-center gap-2.5 py-1 text-left text-[13px] text-fg">
      <span className={`relative h-[18px] w-8 shrink-0 rounded-full ${checked ? 'bg-accent' : 'bg-surface-3'}`}>
        <span
          className={`absolute top-[2px] h-[14px] w-[14px] rounded-full bg-accent-ink transition-transform duration-150 ${checked ? 'translate-x-[16px]' : 'translate-x-[2px]'}`}
        />
      </span>
      <span>{label}</span>
    </button>
  );
}

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'brand' | 'success' | 'warn' | 'danger' }) {
  const tones: Record<string, string> = {
    neutral: 'bg-surface-3 text-fg-muted',
    brand: 'bg-accent-soft text-accent',
    success: 'bg-ok/15 text-ok',
    warn: 'bg-surface-3 text-fg-muted',
    danger: 'bg-danger/15 text-danger',
  };
  return <span className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[12px] font-medium whitespace-nowrap ${tones[tone]}`}>{children}</span>;
}

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; icon?: ReactNode }[];
}) {
  return (
    <div className="inline-flex rounded-md bg-surface-2 p-0.5" role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={value === o.value}
          onClick={() => onChange(o.value)}
          className={`inline-flex h-6 shrink-0 items-center gap-1 rounded px-2.5 text-[13px] whitespace-nowrap ${
            value === o.value ? 'bg-surface-3 text-fg' : 'text-fg-subtle'
          }`}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Tabs<T extends string>({
  value,
  onChange,
  label,
  tabs,
}: {
  value: T;
  onChange: (v: T) => void;
  label: string;
  tabs: { value: T; label: string; count?: number; icon?: ReactNode; ariaLabel?: string }[];
}) {
  return (
    <div role="tablist" aria-label={label} className="flex h-10 shrink-0 items-stretch gap-0.5 overflow-x-auto border-b border-line px-2">
      {tabs.map((tab) => {
        const on = value === tab.value;
        return (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={on}
            aria-label={tab.ariaLabel}
            onClick={() => onChange(tab.value)}
            className={`relative flex shrink-0 items-center gap-1.5 px-2.5 text-[13px] whitespace-nowrap ${on ? 'font-semibold text-fg' : 'text-fg-subtle'}`}
          >
            {tab.icon}
            {tab.label}
            {typeof tab.count === 'number' && tab.count > 0 ? (
              <span className="tnum text-[12px] font-normal text-fg-subtle">{tab.count}</span>
            ) : null}
            {on && <span className="absolute inset-x-2.5 bottom-[-1px] h-0.5 rounded-t bg-accent" />}
          </button>
        );
      })}
    </div>
  );
}

export function Disclosure({
  title,
  summary,
  children,
}: {
  title: string;
  summary?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-t border-line">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex h-11 w-full items-center gap-2.5 px-4 text-left text-[13px]"
      >
        <svg
          viewBox="0 0 24 24"
          aria-hidden
          className={`h-4 w-4 shrink-0 text-fg-subtle transition-transform duration-150 ${open ? 'rotate-90' : ''}`}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m9 6 6 6-6 6" />
        </svg>
        <span>{title}</span>
        {!open && summary && <span className="ml-auto truncate text-[12px] text-fg-subtle">{summary}</span>}
      </button>
      {open && <div className="px-4 pb-4">{children}</div>}
    </div>
  );
}

export function EmptyState({ icon, title, desc }: { icon?: ReactNode; title: string; desc?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      {icon && <div className="mb-1 text-fg-subtle">{icon}</div>}
      <div className="text-[13px] font-medium text-fg-muted">{title}</div>
      {desc && <div className="max-w-[280px] text-[12.5px] leading-relaxed text-fg-subtle">{desc}</div>}
    </div>
  );
}

/** 标题栏里的 20px 标记，形状与 build/icons/icon-24.svg 一致，填色走令牌。 */
export function BrandMark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect width="24" height="24" rx="5.5" fill="var(--surface-3)" />
      <path d="M5.5 14V5.5H11" stroke="var(--accent)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <path d="M18.5 10v8.5H13" stroke="var(--accent)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <rect x="8.5" y="10.7" width="7" height="2.6" rx="1.3" fill="var(--fg)" />
    </svg>
  );
}

export function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[12px] text-fg-subtle">{label}</span>
      <span className="tnum text-[13px] text-fg">{value}</span>
    </div>
  );
}
