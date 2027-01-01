import type { ProjectMapPayload } from './projectMap';
import {
  addWorkNodeInOverlay,
  isSettledStatus,
  linkNodesInOverlay,
  patchWorkNodeInOverlay,
  unlinkNodesInOverlay,
  type LayoutEdge,
  type RepoWorkGraph,
  type TouchedFileStat,
  type WorkGraphOverlay,
  type WorkNode,
} from './workGraph';
import { agentLine } from './agentLine';
import { attachmentDisplayName } from './attachmentName';

export interface CollisionRef {
  fromId: string;
  toId: string;
  filePath: string;
}

export interface CollisionPair {
  fromId: string;
  toId: string;
  primaryFile: string;
  sharedFiles: string[];
  nodeA: WorkNode;
  nodeB: WorkNode;
}

export type QuickJumpKind = 'repo' | 'node' | 'file' | 'artifact' | 'subsystem' | 'command';

export interface QuickJumpEntry {
  id: string;
  kind: QuickJumpKind;
  title: string;
  subtitle: string;
  repoId: string;
  nodeId?: string;
  filePath?: string;
  subsystemId?: string;
  commandId?: 'view_chats' | 'view_files' | 'view_list' | 'view_inbox' | 'toggle_theme' | 'shortcuts_help';
  status?: WorkNode['status'];
  collision?: CollisionRef;
  badge?: string;
  searchBlob: string;
}

