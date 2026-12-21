import { useState, type ReactNode } from 'react';
import { ActionList, ActionMenu } from '@primer/react';
import { KeyCap } from './ui';

/** A button with a menu under it. Primer handles focus, Escape and outside clicks. */
export function MenuButton({
  label,
  className,
  children,
  title,
  extra,
}: {
  label: ReactNode;
  className?: string;
  title?: string;
  children: (close: () => void) => ReactNode;
  extra?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <ActionMenu open={open} onOpenChange={setOpen}>
      <ActionMenu.Anchor>
        <button type="button" className={`btn ${className ?? ''}`} aria-haspopup="menu" aria-expanded={open} title={title}>
          {label}
        </button>
      </ActionMenu.Anchor>
      <ActionMenu.Overlay width="auto" align="end" className="ws-menu-pop">
        <ActionList>{children(() => setOpen(false))}</ActionList>
        {extra}
      </ActionMenu.Overlay>
    </ActionMenu>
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
    <ActionList.Item
      disabled={disabled}
      title={title}
      aria-describedby={describedBy}
      aria-keyshortcuts={keyHint}
      onSelect={onClick}
    >
      {children}
      {keyHint ? (
        <ActionList.TrailingVisual>
          <KeyCap>{keyHint}</KeyCap>
        </ActionList.TrailingVisual>
      ) : null}
    </ActionList.Item>
  );
}
