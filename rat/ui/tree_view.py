"""The live /tree view: one row per step under the prompt, drawn in place (inline, never full screen).

    ⠹ tree 3f2a9c1b2c · running steps 2/5 · $0.41 of $2.00 · claude 7d 81%
     ✓ done      root  direct attempt: fix trim on empty input      haiku-4-5   38s   $0.03
    › ⠹ running    a   parse the flags                                sonnet-5.5  12s    41k
     · waiting     b   wire the new flag into /tree
    ↑↓ move · ⏎ details · x cancel · q hide

Every state is a word as well as a mark, so the view reads without colour, in plain ASCII and over SSH.
Quota lanes (Claude Code, Antigravity) show tokens; pay-per-token lanes show dollars.

`TreeSession` runs one tree on a worker thread. It can be watched (`live_view`), hidden to the background with q
and watched again with `/tree`; when the tree needs the user (the cap, the quota floor) the worker waits for a or x.
"""
from __future__ import annotations

import sys
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from rat import tree as T
from rat.ui.theme import _fit, _pad, _vis_len

SPIN = ("⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏")
SPIN_ASCII = ("|", "/", "-", "\\")
MARK = {"waiting": "·", "running": "▸", "needs_you": "?", "done": "✓", "failed": "✗", "skipped": "⊘"}
MARK_ASCII = {"waiting": ".", "running": ">", "needs_you": "?", "done": "+", "failed": "x", "skipped": "-"}
WORD = {"waiting": "waiting", "running": "running", "needs_you": "needs you", "done": "done", "failed": "failed",
        "skipped": "skipped"}
TREE_WORD = {"running": "running", "needs_you": "needs you", "done": "done", "failed": "failed",
             "unverified": "done, unverified", "stopped": "stopped at the cap", "paused": "paused for quota",
             "cancelled": "cancelled"}
PHASE = {"direct": "trying it directly", "plan": "planning", "leaves": "running steps", "root_check": "final check"}
ENDED = ("done", "failed", "unverified", "stopped", "paused", "cancelled")
RETRYABLE = ("failed", "stopped", "paused", "cancelled")
_TO_ASCII = str.maketrans({"·": "-", "…": "~", "│": "|", "›": ">", "⏎": "^"})  # one column each, as before


def plain_terminal() -> bool:
    """ASCII marks when the terminal cannot show Unicode (a C locale, TERM=dumb)."""
    enc = (getattr(sys.stdout, "encoding", "") or "").lower().replace("-", "")
    import os

    return "utf8" not in enc or os.environ.get("TERM") == "dumb"


@dataclass
class Palette:
    ok: str = ""
    warn: str = ""
    err: str = ""
    accent: str = ""
    muted: str = ""
    bold: str = ""
    reset: str = ""

    @classmethod
    def make(cls, color: bool) -> "Palette":
        if not color:
            return cls()
        from rat import style as S

        return cls(ok=S.C_OK, warn=S.C_WARN, err=S.C_ERROR, accent=S.C_ACCENT, muted=S.C_MUTED, bold=S.BOLD,
                   reset=S.RESET)


@dataclass
class ViewState:
    selected: str = "root"
    expanded: set[str] = field(default_factory=set)
    armed_cancel: bool = False  # x once: the footer asks for x again
    note: str = ""  # one line shown above the footer (what the last key did)


def fmt_secs(s: float) -> str:
    s = int(max(0, s))
    if s < 60:
        return f"{s}s"
    if s < 3600:
        return f"{s // 60}m{s % 60:02d}"
    return f"{s // 3600}h{(s % 3600) // 60:02d}"


def fmt_tokens(n: int) -> str:
    if n >= 1_000_000:
        return f"{n / 1_000_000:.1f}M"
    if n >= 1000:
        return f"{n // 1000}k"
    return str(n)


def on_quota(node: T.Node) -> bool:
    """Bills against a plan's quota (show tokens) rather than per token (show dollars)."""
    from rat.lanes import quota_pool

    return bool(node.lane and quota_pool(node.lane, node.model))


def spend(node: T.Node) -> str:
    if not node.calls:
        return ""
    if on_quota(node) or (not node.cost_usd and node.tokens):
        return fmt_tokens(node.tokens)
    return f"${node.cost_usd:.2f}"


