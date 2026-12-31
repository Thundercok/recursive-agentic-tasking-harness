import type { Express } from 'express';
import { deskRoute, type createRatCoreExecutors } from './ratCoreExecutors.ts';
import { getRatReadCache } from './ratReadCache.ts';

const ARCHIVE_TTL_MS = 5000;
export const ARCHIVE_PAGE = 100;
export const ARCHIVE_PAGE_MAX = 500;

/**
 * The Desk's upload routes and their limits. Base64 makes a file 4/3 bigger, so a 10 MB image is about
 * 14 MB of JSON: these routes get their own body limit (UPLOAD_BODY_LIMIT, above the app-wide 12 MB),
 * and a body past it gets the same words as the route's own check.
 */
export const UPLOAD_BODY_LIMIT = '16mb';
export const UPLOAD_ROUTES: Record<string, { maxB64: number; tooLarge: string }> = {
  '/api/rat/images': { maxB64: 14_000_000, tooLarge: 'Image is too large (max 10 MB).' },
  '/api/rat/files': { maxB64: 11_500_000, tooLarge: 'File is too large (max 8 MB).' },
};

// The pictures rat takes: the agents read PNG, JPEG, GIF, WebP and BMP; rat.images.keep converts HEIC and TIFF to PNG.
const IMAGE_EXTS: Record<string, string> = {
  png: 'png', jpeg: 'jpg', jpg: 'jpg', pjpeg: 'jpg', gif: 'gif', webp: 'webp', bmp: 'bmp', 'x-ms-bmp': 'bmp',
  heic: 'heic', heif: 'heif', 'heic-sequence': 'heic', 'heif-sequence': 'heif', tiff: 'tiff', tif: 'tiff',
};
const IMAGE_TYPES_MESSAGE = 'This kind of picture can\'t be attached: use PNG, JPEG, GIF, WebP, BMP, HEIC or TIFF.';

/** The extension the upload is kept under, from its image type; by the file's name when the browser gave no image
 * type (HEIC often comes as application/octet-stream). undefined for what rat does not take. */
export function imageExt(mime: string, filename = ''): string | undefined {
  const type = mime.trim().toLowerCase();
  if (type.startsWith('image/')) return IMAGE_EXTS[type.slice('image/'.length)];
  if (type && type !== 'application/octet-stream') return undefined;
  const ext = /\.([a-z0-9]+)$/i.exec(filename.trim())?.[1]?.toLowerCase();
  return ext ? IMAGE_EXTS[ext] : undefined;
}