function normalizePath(p: string): string {
  return p.replace(/^\.?\//, '').trim();
}

export function basenameOfPath(p: string): string {
  const clean = normalizePath(p);
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

/**
 * Resolves a colliding pair of Work Graph nodes and all shared touched file paths between them.
 */
export function resolveCollisionPair(
  nodes: readonly WorkNode[],
  ref: CollisionRef
): CollisionPair | null {
  const nodeA = nodes.find((n) => n.id === ref.fromId);
  const nodeB = nodes.find((n) => n.id === ref.toId);
  if (!nodeA || !nodeB) return null;

  const filesA = new Map<string, string>();
  for (const f of nodeA.files) {
    const norm = normalizePath(f.path);
    if (norm) filesA.set(norm.toLowerCase(), norm);
  }

  const shared: string[] = [];
  const seen = new Set<string>();
  for (const f of nodeB.files) {
    const norm = normalizePath(f.path);
    const key = norm.toLowerCase();
    if (norm && filesA.has(key) && !seen.has(key)) {
      seen.add(key);
      shared.push(filesA.get(key)!);
    }
  }

  const clickedClean = normalizePath(ref.filePath);
  if (clickedClean) {
    const idx = shared.findIndex(
      (s) =>
        s.toLowerCase() === clickedClean.toLowerCase() ||
        basenameOfPath(s).toLowerCase() === basenameOfPath(clickedClean).toLowerCase()
    );
    if (idx > 0) {
      const [picked] = shared.splice(idx, 1);
      shared.unshift(picked);
    } else if (idx === -1) {
      shared.unshift(clickedClean);
    }
  }

  const primaryFile = shared[0] || clickedClean || 'shared file';
  return {
    fromId: nodeA.id,
    toId: nodeB.id,
    primaryFile,
    sharedFiles: shared.length > 0 ? shared : [primaryFile],
    nodeA,
    nodeB,
  };
}

/**
 * Zero-token overlay mutation: queues `queuedNode` behind `firstNode`.
 * Linking `firstNode -> queuedNode` makes them direct parent/child, which immediately clears
 * the concurrent `shared_file` collision arc on the DAG canvas and replaces it with a queued arrow.
 */
export function queueNodeBehindInOverlay(
  overlay: WorkGraphOverlay,
  repoNodes: readonly WorkNode[],
  firstNode: WorkNode,
  queuedNode: WorkNode,
  sharedFilePath?: string
): WorkGraphOverlay {
  const withoutReverse = unlinkNodesInOverlay(overlay, queuedNode.id, firstNode.id);
  const linkedResult = linkNodesInOverlay(withoutReverse, repoNodes, firstNode.id, queuedNode.id);
  const linked = linkedResult.overlay;
  const fileNote = sharedFilePath ? ` on ${basenameOfPath(sharedFilePath)}` : '';
  return patchWorkNodeInOverlay(linked, queuedNode.id, {
    status: 'queued',
    summary: `Queued behind "${firstNode.title}"${fileNote}. ${queuedNode.summary}`.trim(),
  });
}

/**
 * Zero-token overlay mutation: creates a single merged child branch inheriting BOTH colliding
 * nodes as parents and pre-seeding context from both branches for Deep Chat.
 */
export function buildMergedBranchInOverlay(
  overlay: WorkGraphOverlay,
  repoId: string,
  nodeA: WorkNode,
  nodeB: WorkNode,
  sharedFiles: readonly string[],
  now = Date.now()
): { overlay: WorkGraphOverlay; mergedNode: WorkNode } {
  const primary = sharedFiles[0] || nodeA.files[0]?.path || 'changes';
  const shortFile = basenameOfPath(primary);

  const fileMap = new Map<string, TouchedFileStat>();
  for (const f of [...nodeA.files, ...nodeB.files]) {
    const key = normalizePath(f.path);
    if (!key) continue;
    const prev = fileMap.get(key);
    if (!prev) {
      fileMap.set(key, { path: key, added: f.added, removed: f.removed });
    } else {
      fileMap.set(key, {
        path: key,
        added: (prev.added ?? 0) + (f.added ?? 0) || undefined,
        removed: (prev.removed ?? 0) + (f.removed ?? 0) || undefined,
      });
    }
  }

  const mergedDiffParts: string[] = [];
  if (nodeA.diff?.trim()) mergedDiffParts.push(nodeA.diff.trim());
  if (nodeB.diff?.trim()) mergedDiffParts.push(nodeB.diff.trim());

  const id = `merge-${Math.abs(now).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const sharedLabel = sharedFiles.map((f) => normalizePath(f)).join(', ') || shortFile;
  const mergedNode: WorkNode = {
    id,
    repoId,
    title: `Merge ${shortFile} changes`,
    step: nodeA.step === 'check' || nodeB.step === 'check' ? 'check' : 'do',
    status: 'needs_you',
    agent: nodeA.agent || nodeB.agent || 'rat',
    parentIds: [nodeA.id, nodeB.id],
    updatedMinutesAgo: 0,
    createdOrder: Math.max(nodeA.createdOrder, nodeB.createdOrder) + 1,
    summary: `Combines "${nodeA.title}" and "${nodeB.title}" on ${sharedLabel} into one clean branch.`,
    needsYouQuestion: `Confirm merged changes for ${shortFile} from both parent branches?`,
    offersGoOnOrder: true,
    quickActions: [
      { key: '1', label: 'Apply both & run checks', prompt: `Merge edits to ${sharedLabel} from "${nodeA.title}" and "${nodeB.title}", then run checks.` },
      { key: '2', label: `Keep "${nodeA.title}"`, prompt: `Keep "${nodeA.title}" changes for ${sharedLabel} and rebase "${nodeB.title}".` },
      { key: '0', label: 'Go on until proven', prompt: '0' },
    ],
    files: Array.from(fileMap.values()),
    diff: mergedDiffParts.length > 0 ? mergedDiffParts.join('\n') : undefined,
    rawLog: [
      {
        id: `${id}-seed-1`,
        role: 'assistant',
        agent: 'RAT',
        content: `Merged context from two colliding branches touching ${sharedLabel}:\n1. ${nodeA.title} — ${nodeA.summary}\n2. ${nodeB.title} — ${nodeB.summary}`,
      },
    ],
  };

  const nextOverlay = addWorkNodeInOverlay(overlay, mergedNode);
  return { overlay: nextOverlay, mergedNode };
}

/**
 * Builds searchable Cmd+K quick-jump entries across repos, nodes, touched files (with collision tags),
 * and active Project Map subsystems.
 */
export function buildQuickJumpEntries(params: {
  repos: readonly RepoWorkGraph[];
  activeRepoId: string;
  projectMap?: ProjectMapPayload | null;
  activeSharedEdges?: readonly LayoutEdge[];
}): QuickJumpEntry[] {
  const { repos, activeRepoId, projectMap, activeSharedEdges = [] } = params;
  const entries: QuickJumpEntry[] = [];

  // Map active repo shared-file edges by file path / basename so file rows know about live collisions
  const activeCollisionByFile = new Map<string, CollisionRef>();
  for (const edge of activeSharedEdges) {
    if (edge.kind !== 'shared_file') continue;
    const label = edge.label || '';
    const ref: CollisionRef = { fromId: edge.fromId, toId: edge.toId, filePath: label };
    if (label) {
      activeCollisionByFile.set(label.toLowerCase(), ref);
      activeCollisionByFile.set(basenameOfPath(label).toLowerCase(), ref);
    }
  }

  // 1. Repositories
  for (const repo of repos) {
    const activeNodes = repo.nodes.filter((n) => !n.isCollapsedStack);
    const waitingCount = activeNodes.filter((n) => n.status === 'needs_you').length;
    entries.push({
      id: `repo:${repo.repoId}`,
      kind: 'repo',
      title: repo.repoId,
      subtitle: `${activeNodes.length} chat${activeNodes.length === 1 ? '' : 's'}`,
      repoId: repo.repoId,
      badge: waitingCount > 0 ? `${waitingCount} Needs you` : repo.repoId === activeRepoId ? 'current' : undefined,
      searchBlob: `${repo.repoId} repo repository project`.toLowerCase(),
    });
  }

  // 2. Nodes across all repos (active repo first)
  const orderedRepos = [...repos].sort((a, b) => {
    if (a.repoId === activeRepoId) return -1;
    if (b.repoId === activeRepoId) return 1;
    return a.repoId.localeCompare(b.repoId);
  });

  for (const repo of orderedRepos) {
    for (const node of repo.nodes) {
      if (node.isCollapsedStack) continue;
      const fileNames = node.files.map((f) => f.path).join(' ');
      entries.push({
        id: `node:${repo.repoId}:${node.id}`,
        kind: 'node',
        title: agentLine(node),
        subtitle: `${repo.repoId} · ${node.summary || node.step}`,
        repoId: repo.repoId,
        nodeId: node.id,
        status: node.status,
        badge: node.status === 'needs_you' ? 'Needs you' : node.status === 'running' ? 'Running' : undefined,
        searchBlob: `${agentLine(node)} ${node.title} ${node.summary} ${repo.repoId} ${fileNames} ${node.status}`.toLowerCase(),
      });
    }
  }

  // 3. Touched files across all repos (flagging shared-file collisions)
  for (const repo of orderedRepos) {
    const fileOwners = new Map<string, WorkNode[]>();
    for (const node of repo.nodes) {
      if (node.isCollapsedStack) continue;
      for (const f of node.files) {
        const clean = normalizePath(f.path);
        if (!clean) continue;
        const list = fileOwners.get(clean) ?? [];
        list.push(node);
        fileOwners.set(clean, list);
      }
    }

    for (const [filePath, owners] of fileOwners.entries()) {
      const activeOwners = owners.filter((n) => !isSettledStatus(n.status));
      let collision: CollisionRef | undefined;

      if (repo.repoId === activeRepoId) {
        collision =
          activeCollisionByFile.get(filePath.toLowerCase()) ||
          activeCollisionByFile.get(basenameOfPath(filePath).toLowerCase());
        if (collision) {
          collision = { ...collision, filePath };
        }
      }
      if (!collision && activeOwners.length >= 2) {
        const [a, b] = activeOwners;
        const isDirect = a.parentIds.includes(b.id) || b.parentIds.includes(a.id);
        if (!isDirect) {
          collision = { fromId: a.id, toId: b.id, filePath };
        }
      }

      const primaryOwner = activeOwners[0] || owners[0];
      entries.push({
        id: `file:${repo.repoId}:${filePath}`,
        kind: 'file',
        title: filePath,
        subtitle: collision
          ? `${repo.repoId} · shared by ${owners.length} branches`
          : `${repo.repoId} · ${primaryOwner.title}`,
        repoId: repo.repoId,
        nodeId: primaryOwner.id,
        filePath,
        collision,
        badge: collision ? 'collision' : owners.length > 1 ? `${owners.length} nodes` : undefined,
        searchBlob: `${filePath} ${basenameOfPath(filePath)} ${repo.repoId} ${owners.map((o) => o.title).join(' ')} ${collision ? 'collision conflict' : ''}`.toLowerCase(),
      });
    }
  }

  // 4. Attached documents (.docx, .pdf, .csv, etc.) discovered in chat logs
  const seenArtifacts = new Set<string>();
  const DOC_LINE_RE = /^\/[^\n]+\.(doc|docx|pdf|xlsx|xls|csv|tsv|md|png|jpe?g|webp)$/i;
  for (const repo of orderedRepos) {
    for (const node of repo.nodes) {
      if (node.isCollapsedStack) continue;
      for (const m of node.rawLog ?? []) {
        if (m.role !== 'user') continue;
        for (const rawLine of m.content.replace(/\r\n/g, '\n').split('\n')) {
          const trimmed = rawLine.trim();
          if (!DOC_LINE_RE.test(trimmed)) continue;
          if (seenArtifacts.has(trimmed)) continue;
          seenArtifacts.add(trimmed);
          const base = attachmentDisplayName(basenameOfPath(trimmed));
          const ext = base.includes('.') ? base.slice(base.lastIndexOf('.') + 1).toUpperCase() : 'DOC';
          entries.push({
            id: `artifact:${repo.repoId}:${trimmed}`,
            kind: 'artifact',
            title: base,
            subtitle: `${repo.repoId} · attached in ${node.title}`,
            repoId: repo.repoId,
            nodeId: node.id,
            filePath: trimmed,
            badge: ext,
            searchBlob: `${base} ${trimmed} ${ext} ${node.title} ${repo.repoId} document attachment preview`.toLowerCase(),
          });
        }
      }
    }
  }

  // 5. Project Map subsystems (for active repo)
  if (projectMap && projectMap.available) {
    for (const sub of projectMap.subsystems) {
      entries.push({
        id: `subsystem:${activeRepoId}:${sub.id}`,
        kind: 'subsystem',
        title: `${sub.label} (${sub.id}/)`,
        subtitle: `${sub.fileCount} files · ${sub.description}`,
        repoId: activeRepoId,
        subsystemId: sub.id,
        badge: 'map',
        searchBlob: `${sub.id} ${sub.label} ${sub.description} ${sub.sampleFiles.join(' ')} map subsystem`.toLowerCase(),
      });
    }
  }

  // 6. Workspace quick commands
  const commands: Array<{
    commandId: NonNullable<QuickJumpEntry['commandId']>;
    title: string;
    subtitle: string;
    badge: string;
    keywords: string;
  }> = [
    {
      commandId: 'view_chats',
      title: 'Switch to Graph view',
      subtitle: 'Show chats as a map of related work',
      badge: '⌘1',
      keywords: 'chats orbit planets view graph',
    },
    {
      commandId: 'view_files',
      title: 'Switch to Files view',
      subtitle: 'Show folders and files for this project',
      badge: '⌘2',
      keywords: 'files hexmap territories heatmap view',
    },
    {
      commandId: 'view_list',
      title: 'Switch to List view',
      subtitle: 'Show chats as a queue of work',
      badge: '⌘4',
      keywords: 'list queue chats view',
    },
    {
      commandId: 'view_inbox',
      title: 'Switch to Inbox',
      subtitle: 'Show standalone notes and attached documents',
      badge: '⌘3',
      keywords: 'inbox sky constellations notes docx',
    },
    {
      commandId: 'toggle_theme',
      title: 'Toggle Light / Dark Theme',
      subtitle: 'Switch appearance between dark cosmic and warm light paper',
      badge: 'theme',
      keywords: 'theme dark light appearance mode',
    },
    {
      commandId: 'shortcuts_help',
      title: 'Keyboard Shortcuts Guide',
      subtitle: 'View all workspace navigation and composer shortcuts',
      badge: '⌘/',
      keywords: 'keyboard shortcuts help keys guide',
    },
  ];
  for (const cmd of commands) {
    entries.push({
      id: `cmd:${cmd.commandId}`,
      kind: 'command',
      title: cmd.title,
      subtitle: cmd.subtitle,
      repoId: activeRepoId,
      commandId: cmd.commandId,
      badge: cmd.badge,
      searchBlob: `${cmd.title} ${cmd.subtitle} ${cmd.keywords} command`.toLowerCase(),
    });
  }

  return entries;
}

/**
 * Ranks and filters quick-jump entries cleanly for Cmd+K navigation.
 */
export function searchQuickJumpEntries(
  entries: readonly QuickJumpEntry[],
  query: string,
  activeRepoId: string,
  limit = 24
): QuickJumpEntry[] {
  const q = query.trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];

  const scored: Array<{ entry: QuickJumpEntry; score: number }> = [];

  for (const entry of entries) {
    let score = 0;
    const titleLower = entry.title.toLowerCase();

    if (tokens.length === 0) {
      // Default curated view: collisions & needs-you nodes first, then active repo nodes, repos, subsystems
      if (entry.collision) score += 120;
      if (entry.kind === 'node' && entry.status === 'needs_you') score += 95;
      if (entry.kind === 'node' && entry.repoId === activeRepoId) score += 70;
      if (entry.kind === 'repo') score += 60;
      if (entry.kind === 'subsystem') score += 50;
      if (entry.kind === 'file' && entry.repoId === activeRepoId) score += 40;
      if (entry.repoId === activeRepoId) score += 10;
    } else {
      const allMatch = tokens.every((tok) => entry.searchBlob.includes(tok));
      if (!allMatch) continue;

      if (titleLower === q) score += 200;
      else if (titleLower.startsWith(q)) score += 140;
      else if (titleLower.includes(q)) score += 95;
      else score += 45;

      if (entry.collision) score += 30;
      if (entry.repoId === activeRepoId) score += 18;
      if (entry.kind === 'node' && entry.status === 'needs_you') score += 12;
    }

    scored.push({ entry, score });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.entry.title.localeCompare(b.entry.title);
  });

  return scored.slice(0, limit).map((s) => s.entry);
}
