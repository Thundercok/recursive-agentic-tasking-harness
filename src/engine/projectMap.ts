import type { RepoWorkGraph, WorkNode } from './workGraph';

export interface ProjectMapCommit {
  hash: string;
  subject: string;
  age: string;
}

export interface ProjectMapChatRef {
  source: string;
  id: string;
  title: string;
  updated_at: number;
  archive_key: string;
  status: string;
  archived: boolean;
}

export interface ProjectMapSubsystem {
  id: string;
  label: string;
  description: string;
  fileCount: number;
  sampleFiles: string[];
  commits: ProjectMapCommit[];
  chats: ProjectMapChatRef[];
  brief?: string | null;
  briefUpdatedAt?: string | null;
}

export interface ProjectMapSmartGroup {
  name: string;
  summary: string;
  chatIds: string[];
}

export interface ProjectMapPayload {
  available: boolean;
  reason?: string;
  source: 'live' | 'fallback';
  project: string;
  path: string;
  head: string;
  dirtyFiles: number;
  checkCmd: string;
  totalChats: number;
  recentCommits: ProjectMapCommit[];
  subsystems: ProjectMapSubsystem[];
  unassignedChats: ProjectMapChatRef[];
  smartGroups?: ProjectMapSmartGroup[];
  smartGroupsUpdatedAt?: string | null;
}

const SUBSYSTEM_LABELS: Record<string, [string, string]> = {
  rat: ['RAT Core', 'Python CLI, store, board, session history, coupling'],
  src: ['Web Desk UI', 'React + TypeScript Work Graph and chat workspace'],
  server: ['API Server', 'Express API, SSE stream, RAT core bridge'],
  tests: ['Test Suite', 'Automated Python & UI verification tests'],
  docs: ['Docs & Specs', 'Architecture notes, plans, and design docs'],
  tools: ['Tooling', 'Build, desktop packaging, and release helpers'],
  scripts: ['Scripts', 'Developer and operational scripts'],
  demo: ['Demo', 'Interactive demo fixtures and sandboxes'],
  android: ['Android App', 'Mobile client sources'],
  web: ['Web App', 'Web client sources'],
  root: ['Repository Root', 'Top-level configuration and entry files'],
};

const SUBSYSTEM_PRIORITY: Record<string, number> = {
  rat: 0,
  ecp: 0,
  src: 1,
  android: 1,
  web: 1,
  server: 2,
  scripts: 3,
  tools: 3,
  demo: 4,
  tests: 5,
  docs: 6,
  root: 9,
};

function labelForSubsystem(id: string): [string, string] {
  const hit = SUBSYSTEM_LABELS[id.toLowerCase()];
  if (hit) return hit;
  const pretty = id
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
  return [pretty, `Files under ${id}/`];
}

function topDirOfFile(filePath: string): string {
  const cleaned = filePath.replace(/^\.?\//, '').trim();
  if (!cleaned) return 'root';
  const slash = cleaned.indexOf('/');
  if (slash <= 0) return 'root';
  return cleaned.slice(0, slash);
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function normalizeCommit(raw: unknown): ProjectMapCommit | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const subject = typeof rec.subject === 'string' ? rec.subject.trim() : '';
  const hash = typeof rec.hash === 'string' ? rec.hash.trim() : '';
  if (!subject && !hash) return null;
  return {
    hash: hash || 'local',
    subject: subject || hash,
    age: typeof rec.age === 'string' ? rec.age : '',
  };
}

function normalizeChatRef(raw: unknown): ProjectMapChatRef | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const id = typeof rec.id === 'string' ? rec.id.trim() : '';
  const title = typeof rec.title === 'string' ? rec.title.trim() : '';
  if (!id && !title) return null;
  return {
    source: typeof rec.source === 'string' ? rec.source : 'rat',
    id: id || title,
    title: title || id,
    updated_at: typeof rec.updated_at === 'number' && Number.isFinite(rec.updated_at) ? rec.updated_at : 0,
    archive_key: typeof rec.archive_key === 'string' ? rec.archive_key : '',
    status: typeof rec.status === 'string' ? rec.status : 'done',
    archived: Boolean(rec.archived),
  };
}

