import { useState, type FormEvent } from 'react';
import type { AnswerNeedsYouResult } from '../hooks/useRuns';

interface NeedsYouReplyFormProps {
  nodeId: string;
  onSubmitAnswer: (nodeId: string, answer: string) => Promise<AnswerNeedsYouResult>;
  testIdPrefix: string;
}

export function NeedsYouReplyForm({
  nodeId,
  onSubmitAnswer,
  testIdPrefix,
}: NeedsYouReplyFormProps) {
  const [reply, setReply] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = reply.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    setError(null);
    const res = await onSubmitAnswer(nodeId, trimmed);
    setSubmitting(false);
    if (res.ok) {
      setReply('');
    } else {
      setError(res.error || 'Could not send answer.');
    }
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="mt-2 space-y-1.5">
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={reply}
          onChange={(e) => {
            setReply(e.target.value);
            if (error) setError(null);
          }}
          disabled={submitting}
          placeholder="Type your answer…"
          aria-label="Reply to question"
          data-testid={`${testIdPrefix}-input`}
          className="h-8 min-w-0 flex-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[16px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)] disabled:opacity-60 sm:text-[13px]"
        />
        <button
          type="submit"
          disabled={submitting || reply.trim().length === 0}
          data-testid={`${testIdPrefix}-submit`}
          className="h-8 shrink-0 rounded-[6px] bg-[var(--btn-primary)] px-3 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-40 cursor-pointer disabled:cursor-default"
        >
          {submitting ? 'Sending…' : 'Send'}
        </button>
      </div>
      {error && (
        <p data-testid={`${testIdPrefix}-error`} className="text-[12px] text-[var(--danger)]">
          {error}
        </p>
      )}
    </form>
  );
}
