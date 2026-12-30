import type { Express } from 'express';
import type { createRatCoreExecutors } from './ratCoreExecutors.ts';
import { getRatReadCache } from './ratReadCache.ts';

const ARCHIVE_TTL_MS = 5000;

export function registerRatDiagnosticsArchiveRoutes(
  app: Express,
  executors: ReturnType<typeof createRatCoreExecutors>
): void {
  const { runRatCorePython } = executors;
  const cache = getRatReadCache(executors);

  // Save a pasted/dropped image from the Web Desk dock into RAT's images folder (reuses `rat.images.keep`).
  app.post('/api/rat/images', async (req, res) => {
    const body = (req.body ?? {}) as { dataUrl?: unknown; filename?: unknown };
    const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
    const match = /^data:image\/(png|jpeg|jpg|gif|webp|bmp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
    if (!match) {
      res.status(400).json({ ok: false, error: 'Unsupported or missing image data URL.' });
      return;
    }
    const rawExt = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
    const b64 = match[2].replace(/\s+/g, '');
    if (b64.length > 14_000_000) {
      res.status(413).json({ ok: false, error: 'Image is too large (max 10 MB).' });
      return;
    }
    cache.invalidateAll();
    const script = [
      'import base64, json, sys, tempfile',
      'from pathlib import Path',
      'from rat.config import load_config',
      'from rat.images import keep',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'ext = str(payload.get("ext") or "png")',
      'data = base64.b64decode(str(payload.get("b64") or ""))',
      'cfg = load_config()',
      'with tempfile.TemporaryDirectory() as tmp:',
      '    src = Path(tmp) / f"upload.{ext}"',
      '    src.write_bytes(data)',
      '    kept = keep(src, cfg.state_dir / "images")',
      'if kept is None:',
      '    print(json.dumps({"ok": False, "error": "Image could not be validated."}))',
      'else:',
      '    print(json.dumps({"ok": True, "path": str(kept), "name": kept.name}))',
    ].join('\n');
    const result = await runRatCorePython(script, { ext: rawExt, b64 }, 10000);
    cache.invalidateAll();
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
    if (b64.length > 11_500_000) {
      res.status(413).json({ ok: false, error: 'File is too large (max 8 MB).' });
      return;
    }
    cache.invalidateAll();
    const script = [
      'import base64, hashlib, json, re, sys, time',
      'from pathlib import Path',
      'from rat.config import load_config',
      'ALLOWED = {".doc", ".docx", ".pdf", ".xlsx", ".xls", ".csv", ".tsv", ".txt", ".md", ".json", ".rtf", ".odt"}',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'raw_name = Path(str(payload.get("filename") or "file")).name',
      'ext = Path(raw_name).suffix.lower()',
      'if ext not in ALLOWED:',
      '    print(json.dumps({"ok": False, "error": f"Unsupported file type: {ext or raw_name}"}))',
      '    raise SystemExit(0)',
      'data = base64.b64decode(str(payload.get("b64") or ""))',
      'if not data:',
      '    print(json.dumps({"ok": False, "error": "Empty file."}))',
      '    raise SystemExit(0)',
      'stem = re.sub(r"[^A-Za-z0-9._-]+", "_", Path(raw_name).stem).strip("._-")[:80] or "file"',
      'tag = hashlib.sha256(data[:4096] + str(len(data)).encode()).hexdigest()[:8]',
      'out_dir = load_config().state_dir / "attachments"',
      'out_dir.mkdir(parents=True, exist_ok=True)',
      'out_name = f"{time.strftime(\'%Y%m%d-%H%M%S\')}-{tag}-{stem}{ext}"',
      'dest = out_dir / out_name',
      'dest.write_bytes(data)',
      'print(json.dumps({"ok": True, "path": str(dest), "name": raw_name, "size": len(data)}))',
    ].join('\n');
    const result = await runRatCorePython(script, { filename, b64 }, 15000);
    cache.invalidateAll();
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
    const script = [
      'import json',
      'from rat.archive import archive_summary',
      'print(json.dumps(archive_summary(), ensure_ascii=False))',
    ].join('\n');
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
    const files = parseQueryFiles(req.query.files);
    const limit = Math.max(1, Math.min(Number(req.query.limit) || 25, 200));
    const script = [
      'import json, sys',
      'from dataclasses import asdict',
      'from rat.archive import list_entries',
      'from rat.archive_state import build_context',
      'p = json.loads(sys.stdin.read() or "{}")',
      'try:',
      '    ctx = build_context(',
      '        query=str(p.get("context") or ""),',
      '        repo=str(p.get("repo") or ""),',
      '        node_id=str(p.get("nodeId") or ""),',
      '        files=p.get("files") if isinstance(p.get("files"), list) else (),',
      '    )',
      '    rows = [asdict(e) for e in list_entries(',
      '        p.get("source"),',
      '        str(p.get("q") or ""),',
      '        int(p.get("limit") or 25),',
      '        context=ctx,',
      '        visibility=str(p.get("visibility") or "") or None,',
      '        work_status=str(p.get("workStatus") or "") or None,',
      '        include_deep_background=bool(p.get("includeDeep", True)),',
      '    )]',
      '    print(json.dumps({"available": True, "entries": rows}, ensure_ascii=False))',
      'except ValueError as exc:',
      '    print(json.dumps({"available": False, "error": str(exc), "entries": []}, ensure_ascii=False))',
    ].join('\n');
    const cacheKey = `archive:entries:${JSON.stringify([source, query, context, repo, nodeId, files, visibility, workStatus, includeDeep, limit])}`;
    const payload = await cache.getOrLoad(
      cacheKey,
      ARCHIVE_TTL_MS,
      async () => {
        const result = await runRatCorePython(
          script,
          { source, q: query, context, repo, nodeId, files, visibility, workStatus, includeDeep, limit },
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
    const script = [
      'import json, sys',
      'from dataclasses import asdict',
      'from rat.archive import search_archive',
      'from rat.archive_state import build_context',
      'p = json.loads(sys.stdin.read() or "{}")',
      'try:',
      '    ctx = build_context(',
      '        query=str(p.get("context") or p.get("q") or ""),',
      '        repo=str(p.get("repo") or ""),',
      '        node_id=str(p.get("nodeId") or ""),',
      '        files=p.get("files") if isinstance(p.get("files"), list) else (),',
      '    )',
      '    hits = [asdict(h) for h in search_archive(',
      '        str(p["q"]),',
      '        p.get("source"),',
      '        int(p.get("limit") or 25),',
      '        context=ctx,',
      '        include_deep_background=bool(p.get("includeDeep", True)),',
      '    )]',
      '    print(json.dumps({"available": True, "hits": hits}, ensure_ascii=False))',
      'except ValueError as exc:',
      '    print(json.dumps({"available": False, "error": str(exc), "hits": []}, ensure_ascii=False))',
    ].join('\n');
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
    const script = [
      'import json, sys',
      'from rat.archive import read_entry',
      'p = json.loads(sys.stdin.read() or "{}")',
      'try:',
      '    data = read_entry(p["source"], p["id"], max_chars=p.get("maxChars", 8000), tail=bool(p.get("tail", True)))',
      '    print(json.dumps({"available": True, **data}, ensure_ascii=False))',
      'except (ValueError, FileNotFoundError) as exc:',
      '    print(json.dumps({"available": False, "error": str(exc)}, ensure_ascii=False))',
    ].join('\n');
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
    const script = [
      'import json',
      'from rat.archive_state import load_archive_state',
      'from rat.config import load_config',
      'st = load_archive_state(load_config().state_dir).to_dict()',
      'print(json.dumps({"available": True, "items": st["items"], "binnedIds": st["binned_ids"]}, ensure_ascii=False))',
    ].join('\n');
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

    const script = [
      'import json, sys',
      'from rat.archive import bin_entry, set_archive_entry_state, unbin_entry',
      'from rat.archive_state import load_archive_state',
      'from rat.config import load_config',
      'p = json.loads(sys.stdin.read() or "{}")',
      'key = str(p["key"])',
      'act = p.get("action")',
      'out = {}',
      'if p.get("hasMetaUpdate"):',
      '    out.update(set_archive_entry_state(',
      '        key,',
      '        visibility=p.get("visibility"),',
      '        work_status=p.get("workStatus"),',
      '        related_node_id=p.get("relatedNodeId"),',
      '        clear_related_node=bool(p.get("clearRelated")),',
      '        repo=p.get("repo"),',
      '        title=p.get("title"),',
      '    ))',
      'if act == "bin":',
      '    out.update(bin_entry(key))',
      'elif act == "unbin":',
      '    out.update(unbin_entry(key))',
      'st = load_archive_state(load_config().state_dir).to_dict()',
      'print(json.dumps({"ok": True, **out, "items": st["items"], "binnedIds": st["binned_ids"]}, ensure_ascii=False))',
    ].join('\n');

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
    const body = (req.body ?? {}) as { key?: unknown; confirm?: unknown };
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
    cache.invalidateAll();
    const script = [
      'import json, sys',
      'from rat.archive import trash_entry',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'print(json.dumps(trash_entry(str(payload.get("source") or ""), str(payload.get("entryId") or ""))))',
    ].join('\n');
    const result = await runRatCorePython(script, { source, entryId }, 10000);
    cache.invalidateAll();
    if (!result.ok) {
      res.status(503).json({ ok: false, error: result.reason });
      return;
    }
    res.json(result.data);
  });
}