export function normalizeProjectMapPayload(raw: unknown): ProjectMapPayload | null {
  const rec = asRecord(raw);
  if (!rec || rec.available !== true) return null;

  const rawSubs = Array.isArray(rec.subsystems) ? rec.subsystems : [];
  const subsystems: ProjectMapSubsystem[] = [];
  for (const item of rawSubs) {
    const s = asRecord(item);
    if (!s || typeof s.id !== 'string' || !s.id.trim()) continue;
    const id = s.id.trim();
    const [defaultLabel, defaultDesc] = labelForSubsystem(id);
    const commits = Array.isArray(s.commits)
      ? s.commits.map(normalizeCommit).filter((c): c is ProjectMapCommit => c !== null)
      : [];
    const chats = Array.isArray(s.chats)
      ? s.chats.map(normalizeChatRef).filter((c): c is ProjectMapChatRef => c !== null)
      : [];
    const sampleFiles = Array.isArray(s.sampleFiles)
      ? s.sampleFiles.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
      : [];
    subsystems.push({
      id,
      label: typeof s.label === 'string' && s.label.trim() ? s.label.trim() : defaultLabel,
      description: typeof s.description === 'string' && s.description.trim() ? s.description.trim() : defaultDesc,
      fileCount: typeof s.fileCount === 'number' && Number.isFinite(s.fileCount) ? s.fileCount : sampleFiles.length,
      sampleFiles,
      commits,
      chats,
      brief: typeof s.brief === 'string' && s.brief.trim() ? s.brief.trim() : null,
      briefUpdatedAt: typeof s.briefUpdatedAt === 'string' && s.briefUpdatedAt.trim() ? s.briefUpdatedAt.trim() : null,
    });
  }

  const recentCommits = Array.isArray(rec.recentCommits)
    ? rec.recentCommits.map(normalizeCommit).filter((c): c is ProjectMapCommit => c !== null)
    : [];
  const unassignedChats = Array.isArray(rec.unassignedChats)
    ? rec.unassignedChats.map(normalizeChatRef).filter((c): c is ProjectMapChatRef => c !== null)
    : [];

  const smartGroups: ProjectMapSmartGroup[] = Array.isArray(rec.smartGroups)
    ? rec.smartGroups
        .map((g) => {
          const go = asRecord(g);
          if (!go || typeof go.name !== 'string' || !go.name.trim()) return null;
          return {
            name: go.name.trim(),
            summary: typeof go.summary === 'string' ? go.summary.trim() : '',
            chatIds: Array.isArray(go.chatIds) ? go.chatIds.map(String) : [],
          };
        })
        .filter((g): g is ProjectMapSmartGroup => g !== null && g.chatIds.length > 0)
    : [];

  return {
    available: true,
    source: 'live',
    project: typeof rec.project === 'string' && rec.project.trim() ? rec.project.trim() : 'repo',
    path: typeof rec.path === 'string' ? rec.path : '',
    head: typeof rec.head === 'string' ? rec.head : '',
    dirtyFiles: typeof rec.dirtyFiles === 'number' && Number.isFinite(rec.dirtyFiles) ? rec.dirtyFiles : 0,
    checkCmd: typeof rec.checkCmd === 'string' ? rec.checkCmd : '',
    totalChats: typeof rec.totalChats === 'number' && Number.isFinite(rec.totalChats) ? rec.totalChats : 0,
    recentCommits,
    subsystems,
    unassignedChats,
    smartGroups,
    smartGroupsUpdatedAt: typeof rec.smartGroupsUpdatedAt === 'string' ? rec.smartGroupsUpdatedAt : null,
  };
}

/**
 * Deterministic 0-token fallback subsystem map derived from a repo's Work Graph nodes & files
 * when RAT core is offline or the workspace is running in Sample mode.
 */
