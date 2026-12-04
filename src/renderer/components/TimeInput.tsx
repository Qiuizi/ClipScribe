/**
 * 时间输入框：显示 mm:ss.mmm，可手敲秒数、分:秒、时:分:秒（见 @shared/timecode），回车或离开输入框时生效。
 * 写错了变红并在失焦时还原；Esc 还原。
 */
import { useEffect, useRef, useState } from 'react';
import { formatTimecode, parseTimecode } from '@shared/timecode';

export function TimeInput({
  value,
  onCommit,
  max,
  disabled,
  id,
  testId,
  title,
  label,
  className = '',
  bare = false,
}: {
  value: number;
  onCommit: (seconds: number) => void;
  max?: number;
  disabled?: boolean;
  id?: string;
  testId?: string;
  title?: string;
  /** 无障碍名称 */
  label?: string;
  className?: string;
  /** 不画外框（外面已经有框） */
  bare?: boolean;
}) {
  const [text, setText] = useState(() => formatTimecode(value));
  const [editing, setEditing] = useState(false);
  const [bad, setBad] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const skipBlur = useRef(false);

  useEffect(() => {
    if (!editing) {
      setText(formatTimecode(value));
      setBad(false);
    }
  }, [value, editing]);

  const commit = () => {
    const t = parseTimecode(text);
    if (t === null) {
      setBad(true);
      return false;
    }
    setBad(false);
    onCommit(max !== undefined && max > 0 ? Math.min(max, t) : t);
    return true;
  };

  return (
    <input
      ref={ref}
      id={id}
      data-testid={testId}
      type="text"
      inputMode="decimal"
      spellCheck={false}
      autoComplete="off"
      disabled={disabled}
      aria-label={label}
      aria-invalid={bad || undefined}
      title={title}
      value={text}
      onFocus={(e) => {
        setEditing(true);
        e.currentTarget.select();
      }}
      onChange={(e) => {
        setText(e.target.value);
        setBad(false);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          if (commit()) {
            skipBlur.current = true;
            setEditing(false);
            ref.current?.blur();
          }
        } else if (e.key === 'Escape') {
          e.preventDefault();
          skipBlur.current = true;
          setEditing(false);
          setText(formatTimecode(value));
          setBad(false);
          ref.current?.blur();
        }
      }}
      onBlur={() => {
        if (skipBlur.current) {
          skipBlur.current = false;
          setEditing(false);
          return;
        }
        if (editing && text !== formatTimecode(value)) {
          if (!commit()) {
            setText(formatTimecode(value));
            setBad(false);
          }
        }
        setEditing(false);
      }}
      className={`tnum ${bare ? 'bg-transparent' : 'h-7 rounded-md bg-bg px-2 text-[13px] shadow-[inset_0_0_0_1px_var(--line-strong)]'} ${bad ? 'text-danger shadow-[inset_0_0_0_1px_var(--danger,#e5484d)]' : 'text-fg'} disabled:opacity-45 ${className}`}
    />
  );
}
