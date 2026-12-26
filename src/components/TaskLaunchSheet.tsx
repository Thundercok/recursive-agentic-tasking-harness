import { useEffect, useState, type FormEvent } from 'react';
import type { RatCoreLaneSelection, RatCoreModelOption } from '../engine/ratCoreBridge';
import {
  DEFAULT_TASK_TEMPLATES,
  type QuickTaskTemplate,
} from '../engine/taskTemplates';
import type { RatCoreSessionMode } from '../hooks/useRatCore';
import { PromptInput } from './PromptInput';
import { TouchBottomSheet } from './TouchBottomSheet';

export { DEFAULT_TASK_TEMPLATES as QUICK_TASK_TEMPLATES, type QuickTaskTemplate };

const TEMPLATE_MODES: Array<{ value: RatCoreSessionMode; label: string }> = [
  { value: 'ask', label: 'Ask' },
  { value: 'build', label: 'Build' },
  { value: 'plan', label: 'Plan' },
  { value: 'architect', label: 'Architect' },
];

interface TaskLaunchSheetProps {
  open: boolean;
  useBottomSheet: boolean;
  onClose: () => void;
  templates?: QuickTaskTemplate[];
  onAddTemplate?: (input: {
    label: string;
    subtitle?: string;
    mode: RatCoreSessionMode;
    prompt: string;
  }) => void;
  onDeleteTemplate?: (templateId: string) => void;
  onRunTemplate: (prompt: string, mode: RatCoreSessionMode) => void;
  composerText: string;
  onChangeComposerText: (value: string) => void;
  onSubmitCustom: () => void;
  onStop?: () => void;
  isAnyRunActive: boolean;
  sessionMode: RatCoreSessionMode;
  onChangeMode: (mode: RatCoreSessionMode) => void;
  pinnedLane: RatCoreLaneSelection;
  onSelectLane: (lane: RatCoreLaneSelection) => void;
  availableModels: RatCoreModelOption[];
  selectedModel: string;
  onSelectModel: (model: string) => void;
}