export function buildFallbackProjectMap(repo: RepoWorkGraph): ProjectMapPayload {
  const filesBySub = new Map<string, Set<string>>();
  const chatsBySub = new Map<string, ProjectMapChatRef[]>();
  const commitsBySub = new Map<string, ProjectMapCommit[]>();
  const unassigned: ProjectMapChatRef[] = [];

  const nowSec = Math.floor(Date.now() / 1000);
  const sortedNodes = [...repo.nodes]
    .filter((n) => !n.isCollapsedStack)
    .sort((a, b) => a.updatedMinutesAgo - b.updatedMinutesAgo);

  for (const node of sortedNodes) {
    const fileList = node.files.map((f) => f.path).filter(Boolean);
    const touchedSubs = new Set<string>();
    for (const fp of fileList) {
      const sid = topDirOfFile(fp);
      touchedSubs.add(sid);
      let set = filesBySub.get(sid);
      if (!set) {
        set = new Set<string>();
        filesBySub.set(sid, set);
      }
      set.add(fp);
    }

    const chatRef: ProjectMapChatRef = {
      source: node.agent || 'rat',
      id: node.id,
      title: node.title,
      updated_at: Math.max(0, nowSec - node.updatedMinutesAgo * 60),
      archive_key: `node:${node.id}`,
      status: node.status,
      archived: false,
    };

    if (touchedSubs.size === 0) {
      unassigned.push(chatRef);
      continue;
    }

    for (const sid of touchedSubs) {
      const list = chatsBySub.get(sid) ?? [];
      if (list.length < 10) {
        list.push(chatRef);
        chatsBySub.set(sid, list);
      }
      if (node.status === 'done' || node.status === 'proven' || node.status === 'needs_you' || node.status === 'running') {
        const cList = commitsBySub.get(sid) ?? [];
        if (cList.length < 4) {
          cList.push({
            hash: node.id.slice(0, 7),
            subject: node.title,
            age: node.updatedMinutesAgo < 60
              ? `${Math.max(1, Math.round(node.updatedMinutesAgo))}m ago`
              : `${Math.round(node.updatedMinutesAgo / 60)}h ago`,
          });
          commitsBySub.set(sid, cList);
        }
      }
    }
  }

  const orderedIds = Array.from(filesBySub.keys()).sort((a, b) => {
    const pa = SUBSYSTEM_PRIORITY[a.toLowerCase()] ?? 10;
    const pb = SUBSYSTEM_PRIORITY[b.toLowerCase()] ?? 10;
    if (pa !== pb) return pa - pb;
    const ca = filesBySub.get(a)?.size ?? 0;
    const cb = filesBySub.get(b)?.size ?? 0;
    if (ca !== cb) return cb - ca;
    return a.localeCompare(b);
  });

  const subsystems: ProjectMapSubsystem[] = orderedIds.map((sid) => {
    const [label, description] = labelForSubsystem(sid);
    const files = Array.from(filesBySub.get(sid) ?? []).sort();
    return {
      id: sid,
      label,
      description,
      fileCount: files.length,
      sampleFiles: files.slice(0, 8),
      commits: commitsBySub.get(sid) ?? [],
      chats: chatsBySub.get(sid) ?? [],
      brief: null,
      briefUpdatedAt: null,
    };
  });

  const dirtySet = new Set<string>();
  for (const node of sortedNodes) {
    if (node.status === 'running' || node.status === 'needs_you' || node.status === 'red') {
      for (const f of node.files) dirtySet.add(f.path);
    }
  }

  return {
    available: true,
    source: 'fallback',
    project: repo.repoId,
    path: repo.repoId,
    head: 'sample',
    dirtyFiles: dirtySet.size,
    checkCmd: '',
    totalChats: sortedNodes.length,
    recentCommits: sortedNodes.slice(0, 5).map((n) => ({
      hash: n.id.slice(0, 7),
      subject: n.title,
      age: n.updatedMinutesAgo < 60
        ? `${Math.max(1, Math.round(n.updatedMinutesAgo))}m ago`
        : `${Math.round(n.updatedMinutesAgo / 60)}h ago`,
    })),
    subsystems,
    unassignedChats: unassigned,
  };
}

/**
 * Matches active Work Graph nodes belonging to a subsystem (by touched file prefix or chat id).
 */
export function matchNodesForSubsystem(
  subsystem: ProjectMapSubsystem,
  nodes: readonly WorkNode[]
): WorkNode[] {
  const prefix = `${subsystem.id.toLowerCase()}/`;
  const chatIds = new Set(subsystem.chats.map((c) => c.id));
  const matched: WorkNode[] = [];

  for (const node of nodes) {
    if (node.isCollapsedStack) continue;
    if (chatIds.has(node.id)) {
      matched.push(node);
      continue;
    }
    const touchesSub = node.files.some((f) => {
      const normalized = f.path.replace(/^\.?\//, '').toLowerCase();
      if (subsystem.id === 'root') return !normalized.includes('/');
      return normalized.startsWith(prefix);
    });
    if (touchesSub) {
      matched.push(node);
    }
  }

  return matched.sort((a, b) => a.updatedMinutesAgo - b.updatedMinutesAgo);
}

/**
 * Updates one subsystem's cached brief immutably inside a ProjectMapPayload.
 */
export function applySubsystemBrief(
  payload: ProjectMapPayload,
  subsystemId: string,
  text: string,
  updatedAt: string
): ProjectMapPayload {
  const exists = payload.subsystems.some((s) => s.id === subsystemId);
  if (exists) {
    return {
      ...payload,
      subsystems: payload.subsystems.map((sub) =>
        sub.id === subsystemId
          ? {
              ...sub,
              brief: text.trim(),
              briefUpdatedAt: updatedAt,
            }
          : sub
      ),
    };
  }
  const [label, description] = labelForSubsystem(subsystemId);
  return {
    ...payload,
    subsystems: [
      ...payload.subsystems,
      {
        id: subsystemId,
        label,
        description,
        fileCount: 0,
        sampleFiles: [],
        commits: [],
        chats: [],
        brief: text.trim(),
        briefUpdatedAt: updatedAt,
      },
    ],
  };
}
