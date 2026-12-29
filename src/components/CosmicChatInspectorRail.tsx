import { useMemo, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  Copy,
  Download,
  Eye,
  FileDown,
  FileText,
  FolderGit2,
  GitBranch,
  Paperclip,
} from 'lucide-react';
import { chatOrbTone, type ChatOrbTone } from '../engine/chatOrbitLayout';
import { ownWords } from '../engine/chatLog';
import { buildSampleArtifactPreview } from '../engine/docxIntegrity';
import { loopOf } from '../engine/hexMap';
import { buildPlanetWrapRing } from '../engine/planetRingGeometry';
import { agentName } from '../engine/turnSetup';
import type { ChatHealth } from '../engine/usage';
import type { MadeFile } from '../hooks/useChatLogs';
import { formatNodeStatusLabel, formatShortAge, type RawLogEntry, type WorkNode } from '../engine/workGraph';
import { ChatHealthBars } from './ChatHealthBars';
import { CosmicDefs, miniHexPath } from './CosmicDefs';
import { DocxIntegrityCard } from './DocxIntegrityCard';
import { ExpandableFileDiffs } from './ExpandableFileDiffs';

export interface AttachedDocument {
  path: string;
  name: string;
  ext: string;
}

const ATTACHMENT_PATH_RE =
  /^\/[^\n]+\.(doc|docx|pdf|xlsx|xls|csv|tsv|txt|md|json|rtf|odt|png|jpe?g|gif|webp|bmp)$/i;

/** Extracts deduplicated attached document/image paths from leading lines of user turns. */
export function extractAttachedDocs(
  messages: readonly RawLogEntry[],
  repoId: string
): AttachedDocument[] {
  const seen = new Set<string>();
  const out: AttachedDocument[] = [];
  for (const entry of messages) {
    if (entry.role !== 'user') continue;
    const raw = ownWords(entry.content, repoId);
    for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
      const trimmed = line.trim();
      if (ATTACHMENT_PATH_RE.test(trimmed)) {
        if (seen.has(trimmed)) continue;
        seen.add(trimmed);
        const base = trimmed.slice(trimmed.lastIndexOf('/') + 1);
        const dot = base.lastIndexOf('.');
        out.push({
          path: trimmed,
          name: base.replace(/^\d{8}-\d{6}-[a-f0-9]{8}-/i, ''),
          ext: dot >= 0 ? base.slice(dot + 1).toUpperCase() : 'FILE',
        });
      } else if (trimmed !== '') {
        break;
      }
    }
  }
  return out;
}

const TONE_SPHERE: Record<ChatOrbTone, string> = {
  live: 'url(#cos-sphere-live)',
  attn: 'url(#cos-sphere-warm)',
  bad: 'url(#cos-sphere-bad)',
  done: 'url(#cos-sphere-done)',
  calm: 'url(#cos-sphere-calm)',
};

const TONE_HALO: Record<ChatOrbTone, string> = {
  live: 'url(#cos-halo-live)',
  attn: 'url(#cos-halo-warm)',
  bad: 'url(#cos-halo-bad)',
  done: 'url(#cos-halo-done)',
  calm: 'url(#cos-halo-calm)',
};

const TONE_DOT: Record<ChatOrbTone, string> = {
  live: 'var(--ink)',
  attn: 'var(--accent)',
  bad: 'var(--danger)',
  done: 'var(--ok)',
  calm: 'var(--muted)',
};

const RING_STROKE = {
  ok: '#6FB592',
  bad: '#E06C65',
  now: 'var(--ink)',
  attn: '#D97757',
};

const NO_FILES: readonly MadeFile[] = [];

type InspectorTab = 'files' | 'vitals' | 'related';