def short_model(model: str) -> str:
    from rat.ui.text import _short_model_name

    return _short_model_name(model) or ""


def ordered(tree: T.Tree) -> list[T.Node]:
    """The root (the direct attempt) first, then the plan's nodes in plan order (children under their group)."""
    out = [tree.root]
    groups = [n for n in tree.nodes if not n.parent]
    for g in groups:
        out.append(g)
        out.extend(n for n in tree.nodes if n.parent == g.id)
    return out


def header(tree: T.Tree, *, frame: int = 0, ascii: bool = False, quota: str = "", pal: Palette | None = None) -> str:
    p = pal or Palette()
    leaves = tree.leaves()
    if tree.status in ENDED:
        mark = (MARK_ASCII if ascii else MARK).get("done" if tree.status in ("done", "unverified") else "failed")
        col = p.ok if tree.status == "done" else (p.warn if tree.status in ("unverified", "stopped", "paused",
                                                                              "cancelled") else p.err)
    elif tree.status == "needs_you":
        mark, col = "?", p.warn
    else:
        mark, col = (SPIN_ASCII if ascii else SPIN)[frame % (4 if ascii else 10)], p.accent
    parts = [f"{col}{mark} {p.bold}tree {tree.id}{p.reset}{col} · {TREE_WORD.get(tree.status, tree.status)}{p.reset}"]
    if tree.status not in ENDED and tree.phase in PHASE:
        step = f" {sum(1 for n in leaves if n.status == 'done')}/{len(leaves)}" if tree.phase == "leaves" else ""
        parts.append(f"{PHASE[tree.phase]}{step}")
    b = tree.budget
    nodes = [tree.root, *tree.nodes]
    if nodes and all(on_quota(n) for n in nodes if n.calls) and any(n.calls for n in nodes):
        parts.append(f"{fmt_tokens(b.spent_tokens)} tokens")
    else:
        parts.append(f"${b.spent_usd:.2f} of ${b.max_usd:.2f}")
    if quota:
        parts.append(quota)
    return f" {p.muted}·{p.reset} ".join(parts)


def node_row(tree: T.Tree, n: T.Node, width: int, *, selected: bool = False, frame: int = 0, ascii: bool = False,
             live_since: float | None = None, now: float | None = None, pal: Palette | None = None) -> str:
    p = pal or Palette()
    marks = MARK_ASCII if ascii else MARK
    mark = marks.get(n.status, "?")
    if n.status == "running":
        mark = (SPIN_ASCII if ascii else SPIN)[frame % (4 if ascii else 10)]
    col = {"done": p.ok, "failed": p.err, "skipped": p.warn, "needs_you": p.warn, "running": p.accent}.get(
        n.status, p.muted)
    cursor = (">" if ascii else "›") if selected else " "
    secs = n.seconds + ((now or time.time()) - live_since if (n.status == "running" and live_since) else 0.0)
    right_parts = [_pad(short_model(n.model), 11) if width >= 70 else "",
                   f"{fmt_secs(secs) if (n.calls or n.status == 'running') else '':>5}",
                   f"{spend(n):>6}"]
    right = " ".join(x for x in right_parts if x != "")
    goal = ("direct attempt: " + tree.goal.splitlines()[0]) if n.id == "root" else n.goal.splitlines()[0]
    indent = "  " * (n.depth - 1) if n.depth > 1 else ""
    left = f"{cursor}{col}{mark} {_pad(WORD.get(n.status, n.status), 9)}{p.reset} {indent}{n.id:<4} "
    room = max(8, width - 1 - _vis_len(left) - _vis_len(right) - 1)
    text = _pad(goal, room)
    if selected:
        text = f"{p.bold}{text}{p.reset}"
    return f"{left}{text} {p.muted}{right}{p.reset}"


def _wrap(text: str, width: int) -> list[str]:
    """`text` as rows of at most `width` columns, broken between words where it can be."""
    rows, row = [], ""
    for word in text.split():
        if row and _vis_len(f"{row} {word}") > width:
            rows.append(row)
            row = ""
        row = f"{row} {word}" if row else word
        while _vis_len(row) > width and len(row) > 1:  # one word longer than a row
            cut = next(n for n in range(len(row) - 1, 0, -1) if n == 1 or _vis_len(row[:n]) <= width)
            rows.append(row[:cut])
            row = row[cut:]
    return [*rows, row] if row else rows


