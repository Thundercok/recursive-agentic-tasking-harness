import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Code2,
  Eye,
  FileCode2,
  FolderGit2,
  GitCommitHorizontal,
  MessageSquare,
  MessageSquarePlus,
  Sparkles,
  X,
} from 'lucide-react';
import { apiFetch } from '../engine/apiToken';
import { chatOrbTone } from '../engine/chatOrbitLayout';
import {
  buildWikiBreadcrumbs,
  buildZeroTokenFieldNote,
  fieldNoteKey,
  type FieldNoteCommit,
  type FieldNoteOutlineItem,
  type FieldNoteTarget,
} from '../engine/fieldNotes';
import type { RepoGraphPayload } from '../engine/hexMap';
import type { ChatHealth } from '../engine/usage';
import type { WorkNode } from '../engine/workGraph';
import { ChatHealthBars } from './ChatHealthBars';
import { LiveZoomedHeroStage } from './LiveZoomedHeroStage';

interface LiveFieldNoteFetch {
  readmeIntro?: string;
  docstring?: string;
  outline?: FieldNoteOutlineItem[];
  commits?: FieldNoteCommit[];
  cachedExplanation?: string | null;
}

export interface FieldNoteDrawerProps {
  open: boolean;
  target: FieldNoteTarget | null;
  repoLabel: string;
  isCurrentRepoActive: boolean;
  graph?: RepoGraphPayload | null;
  nodes: readonly WorkNode[];
  liveAvailable?: boolean;
  cachedExplanations: Record<string, string>;
  canGoBack: boolean;
  canGoForward: boolean;
  onBack: () => void;
  onForward: () => void;
  onNavigate: (target: FieldNoteTarget) => void;
  onClose: () => void;
  /** On-demand cheap explanation trigger (never called on hover). */
  onExplain: (target: FieldNoteTarget, keyFileNames?: string[]) => Promise<void>;
  /** Primary action from Project Overview: start a new chat in this project. */
  onStartNewChat: (repoId: string) => void;
  /** Secondary action from Project Overview / Territory: open Files (HexMap) focused on repo/territory. */
  onOpenFilesMap: (repoId: string, partId?: string) => void;
  /** Opens a project's full Chat Orbit workspace directly (used when inspecting another repo from Projects). */
  onEnterProject?: (repoId: string) => void;
  /** Opens a specific chat node in Split Chat view. */
  onOpenChat: (chatId: string, repoId: string) => void;
  /** Opens a file in the full Artifact Viewer modal. */
  onPreviewFile?: (filePath: string) => void;
  /** Triggers Fresh Chat handoff from a chat Field Note. */
  onFreshChat?: (node: WorkNode) => void;
  handoffBusy?: boolean;
  liveHealthForChat?: ChatHealth | null;
  /** Gentle non-intrusive pulse when any agent is waiting on user input. */
  waitingCount?: number;
  firstWaitingTitle?: string;
  onJumpToWaiting?: () => void;
}

const STATUS_DOT: Record<WorkNode['status'], string> = {
  running: 'var(--ink)',
  queued: 'var(--ink)',
  needs_you: 'var(--accent)',
  red: 'var(--danger)',
  done: 'var(--ok)',
  proven: 'var(--ok)',
  pinned: 'var(--accent)',
};

const STATUS_LABEL: Record<WorkNode['status'], string> = {
  running: 'Running',
  queued: 'Queued',
  needs_you: 'Needs you',
  red: 'Failed',
  done: 'Done',
  proven: 'Proven',
  pinned: 'Pinned',
};