export function TaskLaunchSheet({
  open,
  useBottomSheet,
  onClose,
  templates = DEFAULT_TASK_TEMPLATES,
  onAddTemplate,
  onDeleteTemplate,
  onRunTemplate,
  composerText,
  onChangeComposerText,
  onSubmitCustom,
  onStop,
  isAnyRunActive,
  sessionMode,
  onChangeMode,
  pinnedLane,
  onSelectLane,
  availableModels,
  selectedModel,
  onSelectModel,
}: TaskLaunchSheetProps) {
  const [creatingTemplate, setCreatingTemplate] = useState(false);
  const [tplLabel, setTplLabel] = useState('');
  const [tplSubtitle, setTplSubtitle] = useState('');
  const [tplMode, setTplMode] = useState<RatCoreSessionMode>('ask');
  const [tplPrompt, setTplPrompt] = useState('');

  useEffect(() => {
    if (!open) {
      setCreatingTemplate(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open || useBottomSheet) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, useBottomSheet]);

  if (!open) return null;

  function handleSaveTemplate(e: FormEvent) {
    e.preventDefault();
    if (!onAddTemplate) return;
    const cleanLabel = tplLabel.trim();
    const cleanPrompt = tplPrompt.trim();
    if (!cleanLabel || !cleanPrompt) return;
    onAddTemplate({
      label: cleanLabel,
      subtitle: tplSubtitle.trim() || undefined,
      mode: tplMode,
      prompt: cleanPrompt,
    });
    setTplLabel('');
    setTplSubtitle('');
    setTplPrompt('');
    setTplMode('ask');
    setCreatingTemplate(false);
  }

  const content = (
    <div
      data-testid="task-launch-sheet-content"
      className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-4"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold text-[var(--ink)]">Start a task</h2>
        <button
          type="button"
          data-testid="close-task-launch-btn"
          onClick={onClose}
          className="min-h-[44px] rounded-[6px] px-3 text-[13px] whitespace-nowrap text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
        >
          Close
        </button>
      </div>

      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] font-medium text-[var(--muted)]">One-tap templates</span>
          {onAddTemplate && (
            <button
              type="button"
              data-testid="toggle-new-template-btn"
              aria-expanded={creatingTemplate}
              onClick={() => {
                setCreatingTemplate((prev) => {
                  const next = !prev;
                  if (next && composerText.trim() && !tplPrompt.trim()) {
                    setTplPrompt(composerText.trim());
                    setTplMode(sessionMode);
                  }
                  return next;
                });
              }}
              className="min-h-[44px] rounded-[6px] px-2.5 text-[12px] font-medium whitespace-nowrap text-[var(--accent)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              {creatingTemplate ? 'Cancel' : '+ Save template'}
            </button>
          )}
        </div>

        {creatingTemplate && onAddTemplate && (
          <form
            onSubmit={handleSaveTemplate}
            data-testid="new-template-form"
            className="space-y-2.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)] p-3"
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_120px]">
              <input
                type="text"
                value={tplLabel}
                onChange={(e) => setTplLabel(e.target.value)}
                placeholder="Template name (e.g. Audit auth routes)"
                aria-label="Template name"
                data-testid="new-template-label-input"
                className="min-h-[44px] rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[16px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)] sm:text-[13px]"
              />
              <select
                aria-label="Template mode"
                data-testid="new-template-mode-select"
                value={tplMode}
                onChange={(e) => setTplMode(e.target.value as RatCoreSessionMode)}
                className="min-h-[44px] rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2 text-[16px] text-[var(--ink)] outline-none focus:border-[var(--accent)] sm:text-[13px]"
              >
                {TEMPLATE_MODES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
            <input
              type="text"
              value={tplSubtitle}
              onChange={(e) => setTplSubtitle(e.target.value)}
              placeholder="Short description (optional)"
              aria-label="Template description"
              data-testid="new-template-subtitle-input"
              className="min-h-[44px] w-full rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[16px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)] sm:text-[13px]"
            />
            <textarea
              value={tplPrompt}
              onChange={(e) => setTplPrompt(e.target.value)}
              rows={2}
              placeholder="Prompt instructions to run on tap…"
              aria-label="Template prompt"
              data-testid="new-template-prompt-input"
              className="block w-full rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-2 text-[16px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)] sm:text-[13px]"
            />
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={!tplLabel.trim() || !tplPrompt.trim()}
                data-testid="save-new-template-btn"
                className="min-h-[44px] rounded-[6px] bg-[var(--btn-primary)] px-4 text-[13px] font-medium whitespace-nowrap text-white hover:opacity-90 disabled:opacity-40 cursor-pointer disabled:cursor-default"
              >
                Save one-tap template
              </button>
            </div>
          </form>
        )}

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {templates.map((tpl) => (
            <div
              key={tpl.id}
              className="flex items-stretch overflow-hidden rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)]"
            >
              <button
                type="button"
                disabled={isAnyRunActive}
                data-testid={`task-template-${tpl.id}`}
                onClick={() => onRunTemplate(tpl.prompt, tpl.mode)}
                className="flex min-h-[52px] min-w-0 flex-1 flex-col items-start justify-center px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer disabled:cursor-default"
              >
                <span className="w-full truncate text-[14px] font-medium text-[var(--ink)]">
                  {tpl.label}
                </span>
                <span className="w-full truncate text-[12px] text-[var(--muted)]">
                  {tpl.subtitle}
                </span>
              </button>
              {tpl.custom && onDeleteTemplate && (
                <button
                  type="button"
                  aria-label={`Remove template ${tpl.label}`}
                  data-testid={`delete-template-${tpl.id}`}
                  onClick={() => onDeleteTemplate(tpl.id)}
                  className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center border-l border-[var(--border)] text-[14px] text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--danger)] cursor-pointer"
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="mt-5 space-y-2 border-t border-[var(--border)] pt-4">
        <div className="text-[12px] font-medium text-[var(--muted)]">
          Custom prompt or voice dictation
        </div>
        <PromptInput
          centered
          superviseMode
          value={composerText}
          onChange={onChangeComposerText}
          onSubmit={onSubmitCustom}
          onStop={onStop}
          isRunningThisChat={false}
          isAnyRunActive={isAnyRunActive}
          sessionMode={sessionMode}
          onChangeMode={onChangeMode}
          pinnedLane={pinnedLane}
          onSelectLane={onSelectLane}
          availableModels={availableModels}
          selectedModel={selectedModel}
          onSelectModel={onSelectModel}
        />
      </div>
    </div>
  );

  if (useBottomSheet) {
    return (
      <TouchBottomSheet
        open={open}
        onClose={onClose}
        ariaLabel="Start a task"
        initialDetent="full"
        testId="task-launch-sheet"
      >
        {content}
      </TouchBottomSheet>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Start a task"
      data-testid="task-launch-sheet"
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 px-4 py-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[85dvh] w-full max-w-[600px] flex-col overflow-hidden rounded-[12px] border border-[var(--border)] bg-[var(--bg)] shadow-lg">
        {content}
      </div>
    </div>
  );
}
