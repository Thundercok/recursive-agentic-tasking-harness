import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import type { RatCoreLaneSelection, RatCoreModelOption } from '../engine/ratCoreBridge';
import { appendDictatedText } from '../engine/voiceDictation';
import type { RatCoreSessionMode } from '../hooks/useRatCore';
import { useVoiceDictation } from '../hooks/useVoiceDictation';

interface PromptInputProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop?: () => void;
  /** True only when the currently shown chat is the one actively running. */
  isRunningThisChat: boolean;
  /** True when any chat in the app currently has a run in progress. */
  isAnyRunActive: boolean;
  sessionMode: RatCoreSessionMode;
  onChangeMode: (mode: RatCoreSessionMode) => void;
  pinnedLane: RatCoreLaneSelection;
  onSelectLane: (lane: RatCoreLaneSelection) => void;
  availableModels: RatCoreModelOption[];
  selectedModel: string;
  onSelectModel: (model: string) => void;
  centered?: boolean;
  superviseMode?: boolean;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
}

const MODE_OPTIONS: Array<{ value: RatCoreSessionMode; label: string }> = [
  { value: 'build', label: 'Build' },
  { value: 'plan', label: 'Plan' },
  { value: 'architect', label: 'Architect' },
  { value: 'ask', label: 'Ask' },
];

const MODEL_SOURCE_OPTIONS: Array<{ value: RatCoreLaneSelection; label: string }> = [
  { value: 'auto', label: 'Auto' },
  { value: 'agy-claude', label: 'Claude (quota)' },
  { value: 'agy-gemini', label: 'Gemini (quota)' },
  { value: 'claude', label: 'Claude' },
  { value: 'gemini', label: 'Gemini' },
  { value: 'ollama', label: 'Ollama (local)' },
];

function shortModelLabel(lane: RatCoreLaneSelection, selectedModel: string): string {
  if (selectedModel && selectedModel !== 'default') {
    return selectedModel;
  }
  const found = MODEL_SOURCE_OPTIONS.find((opt) => opt.value === lane);
  return found ? found.label : lane;
}

