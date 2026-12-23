import type { ReactNode } from 'react';
import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import { useEditor } from '../store';

export function Modal({
  title,
  subtitle,
  onClose,
  children,
  footer,
  width = 560,
  className = '',
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  className?: string;
}) {
  return (
    <div className="cs-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`cs-modal ${className}`} style={{ width }} role="dialog" aria-modal="true" aria-label={title}>
        <header className="cs-modal-head">
          <div>
            <h2>{title}</h2>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          <button type="button" className="cs-icon-btn" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </header>
        <div className="cs-modal-body">{children}</div>
        {footer ? <footer className="cs-modal-foot">{footer}</footer> : null}
      </div>
    </div>
  );
}

export function ToastHost() {
  const toast = useEditor((s) => s.toast);
  const dismiss = useEditor((s) => s.dismissToast);
  if (!toast) return null;
  const Icon = toast.kind === 'ok' ? CircleCheck : toast.kind === 'error' ? CircleAlert : Info;
  return (
    <div className={`cs-toast is-${toast.kind}`} role="status" aria-live="polite">
      <Icon size={17} />
      <span>{toast.text}</span>
      <button type="button" onClick={dismiss} aria-label="关闭提示"><X size={14} /></button>
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      className={`cs-toggle ${checked ? 'is-on' : ''}`}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  return (
    <div className="cs-segmented">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          className={opt.value === value ? 'is-active' : ''}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}