def details(tree: T.Tree, n: T.Node, width: int, *, ask: tuple[str, str] | None = None,
            pal: Palette | None = None) -> list[str]:
    p = pal or Palette()
    pad = "        "
    out: list[str] = []
    if ask is not None:
        rows = _wrap(ask[1], width - 1 - len(pad) - 2)  # whole: what is asked stands at its end
        out.extend(f"{pad}{p.warn}{'?' if i == 0 else ' '} {row}{p.reset}" for i, row in enumerate(rows))
    if n.result:
        out.append(f"{pad}{p.muted}result:{p.reset} {n.result}")
    if n.changed_files or n.diff_stat:
        files = ", ".join(n.changed_files[:6]) + (f" +{len(n.changed_files) - 6} more" if len(n.changed_files) > 6 else "")
        out.append(f"{pad}{p.muted}changed:{p.reset} {files}" + (f"  {p.muted}({n.diff_stat}){p.reset}" if n.diff_stat else ""))
    check = tree.root_check if n.id == "root" else n.check
    none = n.no_check or "the result is unverified"
    out.append(f"{pad}{p.muted}check:{p.reset} {check or f'(none: {none})'}")
    if waits := list(dict.fromkeys(n.depends_on + n.after)):  # what it needs, then what it only waits for
        out.append(f"{pad}{p.muted}after:{p.reset} {', '.join(waits)}")
    if n.calls:
        out.append(f"{pad}{p.muted}calls:{p.reset} {n.calls} · attempts {n.attempts} · replans {n.replans}"
                   + (f" · {n.lane}" if n.lane else "") + (f" · {fmt_tokens(n.tokens)} tokens" if n.tokens else "")
                   + (f" · ${n.cost_usd:.4f}" if n.cost_usd else ""))
    for line in n.error_lines[-8:]:
        out.append(f"{pad}{p.err}│ {line}{p.reset}")
    return [_fit(x, width - 1) for x in out]


def footer(tree: T.Tree, vs: ViewState, ask: tuple[str, str] | None, *, ascii: bool = False) -> str:
    move, enter = ("up/down", "enter") if ascii else ("↑↓", "⏎")
    if vs.armed_cancel:
        return "x again cancels the tree (it stays resumable) · any other key keeps it running"
    if ask is not None:
        what, stop = {"budget": ("double the cap", "stop"), "stuck": ("try again", "stop")}.get(
            ask[0], ("run past the quota floor", "pause"))
        return f"a {what} · x {stop} · {move} move · {enter} details"
    if tree.status in RETRYABLE:
        return f"r retry what did not finish · {move} move · {enter} details · q close"
    if tree.status in ENDED:
        return f"{move} move · {enter} details · q close"
    return f"{move} move · {enter} details · x cancel · q hide (keeps running)"


