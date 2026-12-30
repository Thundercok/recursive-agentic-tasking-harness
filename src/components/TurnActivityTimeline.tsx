import { memo, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileCode2,
  Loader2,
  Square,
  Terminal,
  XCircle,
} from 'lucide-react';
import { formatTokenCount } from '../engine/uiDisplay';
import type { RawLogEntry } from '../engine/workGraph';

export interface ActivityStepItem {
  id: string;
  label: string;
  detail?: string;
  status: 'done' | 'running' | 'failed';
  stdout?: string;
}

export interface TurnActivityTimelineProps {
  entry?: RawLogEntry;
  files?: readonly string[];
  isRunning?: boolean;
  elapsedSec?: number;
  liveText?: string;
  onStop?: () => void;
  onPreviewFile?: (filePath: string, diffText?: string) => void;
}

export const TurnActivityTimeline = memo(function TurnActivityTimeline({
  entry,
  files = [],
  isRunning = false,
  elapsedSec,
  liveText,
  onStop,
  onPreviewFile,
}: TurnActivityTimelineProps) {
  const [expanded, setExpanded] = useState(isRunning);
  const [openOutputId, setOpenOutputId] = useState<string | null>(null);

  const steps = useMemo<ActivityStepItem[]>(() => {
    const list: ActivityStepItem[] = [];
    const touchedFiles = files.length > 0 ? files : [];

    if (touchedFiles.length > 0) {
      list.push({
        id: 'read',
        label: `Inspected ${touchedFiles.length} file${touchedFiles.length === 1 ? '' : 's'}`,
        detail: touchedFiles.slice(0, 3).join(', '),
        status: 'done',
      });
    }

    if (entry?.diff && entry.diff.trim()) {
      const diffLines = entry.diff.split('\n');
      const added = diffLines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).length;
      const removed = diffLines.filter((l) => l.startsWith('-') && !l.startsWith('---')).length;
      list.push({
        id: 'edit',
        label: `Applied worktree patch (+${added} / -${removed})`,
        detail: touchedFiles[0] || 'unified diff',
        status: 'done',
        stdout: entry.diff.trim().slice(0, 1400),
      });
    }

    if (entry?.checkPassed === true) {
      list.push({
        id: 'check',
        label: 'Verified check suite passed',
        detail: formatTokenCount(entry.tokens) ? `${formatTokenCount(entry.tokens)} tokens` : 'exit 0',
        status: 'done',
      });
    } else if (entry?.checkPassed === false) {
      list.push({
        id: 'check',
        label: 'Verification check failed',
        detail: 'non-zero exit',
        status: 'failed',
        stdout: entry.content.slice(0, 800),
      });
    }

    if (isRunning) {
      list.push({
        id: 'live',
        label: 'Streaming agent response…',
        detail: elapsedSec !== undefined ? `${elapsedSec}s elapsed` : 'active',
        status: 'running',
        stdout: liveText?.trim() ? liveText.trim().slice(-600) : undefined,
      });
    }

    return list;
  }, [entry, files, isRunning, elapsedSec, liveText]);

  if (steps.length === 0) return null;

  const summaryBits: string[] = [];
  if (files.length > 0) summaryBits.push(`${files.length} file${files.length === 1 ? '' : 's'}`);
  if (entry?.diff && entry.diff.trim()) summaryBits.push('diff ready');
  if (entry?.checkPassed === true) summaryBits.push('check passed');
  if (entry?.checkPassed === false) summaryBits.push('check failed');
  if (isRunning) summaryBits.push('running');

  return (
    <div
      data-testid="turn-activity-timeline"
      className="my-2 overflow-hidden rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)] text-[12.5px]"
    >
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
        >
          {expanded ? <ChevronDown size={13} className="shrink-0" /> : <ChevronRight size={13} className="shrink-0" />}
          {isRunning ? (
            <Loader2 size={12.5} className="shrink-0 animate-spin text-[var(--accent)]" />
          ) : entry?.checkPassed === false ? (
            <XCircle size={12.5} className="shrink-0 text-[var(--danger)]" />
          ) : (
            <Terminal size={12.5} className="shrink-0 text-[var(--ok)]" />
          )}
          <span className="truncate font-medium text-[var(--ink)]">
            {isRunning ? 'Live activity' : `Activity (${steps.length} step${steps.length === 1 ? '' : 's'})`}
          </span>
          {summaryBits.length > 0 ? (
            <span className="truncate font-mono text-[11px] text-[var(--muted)]">
              · {summaryBits.join(' · ')}
            </span>
          ) : null}
        </button>

        <div className="flex shrink-0 items-center gap-2">
          {elapsedSec !== undefined ? (
            <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-[var(--muted)]">
              <Clock size={11} />
              {elapsedSec}s
            </span>
          ) : null}
          {isRunning && onStop ? (
            <button
              type="button"
              onClick={onStop}
              className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--danger)]/45 bg-[var(--danger)]/12 px-2 py-0.5 text-[11px] font-medium text-[var(--danger)] hover:bg-[var(--danger)]/20 cursor-pointer"
            >
              <Square size={10} />
              Stop
            </button>
          ) : null}
        </div>
      </div>

      {expanded ? (
        <div className="border-t border-[var(--border)]/70 px-3 py-2 space-y-2">
          {steps.map((step) => {
            const outputOpen = openOutputId === step.id;
            return (
              <div key={step.id} className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {step.status === 'running' ? (
                      <Loader2 size={12} className="shrink-0 animate-spin text-[var(--accent)]" />
                    ) : step.status === 'failed' ? (
                      <XCircle size={12} className="shrink-0 text-[var(--danger)]" />
                    ) : (
                      <CheckCircle2 size={12} className="shrink-0 text-[var(--ok)]" />
                    )}
                    <span className="text-[var(--ink)] font-medium truncate">{step.label}</span>
                    {step.detail ? (
                      <span className="truncate font-mono text-[11px] text-[var(--muted)]">
                        {step.detail}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {step.id === 'edit' && onPreviewFile && files[0] ? (
                      <button
                        type="button"
                        onClick={() => onPreviewFile(files[0], entry?.diff)}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent)]/10 cursor-pointer"
                      >
                        <FileCode2 size={11} />
                        Inspect diff
                      </button>
                    ) : null}
                    {step.stdout ? (
                      <button
                        type="button"
                        onClick={() => setOpenOutputId(outputOpen ? null : step.id)}
                        className="font-mono text-[11px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                      >
                        {outputOpen ? 'Hide output' : 'Output'}
                      </button>
                    ) : null}
                  </div>
                </div>
                {outputOpen && step.stdout ? (
                  <pre className="max-h-[160px] overflow-auto rounded-[6px] border border-[var(--border)] bg-[var(--bg)] p-2 font-mono text-[11px] leading-relaxed text-[var(--ink-secondary)] whitespace-pre-wrap">
                    {step.stdout}
                  </pre>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
});
