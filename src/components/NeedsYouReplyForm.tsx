import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { appendDictatedText } from '../engine/voiceDictation';
import type {
  DecideNeedsYouParams,
  NeedsYouGateKind,
  TreeActionResult,
} from '../hooks/useRuns';
import { useVoiceDictation } from '../hooks/useVoiceDictation';

interface NeedsYouReplyFormProps {
  nodeId: string;
  onSubmitAnswer: (nodeId: string, answer: string) => Promise<TreeActionResult>;
  onDecide?: (params: DecideNeedsYouParams) => Promise<TreeActionResult>;
  gateKind?: NeedsYouGateKind;
  superviseMode?: boolean;
  testIdPrefix: string;
}

function approveButtonLabel(kind: NeedsYouGateKind): string {
  if (kind === 'budget') return 'Double cap & continue';
  if (kind === 'quota') return 'Run anyway';
  return 'Approve & continue';
}

export function NeedsYouReplyForm({
  nodeId,
  onSubmitAnswer,
  onDecide,
  gateKind = 'question',
  superviseMode = false,
  testIdPrefix,
}: NeedsYouReplyFormProps) {
  const [reply, setReply] = useState('');
  const [customReplyOpen, setCustomReplyOpen] = useState(!superviseMode);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleTranscript = useCallback((spoken: string) => {
    setReply((prev) => appendDictatedText(prev, spoken));
  }, []);

  const dictation = useVoiceDictation({ onTranscript: handleTranscript });

  useEffect(() => {
    setCustomReplyOpen(!superviseMode);
  }, [superviseMode]);

  async function handleQuickDecision(decision: 'approve' | 'decline') {
    if (!onDecide || submitting) return;
    if (dictation.listening) dictation.stop();
    setSubmitting(true);
    setError(null);
    const res = await onDecide({
      decision,
      kind: gateKind,
      nodeId,
      resume: decision === 'approve',
    });
    setSubmitting(false);
    if (!res.ok) {
      setError(res.error || 'Could not submit decision.');
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = reply.trim();
    if (!trimmed || submitting) return;
    if (dictation.listening) dictation.stop();
    setSubmitting(true);
    setError(null);
    const res = await onSubmitAnswer(nodeId, trimmed);
    setSubmitting(false);
    if (res.ok) {
      setReply('');
      if (superviseMode) setCustomReplyOpen(false);
    } else {
      setError(res.error || 'Could not send answer.');
    }
  }

  function handleSpeakReplyTap() {
    setCustomReplyOpen(true);
    setError(null);
    if (!dictation.listening) {
      dictation.start();
    }
  }

  const btnHeightClass = superviseMode ? 'min-h-[44px] px-4 text-[14px]' : 'h-8 px-3 text-[13px]';

  return (
    <div className="mt-2.5 space-y-2">
      {onDecide && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={submitting}
            data-testid={`${testIdPrefix}-approve`}
            onClick={() => void handleQuickDecision('approve')}
            className={`${btnHeightClass} rounded-[6px] bg-[var(--btn-primary)] font-medium whitespace-nowrap text-white hover:opacity-90 disabled:opacity-40 cursor-pointer disabled:cursor-default`}
          >
            {submitting ? 'Working…' : approveButtonLabel(gateKind)}
          </button>

          <button
            type="button"
            disabled={submitting}
            data-testid={`${testIdPrefix}-decline`}
            onClick={() => void handleQuickDecision('decline')}
            className={`${btnHeightClass} rounded-[6px] border border-[var(--border)] bg-[var(--bg)] font-medium whitespace-nowrap text-[var(--ink)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer disabled:cursor-default`}
          >
            Decline &amp; pause
          </button>

          {superviseMode && !customReplyOpen && dictation.supported && (
            <button
              type="button"
              disabled={submitting}
              data-testid={`${testIdPrefix}-speak-btn`}
              onClick={handleSpeakReplyTap}
              className="min-h-[44px] rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3 text-[13px] font-medium whitespace-nowrap text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              Speak reply
            </button>
          )}

          {superviseMode && !customReplyOpen && (
            <button
              type="button"
              data-testid={`${testIdPrefix}-custom-toggle`}
              onClick={() => setCustomReplyOpen(true)}
              className="min-h-[44px] rounded-[6px] px-3 text-[13px] font-medium whitespace-nowrap text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
            >
              Custom reply…
            </button>
          )}
        </div>
      )}

      {(!superviseMode || customReplyOpen || !onDecide) && (
        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={reply}
            onChange={(e) => {
              setReply(e.target.value);
              if (error) setError(null);
              if (dictation.error) dictation.clearError();
            }}
            disabled={submitting}
            placeholder="Type or dictate your answer…"
            aria-label="Reply to question"
            data-testid={`${testIdPrefix}-input`}
            className={`${
              superviseMode ? 'min-h-[44px]' : 'h-8'
            } min-w-[160px] flex-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[16px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)] disabled:opacity-60 sm:text-[13px]`}
          />
          {dictation.supported && (
            <button
              type="button"
              disabled={submitting}
              aria-pressed={dictation.listening}
              aria-label={dictation.listening ? 'Stop voice dictation' : 'Dictate reply'}
              data-testid={`${testIdPrefix}-dictate`}
              onClick={dictation.toggle}
              className={`${
                superviseMode ? 'min-h-[44px] px-3 text-[13px]' : 'h-8 px-2.5 text-[12px]'
              } shrink-0 rounded-[6px] border font-medium whitespace-nowrap cursor-pointer ${
                dictation.listening
                  ? 'border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--accent)]'
                  : 'border-[var(--border)] bg-[var(--bg)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]'
              }`}
            >
              {dictation.listening ? 'Stop mic' : 'Dictate'}
            </button>
          )}
          <button
            type="submit"
            disabled={submitting || reply.trim().length === 0}
            data-testid={`${testIdPrefix}-submit`}
            className={`${btnHeightClass} shrink-0 rounded-[6px] bg-[var(--btn-primary)] font-medium whitespace-nowrap text-white hover:opacity-90 disabled:opacity-40 cursor-pointer disabled:cursor-default`}
          >
            {submitting ? 'Sending…' : 'Send'}
          </button>
        </form>
      )}

      {dictation.listening && (
        <p data-testid={`${testIdPrefix}-listening`} className="text-[12px] text-[var(--accent)]">
          {dictation.interimText ? `Listening: ${dictation.interimText}` : 'Listening… speak now'}
        </p>
      )}

      {(error || dictation.error) && (
        <p data-testid={`${testIdPrefix}-error`} className="text-[12px] text-[var(--danger)]">
          {error || dictation.error}
        </p>
      )}
    </div>
  );
}
