/**
 * 通用 UI 原子组件
 */
import type { ReactNode } from 'react';
import { Loader2 } from 'lucide-react';

export function Button({
  children,
  onClick,
  variant = 'secondary',
  size = 'md',
  disabled,
  loading,
  icon,
  className = '',
  title,
}: {
  children?: ReactNode;
  onClick?: () => void;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
  disabled?: boolean;
  loading?: boolean;
  icon?: ReactNode;
  className?: string;
  title?: string;
}) {
  const sizes = size === 'sm' ? 'h-7 px-2.5 text-xs' : 'h-9 px-3.5 text-[13px]';
  const variants: Record<string, string> = {
    primary: 'bg-brand text-white hover:bg-brand-hover active:scale-[0.98]',
    secondary: 'bg-surface-3 text-fg border border-border hover:border-border-strong hover:bg-[#252b3a]',
    ghost: 'text-fg-muted hover:text-fg hover:bg-surface-3',
    danger: 'bg-danger/12 text-danger border border-danger/30 hover:bg-danger/20',
  };
  return (
    <button
      title={title}
      disabled={disabled || loading}
      onClick={onClick}
      className={`btn-base ${sizes} ${variants[variant]} disabled:opacity-45 disabled:cursor-not-allowed ${className}`}
    >
      {loading ? <Loader2 size={14} className="animate-spin" /> : icon}
      {children}
    </button>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <div className="mb-1.5 flex items-baseline justify-between">
        <span className="text-[11px] font-medium uppercase tracking-wider text-fg-subtle">{label}</span>
        {hint && <span className="text-[11px] text-fg-subtle">{hint}</span>}
      </div>
      {children}
    </label>
  );
}

export function Input({
  value,
  onChange,
  placeholder,
  type = 'text',
  mono,
  className = '',
  onKeyDown,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  mono?: boolean;
  className?: string;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}) {
  return (
    <input
      type={type}
      value={value}
      placeholder={placeholder}
      onKeyDown={onKeyDown}
      onChange={(e) => onChange(e.target.value)}
      className={`h-9 w-full rounded-lg border border-border bg-bg/60 px-3 text-[13px] text-fg placeholder:text-fg-subtle transition-colors focus:border-brand focus:outline-none ${mono ? 'font-mono text-xs' : ''} ${className}`}
    />
  );
}

export function Textarea({
  value,
  onChange,
  placeholder,
  rows = 4,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  rows?: number;
}) {
  return (
    <textarea
      value={value}
      rows={rows}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      className="w-full resize-none rounded-lg border border-border bg-bg/60 px-3 py-2 text-[13px] text-fg placeholder:text-fg-subtle transition-colors focus:border-brand focus:outline-none"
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
      className="h-9 w-full rounded-lg border border-border bg-bg/60 px-2.5 text-[13px] text-fg transition-colors focus:border-brand focus:outline-none"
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
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between gap-3 py-1.5 text-left"
    >
      <span className="text-[13px] text-fg-muted">{label}</span>
      <span
        className={`relative h-[18px] w-8 shrink-0 rounded-full transition-colors ${checked ? 'bg-brand' : 'bg-surface-3'}`}
      >
        <span
          className={`absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white transition-transform ${checked ? 'translate-x-[16px]' : 'translate-x-[2px]'}`}
        />
      </span>
    </button>
  );
}

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'brand' | 'success' | 'warn' | 'danger' }) {
  const tones: Record<string, string> = {
    neutral: 'bg-surface-3 text-fg-muted border-border',
    brand: 'bg-brand/12 text-brand border-brand/30',
    success: 'bg-success/12 text-success border-success/30',
    warn: 'bg-warn/12 text-warn border-warn/30',
    danger: 'bg-danger/12 text-danger border-danger/30',
  };
  return (
    <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${tones[tone]}`}>
      {children}
    </span>
  );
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
    <div className="inline-flex rounded-lg border border-border bg-bg/50 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={`btn-base h-7 px-2.5 text-xs ${
            value === o.value ? 'bg-surface-3 text-fg' : 'text-fg-subtle hover:text-fg-muted'
          }`}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function EmptyState({ icon, title, desc }: { icon?: ReactNode; title: string; desc?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      {icon && <div className="mb-1 text-fg-subtle opacity-60">{icon}</div>}
      <div className="text-[13px] font-medium text-fg-muted">{title}</div>
      {desc && <div className="max-w-[280px] text-xs leading-relaxed text-fg-subtle">{desc}</div>}
    </div>
  );
}

export function BrandMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <rect width="16" height="16" rx="3.5" fill="#6366F1" />
      <rect x="2" y="6" width="2" height="4" rx="1" fill="#F4F6FF" />
      <rect x="5" y="4" width="2" height="8" rx="1" fill="#F4F6FF" />
      <rect x="11" y="5" width="2" height="6" rx="1" fill="#F4F6FF" />
      <rect x="7.5" y="2" width="1.5" height="12" rx="0.75" fill="#FFC44D" />
    </svg>
  );
}

export function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[10px] font-medium uppercase tracking-wider text-fg-subtle">{label}</span>
      <span className="font-mono text-[13px] text-fg">{value}</span>
    </div>
  );
}
