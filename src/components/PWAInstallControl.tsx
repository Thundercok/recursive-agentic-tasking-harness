import { useState } from 'react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallControlProps {
  variant?: 'settings' | 'compact';
  superviseMode?: boolean;
}

export function PWAInstallControl({
  variant = 'settings',
  superviseMode = false,
}: PWAInstallControlProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  const btnH = superviseMode ? 'min-h-[44px]' : 'h-8';

  if (isInstalled) {
    if (variant === 'compact') return null;
    return (
      <p data-testid="pwa-installed-note" className="text-[13px] text-[var(--muted)]">
        Installed on this device and running in standalone mode.
      </p>
    );
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        data-testid="pwa-install-btn"
        onClick={() => void install()}
        className={`${btnH} rounded-[6px] bg-[var(--btn-primary)] px-3.5 text-[13px] font-medium whitespace-nowrap text-white hover:opacity-90 cursor-pointer ${
          variant === 'compact' ? 'w-full text-left' : ''
        }`}
      >
        Install app
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          data-testid="pwa-ios-guide-btn"
          onClick={() => setShowIOSGuide(true)}
          className={`${btnH} rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[13px] font-medium whitespace-nowrap text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer ${
            variant === 'compact' ? 'w-full text-left' : ''
          }`}
        >
          Add to Home Screen
        </button>

        {showIOSGuide && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Install RAT on iPad or iPhone"
            data-testid="pwa-ios-guide-dialog"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) setShowIOSGuide(false);
            }}
          >
            <div className="w-full max-w-sm space-y-3 rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-5 shadow-lg">
              <h3 className="text-[15px] font-semibold text-[var(--ink)]">
                Add RAT to your Home Screen
              </h3>
              <ol className="list-decimal space-y-1.5 pl-4 text-[13px] leading-[1.5] text-[var(--ink-secondary)]">
                <li>
                  Tap the <strong className="font-semibold text-[var(--ink)]">Share</strong> button
                  in Safari&apos;s toolbar.
                </li>
                <li>
                  Choose{' '}
                  <strong className="font-semibold text-[var(--ink)]">Add to Home Screen</strong>.
                </li>
                <li>
                  Tap <strong className="font-semibold text-[var(--ink)]">Add</strong> to launch
                  RAT full-screen without browser bars.
                </li>
              </ol>
              <button
                type="button"
                data-testid="pwa-ios-guide-close"
                onClick={() => setShowIOSGuide(false)}
                className="min-h-[44px] w-full rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] text-[13px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  if (variant === 'compact') return null;

  return (
    <p data-testid="pwa-install-hint" className="text-[13px] text-[var(--muted)]">
      Open RAT in Safari on iPad or Chrome/Edge to install it to your home screen for full-screen
      supervision.
    </p>
  );
}

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      data-testid="offline-indicator"
      className="shrink-0 border-b border-[var(--warning)]/40 bg-[var(--bg-subtle)] px-4 py-2 text-[13px] text-[var(--warning)]"
    >
      Offline — showing cached view. Live agent actions resume when reconnected.
    </div>
  );
}
