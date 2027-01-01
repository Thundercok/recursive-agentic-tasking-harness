import { useRef, useState } from 'react';
import { applyLook, applyTheme, readLook, readTheme, type Look, type Theme } from '../engine/look';
import { PWAInstallControl } from './PWAInstallControl';

interface SettingsViewProps {
  onBack: () => void;
  superviseMode?: boolean;
  keepAwakeEnabled?: boolean;
  wakeLockSupported?: boolean;
  onToggleKeepAwake?: () => void;
  stubMode: boolean;
  onToggleStubMode: () => void;
  onExportWorkspace: () => void;
  onImportWorkspace: (file: File) => void;
}

interface LookRowProps<T extends string> {
  title: string;
  hint: string;
  options: Record<T, string>;
  value: T;
  testId: string;
  buttonHeight: string;
  onPick: (value: T) => void;
}

/** One choice about how the Desk is drawn. It shows at once and is kept. */
function LookRow<T extends string>({ title, hint, options, value, testId, buttonHeight, onPick }: LookRowProps<T>) {
  return (
    <section className="flex items-start justify-between gap-4 border-b border-[var(--border)] pb-6">
      <div>
        <h2 className="text-[14px] font-semibold text-[var(--ink)]">{title}</h2>
        <p className="mt-1 text-[12.5px] text-[var(--muted)]">{hint}</p>
      </div>
      <div className="flex shrink-0 gap-1.5">
        {(Object.keys(options) as T[]).map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={value === name}
            data-testid={`${testId}-${name}`}
            onClick={() => onPick(name)}
            className={`${buttonHeight} rounded-[6px] px-3.5 text-[12.5px] font-medium cursor-pointer ${
              value === name
                ? 'bg-[var(--btn-primary)] text-[var(--btn-primary-ink)]'
                : 'border border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            {options[name]}
          </button>
        ))}
      </div>
    </section>
  );
}

export function SettingsView({
  onBack,
  superviseMode = false,
  keepAwakeEnabled = true,
  wakeLockSupported = false,
  onToggleKeepAwake,
  stubMode,
  onToggleStubMode,
  onExportWorkspace,
  onImportWorkspace,
}: SettingsViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [look, setLook] = useState<Look>(() => readLook(window.localStorage));
  const [theme, setTheme] = useState<Theme>(() => readTheme(window.localStorage));

  const controlH = superviseMode ? 'min-h-[44px]' : 'h-8';
  const compactH = superviseMode ? 'min-h-[44px]' : 'h-7';

  return (
    <div className="h-full overflow-y-auto px-4 py-5 sm:px-6 sm:py-6" data-testid="settings-view">
      <div className="mx-auto max-w-[600px] space-y-8">
        <div className="flex items-center justify-between border-b border-[var(--border)] pb-4">
          <h1 className="text-[16px] font-semibold text-[var(--ink)]">Settings</h1>
          <button
            type="button"
            onClick={onBack}
            className={`${compactH} rounded-[6px] px-3 text-[12.5px] whitespace-nowrap text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer`}
          >
            Back to desk
          </button>
        </div>

        {/* Workspace backup: Export & Import */}
        <section className="space-y-3 border-b border-[var(--border)] pb-6">
          <div>
            <h2 className="text-[14px] font-semibold text-[var(--ink)]">Workspace data</h2>
            <p className="mt-1 text-[12.5px] text-[var(--muted)]">
              Save a backup of your notes and map as JSON, or restore one from disk.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onExportWorkspace}
              data-testid="settings-export-button"
              className={`${controlH} rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[12.5px] font-medium whitespace-nowrap text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer`}
            >
              Export
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              data-testid="settings-import-button"
              className={`${controlH} rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[12.5px] font-medium whitespace-nowrap text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer`}
            >
              Import
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              aria-label="Import workspace JSON"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onImportWorkspace(file);
                e.target.value = '';
              }}
            />
          </div>
        </section>

        {/* Tablet & home-screen installation */}
        <section className="space-y-4 border-b border-[var(--border)] pb-6" data-testid="settings-device-section">
          <div className="space-y-2.5">
            <div>
              <h2 className="text-[14px] font-semibold text-[var(--ink)]">Home screen app</h2>
              <p className="mt-1 text-[12.5px] text-[var(--muted)]">
                Install RAT Desk as an app of its own on a phone or tablet.
              </p>
            </div>
            <PWAInstallControl variant="settings" superviseMode={superviseMode} />
          </div>

          {onToggleKeepAwake && (
            <div className="flex items-start justify-between gap-4 pt-1">
              <div>
                <h3 className="text-[12.5px] font-semibold text-[var(--ink)]">
                  Keep screen awake
                </h3>
                <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">
                  {wakeLockSupported
                    ? 'Keep a phone or tablet from sleeping while an agent works.'
                    : 'Prevents screen sleep during active runs on browsers with Wake Lock support.'}
                </p>
              </div>
              <button
                type="button"
                aria-pressed={keepAwakeEnabled}
                onClick={onToggleKeepAwake}
                data-testid="settings-keep-awake-toggle"
                className={`${controlH} shrink-0 rounded-[6px] px-3.5 text-[12.5px] font-medium whitespace-nowrap cursor-pointer ${
                  keepAwakeEnabled
                    ? 'bg-[var(--btn-primary)] text-[var(--btn-primary-ink)] hover:opacity-90'
                    : 'border border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {keepAwakeEnabled ? 'On' : 'Off'}
              </button>
            </div>
          )}
        </section>

        {/* Look */}
        <LookRow
          title="Colours"
          hint="Dark or light, whatever the computer is set to."
          options={{ dark: 'Dark', light: 'Light' }}
          value={theme}
          testId="settings-theme"
          buttonHeight={controlH}
          onPick={(next) => {
            applyTheme(next);
            setTheme(next);
          }}
        />
        <LookRow
          title="Graph"
          hint="Areas on six-sided tiles, or in plain boxes."
          options={{ map: 'Tiles', paper: 'Boxes' }}
          value={look}
          testId="settings-look"
          buttonHeight={controlH}
          onPick={(next) => {
            applyLook(next);
            setLook(next);
          }}
        />

        {/* Stubs */}
        <section className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-[14px] font-semibold text-[var(--ink)]">Stubs</h2>
            <p className="mt-1 text-[12.5px] text-[var(--muted)]">
              Use local placeholder replies instead of calling live models.
            </p>
          </div>
          <button
            type="button"
            onClick={onToggleStubMode}
            data-testid="settings-stubs-toggle"
            className={`${controlH} shrink-0 rounded-[6px] px-3.5 text-[12.5px] font-medium whitespace-nowrap cursor-pointer ${
              stubMode
                ? 'bg-[var(--btn-primary)] text-[var(--btn-primary-ink)] hover:opacity-90'
                : 'border border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            {stubMode ? 'Turn off' : 'Turn on'}
          </button>
        </section>
      </div>
    </div>
  );
}
