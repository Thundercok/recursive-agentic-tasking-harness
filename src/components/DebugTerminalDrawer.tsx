import { DebugTerminalPty } from './DebugTerminalPty';

interface DebugTerminalDrawerProps {
  onNotify?: (msg: string) => void;
  expandedWidth?: boolean;
  onToggleExpandWidth?: () => void;
}

export function DebugTerminalDrawer({
  onNotify,
  expandedWidth,
  onToggleExpandWidth,
}: DebugTerminalDrawerProps) {
  return (
    <div
      data-testid="debug-terminal-panel"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]"
    >
      <DebugTerminalPty
        onNotify={onNotify}
        expandedWidth={expandedWidth}
        onToggleExpandWidth={onToggleExpandWidth}
      />
    </div>
  );
}