export interface CosmicChatInspectorRailProps {
  node: WorkNode;
  repoId: string;
  repoLabel: string;
  messages: readonly RawLogEntry[];
  effectiveDiff?: string;
  health?: ChatHealth | null;
  /** Every run of the chat, also one that ended without an answer; null when no agent reported any. */
  tokens?: number | null;
  /** Files the agent made that no diff shows. */
  made?: readonly MadeFile[];
  handoffBusy: boolean;
  onFreshChat: () => void;
  checkpointSlot: ReactNode;
  parents: readonly WorkNode[];
  childrenNodes: readonly WorkNode[];
  siblings: readonly WorkNode[];
  onJumpToNode: (node: WorkNode) => void;
  getHoverProps?: (node: WorkNode) => Record<string, unknown>;
  onOpenFileInMap?: (filePath: string) => void;
  onPreviewFile?: (filePath: string, diffText?: string) => void;
  onAttachToReply?: (filePath: string) => void;
  onRevealFile?: (filePath: string) => void;
  onResolveConflict?: (sharedFile: string) => void;
  onOpenFilesMap?: () => void;
  onForkSubchat?: () => void;
  widthPx: number;
  rightInsetPx: number;
}

export function CosmicChatInspectorRail({
  node,
  repoId,
  repoLabel,
  messages,
  effectiveDiff,
  health,
  tokens = null,
  made = NO_FILES,
  handoffBusy,
  onFreshChat,
  checkpointSlot,
  parents,
  childrenNodes,
  siblings,
  onJumpToNode,
  getHoverProps,
  onOpenFileInMap,
  onPreviewFile,
  onAttachToReply,
  onRevealFile,
  onResolveConflict,
  onOpenFilesMap,
  onForkSubchat,
  widthPx,
  rightInsetPx,
}: CosmicChatInspectorRailProps) {
  const [activeTab, setActiveTab] = useState<InspectorTab>('files');
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  const isInbox = repoId === '_inbox';
  const tone = chatOrbTone(node);
  const { loop, round } = useMemo(() => loopOf(node.loopPath ?? [], node.status), [node.loopPath, node.status]);
  const wrapRing = useMemo(
    () =>
      buildPlanetWrapRing(10.5, loop, {
        round,
        needsYou: node.status === 'needs_you',
        tiltDeg: -18,
      }),
    [loop, round, node.status]
  );

  const attachedDocs = useMemo(() => extractAttachedDocs(messages, repoId), [messages, repoId]);

  const docxCandidate = useMemo(() => {
    const outDoc = node.files.find((f) => /\.(docx|doc)$/i.test(f.path))?.path;
    if (outDoc) return outDoc;
    const inDoc = attachedDocs.find((d) => /\.(docx|doc)$/i.test(d.path))?.path;
    return inDoc ?? null;
  }, [node.files, attachedDocs]);

  const docxIntegrityReport = useMemo(() => {
    if (!docxCandidate) return null;
    return buildSampleArtifactPreview(docxCandidate).integrity ?? null;
  }, [docxCandidate]);

  const diffCount = useMemo(() => {
    const logDiffs = messages.filter((m) => m.diff && m.diff.trim()).length;
    if (logDiffs > 0) return logDiffs;
    return effectiveDiff && effectiveDiff.trim() ? 1 : 0;
  }, [effectiveDiff, messages]);

  const checkStats = useMemo(() => {
    let passed = 0;
    let failed = 0;
    for (const m of messages) {
      if (m.checkPassed === true) passed++;
      if (m.checkPassed === false) failed++;
    }
    return { passed, failed };
  }, [messages]);

  const totalArtifacts = node.files.length + attachedDocs.length + made.length;
  // What RAT wrote itself is not a turn of the user's
  const turns = messages.filter((m) => m.role === 'user' && m.by !== 'rat').length;
  const usedText = tokens ? `${Math.round(tokens / 1000)}k` : '—';

  const copyFilePath = async (filePath: string) => {
    try {
      await navigator.clipboard.writeText(filePath);
      setCopiedPath(filePath);
      setTimeout(() => setCopiedPath((cur) => (cur === filePath ? null : cur)), 1500);
    } catch {
      // clipboard unavailable
    }
  };

  const handleExportMarkdown = () => {
    const lines: string[] = [
      `# ${node.title}`,
      '',
      `- **Project:** ${repoLabel}`,
      `- **Status:** ${formatNodeStatusLabel(node)} (Round ${round})`,
      `- **Agent:** ${agentName(node.agent)}`,
      `- **Tokens:** ${tokens ? tokens.toLocaleString() : 'not reported'}`,
      '',
    ];
    if (node.summary) {
      lines.push('## Summary', '', node.summary, '');
    }
    if (attachedDocs.length > 0) {
      lines.push('## Uploaded Inputs', '');
      for (const d of attachedDocs) lines.push(`- \`${d.name}\` (${d.path})`);
      lines.push('');
    }
    if (node.files.length > 0) {
      lines.push('## Changed Files', '');
      for (const f of node.files) {
        const stat = [
          typeof f.added === 'number' ? `+${f.added}` : '',
          typeof f.removed === 'number' ? `-${f.removed}` : '',
        ]
          .filter(Boolean)
          .join(' ');
        lines.push(`- \`${f.path}\`${stat ? ` (${stat})` : ''}`);
      }
      lines.push('');
    }
    if (messages.length > 0) {
      lines.push('## Conversation Log', '');
      for (const m of messages) {
        lines.push(`### ${m.by === 'rat' ? 'RAT' : m.role === 'user' ? 'User' : agentName(node.agent)}`);
        lines.push(ownWords(m.content, repoId) || m.content);
        lines.push('');
      }
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${node.id.replace(/[^a-z0-9_-]/gi, '_')}-report.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      data-testid="chat-right-focus-panel"
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        top: '104px',
        right: `${rightInsetPx}px`,
        width: `${widthPx}px`,
        maxHeight: 'calc(100vh - 122px)',
      }}
      className="pointer-events-auto fixed z-40 hidden flex-col gap-2.5 md:flex"
    >
      {/* Live Zoomed-In Hero Planet floating above the inspector menu (not a tiny thumbnail!) */}
      <div className="relative flex flex-col items-center justify-center overflow-visible rounded-[12px] border border-[var(--border)]/70 bg-[var(--bg)]/88 px-4 pt-3 pb-2.5 shadow-[0_14px_38px_rgba(0,0,0,0.34)] backdrop-blur-md">
        <svg width={180} height={106} viewBox="-90 -53 180 106" className="overflow-visible" aria-hidden="true">
          <CosmicDefs />
          <ellipse cx={0} cy={0} rx={78} ry={30} fill="none" stroke="var(--ink)" strokeOpacity={0.07} strokeDasharray="3 5" />
          <circle r={46} fill={TONE_HALO[tone]} opacity={0.85} className={tone === 'live' ? 'orbit-pulse' : undefined} />
          {isInbox ? (
            <>
              <line x1={-34} y1={0} x2={34} y2={0} stroke={TONE_DOT[tone]} strokeWidth={1.1} strokeOpacity={0.7} />
              <line x1={0} y1={-34} x2={0} y2={34} stroke={TONE_DOT[tone]} strokeWidth={1.1} strokeOpacity={0.7} />
              <circle r={15} fill={TONE_SPHERE[tone]} />
            </>
          ) : (
            <g transform="scale(2.1)">
              {wrapRing.outerHalo ? (
                <path
                  d={wrapRing.outerHalo.backPath}
                  fill="none"
                  stroke="var(--muted)"
                  strokeWidth={0.7}
                  strokeDasharray="2.5 2.5"
                  strokeOpacity={0.5}
                />
              ) : null}
              <path
                d={wrapRing.backTrackPath}
                fill="none"
                stroke="var(--border)"
                strokeWidth={1.4}
                strokeOpacity={0.55}
              />
              {wrapRing.segments.map((seg) =>
                seg.backPath ? (
                  <path
                    key={`rb-${seg.index}`}
                    d={seg.backPath}
                    fill="none"
                    stroke={RING_STROKE[seg.state]}
                    strokeWidth={1.7}
                    strokeLinecap="round"
                    strokeOpacity={0.68}
                  />
                ) : null
              )}
              <circle r={10.5} fill={TONE_SPHERE[tone]} />
              <path
                d={wrapRing.frontTrackPath}
                fill="none"
                stroke="var(--border)"
                strokeWidth={1.4}
                strokeOpacity={0.45}
              />
              {wrapRing.segments.map((seg) =>
                seg.frontPath ? (
                  <path
                    key={`rf-${seg.index}`}
                    d={seg.frontPath}
                    fill="none"
                    stroke={RING_STROKE[seg.state]}
                    strokeWidth={1.85}
                    strokeLinecap="round"
                  />
                ) : null
              )}
              {wrapRing.outerHalo ? (
                <path
                  d={wrapRing.outerHalo.frontPath}
                  fill="none"
                  stroke="var(--muted)"
                  strokeWidth={0.75}
                  strokeDasharray="2.5 2.5"
                  strokeOpacity={0.65}
                />
              ) : null}
            </g>
          )}
        </svg>
        <div className="mt-1 flex w-full items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
          <span className="min-w-0 truncate">{isInbox ? 'Inbox star' : repoLabel}</span>
          <span className="shrink-0 whitespace-nowrap" style={{ color: TONE_DOT[tone] }}>
            {round > 1 ? `r${round} · ` : ''}
            {formatNodeStatusLabel(node)}
          </span>
        </div>
        <div className="mt-0.5 w-full text-center font-editorial text-[16px] leading-snug text-[var(--ink)]">
          {node.title}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
          <span>{agentName(node.agent)}</span>
          <span aria-hidden="true">·</span>
          <span>{formatShortAge(node.updatedMinutesAgo)}</span>
          {tokens ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{usedText} tokens</span>
            </>
          ) : null}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[12px] border border-[var(--border)] bg-[var(--bg)]/95 text-[12px] shadow-[0_14px_38px_rgba(0,0,0,0.28)] backdrop-blur-md">
        {(onOpenFilesMap || onForkSubchat) ? (
          <div className="flex items-center justify-between gap-3 border-b border-[var(--border)]/80 px-4 py-2 text-[11px]">
              {!isInbox && onOpenFilesMap ? (
                <button
                  type="button"
                  data-testid="inspector-open-files-map-btn"
                  onClick={onOpenFilesMap}
                  className="inline-flex items-center gap-1 text-[var(--ink-secondary)] hover:text-[var(--accent)] transition-colors cursor-pointer"
                >
                  <FolderGit2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>Files map</span>
                  <ArrowUpRight className="h-3 w-3 opacity-70" />
                </button>
              ) : null}
              {onForkSubchat && !node.isCollapsedStack ? (
                <button
                  type="button"
                  data-testid="inspector-fork-subchat-btn"
                  onClick={onForkSubchat}
                  className="inline-flex items-center gap-1 text-[var(--ink-secondary)] hover:text-[var(--accent)] transition-colors cursor-pointer"
                >
                  <GitBranch className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>Fork sub-chat</span>
                </button>
              ) : null}
            </div>
          ) : null}

        {/* Dedicated 3-Tab Switcher */}
        <div
          role="tablist"
          aria-label="Chat inspector tabs"
          className="grid grid-cols-3 border-b border-[var(--border)]/80 bg-[var(--bg-subtle)]/55 p-1 gap-1"
        >
          {(
            [
              { id: 'files', label: `Files${totalArtifacts > 0 ? ` (${totalArtifacts})` : ''}` },
              { id: 'vitals', label: 'Vitals' },
              {
                id: 'related',
                label: `Related${parents.length + childrenNodes.length > 0 ? ` (${parents.length + childrenNodes.length})` : ''}`,
              },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              role="tab"
              type="button"
              aria-selected={activeTab === t.id}
              data-testid={`inspector-tab-${t.id}`}
              onClick={() => setActiveTab(t.id)}
              className={`rounded-[6px] py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                activeTab === t.id
                  ? 'bg-[var(--bg)] text-[var(--ink)] shadow-xs border border-[var(--border)]'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Scrollable Tab Body */}
        <div className="max-h-[calc(100vh-250px)] overflow-y-auto px-4 py-3 [scrollbar-width:thin]">
          {/* TAB 1: FILES & DIFFS */}
          {activeTab === 'files' ? (
            <div data-testid="inspector-artifacts-section" className="space-y-3.5">
              {/* Shared-file conflict callout */}
              {node.sharedFile ? (
                <div className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-2.5 py-2 text-[11px]">
                  <div className="flex items-center gap-1.5 min-w-0 text-[var(--warning)]">
                    <AlertTriangle size={13} className="shrink-0" />
                    <span className="truncate font-mono">
                      Shared: {node.sharedFile}
                    </span>
                  </div>
                  {onResolveConflict ? (
                    <button
                      type="button"
                      onClick={() => onResolveConflict(node.sharedFile!)}
                      className="shrink-0 rounded-[5px] bg-[var(--warning)]/20 px-2 py-0.5 text-[10.5px] font-medium text-[var(--warning)] hover:bg-[var(--warning)]/30 cursor-pointer"
                    >
                      Compare
                    </button>
                  ) : null}
                </div>
              ) : null}

              {/* What the agent made comes first: it is what one opens the chat for */}
              {made.length > 0 ? (
                <div className="space-y-1.5" data-testid="made-files">
                  <span className="font-mono text-[10px] uppercase tracking-[0.11em] text-[var(--muted)]">Made in this chat</span>
                  <div className="space-y-1">
                    {made.map((file) => (
                      <div
                        key={file.path}
                        className="flex items-center gap-1.5 rounded-[7px] border border-[var(--ok)]/45 bg-[var(--bg-subtle)]/40 px-2 py-1.5 text-[11.5px]"
                      >
                        <button
                          type="button"
                          title={file.path}
                          onClick={() => onPreviewFile?.(file.path)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left text-[var(--ink)] hover:text-[var(--accent)] cursor-pointer"
                        >
                          <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--ok)]" />
                          <span className="min-w-0 [overflow-wrap:anywhere]">{file.name}</span>
                        </button>
                        {onRevealFile ? (
                          <button
                            type="button"
                            onClick={() => onRevealFile(file.path)}
                            className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
                          >
                            Show in Finder
                          </button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* Uploaded Inputs */}
              {attachedDocs.length > 0 ? (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[10px] uppercase tracking-[0.11em] text-[var(--muted)]">
                      Uploaded Inputs
                    </span>
                    <span className="font-mono text-[10px] tabular-nums text-[var(--muted)]">
                      {attachedDocs.length}
                    </span>
                  </div>
                  <div className="space-y-1">
                    {attachedDocs.map((doc) => (
                      <div
                        key={doc.path}
                        data-testid={`artifact-doc-${doc.name}`}
                        className="group flex items-center gap-1.5 rounded-[7px] border border-[var(--border)]/70 bg-[var(--bg-subtle)]/40 px-2 py-1.5 text-[11.5px] hover:border-[var(--accent)]/50 transition-colors"
                      >
                        <button
                          type="button"
                          onClick={() => onPreviewFile?.(doc.path)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                          title={`Preview ${doc.name}`}
                        >
                          <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                          <span className="min-w-0 flex-1 truncate text-[var(--ink)] group-hover:text-[var(--accent)]">
                            {doc.name}
                          </span>
                          <span className="shrink-0 rounded bg-[var(--bg)] px-1 py-0.5 font-mono text-[9.5px] text-[var(--muted)] border border-[var(--border)]/70">
                            {doc.ext}
                          </span>
                        </button>
                        <div className="flex shrink-0 items-center gap-0.5 opacity-80 group-hover:opacity-100">
                          {onPreviewFile ? (
                            <button
                              type="button"
                              onClick={() => onPreviewFile(doc.path)}
                              title="Preview"
                              className="flex h-6 w-6 items-center justify-center rounded text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
                            >
                              <Eye size={12} />
                            </button>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => void copyFilePath(doc.path)}
                            title="Copy path"
                            className="flex h-6 w-6 items-center justify-center rounded text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
                          >
                            {copiedPath === doc.path ? (
                              <Check size={12} className="text-[var(--ok)]" />
                            ) : (
                              <Copy size={12} />
                            )}
                          </button>
                          {onAttachToReply ? (
                            <button
                              type="button"
                              onClick={() => onAttachToReply(doc.path)}
                              title="Attach to reply"
                              className="flex h-6 w-6 items-center justify-center rounded text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)] cursor-pointer"
                            >
                              <Paperclip size={12} />
                            </button>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* Content Integrity Card for .docx / .doc workflows */}
              {docxIntegrityReport && docxCandidate ? (
                <div className="space-y-1.5">
                  <DocxIntegrityCard report={docxIntegrityReport} compact />
                  {onPreviewFile ? (
                    <button
                      type="button"
                      onClick={() => onPreviewFile(docxCandidate)}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      <Eye size={12} />
                      Open full document outline &amp; pages
                    </button>
                  ) : null}
                </div>
              ) : null}

              {/* Generated Outputs & Changed Files with Expandable Inline Diffs */}
              {node.files.length > 0 ? (
                <div className="space-y-2">
                  <ExpandableFileDiffs
                    nodeId={node.id}
                    files={node.files}
                    diff={effectiveDiff}
                    autoExpandFirst={Boolean(effectiveDiff)}
                    highlightPaths={node.sharedFile ? [node.sharedFile] : undefined}
                  />
                  {/* Compact horizontal artifact action strip (avoids repeating the full vertical file list) */}
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {node.files.slice(0, 5).map((f) => {
                      const fileName = f.path.slice(f.path.lastIndexOf('/') + 1);
                      return (
                        <div
                          key={`act-${f.path}`}
                          data-testid={`artifact-file-${f.path}`}
                          className="group inline-flex items-center gap-1 rounded-full border border-[var(--border)]/80 bg-[var(--bg-subtle)]/60 px-2 py-0.5 hover:border-[var(--accent)]/50"
                        >
                          <button
                            type="button"
                            onClick={() => onPreviewFile?.(f.path, effectiveDiff)}
                            className="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
                            title={`Open ${f.path} in Artifact Viewer`}
                          >
                            <svg width={12} height={12} viewBox="-9 -9 18 18" className="shrink-0" aria-hidden="true">
                              <path
                                d={miniHexPath(0, 0, 7.2)}
                                fill="var(--accent-subtle)"
                                stroke="var(--accent)"
                                strokeWidth={1.1}
                              />
                            </svg>
                            <span className="truncate font-mono text-[11px] text-[var(--ink-secondary)] group-hover:text-[var(--accent)]">
                              {fileName}
                            </span>
                          </button>
                          <div className="flex shrink-0 items-center gap-0.5">
                            {onPreviewFile ? (
                              <button
                                type="button"
                                onClick={() => onPreviewFile(f.path, effectiveDiff)}
                                title="Preview file & diff"
                                className="flex h-5 w-5 items-center justify-center rounded text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                              >
                                <Eye size={11.5} />
                              </button>
                            ) : null}
                            {!isInbox && onOpenFileInMap ? (
                              <button
                                type="button"
                                onClick={() => onOpenFileInMap(f.path)}
                                title="Jump to Files map"
                                className="flex h-5 w-5 items-center justify-center rounded text-[var(--muted)] hover:text-[var(--accent)] cursor-pointer"
                              >
                                <ArrowUpRight size={11.5} />
                              </button>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => void copyFilePath(f.path)}
                              title="Copy path"
                              className="flex h-5 w-5 items-center justify-center rounded text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                            >
                              {copiedPath === f.path ? (
                                <Check size={11} className="text-[var(--ok)]" />
                              ) : (
                                <Copy size={11} />
                              )}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : attachedDocs.length + made.length === 0 ? (
                <p className="text-[11.5px] text-[var(--muted)]">
                  No files or attachments recorded yet.
                </p>
              ) : null}

              {(diffCount > 0 || checkStats.passed > 0 || checkStats.failed > 0) ? (
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 border-t border-[var(--border)]/60 pt-2 font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
                  {diffCount > 0 ? (
                    <span>
                      {diffCount} diff{diffCount === 1 ? '' : 's'}
                    </span>
                  ) : null}
                  {checkStats.passed > 0 ? (
                    <span className="text-[var(--ok)]">✓ {checkStats.passed} passed</span>
                  ) : null}
                  {checkStats.failed > 0 ? (
                    <span className="text-[var(--danger)]">✕ {checkStats.failed} failed</span>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* TAB 2: VITALS */}
          {activeTab === 'vitals' ? (
            <div className="space-y-3">
              {health ? (
                <ChatHealthBars
                  health={health}
                  busy={handoffBusy}
                  onFreshChat={onFreshChat}
                />
              ) : null}

              <div className="grid grid-cols-3 gap-2.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)]/50 p-2.5 font-mono text-[11px] tabular-nums">
                <div>
                  <div className="text-[9.5px] uppercase tracking-wider text-[var(--muted)]">Turns</div>
                  <div className="text-[var(--ink)] font-medium">{turns}</div>
                </div>
                <div>
                  <div className="text-[9.5px] uppercase tracking-wider text-[var(--muted)]">Tokens</div>
                  <div className="text-[var(--ink)] font-medium">
                    {usedText}
                  </div>
                </div>
                <div>
                  <div className="text-[9.5px] uppercase tracking-wider text-[var(--muted)]">Round / Step</div>
                  <div className="capitalize text-[var(--ink)] font-medium">
                    r{round} · {node.step}
                  </div>
                </div>
              </div>

              {node.summary ? (
                <div className="rounded-[8px] border border-[var(--border)]/70 bg-[var(--bg)] p-2.5">
                  <div className="mb-1 font-mono text-[9.5px] uppercase tracking-wider text-[var(--muted)]">
                    Summary
                  </div>
                  <p className="text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                    {node.summary}
                  </p>
                </div>
              ) : null}

              <button
                type="button"
                data-testid="inspector-export-md-btn"
                onClick={handleExportMarkdown}
                className="flex w-full items-center justify-center gap-1.5 rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <FileDown size={13} />
                Export Markdown report
              </button>

              {checkpointSlot}
            </div>
          ) : null}

          {/* TAB 3: RELATED */}
          {activeTab === 'related' ? (
            <div className="space-y-2">
              {node.sharedFile && onResolveConflict ? (
                <button
                  type="button"
                  onClick={() => onResolveConflict(node.sharedFile!)}
                  className="flex w-full items-center justify-between gap-2 rounded-[7px] border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-2.5 py-2 text-left text-[11px] text-[var(--warning)] hover:bg-[var(--warning)]/18 cursor-pointer"
                >
                  <span className="truncate font-mono">Resolve conflict: {node.sharedFile}</span>
                  <Download size={12} className="shrink-0 rotate-[-90deg]" />
                </button>
              ) : null}

              {parents.length === 0 && childrenNodes.length === 0 && siblings.length === 0 ? (
                <p className="text-[11.5px] text-[var(--muted)]">No related chats in this project.</p>
              ) : (
                <div className="space-y-1">
                  {parents.map((p) => (
                    <button
                      key={`side-parent-${p.id}`}
                      type="button"
                      {...(getHoverProps?.(p) ?? {})}
                      onClick={() => onJumpToNode(p)}
                      className="flex w-full items-center gap-1.5 rounded-[6px] px-1.5 py-1 text-left text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      <span className="font-mono text-[10.5px] text-[var(--muted)]">←</span>
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: TONE_DOT[chatOrbTone(p)] }}
                      />
                      <span className="min-w-0 flex-1 truncate">{p.title}</span>
                      <span className="shrink-0 font-mono text-[9.5px] text-[var(--muted)]">parent</span>
                    </button>
                  ))}
                  {childrenNodes.map((c) => (
                    <button
                      key={`side-child-${c.id}`}
                      type="button"
                      {...(getHoverProps?.(c) ?? {})}
                      onClick={() => onJumpToNode(c)}
                      className="flex w-full items-center gap-1.5 rounded-[6px] px-1.5 py-1 text-left text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      <span className="font-mono text-[10.5px] text-[var(--accent)]">↳</span>
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: TONE_DOT[chatOrbTone(c)] }}
                      />
                      <span className="min-w-0 flex-1 truncate">{c.title}</span>
                      <span className="shrink-0 font-mono text-[9.5px] text-[var(--muted)]">
                        {formatNodeStatusLabel(c)}
                      </span>
                    </button>
                  ))}
                  {siblings.length > 0 ? (
                    <div
                      className={
                        parents.length + childrenNodes.length > 0
                          ? 'mt-2 space-y-0.5 border-t border-[var(--border)]/60 pt-2'
                          : 'space-y-0.5'
                      }
                    >
                      {parents.length + childrenNodes.length > 0 ? (
                        <div className="mb-1 px-1.5 font-mono text-[9.5px] uppercase tracking-[0.1em] text-[var(--muted)]">
                          Same project
                        </div>
                      ) : null}
                      {siblings.slice(0, 6).map((s) => (
                        <button
                          key={`side-sibling-${s.id}`}
                          type="button"
                          {...(getHoverProps?.(s) ?? {})}
                          onClick={() => onJumpToNode(s)}
                          className="flex w-full items-center gap-1.5 rounded-[6px] px-1.5 py-1 text-left text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
                        >
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{ backgroundColor: TONE_DOT[chatOrbTone(s)] }}
                          />
                          <span className="min-w-0 flex-1 truncate">{s.title}</span>
                          <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--muted)]">
                            {formatShortAge(s.updatedMinutesAgo)}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
