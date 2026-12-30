import type { Express } from 'express';
import { ALLOWED_RAT_CORE_AGENTS, ALLOWED_RAT_EFFORTS, ALLOWED_RAT_MODES, MODEL } from './env.ts';
import { secretRefusal } from './secretGuard.ts';
import { getGeminiApiKey } from './gemini.ts';
import { isStubModeEnabled, streamStubTurn } from './stubMode.ts';
import type { createRatCoreExecutors } from './ratCoreExecutors.ts';
import { getRatReadCache } from './ratReadCache.ts';
import { openChatOf } from './openChat.ts';

/** An agent may work for a long time; RAT's own limits end a turn long before this. */
const TURN_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const CHAT_TTL_MS = 1200;

export function registerRatDiagnosticsChatCliRoutes(
  app: Express,
  executors: ReturnType<typeof createRatCoreExecutors>
): void {
  const { runRatCorePython, runRatCorePythonStream } = executors;
  const cache = getRatReadCache(executors);

  // Undo a chat's last turn, in that chat's own project. The diff is RAT's record of the turn, never the caller's.
  app.post('/api/rat/chat/undo', async (req, res) => {
    const { project, chatId } = (req.body ?? {}) as { project?: unknown; chatId?: unknown };
    if (typeof project !== 'string' || !project || typeof chatId !== 'string' || !/^[\w.@-]{1,128}$/.test(chatId)) {
      res.status(400).json({ ok: false, files: [], message: 'project and chatId are required.' });
      return;
    }
    cache.invalidateAll();
    const script = [
      'import json, sys',
      'from rat.config import load_config',
      'from rat.store import WorkspaceStore',
      'from rat.undo_turn import undo_last',
      'inp = json.loads(sys.stdin.read())',
      'print(json.dumps(undo_last(WorkspaceStore(load_config()), inp["project"], inp["chatId"]), ensure_ascii=False))',
    ].join('\n');
    const result = await runRatCorePython(script, { project, chatId }, 20000);
    cache.invalidateAll();
    if (!result.ok) {
      res.status(502).json({ ok: false, files: [], message: result.reason });
      return;
    }
    res.json(result.data);
  });

  // Server-side metadata for Desk chat titles, pinned chats, pinned plates, and hidden plates.
  let metaWrites: Promise<void> = Promise.resolve();

  app.get('/api/rat/chat/meta', async (_req, res) => {
    const script = [
      'import json',
      'from rat.config import load_config',
      'p = load_config().state_dir / "desk_meta.json"',
      'if not p.is_file():',
      '    print(json.dumps({"titles": {}, "pinnedChats": [], "pinnedPlates": [], "hiddenPlates": []}))',
      'else:',
      '    try:',
      '        d = json.loads(p.read_text(encoding="utf-8"))',
      '    except Exception:',
      '        d = {}',
      '    print(json.dumps({',
      '        "titles": d.get("titles") if isinstance(d.get("titles"), dict) else {},',
      '        "pinnedChats": d.get("pinnedChats") if isinstance(d.get("pinnedChats"), list) else [],',
      '        "pinnedPlates": d.get("pinnedPlates") if isinstance(d.get("pinnedPlates"), list) else [],',
      '        "hiddenPlates": d.get("hiddenPlates") if isinstance(d.get("hiddenPlates"), list) else [],',
      '    }))',
    ].join('\n');
    const result = await runRatCorePython(script, {}, 6000);
    if (!result.ok) {
      res.json({ titles: {}, pinnedChats: [], pinnedPlates: [], hiddenPlates: [] });
      return;
    }
    res.json(result.data);
  });

  app.post('/api/rat/chat/meta', async (req, res) => {
    const body = (req.body ?? {}) as {
      titles?: Record<string, string>;
      pinnedChats?: string[];
      pinnedPlates?: string[];
      hiddenPlates?: string[];
    };
    cache.invalidateAll();
    const script = [
      'import json, sys',
      'from rat.config import load_config',
      'from rat.store import atomic_write_json',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'p = load_config().state_dir / "desk_meta.json"',
      'cur = {}',
      'if p.is_file():',
      '    try:',
      '        cur = json.loads(p.read_text(encoding="utf-8")) or {}',
      '    except Exception:',
      '        cur = {}',
      'for k in ("titles", "pinnedChats", "pinnedPlates", "hiddenPlates"):',
      '    if k in payload and payload[k] is not None:',
      '        cur[k] = payload[k]',
      'atomic_write_json(p, cur)',
      'print(json.dumps({"ok": True, **cur}))',
    ].join('\n');
    // One write at a time: each is a read-modify-write of desk_meta.json in its own process, and two at once lost one
    const write = metaWrites.then(() => runRatCorePython(script, body, 6000));
    metaWrites = write.then(() => undefined, () => undefined);
    const result = await write;
    cache.invalidateAll();
    if (!result.ok) {
      res.status(503).json({ ok: false, error: result.reason });
      return;
    }
    res.json(result.data);
  });

  // Load real terminal chat turns + latest diff for a node inside Work Graph (0 tokens).
  app.get('/api/rat/chat', async (req, res) => {
    const project = typeof req.query.project === 'string' ? req.query.project.slice(0, 1024) : '';
    const chatId = typeof req.query.chatId === 'string' ? req.query.chatId.slice(0, 128) : '';
    if (!chatId) {
      res.status(400).json({ available: false, reason: 'chatId is required.', messages: [] });
      return;
    }
    const script = [
      'import json, re, sys',
      'from pathlib import Path',
      'from rat.ask import hide_ask',
      'from rat.board import extra_session_dirs_for_repo, find_project, load_turns_in_session_dir, repo_member_dirs',
      'from rat.config import load_config',
      'from rat.desk_chat import made_files, only_asks_for_more, own_note, tokens_used',
      'from rat.health import evaluate_chat_health',
      'from rat.session import SessionManager',
      'from rat.store import WorkspaceStore',
      'from rat.worktree import read_diff',
      'inp = json.loads(sys.stdin.read() or "{}")',
      'wanted = str(inp.get("project") or "")',
      'cid = str(inp.get("chatId") or "")',
      'if cid.startswith(("claude:", "antigravity:")):  # held in another app: its own transcript is the chat',
      '    from rat.chat_index import messages',
      '    print(json.dumps({"available": True, "messages": messages(cid), "latestDiff": ""}, ensure_ascii=False))',
      '    raise SystemExit(0)',
      'cfg = load_config()',
      'store = WorkspaceStore(cfg)',
      'state = store.load_state()',
      'found = find_project(state, wanted, Path("."), allow_archived_slugs=True, store=store)',
      'if found is None:',
      '    print(json.dumps({"available": False, "reason": "Project not found.", "messages": []}))',
      '    raise SystemExit(0)',
      'main_root, members = repo_member_dirs(found, state)',
      'turns, home = [], main_root',
      'if cid.startswith("default@"):  # one of several folders that each had a chat called "default"',
      '    cid, _, slug = cid.partition("@")',
      '    turns = load_turns_in_session_dir(store.cfg.sessions_dir / Path(slug).name, cid, limit=40)',
      '    members = []',
      '# Every folder of a repo can hold a chat called "default": the graph shows the one used last, so read that one',
      'held = [(store._chat_file(m, cid), m) for m in members if m.is_dir()]',
      'for _, mdir in sorted(((f.stat().st_mtime_ns, m) for f, m in held if f.is_file()), reverse=True):',
      '    ts = store.load_turns(mdir, chat_id=cid, limit=40)',
      '    if ts:',
      '        turns, home = ts, mdir',
      '        break',
      'if not turns:',
      '    for sdir in extra_session_dirs_for_repo(store, main_root, members):',
      '        ts = load_turns_in_session_dir(sdir, cid, limit=40)',
      '        if ts:',
      '            turns = ts',
      '            break',
      'raw_base = cfg.raw_dir.resolve()',
      'def _resolve_turn_diff(t):',
      '    d = t.diff or ""',
      '    if "[diff cut: whole diff in " in d:',
      '        idx = d.rfind("[diff cut: whole diff in ")',
      '        pstr = d[idx + len("[diff cut: whole diff in "):].rstrip("]\\r\\n ")',
      '        pp = Path(pstr).resolve() if pstr else None',
      '        if pp and str(pp).startswith(str(raw_base) + "/") and pp.is_file():',
      '            try:',
      '                return pp.read_text(encoding="utf-8", errors="ignore")',
      '            except OSError:',
      '                pass',
      '    return d',
      'msgs = []',
      'resolved_diffs = []',
      'for idx, t in enumerate(turns):',
      '    note = own_note(t.prompt)',
      '    if note:  # RAT wrote this one, not the user',
      '        msgs.append({"id": f"{cid}-u-{idx}", "role": "user", "by": "rat", "content": note[0], "detail": note[1], "timestamp": t.timestamp})',
      '    elif t.prompt:',
      '        msgs.append({"id": f"{cid}-u-{idx}", "role": "user", "content": t.prompt[:12000], "timestamp": t.timestamp})',
      '    resp_body, _ = hide_ask(t.response or "")',
      '    if only_asks_for_more(t):  # the next run is the stronger model; without one the reason is the answer',
      '        resp_body = "" if idx + 1 < len(turns) else "This needs a stronger model: " + resp_body.strip().removeprefix("ESCALATE:").strip()',
      '    if t.refused:',
      '        back = re.search(r"resets [^·]+", resp_body)',
      '        resp_body = "Not delivered: the agent was out of turns" + (f", {back.group(0).strip()}" if back else "") + "."',
      '    tdiff = _resolve_turn_diff(t)',
      '    if tdiff.strip():',
      '        resolved_diffs.append(tdiff)',
      '    if resp_body or tdiff:',
      '        msgs.append({',
      '            "id": f"{cid}-a-{idx}",',
      '            "role": "assistant",',
      '            "content": resp_body[:16000],',
      '            "agent": t.agent or "claude",',
      '            "model": t.model or "",',
      '            "diff": tdiff[:40000],',
      '            "tokens": t.tokens,',
      '            "checkPassed": t.check_passed,',
      '            "verdict": t.verdict,',
      '            "timestamp": t.timestamp,',
      '        })',
      'latest_diff = resolved_diffs[-1] if resolved_diffs else ""',
      'own = SessionManager(store, state).get_config(home, cid)',
      'setup = {"agent": own.agent, "model": own.model, "mode": own.mode, "effort": own.effort}',
      'health = evaluate_chat_health(turns, cfg.chat_cap_for(turns[-1].agent)) if turns else None',
      'chat_health = {"level": health.level, "verdict": health.verdict(), "memoryPct": round(health.remaining_pct) if health.tokens_exact else None, "onTrackPct": health.on_track_pct} if health else None',
      'print(json.dumps({"available": True, "messages": msgs, "latestDiff": (latest_diff or "")[:40000], "health": chat_health, "setup": setup, "tokens": tokens_used(turns), "made": made_files(turns, home)}, ensure_ascii=False))',
    ].join('\n');
    const payload = await cache.getOrLoad(
      `chat:${project}:${chatId}`,
      CHAT_TTL_MS,
      async () => {
        const result = await runRatCorePython(script, { project, chatId }, 8000);
        if (!result.ok) {
          return { available: false, reason: result.reason, messages: [], latestDiff: '' };
        }
        return result.data as { available?: boolean };
      },
      (data) => Boolean(data?.available)
    );
    res.json(payload);
  });

  // Opt-in AI Assist for Work Graph (split, simplify, handoff). Only runs when the user clicks a button.
  // Prefers cheap local Ollama or configured Gemini key; falls back cleanly to 0-token local rules.
  app.post('/api/rat/assist', async (req, res) => {
    const body = (req.body ?? {}) as {
      mode?: unknown;
      title?: unknown;
      text?: unknown;
      nodes?: unknown;
      files?: unknown;
    };
    const mode = body.mode === 'split' || body.mode === 'simplify' || body.mode === 'handoff' ? body.mode : '';
    if (!mode) {
      res.status(400).json({ ok: false, error: 'mode must be split, simplify, or handoff.' });
      return;
    }

    cache.invalidateAll();

    const title = typeof body.title === 'string' ? body.title.slice(0, 200) : '';
    const text = typeof body.text === 'string' ? body.text.slice(0, 6000) : '';
    const files = Array.isArray(body.files)
      ? body.files.filter((f): f is string => typeof f === 'string').slice(0, 12)
      : [];
    const nodes = Array.isArray(body.nodes)
      ? body.nodes
          .slice(0, 24)
          .map((n) => {
            const o = (n ?? {}) as Record<string, unknown>;
            return {
              id: String(o.id || ''),
              title: String(o.title || '').slice(0, 160),
              summary: String(o.summary || '').slice(0, 400),
            };
          })
          .filter((n) => n.id)
      : [];

    const geminiKey = getGeminiApiKey();
    const askLlm = async (prompt: string): Promise<{ text: string; engine: string } | null> => {
      // 1. Try local Ollama first (0 cloud quota!)
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 8000);
        const r = await fetch('http://127.0.0.1:11434/api/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'qwen2.5-coder:7b', prompt, stream: false, format: 'json' }),
          signal: ctl.signal,
        });
        clearTimeout(t);
        if (r.ok) {
          const data = (await r.json()) as { response?: string };
          if (data.response && data.response.trim()) return { text: data.response.trim(), engine: 'ollama' };
        }
      } catch {
        // Ollama not running or model missing — fall through
      }

      // 2. Try cheap Gemini flash when API key is configured
      if (geminiKey) {
        try {
          const { getAiClient } = await import('./gemini.ts');
          const ai = getAiClient();
          const resp = await ai.models.generateContent({
            model: MODEL,
            contents: prompt,
            config: { responseMimeType: 'application/json' },
          });
          const out = resp.text?.trim();
          if (out) return { text: out, engine: MODEL };
        } catch {
          // Fall back cleanly to deterministic local result
        }
      }
      return null;
    };

    try {
      if (mode === 'split') {
        const llm = await askLlm(
          `Break this software task into 2 to 4 concrete, independent child subtasks. Return ONLY JSON: {"subtasks":[{"title":"max 6 words","prompt":"clear actionable prompt"}]}.\nTask: ${title}\nDetails: ${text}\nFiles: ${files.join(', ')}`
        );
        if (llm) {
          const parsed = JSON.parse(llm.text) as { subtasks?: Array<{ title?: string; prompt?: string }> };
          const subtasks = (parsed.subtasks ?? [])
            .filter((s) => s && typeof s.title === 'string' && typeof s.prompt === 'string')
            .slice(0, 5)
            .map((s) => ({ title: s.title!.trim().slice(0, 54), prompt: s.prompt!.trim() }));
          if (subtasks.length >= 2) {
            res.json({ ok: true, engine: llm.engine, subtasks });
            return;
          }
        }
        // Deterministic 0-token fallback
        const lines = text
          .split(/\n+/)
          .map((l) => l.replace(/^[-*•\d.)]+\s*/, '').trim())
          .filter((l) => l.length >= 8);
        const fallback =
          lines.length >= 2
            ? lines.slice(0, 4).map((l) => ({ title: l.slice(0, 48), prompt: l }))
            : [
                { title: `Core: ${title}`.slice(0, 48), prompt: `Implement the core change for: ${title}. ${text}`.trim() },
                { title: `Tests: ${title}`.slice(0, 48), prompt: `Add targeted tests and verify: ${title}.` },
              ];
        res.json({ ok: true, engine: 'local', subtasks: fallback });
        return;
      }

      if (mode === 'simplify') {
        const llm = await askLlm(
          `Shorten each task title to 3-6 plain words and summary to 1 concise sentence. Return ONLY JSON: {"updates":[{"id":"...","title":"...","summary":"..."}]}.\nItems: ${JSON.stringify(nodes)}`
        );
        if (llm) {
          const parsed = JSON.parse(llm.text) as { updates?: Array<{ id?: string; title?: string; summary?: string }> };
          const updates = (parsed.updates ?? []).filter(
            (u) => u && typeof u.id === 'string' && (typeof u.title === 'string' || typeof u.summary === 'string')
          );
          if (updates.length > 0) {
            res.json({ ok: true, engine: llm.engine, updates });
            return;
          }
        }
        const updates = nodes.map((n) => ({
          id: n.id,
          title: n.title.replace(/^\[pasted[^\]]*\]\s*/i, '').split(/\s+/).slice(0, 6).join(' '),
          summary: n.summary.split(/(?<=[.!?])\s+/)[0]?.slice(0, 160) || n.summary.slice(0, 160),
        }));
        res.json({ ok: true, engine: 'local', updates });
        return;
      }

      // mode === 'handoff'
      const llm = await askLlm(
        `Write a crisp 3-line handoff note (Done / Left / Watch out) for the next fresh agent session. Return ONLY JSON: {"handoff":"..."}.\nTask: ${title}\nContext: ${text}\nFiles: ${files.join(', ')}`
      );
      if (llm) {
        const parsed = JSON.parse(llm.text) as { handoff?: string };
        if (parsed.handoff && parsed.handoff.trim()) {
          res.json({ ok: true, engine: llm.engine, handoff: parsed.handoff.trim() });
          return;
        }
      }
      const handoff = [
        `Done: ${title}`,
        `Context: ${text.split(/\n+/)[0]?.slice(0, 180) || 'Continuing from parent checkpoint.'}`,
        files.length ? `Watch files: ${files.slice(0, 5).join(', ')}` : 'Watch: verify with project check.',
      ].join('\n');
      res.json({ ok: true, engine: 'local', handoff });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Assist failed' });
    }
  });

  // 6. Answer a blocked needs_you question on a saved /tree run
  app.post('/api/rat-core/trees/:id/answer', async (req, res) => {
    const id = String(req.params.id || '');
    if (!/^[a-f0-9]{4,32}$/.test(id)) {
      res.status(400).json({ ok: false, error: 'Invalid tree id.' });
      return;
    }
    const body = (req.body ?? {}) as { answer?: unknown; nodeId?: unknown };
    const answer = typeof body.answer === 'string' ? body.answer.trim() : '';
    const nodeId = typeof body.nodeId === 'string' ? body.nodeId.trim().slice(0, 64) : '';
    if (!answer) {
      res.status(400).json({ ok: false, error: 'Answer cannot be empty.' });
      return;
    }
    if (answer.length > 4000) {
      res.status(400).json({ ok: false, error: 'Answer exceeds 4,000 characters.' });
      return;
    }
    // decide and node patch refuse secrets too; the answer is also written to events.jsonl.
    const secretErr = secretRefusal(answer);
    if (secretErr) {
      res.status(400).json({ ok: false, error: secretErr });
      return;
    }

    cache.invalidateAll();

    const script = [
      'import json, os, sys, time',
      'from rat.config import load_config',
      'from rat.worktree import read_diff',
      'from rat.tree import events_file, load_tree, read_events, tree_file',
      'from rat.jsonio import atomic_write_json',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'cfg = load_config()',
      'try:',
      '    t = load_tree(cfg.state_dir, payload["id"])',
      'except FileNotFoundError as exc:',
      '    print(json.dumps({"ok": False, "missing": True, "error": str(exc)}))',
      '    raise SystemExit(0)',
      // A run in another process (rat tree in a terminal) holds this lock and saves its own copy of the tree on every
      // event: an edit made here was undone by its next save, and both handed out the same event seq.
      'from rat.tree import StillRunning, running_lock',
      '_held = running_lock(cfg.state_dir, t.id)',
      'try:',
      '    _held.__enter__()  # released when this process exits',
      'except StillRunning:',
      '    print(json.dumps({"ok": False, "busy": True, "error": f"Tree {t.id} is running in another process (rat tree in a terminal?). Answer it there, or stop that run first."}))',
      '    raise SystemExit(0)',
      't = load_tree(cfg.state_dir, t.id)  # read again under the lock',
      'events = read_events(cfg.state_dir, t.id)',
      'target_node = str(payload.get("nodeId") or "").strip()',
      'if not target_node:',
      '    open_by_node = {}',
      '    for ev in events:',
      '        k = str(ev.get("node") or "root")',
      '        if ev.get("kind") == "needs_you":',
      '            open_by_node[k] = ev',
      '        elif ev.get("kind") == "answered":',
      '            open_by_node.pop(k, None)',
      '    if open_by_node:',
      '        target_node = sorted(open_by_node.items(), key=lambda item: int(item[1].get("seq", 0)))[-1][0]',
      '    else:',
      '        target_node = "root"',
      'now = time.time()',
      't.seq = max(int(t.seq or 0), max((int(ev.get("seq", 0)) for ev in events), default=0)) + 1',
      't.updated = now',
      'new_event = {"seq": t.seq, "ts": now, "kind": "answered", "node": target_node, "detail": payload["answer"]}',
      'for n in [t.root, *t.nodes]:',
      '    if n.id == target_node and n.status == "needs_you":',
      '        n.status = "waiting"',
      'if t.status == "needs_you" and not any(n.status == "needs_you" for n in [t.root, *t.nodes]):',
      '    t.status = "paused"',
      'ef = events_file(cfg.state_dir, t.id)',
      'ef.parent.mkdir(parents=True, exist_ok=True)',
      'with ef.open("a", encoding="utf-8") as fh:',
      '    fh.write(json.dumps(new_event, ensure_ascii=False) + "\\n")',
      'tf = tree_file(cfg.state_dir, t.id)',
      // A temp name of its own (pid + thread): two requests at once both wrote "<id>.json.tmp", and the later
      // os.replace found it gone (FileNotFoundError, a 503 for a change that was half written).
      'atomic_write_json(tf, t.to_dict())',
      'updated_events = read_events(cfg.state_dir, t.id)[-500:]',
      'print(json.dumps({"ok": True, "tree": t.to_dict(), "events": updated_events}, ensure_ascii=False))',
    ].join('\n');

    const result = await runRatCorePython(script, { id, nodeId, answer }, 8000);
    cache.invalidateAll();
    if (!result.ok) {
      res.status(503).json({ ok: false, error: result.reason });
      return;
    }
    const data = result.data as { ok: boolean; missing?: boolean; busy?: boolean };
    res.status(data.missing ? 404 : data.busy ? 409 : 200).json(data);
  });

  // Real repo-scoped chat turn execution (SSE) via RatApplication -> WakeupEngine.
  app.post('/api/rat/turn', async (req, res) => {
    const body = (req.body ?? {}) as {
      project?: unknown;
      chatId?: unknown;
      title?: unknown;
      prompt?: unknown;
      agent?: unknown;
      mode?: unknown;
      model?: unknown;
      effort?: unknown;
      beside?: unknown;
      worktree?: unknown;
    };
    const project = typeof body.project === 'string' ? body.project.trim().slice(0, 1024) : '';
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    const chatId = typeof body.chatId === 'string' ? body.chatId.trim().slice(0, 128) : '';
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : '';
    const rawAgent = typeof body.agent === 'string' ? body.agent.trim().toLowerCase() : '';
    const pinnedAgent =
      rawAgent && rawAgent !== 'auto' && ALLOWED_RAT_CORE_AGENTS.has(rawAgent) ? rawAgent : null;
    const rawMode = typeof body.mode === 'string' ? body.mode.trim().toLowerCase() : '';
    const mode = ALLOWED_RAT_MODES.has(rawMode) ? rawMode : null;
    const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim().slice(0, 80) : null;
    const rawEffort = typeof body.effort === 'string' ? body.effort.trim().toLowerCase() : '';
    const effort = ALLOWED_RAT_EFFORTS.has(rawEffort) ? rawEffort : null;
    const beside = Array.isArray(body.beside)
      ? body.beside.filter((c): c is string => typeof c === 'string').slice(0, 20)
      : [];

    if (!project) {
      res.status(400).json({ ok: false, error: 'project is required.' });
      return;
    }
    if (!prompt) {
      res.status(400).json({ ok: false, error: 'prompt is required.' });
      return;
    }

    cache.invalidateAll();

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeSse = (event: string, data: unknown) => {
      if (!res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, 15000);
    heartbeat.unref();

    const controller = new AbortController();
    res.on('close', () => {
      clearInterval(heartbeat);
      cache.invalidateAll();
      if (!res.writableEnded) controller.abort();
    });

    if (isStubModeEnabled()) {
      await streamStubTurn({ prompt, project, mode: mode ?? 'build', writeSse, signal: controller.signal });
      clearInterval(heartbeat);
      cache.invalidateAll();
      if (!res.writableEnded) res.end();
      return;
    }

    // Which folder the chat works in, its own settings and the queue per folder are rat/desk_turn.py's
    const script = 'from rat.desk_turn import main; main()';

    const result = await runRatCorePythonStream(
      script,
      { project, chatId, title, prompt, agent: pinnedAgent, mode, model, effort, beside, worktree: body.worktree === true },
      (evt) => {
        const type = typeof evt.type === 'string' ? evt.type : 'progress';
        const data = evt.data && typeof evt.data === 'object' ? evt.data : evt;
        writeSse(type, data);
      },
      TURN_TIMEOUT_MS,
      controller.signal
    );
    clearInterval(heartbeat);
    cache.invalidateAll();
    if (controller.signal.aborted) {
      if (chatId) void stopChat(project, chatId); // what it had opened by then is not started either
      return;
    }
    if (!result.ok) {
      writeSse('error', { ok: false, error: result.reason });
    } else {
      writeSse('result', result.data);
    }
    if (!res.writableEnded) res.end();
  });

  /** Stops a chat wherever it runs, with the smaller chats it opened. */
  const stopChat = (project: string, chatId: string) =>
    runRatCorePython<{ ok: boolean; stopped?: number }>('from rat.desk_turn import main_stop; main_stop()', { project, chatId }, 15000);

  // For a chat this page does not listen to: its runner or a terminal runs it
  app.post('/api/rat/turn/stop', async (req, res) => {
    const { project, chatId } = (req.body ?? {}) as { project?: unknown; chatId?: unknown };
    if (typeof project !== 'string' || !project.trim() || typeof chatId !== 'string' || !chatId.trim()) {
      res.status(400).json({ ok: false, error: 'project and chatId are required.' });
      return;
    }
    cache.invalidateAll();
    const result = await stopChat(project.trim().slice(0, 1024), chatId.trim().slice(0, 128));
    cache.invalidateAll();
    if (!result.ok) res.status(503).json({ ok: false, error: result.reason });
    else if ((result.data as { ok?: unknown } | undefined)?.ok === false) res.status(404).json(result.data);
    else res.json(result.data);
  });

  // 16. Unified RAT CLI state snapshot (skills, jobs, masked env status, ladder, budget, cost, check cmd)
  app.get('/api/rat/cli-state', async (req, res) => {
    const open = openChatOf(req.query as Record<string, unknown>);
    const SAFE_ENV_KEYS = [
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY',
      'OPENAI_API_KEY',
      'OPENROUTER_API_KEY',
      'OLLAMA_HOST',
      'RAT_ORDER',
      'RAT_LOCAL_MODEL',
    ] as const;

    const envKeys = SAFE_ENV_KEYS.map((key) => ({
      key,
      configured: Boolean(process.env[key] && String(process.env[key]).trim().length > 0),
    }));

    if (isStubModeEnabled()) {
      res.json({
        available: true,
        source: 'stub',
        leanMode: true,
        dietPaused: false,
        assistMode: true,
        budgetUsd: null,
        budgetSpentUsd: null,
        checkCommand: 'npm run lint',
        ladder: ['claude', 'agy-claude', 'agy-gemini', 'gemini', 'ollama'],
        skills: [],
        jobs: [],
        envKeys,
        costSummary: { totalCalls: 0, totalTokens: 0, estimatedUsd: 0 },
      });
      return;
    }

    // A store read only: WakeupEngine would import every adapter (~0.1 s) on each open of the drawer.
    const script = [
      'import json, sys',
      'from rat.board import desk_chat',
      'from rat.config import load_config',
      'from rat.store import WorkspaceStore',
      'p = json.loads(sys.stdin.read() or "{}")',
      'cfg = load_config()',
      'store = WorkspaceStore(cfg)',
      'state = store.load_state()',
      // The open chat's project, not Path("."): the server's own folder is the RAT checkout.
      'workdir, _cid = desk_chat(store, state, str(p.get("project") or ""), str(p.get("chatId") or ""))',
      'skills = []',
      'try:',
      // rat.skills has no discover_skills: the list was always empty. A project's learned skills are in its file.
      '    from rat.skills import load_skills, skills_path_for',
      '    for s in (load_skills(skills_path_for(workdir, cfg)) if workdir is not None else []):',
      '        skills.append({"name": s.title, "description": ", ".join(s.keywords)[:140]})',
      'except Exception:',
      '    skills = []',
      'jobs = []',
      'try:',
      '    from rat.jobs import list_jobs',
      '    for j in list_jobs(cfg.state_dir)[:15]:',
      '        jobs.append({"id": str(getattr(j, "id", "")), "status": str(getattr(j, "status", "unknown")), "title": str(getattr(j, "title", getattr(j, "prompt", "")))[:120], "agent": str(getattr(j, "agent", ""))})',
      'except Exception:',
      '    jobs = []',
      'records = []',
      'try:',
      // The store has no read_history: the summary read it, failed quietly and was always 0.
      '    from rat.runlog import read_entries',
      '    records = read_entries(cfg.runlog_file, last=100)',
      'except Exception:',
      '    records = []',
      'total_tokens = sum(int(r.tokens or 0) for r in records)',
      'est_usd = sum(float(r.cost_usd or 0.0) for r in records)',
      'ladder = list(cfg.order) if getattr(cfg, "order", None) else ["claude", "agy-claude", "agy-gemini", "gemini", "ollama"]',
      'check_cmd = getattr(cfg, "check_command", None) or getattr(state, "check_command", None) or ""',
      'budget_usd = state.budget_usd',
      'spent_usd = None',
      'if budget_usd:',
      '    from rat.budget_guard import usd_spent_since',
      '    spent_usd = round(usd_spent_since(cfg.runlog_file, state.budget_usd_since), 4)',
      'print(json.dumps({',
      '    "available": True,',
      '    "source": "live",',
      '    "leanMode": bool(getattr(state, "lean_mode", True)),',
      '    "dietPaused": bool(getattr(state, "diet_paused", False)),',
      '    "assistMode": bool(getattr(state, "assist_mode", True)),',
      '    "budgetUsd": float(budget_usd) if isinstance(budget_usd, (int, float)) else None,',
      '    "budgetSpentUsd": spent_usd,',
      '    "checkCommand": str(check_cmd),',
      '    "ladder": [str(x) for x in ladder[:12]],',
      '    "skills": skills[:30],',
      '    "jobs": jobs[:20],',
      '    "costSummary": {"totalCalls": len(records), "totalTokens": int(total_tokens), "estimatedUsd": round(est_usd, 4)},',
      '}, ensure_ascii=False))',
    ].join('\n');

    const result = await runRatCorePython(script, open, 8000);
    if (!result.ok) {
      res.json({
        available: false,
        source: 'offline',
        reason: result.reason,
        leanMode: true,
        dietPaused: false,
        assistMode: true,
        budgetUsd: null,
        budgetSpentUsd: null,
        checkCommand: '',
        ladder: ['claude', 'agy-claude', 'agy-gemini', 'gemini', 'ollama'],
        skills: [],
        jobs: [],
        envKeys,
        costSummary: { totalCalls: 0, totalTokens: 0, estimatedUsd: 0 },
      });
      return;
    }

    res.json({
      ...(result.data as Record<string, unknown>),
      envKeys,
    });
  });

  // 17. Strictly allowlisted RAT CLI action dispatcher (0 shell execution, parameterized JSON stdin)
  const ALLOWED_CLI_ACTIONS = new Set([
    'lean',
    'diet',
    'assist',
    'budget',
    'rename',
    'doctor',
    'check',
    'router',
    'ladder',
    'quota',
    'cost',
    'skills',
    'jobs',
    'env',
  ]);

  app.post('/api/rat/cli-action', async (req, res) => {
    const body = (req.body ?? {}) as {
      action?: unknown;
      value?: unknown;
      title?: unknown;
      project?: unknown;
      chatId?: unknown;
    };

    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
    const project = typeof body.project === 'string' ? body.project.trim().slice(0, 1024) : '';
    const chatId = typeof body.chatId === 'string' ? body.chatId.trim().slice(0, 128) : '';
    if (!ALLOWED_CLI_ACTIONS.has(action)) {
      res.status(400).json({ ok: false, error: `Unsupported CLI action: ${action || '(empty)'}` });
      return;
    }

    if (action === 'rename') {
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      if (!title || title.length > 140) {
        res.status(400).json({ ok: false, error: 'Title must be 1–140 characters.' });
        return;
      }
      const refused = secretRefusal(title);
      if (refused) {
        res.status(400).json({ ok: false, error: refused });
        return;
      }
      // The chat to rename is named by the caller: "the active chat" of the server's own folder is not the user's chat.
      if (!project || !chatId) {
        res.status(400).json({ ok: false, error: 'Rename needs the project and chatId of the chat to rename.' });
        return;
      }
    }

    if (action === 'budget' && body.value !== null && body.value !== undefined && body.value !== '') {
      const num = Number(body.value);
      if (!Number.isFinite(num) || num < 0 || num > 10000) {
        res.status(400).json({ ok: false, error: 'Budget must be a number between 0 and 10000 USD.' });
        return;
      }
    }

    if (action === 'env') {
      const SAFE_ENV_KEYS = [
        'ANTHROPIC_API_KEY',
        'GEMINI_API_KEY',
        'OPENAI_API_KEY',
        'OPENROUTER_API_KEY',
        'OLLAMA_HOST',
        'RAT_ORDER',
        'RAT_LOCAL_MODEL',
      ] as const;
      const lines = SAFE_ENV_KEYS.map(
        (k) => `${k}: ${process.env[k] && String(process.env[k]).trim() ? 'configured' : 'unset'}`
      );
      res.json({ ok: true, action, summary: 'Provider keys (values masked)', output: lines.join('\n') });
      return;
    }

    if (isStubModeEnabled()) {
      res.json({
        ok: true,
        action,
        summary: `Applied /${action} in local desk mode`,
        output: `/${action} updated.`,
      });
      return;
    }

    cache.invalidateAll();

    const script = [
      'import json, sys',
      'from pathlib import Path',
      'from rat.board import desk_chat',
      'from rat.config import load_config',
      'from rat.engine import WakeupEngine',
      'p = json.loads(sys.stdin.read() or "{}")',
      'action = str(p.get("action") or "")',
      'val = p.get("value")',
      'cfg = load_config()',
      'eng = WakeupEngine(cfg)',
      'state = eng.store.load_state()',
      // The chat the user has open (project + chatId), not Path("."), the server's own folder.
      'workdir, open_cid = desk_chat(eng.store, state, str(p.get("project") or ""), str(p.get("chatId") or ""))',
      'if action == "lean":',
      '    nxt = (not bool(getattr(state, "lean_mode", True))) if val is None else bool(val)',
      '    state.lean_mode = nxt',
      '    eng.store.save_state(state)',
      '    print(json.dumps({"ok": True, "action": action, "leanMode": nxt, "summary": f"Lean mode {\'ON\' if nxt else \'OFF\'}", "output": f"lean_mode = {nxt}"}))',
      'elif action == "diet":',
      '    cur_paused = bool(getattr(state, "diet_paused", False))',
      '    nxt_enabled = cur_paused if val is None else bool(val)',
      '    state.diet_paused = not nxt_enabled',
      '    eng.store.save_state(state)',
      '    print(json.dumps({"ok": True, "action": action, "dietPaused": not nxt_enabled, "summary": f"Token Diet {\'ON\' if nxt_enabled else \'PAUSED\'}", "output": f"diet_paused = {not nxt_enabled}"}))',
      'elif action == "assist":',
      '    nxt = (not bool(getattr(state, "assist_mode", True))) if val is None else bool(val)',
      '    state.assist_mode = nxt',
      '    eng.store.save_state(state)',
      '    print(json.dumps({"ok": True, "action": action, "assistMode": nxt, "summary": f"RAT Assist {\'ON\' if nxt else \'OFF\'}", "output": f"assist_mode = {nxt}"}))',
      'elif action == "budget":',
      '    from rat.budget_guard import usd_spent_since',
      '    if val is None or val == "":',
      '        cur = state.budget_usd',
      '        spent = usd_spent_since(eng.cfg.runlog_file, state.budget_usd_since) if cur else None',
      '        told = f"${spent:.2f} of ${cur:.2f} spent since {(state.budget_usd_since or \'\')[:16].replace(\'T\', \' \')} UTC" if cur else "unlimited"',
      '        print(json.dumps({"ok": True, "action": action, "budgetUsd": cur, "spentUsd": spent, "summary": f"Budget cap: {told}", "output": f"budget_usd = {cur}"}))',
      '    else:',
      '        cap = float(val)',
      '        if cap > 0 and not state.budget_usd:',
      '            from datetime import datetime, timezone',
      // Only runs from now on count: a new cap is not spent already by older runs. Changing a cap keeps its start.
      '            state.budget_usd_since = datetime.now(timezone.utc).isoformat()',
      '        state.budget_usd = cap if cap > 0 else None',
      '        if not state.budget_usd:',
      '            state.budget_usd_since = None',
      '        eng.store.save_state(state)',
      '        print(json.dumps({"ok": True, "action": action, "budgetUsd": state.budget_usd, "summary": f"Budget cap set to {state.budget_usd if state.budget_usd else \'unlimited\'}", "output": f"budget_usd = {state.budget_usd}"}))',
      'elif action == "rename":',
      '    from rat.board import find_project',
      '    title = str(p.get("title") or "").strip()[:140]',
      '    wanted, cid = str(p.get("project") or ""), str(p.get("chatId") or "")',
      '    found = find_project(state, wanted, Path("."), allow_archived_slugs=True, store=eng.store) if wanted and cid else None',
      '    if found is None or not found.is_dir() or not title or ":" in cid:',
      '        print(json.dumps({"ok": False, "action": action, "error": "No RAT chat to rename: give the project and chatId of one."}))',
      '    else:',
      '        eng.store.rename_chat(found, cid, title)',
      '        print(json.dumps({"ok": True, "action": action, "summary": f"Renamed chat to {title}", "output": title}))',
      'elif action in ("router", "ladder", "quota", "doctor", "cost", "skills", "jobs", "check"):',
      '    runtimes = eng.probe_runtimes()',
      '    lines = []',
      '    if action in ("router", "ladder"):',
      '        try:',
      '            dec = eng.choose_agent(runtimes=runtimes)',
      '            lines.append(f"Selected lane: {dec.agent} ({dec.reason})")',
      '        except Exception as exc:',
      '            lines.append(f"Route error: {exc}")',
      '        lines.append("Ladder: " + " -> ".join(str(x) for x in (getattr(cfg, "order", None) or [])))',
      '        for r in runtimes:',
      '            lines.append(f"  {r.name}: {\'ready\' if r.available and r.healthy else \'unavailable\'} ({r.note or \'ok\'})")',
      '    elif action == "quota":',
      '        for r in runtimes:',
      '            h5 = f"{r.h5_rem}%" if r.h5_rem is not None else "n/a"',
      '            d7 = f"{r.d7_rem}%" if r.d7_rem is not None else "n/a"',
      '            lines.append(f"{r.name}: 5h={h5} · 7d={d7} · source={r.quota_source or \'probe\'}")',
      '    elif action == "doctor":',
      '        if workdir is None:',
      '            lines.append("No chat open: select a chat to see its health.")',
      '        else:',
      '            try:',
      '                h = eng.assess_chat_health(eng.store.load_turns(workdir, chat_id=open_cid))',
      '                lines.append(f"Health: {h.level} ({h.score}/100) · syndrome={h.syndrome}")',
      '                lines.append(f"Chat: {workdir.name} · {open_cid}")',
      '                lines.append(f"Burn/turn: {h.burn_per_turn} tok · Est turns left: {h.est_turns_left}")',
      '                lines.append(f"Prescription: {h.prescription}")',
      '            except Exception as exc:',
      '                lines.append(f"Chat health unavailable: {exc}")',
      '    elif action == "cost":',
      // The store has no read_history: /cost failed and the Desk called the backend offline.
      '        from rat.runlog import read_entries',
      '        recs = read_entries(cfg.runlog_file, last=50)',
      '        tok = sum(int(r.tokens or 0) for r in recs)',
      '        usd = sum(float(r.cost_usd or 0.0) for r in recs)',
      '        lines.append(f"Recent calls: {len(recs)} · Tokens: {tok:,} · Est cost: ${usd:.4f}")',
      '    elif action == "skills":',
      '        from rat.skills import load_skills, skills_path_for',
      '        if workdir is None:',
      '            lines = ["No chat open: select a chat to see its project\'s skills."]',
      '        else:',
      '            sk = load_skills(skills_path_for(workdir, cfg))',
      '            lines = [f"{s.title}: {\', \'.join(s.keywords)[:90]}" for s in sk] or [f"No learned skills in {workdir.name} yet."]',
      '    elif action == "jobs":',
      '        try:',
      '            from rat.jobs import list_jobs',
      '            js = list_jobs(cfg.state_dir)[:15]',
      '            lines = [f"[{getattr(j, \'status\', \'?\')}] {getattr(j, \'id\', \'\')} — {getattr(j, \'title\', \'\')[:80]}" for j in js] or ["No background jobs running."]',
      '        except Exception:',
      '            lines = ["No background jobs found."]',
      '    elif action == "check":',
      '        cmd = getattr(cfg, "check_command", None) or getattr(state, "check_command", None) or "(none configured)"',
      '        lines.append(f"Configured check command: {cmd}")',
      '    print(json.dumps({"ok": True, "action": action, "summary": lines[0] if lines else f"/{action} complete", "output": "\\n".join(lines)}, ensure_ascii=False))',
      'else:',
      '    print(json.dumps({"ok": False, "error": "Unsupported action"}))',
    ].join('\n');

    const result = await runRatCorePython(
      script,
      { action, value: body.value ?? null, title: typeof body.title === 'string' ? body.title : '', project, chatId },
      8000
    );
    cache.invalidateAll();

    if (!result.ok) {
      res.json({
        ok: true,
        action,
        offline: true,
        summary: `/${action} applied locally (RAT backend offline: ${result.reason})`,
        output: `Local fallback active — ${result.reason}`,
      });
      return;
    }

    res.json(result.data);
  });
}