export function registerRatDiagnosticsArchiveRoutes(
  app: Express,
  executors: ReturnType<typeof createRatCoreExecutors>
): void {
  const { runRatCorePython } = executors;
  const cache = getRatReadCache(executors);

  // Save a pasted/dropped image from the Web Desk dock into RAT's images folder (reuses `rat.images.keep`).
  // Uploads keep the read cache: state/images and state/attachments are in no cached read (archive, line, chats).
  app.post('/api/rat/images', async (req, res) => {
    const body = (req.body ?? {}) as { dataUrl?: unknown; filename?: unknown };
    const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
    const filename = typeof body.filename === 'string' ? body.filename : '';
    const match = /^data:([^;,]*);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
    const rawExt = match ? imageExt(match[1], filename) : undefined;
    if (!match || !rawExt) {
      res.status(400).json({ ok: false, error: IMAGE_TYPES_MESSAGE });
      return;
    }
    const b64 = match[2].replace(/\s+/g, '');
    const limits = UPLOAD_ROUTES['/api/rat/images'];
    if (b64.length > limits.maxB64) {
      res.status(413).json({ ok: false, error: limits.tooLarge });
      return;
    }
    const script = deskRoute('archive.post_rat_images');
    const result = await runRatCorePython(script, { ext: rawExt, b64 }, 10000);
    if (!result.ok) {
      res.status(500).json({ ok: false, error: result.reason });
      return;
    }
    res.json(result.data);
  });

  app.post('/api/rat/files', async (req, res) => {
    const body = (req.body ?? {}) as { dataUrl?: unknown; filename?: unknown };
    const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
    const filename = typeof body.filename === 'string' ? body.filename : 'document';
    const match = /^data:[^;,]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
    if (!match) {
      res.status(400).json({ ok: false, error: 'Unsupported or missing file data URL.' });
      return;
    }
    const b64 = match[1].replace(/\s+/g, '');
    const limits = UPLOAD_ROUTES['/api/rat/files'];
    if (b64.length > limits.maxB64) {
      res.status(413).json({ ok: false, error: limits.tooLarge });
      return;
    }
    const script = deskRoute('archive.post_rat_files');
    const result = await runRatCorePython(script, { filename, b64 }, 15000);
    if (!result.ok) {
      res.status(500).json({ ok: false, error: result.reason });
      return;
    }
    const payload = result.data as { ok?: boolean };
    if (payload.ok === false) {
      res.status(400).json(result.data);
      return;
    }
    res.json(result.data);
  });

  // Live read-only archive over Claude Code chats, Antigravity transcripts, RAT state logs, and repo docs.
  const parseQueryFiles = (raw: unknown): string[] => {
    if (Array.isArray(raw)) {
      return raw
        .flatMap((x) => (typeof x === 'string' ? x.split(',') : []))
        .map((s) => s.trim().slice(0, 260))
        .filter(Boolean)
        .slice(0, 24);
    }
    if (typeof raw === 'string') {
      return raw
        .split(',')
        .map((s) => s.trim().slice(0, 260))
        .filter(Boolean)
        .slice(0, 24);
    }
    return [];
  };

  app.get('/api/rat/archive', async (_req, res) => {
    const script = deskRoute('archive.get_rat_archive');
    const payload = await cache.getOrLoad(
      'archive:summary',
      ARCHIVE_TTL_MS,
      async () => {
        const result = await runRatCorePython(script, {}, 8000);
        if (!result.ok) {
          return { available: false, reason: result.reason, sources: {}, binnedCount: 0, shelvedCount: 0 };
        }
        return result.data as { available?: boolean };
      },
      (data) => Boolean(data?.available)
    );
    res.json(payload);
  });

  app.get('/api/rat/archive/entries', async (req, res) => {
    const source = typeof req.query.source === 'string' ? req.query.source.slice(0, 32) : 'all';
    const query = typeof req.query.q === 'string' ? req.query.q.slice(0, 400) : '';
    const context = typeof req.query.context === 'string' ? req.query.context.slice(0, 1000) : '';
    const repo = typeof req.query.repo === 'string' ? req.query.repo.slice(0, 200) : '';
    const nodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId.slice(0, 128) : '';
    const visibility = typeof req.query.visibility === 'string' ? req.query.visibility.slice(0, 24) : '';
    const workStatus = typeof req.query.workStatus === 'string' ? req.query.workStatus.slice(0, 24) : '';
    const includeDeep = req.query.includeDeep !== '0' && req.query.includeDeep !== 'false';
    // The Desk asks for the entries it can show: those that belong to a repository (withRepo=1)
    const withRepo = req.query.withRepo === '1' || req.query.withRepo === 'true';
    const files = parseQueryFiles(req.query.files);
    // A page: `limit` entries (100 unless asked, at most 500) from `offset`, in the archive's own order; the answer
    // says the `total` and the `nextOffset` to ask for next (null at the end). `asOf` keeps that order across pages.
    const limit = Math.max(1, Math.min(Math.floor(Number(req.query.limit)) || ARCHIVE_PAGE, ARCHIVE_PAGE_MAX));
    const offset = Math.max(0, Math.floor(Number(req.query.offset)) || 0);
    const rawAsOf = Number(req.query.asOf);
    const asOf = Number.isFinite(rawAsOf) && rawAsOf > 0 ? rawAsOf : undefined;
    const script = deskRoute('archive.get_rat_archive_entries');
    const cacheKey = `archive:entries:${JSON.stringify([source, query, context, repo, nodeId, files, visibility, workStatus, includeDeep, withRepo, limit, offset, asOf ?? null])}`;
    const payload = await cache.getOrLoad(
      cacheKey,
      ARCHIVE_TTL_MS,
      async () => {
        const result = await runRatCorePython(
          script,
          {
            source,
            q: query,
            context,
            repo,
            nodeId,
            files,
            visibility,
            workStatus,
            includeDeep,
            ...(withRepo ? { withRepo } : {}),
            limit,
            offset,
            ...(asOf !== undefined ? { asOf } : {}),
          },
          8000
        );
        if (!result.ok) {
          return { available: false, reason: result.reason, entries: [] };
        }
        return result.data as { available?: boolean };
      },
      (data) => Boolean(data?.available)
    );
    res.json(payload);
  });

  app.get('/api/rat/archive/search', async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 400) : '';
    if (!query) {
      res.status(400).json({ available: false, error: 'Missing query parameter q.', hits: [] });
      return;
    }
    const source = typeof req.query.source === 'string' ? req.query.source.slice(0, 32) : 'all';
    const context = typeof req.query.context === 'string' ? req.query.context.slice(0, 1000) : '';
    const repo = typeof req.query.repo === 'string' ? req.query.repo.slice(0, 200) : '';
    const nodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId.slice(0, 128) : '';
    const includeDeep = req.query.includeDeep !== '0' && req.query.includeDeep !== 'false';
    const files = parseQueryFiles(req.query.files);
    const limit = Math.max(1, Math.min(Number(req.query.limit) || 25, 200));
    const script = deskRoute('archive.get_rat_archive_search');
    const cacheKey = `archive:search:${JSON.stringify([query, source, context, repo, nodeId, files, includeDeep, limit])}`;
    const payload = await cache.getOrLoad(
      cacheKey,
      ARCHIVE_TTL_MS,
      async () => {
        const result = await runRatCorePython(
          script,
          { q: query, source, context, repo, nodeId, files, includeDeep, limit },
          12000
        );
        if (!result.ok) {
          return { available: false, reason: result.reason, hits: [] };
        }
        return result.data as { available?: boolean };
      },
      (data) => Boolean(data?.available)
    );
    res.json(payload);
  });

  app.get('/api/rat/archive/read', async (req, res) => {
    const source = typeof req.query.source === 'string' ? req.query.source : '';
    const entryId = typeof req.query.id === 'string' ? req.query.id : '';
    const maxChars = Math.max(200, Math.min(Number(req.query.maxChars) || 8000, 50000));
    const tail = req.query.tail !== '0' && req.query.tail !== 'false';
    if (!source || !entryId) {
      res.status(400).json({ available: false, error: 'Missing source or id parameter.' });
      return;
    }
    const script = deskRoute('archive.get_rat_archive_read');
    const cacheKey = `archive:read:${JSON.stringify([source, entryId, maxChars, tail])}`;
    const payload = await cache.getOrLoad(
      cacheKey,
      ARCHIVE_TTL_MS,
      async () => {
        const result = await runRatCorePython(script, { source, id: entryId, maxChars, tail }, 8000);
        if (!result.ok) {
          return { available: false, reason: result.reason };
        }
        return result.data as { available?: boolean };
      },
      (data) => Boolean(data?.available)
    );
    res.json(payload);
  });

  app.get('/api/rat/archive/state', async (_req, res) => {
    const script = deskRoute('archive.get_rat_archive_state');
    const payload = await cache.getOrLoad(
      'archive:state',
      ARCHIVE_TTL_MS,
      async () => {
        const result = await runRatCorePython(script, {}, 6000);
        if (!result.ok) {
          return { available: false, reason: result.reason, items: {}, binnedIds: [] };
        }
        return result.data as { available?: boolean };
      },
      (data) => Boolean(data?.available)
    );
    res.json(payload);
  });

  const handleArchiveMutation = async (
    rawBody: unknown,
    forcedAction?: 'bin' | 'unbin'
  ): Promise<{ status: number; payload: Record<string, unknown> }> => {
    const body = (rawBody ?? {}) as {
      key?: unknown;
      visibility?: unknown;
      workStatus?: unknown;
      work_status?: unknown;
      action?: unknown;
      relatedNodeId?: unknown;
      related_node_id?: unknown;
      repo?: unknown;
      title?: unknown;
    };
    const key = typeof body.key === 'string' ? body.key.trim() : '';
    if (!key || !key.includes(':') || key.length > 512 || key.includes('\0')) {
      return { status: 400, payload: { ok: false, error: 'key must be a valid "<source>:<id>" string.' } };
    }
    const action =
      forcedAction ??
      (body.action === 'bin' || body.action === 'unbin' ? body.action : undefined);
    if (body.action !== undefined && action === undefined) {
      return { status: 400, payload: { ok: false, error: 'action must be "bin" or "unbin".' } };
    }

    const rawVis = typeof body.visibility === 'string' ? body.visibility.trim().toLowerCase() : undefined;
    if (rawVis !== undefined && rawVis !== 'active' && rawVis !== 'shelved') {
      return { status: 400, payload: { ok: false, error: 'visibility must be "active" or "shelved".' } };
    }
    const rawWsVal = body.workStatus !== undefined ? body.workStatus : body.work_status;
    const rawWs = typeof rawWsVal === 'string' ? rawWsVal.trim().toLowerCase() : undefined;
    if (
      rawWs !== undefined &&
      rawWs !== 'open' &&
      rawWs !== 'paused' &&
      rawWs !== 'done' &&
      rawWs !== 'abandoned'
    ) {
      return {
        status: 400,
        payload: { ok: false, error: 'workStatus must be "open", "paused", "done", or "abandoned".' },
      };
    }

    const relVal = body.relatedNodeId !== undefined ? body.relatedNodeId : body.related_node_id;
    const clearRelated = relVal === null;
    const relatedNodeId = typeof relVal === 'string' ? relVal.trim().slice(0, 128) : undefined;
    const repo = typeof body.repo === 'string' ? body.repo.trim().slice(0, 200) : undefined;
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 160) : undefined;

    const script = deskRoute('archive.archive_entry_update');

    const hasMetaUpdate =
      rawVis !== undefined ||
      rawWs !== undefined ||
      clearRelated ||
      relatedNodeId !== undefined ||
      repo !== undefined ||
      title !== undefined;

    if (!hasMetaUpdate && !action) {
      return {
        status: 400,
        payload: { ok: false, error: 'Provide at least one of visibility, workStatus, action, relatedNodeId, repo, or title.' },
      };
    }

    cache.invalidateAll();
    const result = await runRatCorePython(
      script,
      {
        key,
        action,
        hasMetaUpdate,
        visibility: rawVis,
        workStatus: rawWs,
        relatedNodeId,
        clearRelated,
        repo,
        title,
      },
      6000
    );
    cache.invalidateAll();
    if (!result.ok) {
      return { status: 503, payload: { ok: false, error: result.reason } };
    }
    return { status: 200, payload: result.data as Record<string, unknown> };
  };

  app.post('/api/rat/archive/state', async (req, res) => {
    const out = await handleArchiveMutation(req.body);
    res.status(out.status).json(out.payload);
  });

  app.post('/api/rat/archive/bin', async (req, res) => {
    const out = await handleArchiveMutation(req.body, 'bin');
    res.status(out.status).json(out.payload);
  });

  app.post('/api/rat/archive/unbin', async (req, res) => {
    const out = await handleArchiveMutation(req.body, 'unbin');
    res.status(out.status).json(out.payload);
  });

  // Move a conversation (Antigravity, Claude Code, or RAT state) to the Trash. Requires confirm: true.
  app.post('/api/rat/archive/delete', async (req, res) => {
    const body = (req.body ?? {}) as { key?: unknown; confirm?: unknown; binKey?: unknown; alsoKeys?: unknown };
    if (body.confirm !== true) {
      res.status(400).json({ ok: false, error: 'Deletion requires confirm: true.' });
      return;
    }
    const key = typeof body.key === 'string' ? body.key.trim() : '';
    const sep = key.indexOf(':');
    if (sep <= 0) {
      res.status(400).json({ ok: false, error: 'Valid archive key (<source>:<id>) is required.' });
      return;
    }
    const source = key.slice(0, sep);
    const entryId = key.slice(sep + 1);
    if (source !== 'claude' && source !== 'antigravity' && source !== 'rat_state') {
      res.status(400).json({ ok: false, error: `Refusing to delete source "${source}".` });
      return;
    }
    // The key the Desk binned the chat by (a "worknode:" key), so that Unbin of it brings the transcript back
    const rawBinKey = typeof body.binKey === 'string' ? body.binKey.trim() : '';
    const binKey =
      rawBinKey && rawBinKey.includes(':') && rawBinKey.length <= 512 && !rawBinKey.includes('\0') ? rawBinKey : '';
    // More transcripts of the same chat in that source (a Claude Code chat that moved to a worktree has one in each
    // folder): they go to the Trash with it, and Unbin brings them all back
    const alsoEntries = (Array.isArray(body.alsoKeys) ? body.alsoKeys : [])
      .filter((k): k is string => typeof k === 'string' && k.length <= 512 && !k.includes('\0'))
      .filter((k) => k.startsWith(`${source}:`) && k.length > source.length + 1)
      .map((k) => k.slice(source.length + 1))
      .slice(0, 16);
    cache.invalidateAll();
    const script = deskRoute('archive.post_rat_archive_delete');
    const result = await runRatCorePython(
      script,
      { source, entryId, ...(binKey ? { binKey } : {}), ...(alsoEntries.length ? { alsoEntries } : {}) },
      10000
    );
    cache.invalidateAll();
    if (!result.ok) {
      res.status(503).json({ ok: false, error: result.reason });
      return;
    }
    res.json(result.data);
  });
}
