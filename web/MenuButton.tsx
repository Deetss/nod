import { useEffect, useRef, useState, type ReactNode } from 'react';
import { KeyCap } from './ui';

/** A button with a menu under it. Escape and an outside click close it. */
export function MenuButton({ label, className, children, title }: { label: ReactNode; className?: string; title?: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', esc, true);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', esc, true);
    };
  }, [open]);
  return (
    <div className="ws-menu" ref={root}>
      <button type="button" className={`btn ${className ?? ''}`} aria-haspopup="menu" aria-expanded={open} title={title} onClick={() => setOpen((o) => !o)}>
        {label}
      </button>
      {open ? (
        <div className="ws-menu-pop" role="menu">
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </div>
  );
}

interface MenuItemProps {
  keyHint?: string;
  disabled?: boolean;
  title?: string;
  /** The id of a note that explains the item, such as why it is off. */
  describedBy?: string;
  onClick: () => void;
  children: ReactNode;
}

export function MenuItem({ keyHint, disabled, title, describedBy, onClick, children }: MenuItemProps) {
  return (
    <button
      type="button"
      role="menuitem"
      className="ws-menu-item"
      disabled={disabled}
      title={title}
      aria-describedby={describedBy}
      aria-keyshortcuts={keyHint}
      onClick={onClick}
    >
      <span>{children}</span>
      {keyHint ? <KeyCap>{keyHint}</KeyCap> : null}
    </button>
  );
}