export function FieldNoteDrawer({
  open,
  target,
  repoLabel,
  isCurrentRepoActive,
  graph,
  nodes,
  liveAvailable = false,
  cachedExplanations,
  canGoBack,
  canGoForward,
  onBack,
  onForward,
  onNavigate,
  onClose,
  onExplain,
  onStartNewChat,
  onOpenFilesMap,
  onEnterProject,
  onOpenChat,
  onPreviewFile,
  onFreshChat,
  handoffBusy = false,
  liveHealthForChat,
  waitingCount = 0,
  firstWaitingTitle,
  onJumpToWaiting,
}: FieldNoteDrawerProps) {
  const [liveData, setLiveData] = useState<LiveFieldNoteFetch | null>(null);
  const [explaining, setExplaining] = useState(false);
  const [expandedOutlineId, setExpandedOutlineId] = useState<string | null>(null);

  const key = target ? fieldNoteKey(target) : '';

  useEffect(() => {
    setExpandedOutlineId(null);
    setLiveData(null);
    if (!open || !target || !liveAvailable || target.kind === 'chat') return;
    let cancelled = false;
    const params = new URLSearchParams({
      project: target.repoId,
      kind: target.kind,
    });
    if (target.filePath) params.set('path', target.filePath);
    if (target.partId) params.set('partId', target.partId);

    apiFetch(`/api/rat/field-note?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((payload) => {
        if (cancelled || !payload || !payload.ok) return;
        setLiveData({
          readmeIntro: typeof payload.readmeIntro === 'string' ? payload.readmeIntro : undefined,
          docstring: typeof payload.docstring === 'string' ? payload.docstring : undefined,
          outline: Array.isArray(payload.outline) ? payload.outline : undefined,
          commits: Array.isArray(payload.commits) ? payload.commits : undefined,
          cachedExplanation: typeof payload.cachedExplanation === 'string' ? payload.cachedExplanation : null,
        });
      })
      .catch(() => {
        // Offline/sample fallback already renders at 0 tokens
      });

    return () => {
      cancelled = true;
    };
  }, [open, key, liveAvailable, target]);

  const baseNote = useMemo(() => {
    if (!target) return null;
    return buildZeroTokenFieldNote(target, {
      repoLabel,
      graph,
      nodes,
      cachedExplanations,
    });
  }, [target, repoLabel, graph, nodes, cachedExplanations]);

  const note = useMemo(() => {
    if (!baseNote) return null;
    const mergedSummary =
      cachedExplanations[fieldNoteKey(baseNote.target)] ||
      liveData?.cachedExplanation ||
      liveData?.docstring ||
      liveData?.readmeIntro ||
      baseNote.summary;
    const mergedOutline =
      liveData?.outline && liveData.outline.length > 0 ? liveData.outline : baseNote.outline;
    const mergedCommits =
      liveData?.commits && liveData.commits.length > 0 ? liveData.commits : baseNote.commits;
    const mergedReadme = liveData?.readmeIntro || baseNote.readmeIntro;
    return {
      ...baseNote,
      summary: mergedSummary,
      needsExplain: !mergedSummary.trim() && baseNote.target.kind !== 'chat',
      readmeIntro: mergedReadme,
      outline: mergedOutline,
      commits: mergedCommits,
      health: liveHealthForChat ?? baseNote.health,
    };
  }, [baseNote, cachedExplanations, liveData, liveHealthForChat]);

  if (!open || !target || !note) return null;

  const breadcrumbs = buildWikiBreadcrumbs(target, repoLabel);
  const chatNode = target.kind === 'chat' ? nodes.find((n) => n.id === target.chatId) ?? null : null;
  const heroTone =
    target.kind === 'chat' && chatNode
      ? chatOrbTone(chatNode)
      : target.kind === 'project'
        ? (note.pulse?.failed ?? 0) > 0
          ? 'bad'
          : (note.pulse?.waiting ?? 0) > 0
            ? 'attn'
            : (note.pulse?.running ?? 0) > 0
              ? 'live'
              : 'done'
        : 'attn';

  const handleExplainClick = async () => {
    if (explaining) return;
    setExplaining(true);
    try {
      await onExplain(
        target,
        note.keyFiles?.map((f) => f.name)
      );
    } finally {
      setExplaining(false);
    }
  };

  return (
    <div
      data-testid="field-note-backdrop"
      onClick={onClose}
      className="fixed inset-0 z-[60] flex justify-end bg-black/22 backdrop-blur-[1.5px] transition-opacity"
    >
      <aside
        data-testid="field-note-drawer"
        role="dialog"
        aria-label={`Field Note: ${note.title}`}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        className="mt-[52px] mr-4 mb-5 flex w-full max-w-[420px] flex-col overflow-hidden rounded-[14px] border border-[var(--border)] bg-[var(--bg)]/96 text-[12.5px] shadow-[0_20px_54px_rgba(0,0,0,0.42)] backdrop-blur-md"
      >
        {/* Top Wiki Navigation Bar: Back / Forward + Breadcrumbs + Quiet Waiting Indicator + Close */}
        <header className="flex items-center justify-between gap-2 border-b border-[var(--border)]/80 bg-[var(--bg-subtle)]/55 px-3 py-2">
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <button
              type="button"
              data-testid="field-note-back"
              disabled={!canGoBack}
              onClick={onBack}
              title="Previous Field Note"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] disabled:opacity-30 cursor-pointer disabled:cursor-default"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="field-note-forward"
              disabled={!canGoForward}
              onClick={onForward}
              title="Next Field Note"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] disabled:opacity-30 cursor-pointer disabled:cursor-default"
            >
              <ArrowRight className="h-3.5 w-3.5" />
            </button>

            <nav aria-label="Field Note breadcrumbs" className="ml-1 flex min-w-0 items-center gap-1 overflow-hidden font-mono text-[10.5px]">
              {breadcrumbs.map((bc, idx) => (
                <span key={`${bc.label}-${idx}`} className="flex min-w-0 items-center gap-1">
                  {idx > 0 && <span className="text-[var(--muted)]/60">›</span>}
                  {bc.isCurrent ? (
                    <span className="truncate font-medium text-[var(--ink)]">{bc.label}</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onNavigate(bc.target)}
                      className="truncate text-[var(--muted)] hover:text-[var(--accent)] transition-colors cursor-pointer"
                    >
                      {bc.label}
                    </button>
                  )}
                </span>
              ))}
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {waitingCount > 0 && onJumpToWaiting && (
              <button
                type="button"
                data-testid="field-note-waiting-pill"
                onClick={onJumpToWaiting}
                title={firstWaitingTitle ? `Waiting on you: ${firstWaitingTitle}` : `${waitingCount} waiting on you`}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--accent)]/40 bg-[var(--accent-subtle)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--accent)] hover:border-[var(--accent)] transition-colors cursor-pointer"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
                <span>{waitingCount} waiting</span>
              </button>
            )}
            <button
              type="button"
              data-testid="field-note-close"
              onClick={onClose}
              title="Close Field Note (Esc)"
              className="flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </header>

        {/* Fused Live Zoomed Planet / Hex Hero Stage directly above the reading sheet */}
        <LiveZoomedHeroStage
          variant={target.kind === 'chat' && target.repoId === '_inbox' ? 'inbox' : target.kind}
          tone={heroTone}
          status={chatNode?.status ?? 'done'}
          loopPath={chatNode?.loopPath}
          artifactCount={note.touchedFiles?.length ?? note.keyFiles?.length ?? 0}
          waitingCount={note.pulse?.waiting ?? 0}
          linkCount={(note.uses?.length ?? 0) + (note.usedBy?.length ?? 0)}
          stageTag={note.eyebrow}
        />

        {/* Scrollable Editorial Reading Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3.5 [scrollbar-width:thin]">
          {/* Title & Concise 0-Token Summary */}
          <div>
            <h2 className="font-editorial text-[21px] leading-tight text-[var(--ink)]">
              {note.title}
            </h2>
            {note.summary ? (
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
                {note.summary}
              </p>
            ) : (
              <div className="mt-2 flex items-center justify-between gap-2 rounded-[8px] border border-dashed border-[var(--border)] bg-[var(--bg-subtle)]/40 px-3 py-2">
                <span className="text-[11.5px] text-[var(--muted)]">
                  No docstring or local note recorded yet.
                </span>
                <button
                  type="button"
                  data-testid="field-note-explain-btn"
                  disabled={explaining}
                  onClick={() => void handleExplainClick()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-[6px] border border-[var(--accent)]/40 bg-[var(--accent-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)] hover:border-[var(--accent)] transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <Sparkles className="h-3 w-3" />
                  <span>{explaining ? 'Explaining…' : 'Explain (cheap)'}</span>
                </button>
              </div>
            )}
          </div>

          {/* PROJECT OVERVIEW: Primary & Secondary Mission Control Actions */}
          {target.kind === 'project' && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="project-overview-start-chat"
                onClick={() => onStartNewChat(target.repoId)}
                className="inline-flex items-center gap-1.5 rounded-[8px] bg-[var(--btn-primary)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--btn-primary-ink)] transition-opacity hover:opacity-90 cursor-pointer"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" />
                <span>Start new chat</span>
              </button>
              <button
                type="button"
                data-testid="project-overview-open-files"
                onClick={() => onOpenFilesMap(target.repoId)}
                className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--ink)] hover:border-[var(--accent)]/50 hover:text-[var(--accent)] transition-colors cursor-pointer"
              >
                <FolderGit2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>Open Files map →</span>
              </button>
              {!isCurrentRepoActive && onEnterProject && (
                <button
                  type="button"
                  data-testid="project-overview-enter-project"
                  onClick={() => onEnterProject(target.repoId)}
                  className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--border)] px-2.5 py-1.5 text-[11.5px] text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <span>Open project</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}

          {/* PROJECT README INTRO */}
          {note.readmeIntro && (
            <section className="rounded-[9px] border border-[var(--border)]/80 bg-[var(--bg-subtle)]/45 p-3">
              <div className="mb-1 font-mono text-[9.5px] uppercase tracking-[0.12em] text-[var(--muted)]">
                README.md
              </div>
              <p className="text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                {note.readmeIntro}
              </p>
            </section>
          )}

          {/* PROJECT LIVE PULSE */}
          {note.pulse && (
            <section data-testid="project-overview-pulse" className="grid grid-cols-3 gap-2 rounded-[9px] border border-[var(--border)]/80 bg-[var(--bg-subtle)]/40 p-2.5 font-mono text-[11px] tabular-nums">
              <div>
                <div className="text-[9px] uppercase tracking-wider text-[var(--muted)]">Running</div>
                <div className="font-medium text-[var(--ink)]">{note.pulse.running}</div>
              </div>
              <div>
                <div className="text-[9px] uppercase tracking-wider text-[var(--muted)]">Needs you</div>
                <div className="font-medium text-[var(--accent)]">{note.pulse.waiting}</div>
              </div>
              <div>
                <div className="text-[9px] uppercase tracking-wider text-[var(--muted)]">Failed</div>
                <div className={`font-medium ${note.pulse.failed > 0 ? 'text-[var(--danger)]' : 'text-[var(--ink)]'}`}>
                  {note.pulse.failed}
                </div>
              </div>
              <div>
                <div className="text-[9px] uppercase tracking-wider text-[var(--muted)]">Git dirty</div>
                <div className="font-medium text-[var(--ink)]">{note.pulse.dirty} files</div>
              </div>
              <div>
                <div className="text-[9px] uppercase tracking-wider text-[var(--muted)]">Ahead</div>
                <div className="font-medium text-[var(--ok)]">+{note.pulse.ahead}</div>
              </div>
              <div>
                <div className="text-[9px] uppercase tracking-wider text-[var(--muted)]">Tokens</div>
                <div className="font-medium text-[var(--ink)]">
                  {note.pulse.totalTokens > 0 ? `${Math.round(note.pulse.totalTokens / 1000)}k` : '0k'}
                </div>
              </div>
            </section>
          )}

          {/* CHAT HEALTH BARS when reading a Chat Field Note */}
          {target.kind === 'chat' && note.health && chatNode && (
            <ChatHealthBars
              health={note.health}
              busy={handoffBusy}
              onFreshChat={() => onFreshChat?.(chatNode)}
            />
          )}

          {/* HOTTEST TERRITORIES (Project Overview → clickable wiki chips) */}
          {note.hotTerritories && note.hotTerritories.length > 0 && (
            <section className="space-y-1.5">
              <div className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-[var(--muted)]">
                Hottest Areas
              </div>
              <div className="flex flex-wrap gap-1.5">
                {note.hotTerritories.map((chip) => (
                  <button
                    key={fieldNoteKey(chip.target)}
                    type="button"
                    data-testid={`field-note-territory-${chip.target.partId}`}
                    onClick={() => onNavigate(chip.target)}
                    className="inline-flex items-center gap-1.5 rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)]/70 px-2.5 py-1 text-[11px] text-[var(--ink)] hover:border-[var(--accent)]/60 hover:text-[var(--accent)] transition-colors cursor-pointer"
                  >
                    <span>{chip.label}</span>
                    {typeof chip.count === 'number' && (
                      <span className="font-mono text-[10px] tabular-nums text-[var(--muted)]">{chip.count}</span>
                    )}
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* TERRITORY KEY FILES (clickable to hop into File Field Note) */}
          {note.keyFiles && note.keyFiles.length > 0 && (
            <section className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-[var(--muted)]">
                  Key Files
                </span>
                <button
                  type="button"
                  onClick={() => onOpenFilesMap(target.repoId, target.partId)}
                  className="font-mono text-[10px] text-[var(--accent)] hover:underline cursor-pointer"
                >
                  Inspect on HexMap →
                </button>
              </div>
              <div className="space-y-1">
                {note.keyFiles.map((kf) => (
                  <button
                    key={kf.path}
                    type="button"
                    data-testid={`field-note-file-link-${kf.path}`}
                    onClick={() => onNavigate(kf.target)}
                    className="group flex w-full flex-col rounded-[8px] border border-[var(--border)]/70 bg-[var(--bg-subtle)]/35 px-2.5 py-1.5 text-left hover:border-[var(--accent)]/55 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-1.5">
                      <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                      <span className="truncate font-mono text-[11.5px] font-medium text-[var(--ink)] group-hover:text-[var(--accent)]">
                        {kf.name}
                      </span>
                    </div>
                    <span className="mt-0.5 line-clamp-1 text-[11px] text-[var(--muted)]">
                      {kf.purpose}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* FILE NAVIGABLE OUTLINE WITH INLINE SNIPPET PREVIEW */}
          {note.outline && note.outline.length > 0 && (
            <section data-testid="field-note-outline" className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-[var(--muted)]">
                  Outline ({note.outline.length})
                </span>
                {target.filePath && onPreviewFile && (
                  <button
                    type="button"
                    onClick={() => onPreviewFile(target.filePath!)}
                    className="inline-flex items-center gap-1 font-mono text-[10px] text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    <Eye className="h-3 w-3" />
                    <span>Full file</span>
                  </button>
                )}
              </div>
              <div className="space-y-1">
                {note.outline.map((item) => {
                  const isOpen = expandedOutlineId === item.id;
                  return (
                    <div
                      key={item.id}
                      className="overflow-hidden rounded-[8px] border border-[var(--border)]/75 bg-[var(--bg-subtle)]/35"
                    >
                      <button
                        type="button"
                        data-testid={`field-note-outline-${item.name}`}
                        onClick={() => setExpandedOutlineId((cur) => (cur === item.id ? null : item.id))}
                        className="flex w-full items-start gap-2 px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]/50 transition-colors cursor-pointer"
                      >
                        {isOpen ? (
                          <ChevronDown className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                        ) : (
                          <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-mono text-[11.5px] font-medium text-[var(--ink)]">
                              <span className="mr-1.5 text-[9.5px] uppercase text-[var(--accent)]">
                                {item.kind === 'class' ? 'cls' : item.kind === 'heading' ? 'sec' : 'fn'}
                              </span>
                              {item.name}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--muted)]">
                              L{item.line}
                            </span>
                          </div>
                          {item.doc && (
                            <p className="mt-0.5 line-clamp-2 text-[11px] text-[var(--muted)]">
                              {item.doc}
                            </p>
                          )}
                        </div>
                      </button>
                      {isOpen && item.snippet && (
                        <pre
                          data-testid={`field-note-snippet-${item.name}`}
                          className="overflow-x-auto border-t border-[var(--border)]/65 bg-[var(--bg)] px-2.5 py-2 font-mono text-[10.5px] leading-relaxed text-[var(--ink-secondary)]"
                        >
                          <code>{item.snippet}</code>
                        </pre>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* CLICKABLE WIKI CONNECTIONS: → uses / ← used by (imports & territory edges) */}
          {((note.uses && note.uses.length > 0) || (note.usedBy && note.usedBy.length > 0)) && (
            <section className="space-y-2 border-t border-[var(--border)]/70 pt-3">
              {note.uses && note.uses.length > 0 && (
                <div className="space-y-1">
                  <div className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-[var(--muted)]">
                    → {target.kind === 'file' ? 'Imports' : 'Uses'}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {note.uses.map((chip) => (
                      <button
                        key={`u-${fieldNoteKey(chip.target)}`}
                        type="button"
                        onClick={() => onNavigate(chip.target)}
                        className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--ink-secondary)] hover:border-[var(--accent)]/60 hover:text-[var(--accent)] transition-colors cursor-pointer"
                      >
                        <Code2 className="h-3 w-3 opacity-70" />
                        <span>{chip.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {note.usedBy && note.usedBy.length > 0 && (
                <div className="space-y-1">
                  <div className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-[var(--muted)]">
                    ← {target.kind === 'file' ? 'Imported by' : 'Used by'}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {note.usedBy.map((chip) => (
                      <button
                        key={`ub-${fieldNoteKey(chip.target)}`}
                        type="button"
                        onClick={() => onNavigate(chip.target)}
                        className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--ink-secondary)] hover:border-[var(--accent)]/60 hover:text-[var(--accent)] transition-colors cursor-pointer"
                      >
                        <span>{chip.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* TOUCHED FILES (for Chat Field Note → clickable into File Field Notes) */}
          {note.touchedFiles && note.touchedFiles.length > 0 && (
            <section className="space-y-1.5">
              <div className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-[var(--muted)]">
                Touched Files
              </div>
              <div className="space-y-1">
                {note.touchedFiles.map((tf) => (
                  <button
                    key={tf.path}
                    type="button"
                    onClick={() => onNavigate(tf.target)}
                    className="flex w-full items-center justify-between gap-2 rounded-[7px] border border-[var(--border)]/70 bg-[var(--bg-subtle)]/35 px-2.5 py-1.5 text-left hover:border-[var(--accent)]/55 transition-colors cursor-pointer"
                  >
                    <span className="truncate font-mono text-[11px] text-[var(--ink)]">{tf.path}</span>
                    <span className="shrink-0 font-mono text-[10px] tabular-nums">
                      {typeof tf.added === 'number' && tf.added > 0 && (
                        <span className="text-[var(--ok)]">+{tf.added}</span>
                      )}
                      {typeof tf.removed === 'number' && tf.removed > 0 && (
                        <span className="ml-1 text-[var(--danger)]">-{tf.removed}</span>
                      )}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* OPEN CHAT button when viewing a Chat Field Note */}
          {target.kind === 'chat' && target.chatId && (
            <button
              type="button"
              onClick={() => onOpenChat(target.chatId!, target.repoId)}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-[8px] bg-[var(--btn-primary)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--btn-primary-ink)] hover:opacity-90 cursor-pointer"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              <span>Open conversation</span>
            </button>
          )}

          {/* RECENT COMMITS */}
          {note.commits && note.commits.length > 0 && (
            <section className="space-y-1.5 border-t border-[var(--border)]/70 pt-3">
              <div className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-[var(--muted)]">
                Recent Commits
              </div>
              <div className="space-y-1.5">
                {note.commits.map((c) => (
                  <div key={c.hash} className="flex items-start gap-2 text-[11.5px]">
                    <GitCommitHorizontal className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[var(--ink-secondary)]">{c.subject}</div>
                      <div className="font-mono text-[10px] text-[var(--muted)]">
                        {c.hash} · {c.when}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* RELATED / ACTIVE CHATS */}
          {note.relatedChats && note.relatedChats.length > 0 && (
            <section className="space-y-1.5 border-t border-[var(--border)]/70 pt-3">
              <div className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-[var(--muted)]">
                {target.kind === 'project' ? 'Active & Recent Chats' : 'Related Chats'}
              </div>
              <div className="space-y-1">
                {note.relatedChats.map((rc) => (
                  <div
                    key={rc.id}
                    className="flex items-center justify-between gap-2 rounded-[7px] px-2 py-1 hover:bg-[var(--bg-subtle)] transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenChat(rc.id, target.repoId)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                    >
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: STATUS_DOT[rc.status] }}
                      />
                      <span className="truncate text-[11.5px] text-[var(--ink)]">{rc.title}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onNavigate(rc.target)}
                      className="shrink-0 whitespace-nowrap font-mono text-[9.5px] text-[var(--muted)] hover:text-[var(--accent)] cursor-pointer"
                    >
                      {STATUS_LABEL[rc.status] ?? rc.status}
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </aside>
    </div>
  );
}