def render(tree: T.Tree, vs: ViewState | None = None, *, width: int = 80, height: int = 40, color: bool = False,
           ascii: bool = False, frame: int = 0, now: float | None = None, live_since: dict | None = None,
           ask: tuple[str, str] | None = None, quota: str = "", show_footer: bool = True) -> list[str]:
    """The whole view as lines, each shorter than `width` columns. Pure: the 80/120-column captures come from here."""
    vs = vs or ViewState()
    pal = Palette.make(color)
    live_since = live_since or {}
    nodes = ordered(tree)
    ids = [n.id for n in nodes]
    if vs.selected not in ids:
        vs.selected = ids[0]
    lines = [_fit(" " + header(tree, frame=frame, ascii=ascii, quota=quota, pal=pal), width - 1)]
    if tree.plan_why and tree.nodes:
        lines.append(_fit(f"   {pal.muted}plan: {tree.plan_why}{pal.reset}", width - 1))
    body: list[tuple[str, str]] = []  # (node id, line)
    for n in nodes:
        body.append((n.id, node_row(tree, n, width, selected=n.id == vs.selected, frame=frame, ascii=ascii,
                                    live_since=live_since.get(n.id), now=now, pal=pal)))
        pending_here = ask is not None and n.status == "needs_you"
        if n.id in vs.expanded or pending_here:
            body.extend((n.id, d) for d in details(tree, n, width, ask=ask if pending_here else None, pal=pal))
    room = max(3, height - len(lines) - 3)
    if len(body) > room:  # keep the selected row in sight
        sel = next(i for i, (nid, _) in enumerate(body) if nid == vs.selected)
        start = max(0, min(sel - room // 2, len(body) - room))
        hidden_above, hidden_below = start, len(body) - start - room
        body = body[start:start + room]
        if hidden_above:
            body.insert(0, ("", f"   {pal.muted}… {hidden_above} more above{pal.reset}"))
        if hidden_below:
            body.append(("", f"   {pal.muted}… {hidden_below} more below{pal.reset}"))
    lines.extend(_fit(line, width - 1) for _, line in body)
    if tree.status in ENDED and tree.reason:
        col = pal.ok if tree.status == "done" else pal.warn
        lines.append(_fit(f" {col}{tree.reason}{pal.reset}", width - 1))
    if vs.note:
        lines.append(_fit(f" {pal.muted}{vs.note}{pal.reset}", width - 1))
    if show_footer:
        lines.append(_fit(f" {pal.muted}{footer(tree, vs, ask, ascii=ascii)}{pal.reset}", width - 1))
    return [x.translate(_TO_ASCII) for x in lines] if ascii else lines


def quota_text(engine, tree: T.Tree | None) -> str:
    """The quota left in the pool the tree's latest call used, for the header: `claude 7d 81% 5h 64%`."""
    if tree is None:
        return ""
    from rat.lanes import quota_pool
    from rat.quota_screen import build_quota_report

    lanes = [n for n in sorted([tree.root, *tree.nodes], key=lambda n: n.calls) if n.lane]
    pool = next((quota_pool(n.lane, n.model) for n in reversed(lanes) if quota_pool(n.lane, n.model)), None)
    if not pool:
        return ""
    q = next((x for x in build_quota_report(engine.store, engine.cfg) if x.pool == pool), None)
    if q is None:
        return ""
    left = " ".join(f"{w} {v:.0f}%" for w, v in (("7d", q.d7_rem), ("5h", q.h5_rem)) if v is not None)
    return f"{pool} {left}".strip()


def title(tree: T.Tree, frame: int = 0) -> str:
    """The terminal tab title while a tree runs: `⠹ 2/5 · $0.41 · rat tree`."""
    leaves = tree.leaves()
    if tree.status == "needs_you":
        lead = "? needs you"
    elif tree.status in ENDED:
        lead = TREE_WORD.get(tree.status, tree.status)
    else:
        lead = SPIN[frame % 10] + (f" {sum(1 for n in leaves if n.status == 'done')}/{len(leaves)}" if leaves else "")
    return f"{lead} · ${tree.budget.spent_usd:.2f} · rat tree"


# ── one running tree ─────────────────────────────────────────────────────────

class TreeSession:
    """`run_tree` on a worker thread, with an `ask` the view answers. Listeners are called on every event."""

    def __init__(self, start: Callable[..., T.Tree], state_dir: Path, *, notify_state=None,
                 on_event: Callable[[dict], None] | None = None) -> None:
        self.state_dir = Path(state_dir)
        self.cancel = threading.Event()
        self.tree: T.Tree | None = None
        self.result: T.Tree | None = None
        self.error: BaseException | None = None
        self.ask_now: tuple[str, str] | None = None
        self.live_since: dict[str, float] = {}
        self.started = time.time()
        self.seen = False  # the user has looked at it since it ended
        self.listeners: list[Callable[[dict], None]] = []
        self._answer = threading.Event()
        self._yes = False
        self._notify_state = notify_state
        self._extra = on_event
        self._start = start
        self.thread = threading.Thread(target=self._work, daemon=True, name="rat-tree")

    # the worker side

    def run(self) -> "TreeSession":
        self.thread.start()
        return self

    def _work(self) -> None:
        try:
            self.result = self._start(on_event=self._on_event, cancel_event=self.cancel, ask=self._ask)
            self.tree = self.result
        except BaseException as exc:  # noqa: BLE001 - shown by the view
            self.error = exc
        finally:
            for fn in list(self.listeners):
                fn({"kind": "_finished"})

    def _on_event(self, ev: dict) -> None:
        try:
            self.tree = T.load_tree(self.state_dir, ev["tree"])
        except (OSError, ValueError, KeyError):
            pass
        kind, node = ev.get("kind"), ev.get("node", "")
        if kind == "node_start":
            self.live_since[node] = float(ev.get("t") or time.time())
        elif kind in ("node_end", "tree_end"):
            self.live_since.pop(node, None)
        self._notify(ev)
        if self._extra is not None:
            self._extra(ev)
        for fn in list(self.listeners):
            fn(ev)

    def _notify(self, ev: dict) -> None:
        if self._notify_state is None:
            return
        from rat import notify

        kind = ev.get("kind")
        if kind == "needs_you":
            notify.notify_away(self._notify_state, "needs_you", "RAT tree needs you", ev.get("detail", "")[:180])
        elif kind == "tree_end":
            good = ev.get("tree_status") in ("done", "unverified")
            notify.notify_away(self._notify_state, "done" if good else "failed", f"RAT tree {ev.get('tree_status')}",
                               ev.get("detail", "")[:180], duration=time.time() - self.started)

    def _ask(self, kind: str, question: str) -> bool:
        self._answer.clear()
        self.ask_now = (kind, question)
        while not self._answer.wait(0.2):
            if self.cancel.is_set():
                self.ask_now = None
                return False
        self.ask_now = None
        return self._yes

    # the view side

    def answer(self, yes: bool) -> None:
        self._yes = yes
        self._answer.set()

    @property
    def running(self) -> bool:
        return self.thread.is_alive()


_SESSIONS: dict[str, TreeSession] = {}  # chat key -> its tree, running or just ended


def session_for(key: str) -> TreeSession | None:
    return _SESSIONS.get(key)


def keep(key: str, sess: TreeSession) -> None:
    _SESSIONS[key] = sess


def dock_alert(key: str) -> str:
    """One dock alert for a tree hidden with q: it needs you, or it is still running."""
    sess = _SESSIONS.get(key)
    if sess is None or sess.tree is None:
        return ""
    if sess.ask_now is not None:
        return f"tree {sess.tree.id} needs you · /tree"
    if sess.running:
        leaves = sess.tree.leaves()
        step = f" {sum(1 for n in leaves if n.status == 'done')}/{len(leaves)}" if leaves else ""
        return f"tree {sess.tree.id} running{step} · /tree to watch"
    if not sess.seen:
        return f"tree {sess.tree.id} {TREE_WORD.get(sess.tree.status, sess.tree.status)} · /tree to see it"
    return ""


# ── the interactive view ─────────────────────────────────────────────────────

def handle_key(key: str, sess: TreeSession, vs: ViewState) -> str:
    """Apply one key; returns "close", "retry" or "". Pure apart from `sess.answer`/`sess.cancel`."""
    tree = sess.tree
    if tree is None:
        return "close" if key in ("q", "escape") else ""
    ids = [n.id for n in ordered(tree)]
    if vs.selected not in ids:
        vs.selected = ids[0]
    if vs.armed_cancel:
        vs.armed_cancel = False
        if key == "x":
            sess.cancel.set()
            vs.note = "cancelling… the tree stays resumable (/tree resume " + tree.id + ")"
        else:
            vs.note = "kept running"
        return ""
    vs.note = ""
    i = ids.index(vs.selected)
    if key in ("up", "k"):
        vs.selected = ids[(i - 1) % len(ids)]
    elif key in ("down", "j"):
        vs.selected = ids[(i + 1) % len(ids)]
    elif key in ("enter", "space", "right", "left"):
        if vs.selected in vs.expanded or key == "left":
            vs.expanded.discard(vs.selected)
        else:
            vs.expanded.add(vs.selected)
    elif key == "a":
        if sess.ask_now is not None:
            sess.answer(True)
            vs.note = "approved"
        else:
            vs.note = "nothing to approve"
    elif key == "x":
        if sess.ask_now is not None:
            sess.answer(False)
            vs.note = "declined"
        elif sess.running:
            vs.armed_cancel = True
        else:
            vs.note = "the tree has ended"
    elif key == "r":
        if not sess.running and tree.status in RETRYABLE:
            return "retry"
        vs.note = "r retries a tree that ended without finishing"
    elif key in ("q", "escape"):
        return "close"
    elif key == "c-c":
        if sess.running:
            if sess.ask_now is not None:
                sess.answer(False)
            sess.cancel.set()
            vs.note = "cancelling…"
        else:
            return "close"
    return ""


async def live_view(sess: TreeSession, *, quota: Callable[[], str] | None = None) -> str:
    """Show `sess` until q (hide), or until it ends done. Returns "hidden", "closed", "done" or "retry"."""
    import asyncio
    import shutil

    from prompt_toolkit.application import Application
    from prompt_toolkit.formatted_text import ANSI
    from prompt_toolkit.key_binding import KeyBindings
    from prompt_toolkit.layout import Layout
    from prompt_toolkit.layout.containers import Window
    from prompt_toolkit.layout.controls import FormattedTextControl

    from rat import style as S
    from rat.ui.layout import set_terminal_title

    vs = ViewState()
    ascii_ = plain_terminal()
    tick = {"n": 0, "quota": "", "quota_at": 0.0}
    outcome = {"v": ""}

    def text() -> ANSI:
        tick["n"] += 1
        size = shutil.get_terminal_size((100, 30))
        if quota is not None and time.time() - tick["quota_at"] > 30:
            tick["quota_at"] = time.time()
            try:
                tick["quota"] = quota()
            except Exception as exc:
                from rat.log import warn
                warn("rat.ui.tree_view: %s", exc, once="rat.ui.tree_view:510")
                tick["quota"] = ""
        if sess.tree is None:
            return ANSI(f" {S.C_MUTED}starting the tree…  (q hides it, ^C cancels){S.RESET}")
        set_terminal_title(title(sess.tree, tick["n"]))
        lines = render(sess.tree, vs, width=size.columns, height=size.lines - 2, color=S.ENABLED, ascii=ascii_,
                       frame=tick["n"], live_since=dict(sess.live_since), ask=sess.ask_now, quota=tick["quota"])
        return ANSI("\n".join(lines))

    kb = KeyBindings()

    def bind(*keys: str, name: str | None = None):
        def handler(ev) -> None:
            res = handle_key(name or ev.key_sequence[0].key, sess, vs)
            if res == "close":
                outcome["v"] = "hidden" if sess.running else "closed"
                ev.app.exit()
            elif res == "retry":
                outcome["v"] = "retry"
                ev.app.exit()
            else:
                ev.app.invalidate()
        for k in keys:
            kb.add(k)(handler)

    for k, name in (("up", "up"), ("down", "down"), ("k", "k"), ("j", "j"), ("enter", "enter"), ("c-m", "enter"),
                    ("space", "space"), ("right", "right"), ("left", "left"), ("a", "a"), ("x", "x"), ("r", "r"),
                    ("q", "q"), ("escape", "escape"), ("c-c", "c-c")):
        bind(k, name=name)

    app: Application = Application(
        layout=Layout(Window(FormattedTextControl(text, focusable=True, show_cursor=False), wrap_lines=False,
                             dont_extend_height=True)),
        key_bindings=kb, full_screen=False, refresh_interval=0.25, erase_when_done=True, mouse_support=False)

    def on_event(ev: dict) -> None:
        if ev.get("kind") == "_finished":
            t = sess.tree
            if t is not None and t.status in ("done", "unverified") and not outcome["v"]:
                outcome["v"] = "done"
                try:
                    app.loop.call_soon_threadsafe(app.exit) if app.loop else None
                except RuntimeError:
                    pass
        try:
            if app.loop is not None:
                app.loop.call_soon_threadsafe(app.invalidate)
        except RuntimeError:
            pass

    sess.listeners.append(on_event)
    try:
        if not sess.running and sess.tree is not None and sess.tree.status in ("done", "unverified"):
            return "done"
        await app.run_async()
    finally:
        sess.listeners.remove(on_event)
        await asyncio.sleep(0)
    return outcome["v"] or ("hidden" if sess.running else "closed")