export function PromptInput({
  value,
  onChange,
  onSubmit,
  onStop,
  isRunningThisChat,
  isAnyRunActive,
  sessionMode,
  onChangeMode,
  pinnedLane,
  onSelectLane,
  availableModels,
  selectedModel,
  onSelectModel,
  centered = false,
  superviseMode = false,
  textareaRef,
}: PromptInputProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const internalRef = useRef<HTMLTextAreaElement | null>(null);
  const activeRef = textareaRef ?? internalRef;
  const latestValueRef = useRef(value);
  latestValueRef.current = value;

  const handleDictatedTranscript = useCallback(
    (spoken: string) => {
      onChange(appendDictatedText(latestValueRef.current, spoken));
    },
    [onChange]
  );

  const dictation = useVoiceDictation({ onTranscript: handleDictatedTranscript });

  useEffect(() => {
    if (!menuOpen) return;
    function handleOutsideClick(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    }
    function handleEscape(e: globalThis.KeyboardEvent) {
      if (e.key === 'Escape') setMenuOpen(false);
    }
    window.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleEscape);
    return () => {
      window.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleEscape);
    };
  }, [menuOpen]);

  // Auto-grow textarea cleanly up to 180px
  useEffect(() => {
    const el = activeRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(180, Math.max(centered ? 72 : 44, el.scrollHeight));
    el.style.height = `${nextHeight}px`;
  }, [activeRef, centered, value]);

  function submitWithCleanup() {
    if (dictation.listening) dictation.stop();
    onSubmit();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!isAnyRunActive && value.trim()) {
        submitWithCleanup();
      }
    }
  }

  const modeLabel = MODE_OPTIONS.find((m) => m.value === sessionMode)?.label ?? 'Build';
  const modelLabel = shortModelLabel(pinnedLane, selectedModel);
  const canSend = !isAnyRunActive && value.trim().length > 0;

  return (
    <div
      className={`relative rounded-[10px] border border-[var(--border)] bg-[var(--bg)] transition-colors focus-within:border-[var(--accent)] focus-within:ring-1 focus-within:ring-[var(--accent)] ${
        centered ? 'w-full' : 'mx-auto w-full max-w-[740px]'
      }`}
    >
      <textarea
        ref={activeRef}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          if (dictation.error) dictation.clearError();
        }}
        onKeyDown={handleKeyDown}
        rows={centered ? 3 : 1}
        placeholder="Describe a task, bug fix, or question…"
        aria-label="What should RAT do?"
        data-testid="prompt-input"
        className="block w-full resize-none bg-transparent px-3.5 pt-3 pb-2 text-[16px] leading-[1.5] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:outline-none focus-visible:outline-none sm:text-[14px]"
      />

      {(dictation.listening || dictation.error) && (
        <div className="px-3.5 pb-1.5 text-[12px]">
          {dictation.listening ? (
            <span data-testid="prompt-dictation-status" className="text-[var(--accent)]">
              {dictation.interimText ? `Listening: ${dictation.interimText}` : 'Listening… speak now'}
            </span>
          ) : dictation.error ? (
            <span data-testid="prompt-dictation-error" className="text-[var(--danger)]">
              {dictation.error}
            </span>
          ) : null}
        </div>
      )}

      <div className="flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
        <div ref={menuRef} className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((prev) => !prev)}
            aria-expanded={menuOpen}
            aria-haspopup="dialog"
            data-testid="prompt-options-button"
            className={`${
              superviseMode ? 'min-h-[44px] px-3 text-[13px]' : 'h-7 px-2 text-[12px]'
            } rounded-[6px] font-medium whitespace-nowrap text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer`}
          >
            {modeLabel} · {modelLabel}
          </button>

          {menuOpen && (
            <div
              role="dialog"
              aria-label="Mode and model"
              className={`absolute left-0 z-30 w-[236px] rounded-[8px] border border-[var(--border)] bg-[var(--bg)] p-3 shadow-sm ${
                centered ? 'top-full mt-1.5' : 'bottom-full mb-1.5'
              }`}
            >
              <div className="space-y-2.5">
                <div>
                  <label
                    htmlFor="rat-mode-select"
                    className="mb-1 block text-[12px] font-medium text-[var(--ink-secondary)]"
                  >
                    Mode
                  </label>
                  <select
                    id="rat-mode-select"
                    aria-label="Mode"
                    value={sessionMode}
                    onChange={(e) => onChangeMode(e.target.value as RatCoreSessionMode)}
                    className="h-8 w-full rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 text-[16px] text-[var(--ink)] outline-none focus:border-[var(--accent)] sm:text-[13px]"
                  >
                    {MODE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="rat-provider-select"
                    className="mb-1 block text-[12px] font-medium text-[var(--ink-secondary)]"
                  >
                    Model
                  </label>
                  <select
                    id="rat-provider-select"
                    aria-label="Model"
                    value={pinnedLane}
                    onChange={(e) => onSelectLane(e.target.value as RatCoreLaneSelection)}
                    className="h-8 w-full rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 text-[16px] text-[var(--ink)] outline-none focus:border-[var(--accent)] sm:text-[13px]"
                  >
                    {MODEL_SOURCE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {availableModels.length > 1 && (
                  <div>
                    <label
                      htmlFor="rat-specific-model-select"
                      className="mb-1 block text-[12px] font-medium text-[var(--ink-secondary)]"
                    >
                      Version
                    </label>
                    <select
                      id="rat-specific-model-select"
                      aria-label="Model version"
                      value={selectedModel}
                      onChange={(e) => onSelectModel(e.target.value)}
                      className="h-8 w-full rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 text-[16px] text-[var(--ink)] outline-none focus:border-[var(--accent)] sm:text-[13px]"
                    >
                      {availableModels.map((m) => (
                        <option key={m.slug} value={m.slug}>
                          {m.label || m.slug}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {dictation.supported && !isRunningThisChat && (
            <button
              type="button"
              onClick={dictation.toggle}
              aria-pressed={dictation.listening}
              aria-label={dictation.listening ? 'Stop voice dictation' : 'Dictate prompt by voice'}
              data-testid="prompt-dictate-button"
              className={`${
                superviseMode ? 'min-h-[44px] px-3.5 text-[13px]' : 'h-7 px-2.5 text-[12px]'
              } rounded-[6px] border font-medium whitespace-nowrap transition-colors cursor-pointer ${
                dictation.listening
                  ? 'border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--accent)]'
                  : 'border-[var(--border)] bg-[var(--bg)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]'
              }`}
            >
              {dictation.listening ? 'Stop mic' : 'Dictate'}
            </button>
          )}

          {isRunningThisChat && onStop ? (
            <button
              type="button"
              onClick={onStop}
              data-testid="prompt-stop-button"
              className={`${
                superviseMode ? 'min-h-[44px] px-4 text-[14px]' : 'h-7 px-3 text-[13px]'
              } rounded-[6px] border border-[var(--border)] bg-[var(--bg)] font-medium whitespace-nowrap text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer`}
            >
              Stop
            </button>
          ) : (
            <button
              type="button"
              onClick={submitWithCleanup}
              disabled={!canSend}
              data-testid="prompt-submit-button"
              className={`${
                superviseMode ? 'min-h-[44px] px-4 text-[14px]' : 'h-7 px-3 text-[13px]'
              } rounded-[6px] bg-[var(--btn-primary)] font-medium whitespace-nowrap text-white hover:opacity-90 disabled:opacity-40 cursor-pointer disabled:cursor-default`}
            >
              Run
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
