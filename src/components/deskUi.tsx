import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import { formatShortcutLabel } from '../engine/keyboardShortcuts';

type ButtonKind = 'primary' | 'secondary' | 'ghost';

const KIND_CLASS: Record<ButtonKind, string> = {
  primary: 'desk-btn desk-btn-primary',
  secondary: 'desk-btn desk-btn-secondary',
  ghost: 'desk-btn desk-btn-ghost',
};

export function DeskButton({
  kind = 'secondary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: ButtonKind }) {
  return <button type="button" className={`${KIND_CLASS[kind]} ${className}`.trim()} {...props} />;
}

export function DeskInput({
  className = '',
  'aria-label': ariaLabel,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { 'aria-label': string }) {
  return <input aria-label={ariaLabel} className={`desk-input ${className}`.trim()} {...props} />;
}

export function DeskKbd({ children }: { children: ReactNode }) {
  const label = typeof children === 'string' ? formatShortcutLabel(children) : children;
  return <kbd className="desk-kbd">{label}</kbd>;
}

export function DeskEmpty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="desk-empty">
      <h2>{title}</h2>
      {children ? <p>{children}</p> : null}
    </div>
  );
}

export function shortcutModLabel(): string {
  return formatShortcutLabel('⌘');
}

export function shortcutChordLabel(chord: string): string {
  return formatShortcutLabel(chord);
}
