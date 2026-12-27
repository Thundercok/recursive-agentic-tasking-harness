import { useMemo, useState } from 'react';
import {
  formatMinutesAgoShort,
  getRepoTone,
  type ChatNode,
  type ChatRelationGraph,
} from '../engine/chatRelationGraph';

export type BranchFocusFilter = 'all' | 'diverging' | 'convergence';

export interface VibeBranchTreeProps {
  graph: ChatRelationGraph;
  selectedChatId: string | null;
  focusFilter: BranchFocusFilter;
  onChangeFocusFilter: (filter: BranchFocusFilter) => void;
  onSelectChat: (chatId: string) => void;
  onSpawnChild: (parentChat: ChatNode) => void;
  onGraduate: (chat: ChatNode) => void;
  onTogglePark: (chat: ChatNode) => void;
}

interface TreeRow {
  node: ChatNode;
  depth: number;
  parentId: string | null;
  isLastSibling: boolean;
  ancestorHasNext: boolean[];
  isSpinoffRoot: boolean;
  originAnchorTitle?: string;
}

const FILTER_TABS: Array<{ id: BranchFocusFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'diverging', label: 'Diverging' },
  { id: 'convergence', label: 'Merged & 24h' },
];

export function VibeBranchTree({
  graph,
  selectedChatId,
  focusFilter,
  onChangeFocusFilter,
  onSelectChat,
  onSpawnChild,
  onGraduate,
  onTogglePark,
}: VibeBranchTreeProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [expandedParkedAnchors, setExpandedParkedAnchors] = useState<Set<string>>(
    () => new Set()
  );

  const focusedId = hoveredId ?? selectedChatId;

  const nodeById = useMemo(
    () => new Map(graph.nodes.map((n) => [n.id, n])),
    [graph.nodes]
  );

  // Edge intelligence distilled into clean visual signals (no wire spaghetti)
  const signals = useMemo(() => {
    const mergedBackIds = new Set<string>();
    const continuationIds = new Set<string>();
    const handoffPartnersByChat = new Map<string, Set<string>>();
    const handoffFileByChat = new Map<string, string>();
    const spunOffFromByAnchor = new Map<string, string>();

    for (const e of graph.edges) {
      if (e.kind === 'returns_to' && e.confirmed) mergedBackIds.add(e.fromId);
      if (e.kind === 'continues' && e.confirmed) continuationIds.add(e.toId);
      if (e.kind === 'spun_off_from' && e.confirmed) {
        spunOffFromByAnchor.set(e.toId, e.fromId);
      }
      if (e.kind === 'file_handoff_24h') {
        const setA = handoffPartnersByChat.get(e.fromId) ?? new Set<string>();
        setA.add(e.toId);
        handoffPartnersByChat.set(e.fromId, setA);
        const setB = handoffPartnersByChat.get(e.toId) ?? new Set<string>();
        setB.add(e.fromId);
        handoffPartnersByChat.set(e.toId, setB);

        const shortFile = (e.sharedFiles?.[0] ?? '').split('/').pop();
        if (shortFile) {
          if (!handoffFileByChat.has(e.toId)) handoffFileByChat.set(e.toId, shortFile);
          if (!handoffFileByChat.has(e.fromId)) handoffFileByChat.set(e.fromId, shortFile);
        }
      }
    }
    return {
      mergedBackIds,
      continuationIds,
      handoffPartnersByChat,
      handoffFileByChat,
      spunOffFromByAnchor,
    };
  }, [graph.edges]);

  // Lineage path of the currently focused/selected chat (highlights exact path back to Chat 0)
  const activeLineageIds = useMemo(() => {
    if (!focusedId) return null;
    const set = new Set<string>([focusedId]);
    let curr = nodeById.get(focusedId);
    let guard = 0;
    while (curr?.parentChatId && guard < 10) {
      set.add(curr.parentChatId);
      curr = nodeById.get(curr.parentChatId);
      guard += 1;
    }
    // Also highlight direct children & 24h file contact siblings of focused node
    for (const n of graph.nodes) {
      if (n.parentChatId === focusedId) set.add(n.id);
    }
    const partners = signals.handoffPartnersByChat.get(focusedId);
    if (partners) {
      for (const p of partners) set.add(p);
    }
    return set;
  }, [focusedId, nodeById, graph.nodes, signals.handoffPartnersByChat]);

  const focusedHandoffPartners = useMemo(
    () => (focusedId ? signals.handoffPartnersByChat.get(focusedId) ?? null : null),
    [focusedId, signals.handoffPartnersByChat]
  );

  // Build ordered hierarchical clusters with exact tree-connector geometry
  const clusters = useMemo(() => {
    const anchors = graph.nodes
      .filter((n) => n.role === 'anchor')
      .sort((a, b) => Number(Boolean(a.originAnchorId)) - Number(Boolean(b.originAnchorId)));

    return anchors.map((anchor) => {
      const members = graph.nodes.filter((n) => n.anchorId === anchor.id);
      const parked = members.filter(
        (n) => n.id !== anchor.id && (n.quarantined || n.driftBand === 'margin')
      );
      const showParked = expandedParkedAnchors.has(anchor.id);
      const visibleMembers = showParked
        ? members
        : members.filter(
            (n) => n.id === anchor.id || (!n.quarantined && n.driftBand !== 'margin')
          );

      const childrenByParent = new Map<string, ChatNode[]>();
      const visibleIdSet = new Set(visibleMembers.map((m) => m.id));

      for (const m of visibleMembers) {
        if (m.id === anchor.id) continue;
        const pid =
          m.parentChatId && visibleIdSet.has(m.parentChatId)
            ? m.parentChatId
            : anchor.id;
        const list = childrenByParent.get(pid) ?? [];
        list.push(m);
        childrenByParent.set(pid, list);
      }

      // Sort siblings cleanly: merged/active helpers first, then continuations/A-B, then diverged/parked
      for (const list of childrenByParent.values()) {
        list.sort((a, b) => {
          const score = (n: ChatNode) => {
            if (n.quarantined || n.driftBand === 'margin') return 4;
            if (n.driftScore >= 65 || n.role === 'tangent') return 3;
            if (n.status === 'needs_you') return 0;
            if (signals.mergedBackIds.has(n.id)) return 1;
            return 2;
          };
          return score(a) - score(b) || a.lastActiveMinutesAgo - b.lastActiveMinutesAgo;
        });
      }

      const originAnchorId =
        anchor.originAnchorId ?? signals.spunOffFromByAnchor.get(anchor.id) ?? null;
      const originAnchorTitle = originAnchorId
        ? nodeById.get(originAnchorId)?.title
        : undefined;

      const rows: TreeRow[] = [];
      const visited = new Set<string>();

      const walk = (
        node: ChatNode,
        depth: number,
        parentId: string | null,
        isLastSibling: boolean,
        ancestorHasNext: boolean[]
      ) => {
        if (visited.has(node.id)) return;
        visited.add(node.id);
        rows.push({
          node,
          depth,
          parentId,
          isLastSibling,
          ancestorHasNext,
          isSpinoffRoot: depth === 0 && Boolean(originAnchorTitle),
          originAnchorTitle,
        });
        const kids = childrenByParent.get(node.id) ?? [];
        kids.forEach((child, idx) => {
          const last = idx === kids.length - 1;
          const nextAncestors = depth === 0 ? [] : [...ancestorHasNext, !isLastSibling];
          walk(child, depth + 1, node.id, last, nextAncestors);
        });
      };

      walk(anchor, 0, null, true, []);

      return {
        anchor,
        rows,
        parkedCount: parked.length,
        showParked,
        originAnchorTitle,
      };
    });
  }, [graph.nodes, expandedParkedAnchors, signals.mergedBackIds, signals.spunOffFromByAnchor, nodeById]);

  const matchesFocusFilter = (node: ChatNode): boolean => {
    if (focusFilter === 'all') return true;
    if (node.role === 'anchor') {
      if (focusFilter === 'diverging') return Boolean(node.originAnchorId);
      return true;
    }
    if (focusFilter === 'diverging') {
      return node.driftScore >= 65 || node.role === 'tangent' || node.role === 'spinoff';
    }
    return (
      signals.mergedBackIds.has(node.id) ||
      signals.continuationIds.has(node.id) ||
      signals.handoffFileByChat.has(node.id)
    );
  };

  const toggleParked = (anchorId: string) => {
    setExpandedParkedAnchors((prev) => {
      const next = new Set(prev);
      if (next.has(anchorId)) next.delete(anchorId);
      else next.add(anchorId);
      return next;
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg)]">
      {/* Compact Tree Header: Clean 3-State Focus Toggle */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5">
        <div
          role="group"
          aria-label="Filter visible branch focus"
          className="flex items-center gap-0.5 rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5 text-xs"
        >
          {FILTER_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-pressed={focusFilter === tab.id}
              onClick={() => onChangeFocusFilter(tab.id)}
              className={`rounded px-2.5 py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                focusFilter === tab.id
                  ? 'bg-[var(--bg)] font-medium text-[var(--ink)] shadow-2xs'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="hidden sm:flex items-center gap-3 text-[11px] font-mono text-[var(--muted)]">
          <span className="text-[var(--accent)]">↩ Merged</span>
          <span className="text-[#5A84B8]">⇢ Handoff</span>
          <span className="text-[var(--warning)]">24h file</span>
        </div>
      </div>

      {/* Living 1:1 Scale Visual Branch Tree (Zero Zoom Fight, Zero Crossing Wires) */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="space-y-6">
          {clusters.map((cluster, clusterIdx) => (
            <section key={cluster.anchor.id} className="relative">
              {/* Visual Spin-off Stem connecting graduated project down from its origin Chat 0 */}
              {clusterIdx > 0 && cluster.originAnchorTitle && (
                <div className="mb-2 flex items-center gap-2 pl-3 text-[11px] font-mono text-[#548A64]">
                  <svg
                    width="14"
                    height="24"
                    viewBox="0 0 14 24"
                    className="shrink-0 overflow-visible"
                    aria-hidden="true"
                  >
                    <line
                      x1="7"
                      y1="0"
                      x2="7"
                      y2="19"
                      stroke="#548A64"
                      strokeWidth="1.5"
                      strokeDasharray="3 3"
                    />
                    <path d="M 3.5 16 L 7 22 L 10.5 16" fill="none" stroke="#548A64" strokeWidth="1.5" />
                  </svg>
                  <span className="truncate">
                    Spun off from {cluster.originAnchorTitle}
                  </span>
                </div>
              )}

              {clusterIdx > 0 && !cluster.originAnchorTitle && (
                <div className="mb-4 border-t border-[var(--border)]" />
              )}

              {/* Tree Rows */}
              <div className="space-y-0">
                {cluster.rows.map((row) => {
                  const { node, depth, isLastSibling, ancestorHasNext } = row;
                  const isSelected = selectedChatId === node.id;
                  const isAnchor = depth === 0;
                  const isParked = node.quarantined || node.driftBand === 'margin';
                  const isMerged = signals.mergedBackIds.has(node.id);
                  const isContinuation = signals.continuationIds.has(node.id);
                  const isTangent = !isAnchor && !isParked && node.role === 'tangent';
                  const isSpinoffCandidate =
                    !isAnchor && !isParked && !isTangent && node.driftScore >= 65;
                  const sharedFile = signals.handoffFileByChat.get(node.id);
                  const isSharedWithFocus =
                    focusedHandoffPartners !== null && focusedHandoffPartners.has(node.id);
                  const tone = getRepoTone(node.repoId);

                  const filterMatch = matchesFocusFilter(node);
                  const dimmedByFilter = focusFilter !== 'all' && !filterMatch;
                  const dimmedByHover =
                    hoveredId !== null &&
                    activeLineageIds !== null &&
                    !activeLineageIds.has(node.id);

                  const rowOpacity = dimmedByFilter
                    ? 0.28
                    : dimmedByHover
                      ? 0.45
                      : isParked && !isSelected
                        ? 0.62
                        : 1;

                  const branchStroke = isMerged
                    ? 'var(--accent)'
                    : isContinuation
                      ? '#5A84B8'
                      : isSpinoffCandidate
                        ? 'var(--accent)'
                        : isTangent
                          ? 'var(--warning)'
                          : 'var(--border)';

                  const branchDash = isContinuation
                    ? '4 3'
                    : isParked || isTangent
                      ? '2 3'
                      : undefined;

                  // Single clear behavioral cue (human language, zero drift % jargon)
                  let cueLabel = formatMinutesAgoShort(node.lastActiveMinutesAgo);
                  let cueTone = 'text-[var(--muted)]';
                  if (node.status === 'needs_you') {
                    cueLabel = 'Waiting on you';
                    cueTone = 'text-[var(--warning)] font-medium';
                  } else if (isSpinoffCandidate) {
                    cueLabel = 'Growing beyond main';
                    cueTone = 'text-[var(--accent)] font-medium';
                  } else if (isTangent) {
                    cueLabel = 'Off-topic detour';
                    cueTone = 'text-[var(--warning)] font-medium';
                  } else if (isMerged) {
                    cueLabel = '↩ Merged back';
                    cueTone = 'text-[var(--accent)] font-medium';
                  } else if (isContinuation) {
                    cueLabel = '⇢ Context handoff';
                    cueTone = 'text-[#5A84B8]';
                  } else if (isParked) {
                    cueLabel = node.role === 'dead_end' ? 'Dead end · Parked' : 'Parked';
                  } else if (node.role === 'competitor') {
                    cueLabel = 'A/B compare';
                  }

                  const INDENT_W = 28;

                  return (
                    <div
                      key={node.id}
                      style={{ opacity: rowOpacity }}
                      className="group relative flex items-stretch transition-opacity"
                      onMouseEnter={() => setHoveredId(node.id)}
                      onMouseLeave={() =>
                        setHoveredId((curr) => (curr === node.id ? null : curr))
                      }
                    >
                      {/* Crisp SVG Branch Trunk & Curved Elbow Column */}
                      {depth > 0 && (
                        <div
                          className="relative shrink-0 select-none"
                          style={{ width: depth * INDENT_W }}
                          aria-hidden="true"
                        >
                          <svg
                            width={depth * INDENT_W}
                            height="100%"
                            className="block h-full w-full overflow-visible"
                          >
                            {/* Ancestor continuing vertical spines */}
                            {ancestorHasNext.map((hasNext, idx) =>
                              hasNext ? (
                                <line
                                  key={idx}
                                  x1={idx * INDENT_W + 14}
                                  y1="0"
                                  x2={idx * INDENT_W + 14}
                                  y2="100%"
                                  stroke="var(--border)"
                                  strokeWidth="1.5"
                                />
                              ) : null
                            )}

                            {/* Current level vertical trunk (stops at elbow if last sibling) */}
                            <line
                              x1={(depth - 1) * INDENT_W + 14}
                              y1="0"
                              x2={(depth - 1) * INDENT_W + 14}
                              y2={isLastSibling ? '50%' : '100%'}
                              stroke={
                                activeLineageIds?.has(node.id)
                                  ? branchStroke === 'var(--border)'
                                    ? 'var(--ink-secondary)'
                                    : branchStroke
                                  : 'var(--border)'
                              }
                              strokeWidth={activeLineageIds?.has(node.id) ? '1.8' : '1.5'}
                            />

                            {/* Curved horizontal branch arm into this chat card */}
                            <path
                              d={`M ${(depth - 1) * INDENT_W + 14} 18 Q ${(depth - 1) * INDENT_W + 14} 34, ${depth * INDENT_W - 2} 34`}
                              fill="none"
                              stroke={
                                activeLineageIds?.has(node.id) && branchStroke === 'var(--border)'
                                  ? 'var(--ink-secondary)'
                                  : branchStroke
                              }
                              strokeWidth={isMerged || activeLineageIds?.has(node.id) ? '1.8' : '1.5'}
                              strokeDasharray={branchDash}
                            />

                            {/* Branch terminal dot / diamond */}
                            {isSpinoffCandidate ? (
                              <polygon
                                points={`${depth * INDENT_W - 2},30 ${depth * INDENT_W + 2},34 ${depth * INDENT_W - 2},38 ${depth * INDENT_W - 6},34`}
                                fill="var(--accent)"
                              />
                            ) : (
                              <circle
                                cx={depth * INDENT_W - 2}
                                cy={34}
                                r="2.5"
                                fill={
                                  branchStroke === 'var(--border)'
                                    ? 'var(--muted)'
                                    : branchStroke
                                }
                              />
                            )}
                          </svg>
                        </div>
                      )}

                      {/* Full-Scale 1:1 Readable Branch Card */}
                      <div className="min-w-0 flex-1 py-1.5">
                        <div
                          role="button"
                          tabIndex={0}
                          onClick={() => onSelectChat(node.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onSelectChat(node.id);
                            }
                          }}
                          className={`relative rounded-lg border px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
                            isSelected
                              ? 'border-[var(--ink)] bg-[var(--bg-subtle)] ring-1 ring-[var(--ink)]'
                              : isSharedWithFocus
                                ? 'border-[var(--warning)] bg-[var(--bg)]'
                                : isSpinoffCandidate
                                  ? 'border-[var(--accent)]/60 bg-[var(--bg)] hover:border-[var(--accent)]'
                                  : isAnchor
                                    ? 'border-[var(--ink-secondary)]/50 bg-[var(--bg)] hover:border-[var(--ink)]'
                                    : isParked
                                      ? 'border-[var(--border)] bg-[var(--bg-subtle)]/70 hover:border-[var(--ink-secondary)]'
                                      : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--ink-secondary)]'
                          }`}
                        >
                          {/* Row 1: Repo swatch + clear behavioral status */}
                          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--muted)]">
                            <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-[var(--ink-secondary)]">
                              <span
                                className="h-2 w-2 shrink-0 rounded-[2px]"
                                style={{ backgroundColor: tone.border }}
                                aria-hidden="true"
                              />
                              <span className="truncate">{node.repoId}</span>
                              {isAnchor && (
                                <>
                                  <span aria-hidden="true" className="text-[var(--muted)]">
                                    ·
                                  </span>
                                  <span className="font-sans font-medium text-[var(--ink)]">
                                    Main chat
                                  </span>
                                </>
                              )}
                            </span>

                            <span className={`shrink-0 text-[11px] ${cueTone}`}>
                              {cueLabel}
                            </span>
                          </div>

                          {/* Row 2: Crisp Title */}
                          <div
                            className={`mt-1 leading-snug text-[var(--ink)] ${
                              isAnchor
                                ? 'font-editorial text-[15.5px] font-medium'
                                : 'text-[13.5px] font-medium'
                            }`}
                          >
                            {node.title}
                          </div>

                          {/* Row 3: Contextual inline whisper or quick action (only when helpful) */}
                          {(isSharedWithFocus ||
                            (focusFilter === 'convergence' && sharedFile) ||
                            isSpinoffCandidate ||
                            isTangent ||
                            isAnchor) && (
                            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                              <span className="min-w-0 truncate text-[var(--muted)]">
                                {(isSharedWithFocus ||
                                  (focusFilter === 'convergence' && sharedFile)) &&
                                sharedFile ? (
                                  <span className="font-mono text-[var(--warning)]">
                                    24h shared edit · {sharedFile}
                                  </span>
                                ) : isAnchor ? (
                                  <span>
                                    {cluster.rows.length - 1} active branch
                                    {cluster.rows.length - 1 === 1 ? '' : 'es'}
                                  </span>
                                ) : isSpinoffCandidate ? (
                                  <span>Ready for its own project?</span>
                                ) : isTangent ? (
                                  <span>Unrelated to main goal</span>
                                ) : null}
                              </span>

                              <div className="flex items-center gap-2.5 shrink-0">
                                {isAnchor && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onSpawnChild(node);
                                    }}
                                    className="text-[11.5px] font-medium text-[var(--accent)] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                                  >
                                    + Branch
                                  </button>
                                )}
                                {isSpinoffCandidate && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onGraduate(node);
                                    }}
                                    className="text-[11.5px] font-medium text-[var(--accent)] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                                  >
                                    Split project
                                  </button>
                                )}
                                {isTangent && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onTogglePark(node);
                                    }}
                                    className="text-[11.5px] font-medium text-[var(--warning)] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                                  >
                                    Park
                                  </button>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Quiet Parked Disclosure Row */}
              {cluster.parkedCount > 0 && (
                <div className="mt-1 pl-7">
                  <button
                    type="button"
                    onClick={() => toggleParked(cluster.anchor.id)}
                    className="text-xs text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    {cluster.showParked
                      ? `▾ Hide parked (${cluster.parkedCount})`
                      : `▸ ${cluster.parkedCount} parked`}
                  </button>
                </div>
              )}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
