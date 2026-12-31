import fs from 'node:fs';
import path from 'node:path';
import type { Express } from 'express';
import { ratStateDir, webStateFile } from './env.ts';

export interface WorkspaceDiskPayload {
  version: 1;
  updatedAt: string;
  projects: unknown[];
  activeProjectId: string | null;
  conversations: unknown[];
  activeConversationId: string | null;
  notes: unknown[];
  enabledToolIds: string[];
  /** The Web Desk's work graph edits (src/engine/workGraph.ts WorkGraphOverlay); the browser validates the shape. */
  workGraphOverlay?: Record<string, unknown>;
  /**
   * Counts saves; only the server sets it. A PUT that names the revision it was based on (`baseRevision`) is
   * refused with 409 when another tab or device saved since, so one browser no longer overwrites another's
   * threads and notes. No file is revision 0; a file written before revisions existed reads as 1, so a save based
   * on 0 (a tab that never loaded it, as when its first read failed) is refused with the file to merge with.
   */
  revision?: number;
}

export function workspaceRevision(workspace: WorkspaceDiskPayload | null): number {
  if (workspace === null) return 0;
  const r = workspace.revision;
  return typeof r === 'number' && Number.isSafeInteger(r) && r >= 1 ? r : 1;
}

const WORKSPACE_STORE_FILE = webStateFile('.rat_workspace.json');
const MAX_WORKSPACE_BYTES = 8 * 1024 * 1024; // 8 MB safety ceiling

function writeJsonAtomic(filePath: string, data: unknown): void {
  const serialized = JSON.stringify(data, null, 2);
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.writeFileSync(tmp, serialized, 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

// ── Local Workspace Store (.rat_workspace.json) ──

function normalizeWorkspacePayload(raw: unknown): WorkspaceDiskPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  // No count caps: cutting arrays here deleted the oldest threads and notes on every save. The 12 MB body limit
  // bounds the file, and an oversized save fails visibly (413) instead.
  const projects = Array.isArray(obj.projects) ? obj.projects : null;
  const conversations = Array.isArray(obj.conversations) ? obj.conversations : null;
  const notes = Array.isArray(obj.notes) ? obj.notes : [];
  if (!projects || !conversations) return null;

  const enabledToolIds = Array.isArray(obj.enabledToolIds)
    ? obj.enabledToolIds
        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0 && id.length <= 48)
        .slice(0, 24)
    : ['documents', 'notes', 'translate'];

  // Kept as sent: dropping it here meant the work graph lived only in one browser's localStorage. The browser
  // normalizes it (normalizeWorkGraphOverlay); version 2 is a file saved before the overlay became version 3.
  const overlay = obj.workGraphOverlay;
  const overlayVersion = (overlay as { version?: unknown } | null)?.version;
  const workGraphOverlay =
    overlay && typeof overlay === 'object' && !Array.isArray(overlay) && (overlayVersion === 2 || overlayVersion === 3)
      ? (overlay as Record<string, unknown>)
      : undefined;

  return {
    version: 1,
    updatedAt: typeof obj.updatedAt === 'string' && obj.updatedAt.trim() ? obj.updatedAt : new Date().toISOString(),
    projects,
    activeProjectId: typeof obj.activeProjectId === 'string' ? obj.activeProjectId : null,
    conversations,
    activeConversationId: typeof obj.activeConversationId === 'string' ? obj.activeConversationId : null,
    notes,
    enabledToolIds,
    ...(workGraphOverlay ? { workGraphOverlay } : {}),
    ...(typeof obj.revision === 'number' && Number.isSafeInteger(obj.revision) && obj.revision >= 0
      ? { revision: obj.revision }
      : {}),
  };
}

/** True when an earlier `<file>.unreadable-*` copy already holds exactly this text. */
function alreadyKept(file: string, raw: string): boolean {
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.unreadable-`;
  const size = Buffer.byteLength(raw, 'utf8');
  try {
    return fs.readdirSync(dir).some((name) => {
      if (!name.startsWith(prefix)) return false;
      const p = path.join(dir, name);
      try {
        return fs.statSync(p).size === size && fs.readFileSync(p, 'utf8') === raw;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

/**
 * Before a state file that cannot be parsed is read as empty (and then saved over), keep a copy beside
 * it, named `<file>.unreadable-<time>`, where it can still be recovered by hand. One copy per content.
 */
export function keepUnreadableCopy(file: string, raw: string, what: string): void {
  if (!raw.trim() || alreadyKept(file, raw)) return;
  const backup = `${file}.unreadable-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try {
    fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
    console.error(`${what} could not be read; kept a copy at ${backup}`);
  } catch (err) {
    console.error(`${what} could not be read, and keeping a copy failed:`, err);
  }
}

/**
 * Reads the workspace file. A file that exists but cannot be read as a workspace reads as missing, and the
 * browser then saves its own copy over it; so first keep the unreadable file beside it, named
 * `<file>.unreadable-<time>`, where it can still be recovered by hand.
 */
export function readWorkspaceFile(file: string): WorkspaceDiskPayload | null {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  let normalized: WorkspaceDiskPayload | null = null;
  try {
    normalized = normalizeWorkspacePayload(JSON.parse(raw));
  } catch {
    normalized = null;
  }
  if (normalized === null) keepUnreadableCopy(file, raw, 'Workspace file');
  return normalized;
}

function readWorkspaceDisk(): WorkspaceDiskPayload | null {
  return readWorkspaceFile(WORKSPACE_STORE_FILE);
}


/** When the user started again with empty projects (tools/start_fresh.py writes it into RAT's state), in ms; 0 if never. */
export function readFreshSince(env: NodeJS.ProcessEnv = process.env): number {
  const stateDir = ratStateDir(env);
  try {
    const { since } = JSON.parse(fs.readFileSync(path.join(stateDir, 'started.json'), 'utf8')) as { since?: unknown };
    return typeof since === 'number' && since > 0 ? Math.round(since * 1000) : 0;
  } catch {
    return 0;
  }
}

export function registerLocalStoreRoutes(app: Express): void {
  // Workspace persistence routes
  app.get('/api/workspace', (_req, res) => {
    try {
      const workspace = readWorkspaceDisk();
      res.json({
        ok: true,
        exists: workspace !== null,
        workspace,
        revision: workspaceRevision(workspace),
        freshSince: readFreshSince(),
        storage: 'local-file',
      });
    } catch (err) {
      console.error('Failed to read local workspace file:', err);
      res.status(500).json({
        ok: false,
        error: 'Failed to read local workspace file.',
      });
    }
  });

  app.put('/api/workspace', (req, res) => {
    try {
      const normalized = normalizeWorkspacePayload(req.body);
      if (!normalized) {
        res.status(400).json({
          ok: false,
          error: 'Invalid workspace payload. Expected projects and conversations arrays.',
        });
        return;
      }

      // Read, compare and write run without an await, so two requests to this server cannot interleave here
      const current = readWorkspaceDisk();
      const currentRevision = workspaceRevision(current);
      const baseRevision = (req.body as { baseRevision?: unknown }).baseRevision;
      const hasBase = baseRevision !== undefined && baseRevision !== null; // an older Desk sends none and saves as before
      if (hasBase && !(typeof baseRevision === 'number' && Number.isSafeInteger(baseRevision) && baseRevision >= 0)) {
        res.status(400).json({ ok: false, error: 'baseRevision must be a whole number.' });
        return;
      }
      if (hasBase && baseRevision !== currentRevision) {
        res.status(409).json({
          ok: false,
          conflict: true,
          error: 'The workspace was saved from another tab or device. Merge with this copy and save again.',
          workspace: current,
          revision: currentRevision,
        });
        return;
      }

      normalized.updatedAt = new Date().toISOString();
      normalized.revision = currentRevision + 1; // never the client's own number
      const byteLength = Buffer.byteLength(JSON.stringify(normalized), 'utf8');
      if (byteLength > MAX_WORKSPACE_BYTES) {
        res.status(413).json({
          ok: false,
          error: 'Workspace payload exceeds the 8 MB local storage safety limit.',
        });
        return;
      }

      writeJsonAtomic(WORKSPACE_STORE_FILE, normalized);
      res.json({
        ok: true,
        updatedAt: normalized.updatedAt,
        revision: normalized.revision,
        bytes: byteLength,
        storage: 'local-file',
      });
    } catch (err) {
      console.error('Failed to save local workspace file:', err);
      res.status(500).json({
        ok: false,
        error: 'Failed to save local workspace file.',
      });
    }
  });
}
