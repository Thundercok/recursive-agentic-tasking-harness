"""Borderless native prompt_toolkit inline pickers (no external fzf popups)."""
from __future__ import annotations

import asyncio
import re
import shutil
import sys
from collections.abc import Callable
from pathlib import Path

from prompt_toolkit.application import Application
from prompt_toolkit.formatted_text import ANSI
from prompt_toolkit.key_binding import KeyBindings
from prompt_toolkit.layout import Layout
from prompt_toolkit.layout.containers import HSplit, Window
from prompt_toolkit.layout.controls import FormattedTextControl

from rat.engine import WakeupEngine
from rat.lanes import DEFAULT_LOCAL_MODEL, lane_name
from rat.models import get_model_effort, list_ollama_models, set_model_effort
from rat.session import SessionConfig, SessionManager
from rat.style import BOLD, C_ACCENT, C_ARCH, C_ERROR, C_MUTED, C_OK, C_RULE, C_WARN, RESET, REVERSE

_ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
_EFFORTS: tuple[str, ...] = ("auto", "low", "medium", "high", "xhigh", "max")
_MODES: tuple[str, ...] = ("auto", "build", "plan", "architect", "ask")


def _strip_ansi(s: str) -> str:
    return _ANSI_RE.sub("", s)


def _run_app_sync_or_raise(app: Application) -> object:
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return app.run()
    raise RuntimeError("Use async picker inside a running asyncio event loop.")


def fold(text: str) -> str:
    """Lower case without accents, so `on` finds `ổn` and `dong` finds `đóng`; one character per character."""
    import unicodedata

    out = []
    for ch in text.lower():
        base = unicodedata.normalize("NFKD", ch)
        base = "".join(c for c in base if not unicodedata.combining(c))
        out.append({"đ": "d", "ø": "o", "ł": "l"}.get(ch, base[:1] or ch))
    return "".join(out)


def fuzzy_match_score(query: str, text: str) -> int | None:
    """Return higher score for stronger match (exact/prefix > all-terms > ordered subsequence), or None.
    Case and accents are ignored on both sides."""
    q = fold(query).strip()
    if not q:
        return 0
    low = fold(text)
    if q in low:
        pos = low.find(q)
        bonus = 20_000 if pos == 0 else (15_000 if low[pos - 1] in " /_-:.[(" else 10_000)
        return bonus - pos - (len(low) // 4)
    terms = q.split()
    if len(terms) > 1 and all(t in low for t in terms):
        return 5_000 - sum(low.find(t) for t in terms) - (len(low) // 4)
    compact = "".join(terms)
    pos = -1
    prev_pos = -2
    score = 1_000
    for ch in compact:
        nxt = low.find(ch, pos + 1)
        if nxt < 0:
            return None
        if nxt == prev_pos + 1:
            score += 35
        if nxt == 0 or low[nxt - 1] in " /_-:.[(":
            score += 25
        score -= (nxt - pos)
        prev_pos = nxt
        pos = nxt
    return score - (len(low) // 8)


def rank_filtered_items(query: str, plain_items: list[tuple[object, str, str]]) -> list[tuple[object, str]]:
    q = query.lower().strip()
    if not q:
        return [(k, lbl) for k, lbl, _ in plain_items]
    scored: list[tuple[int, int, object, str]] = []
    for idx, (k, lbl, pl) in enumerate(plain_items):
        sc = fuzzy_match_score(q, pl)
        if sc is not None:
            scored.append((-sc, idx, k, lbl))
    scored.sort(key=lambda t: (t[0], t[1]))
    return [(k, lbl) for _, _, k, lbl in scored]


def _pt_key(expect_key: str) -> str:
    """fzf-style expect key ("ctrl-x") as a prompt_toolkit key ("c-x"); others pass through ("y")."""
    return "c-" + expect_key[5:] if expect_key.startswith("ctrl-") else expect_key


def _number_map_for(
    plain_items: list[tuple[str, str, str]],
    fixed_keys: set[str] | frozenset[str] = frozenset(),
) -> dict[str, int]:
    """Assign 1–9 shortcut numbers to the first nine non-fixed rows."""
    out: dict[str, int] = {}
    slot = 1
    for k, _lbl, _pl in plain_items:
        if k in fixed_keys:
            continue
        if slot > 9:
            break
        out[k] = slot
        slot += 1
    return out


def _move_item(
    plain_items: list[tuple[str, str, str]],
    idx: int,
    delta: int,
    fixed_keys: set[str] | frozenset[str] = frozenset(),
) -> tuple[int, bool]:
    """Swap `plain_items[idx]` by `delta` (-1/+1) if neither row is fixed."""
    if not (0 <= idx < len(plain_items)):
        return idx, False
    if plain_items[idx][0] in fixed_keys:
        return idx, False
    target = idx + delta
    if not (0 <= target < len(plain_items)) or plain_items[target][0] in fixed_keys:
        return idx, False
    plain_items[idx], plain_items[target] = plain_items[target], plain_items[idx]
    return target, True


def _render_select_lines(
    title: str,
    query: str,
    vis: list[tuple[str, str]],
    idx: int,
    max_visible: int,
    *,
    number_map: dict[str, int] | None = None,
    hint: str | None = None,
) -> list[str]:
    import shutil

    from rat.ui.blocks import _fit_plain
    from rat.ui.theme import _vis_len

    hint_txt = hint if hint is not None else "↑↓ · Enter · Esc"
    # the key hint gives way to the title and what you type, so the line never runs past the screen's edge
    room = shutil.get_terminal_size((80, 24)).columns - 1 - _vis_len(f"  {title} ▸ {query}   ()")
    hint_part = f"  {C_MUTED}({_fit_plain(hint_txt, room)}){RESET}" if room >= 6 else ""
    lines: list[str] = [
        f"  {C_RULE}{'─' * 68}{RESET}",
        f"  {C_ACCENT}{title}{RESET} {C_MUTED}▸{RESET} {query}{REVERSE} {RESET}{hint_part}",
    ]
    if not vis:
        lines.append(f"  {C_MUTED}  no matches{RESET}")
        return lines
    start = max(0, idx - max_visible + 1) if idx >= max_visible else 0
    window = vis[start : start + max_visible]
    if start > 0:
        lines.append(f"  {C_MUTED}  ↑ {start} more above{RESET}")
    show_nums = bool(number_map)
    for offset, (k, lbl) in enumerate(window):
        real_i = start + offset
        if show_nums:
            num = number_map.get(k) if number_map else None
            if real_i == idx:
                tag = f"{C_ACCENT}{num}{RESET} " if num is not None else "  "
                lines.append(f"  {BOLD}{C_ACCENT}▸{RESET} {tag}{BOLD}{lbl}{RESET}")
            else:
                tag = f"{C_MUTED}{num}{RESET} " if num is not None else "  "
                lines.append(f"    {tag}{lbl}")
        else:
            if real_i == idx:
                lines.append(f"  {BOLD}{C_ACCENT}▸{RESET} {BOLD}{lbl}{RESET}")
            else:
                lines.append(f"    {lbl}")
    below = len(vis) - (start + len(window))
    if below > 0:
        lines.append(f"  {C_MUTED}  ↓ {below} more below (type to filter){RESET}")
    return lines


def _build_select_app(
    title: str,
    items: list[tuple[str, str]],
    expect_keys: tuple[str, ...] = (),
    max_visible: int = 10,
    *,
    number_shortcuts: bool = False,
    fixed_keys: set[str] | frozenset[str] = frozenset(),
    on_reorder: Callable[[list[str]], None] | None = None,
    on_reset: Callable[[], list[tuple[str, str]]] | None = None,
    initial_key: str | None = None,
    input=None,
    output=None,
) -> Application[tuple[str | None, str]]:
    state: dict[str, object] = {"query": "", "idx": 0}
    fixed = frozenset(fixed_keys)
    plain_items: list[tuple[str, str, str]] = [(k, lbl, _strip_ansi(lbl).lower()) for k, lbl in items]
    if initial_key is not None:  # come back on the row that was picked (^O after a Tab reply)
        state["idx"] = next((i for i, (k, _l, _p) in enumerate(plain_items) if k == initial_key), 0)

    def _filtered() -> list[tuple[str, str]]:
        return rank_filtered_items(str(state["query"]), plain_items)  # type: ignore[return-value]

    def _active_numbers() -> dict[str, int]:
        if not number_shortcuts or str(state["query"]):
            return {}
        return _number_map_for(plain_items, fixed)

    hint_parts: list[str] = []
    if number_shortcuts:
        hint_parts.append("1-9")
    else:
        hint_parts.append("↑↓")
    if on_reorder is not None:
        hint_parts.append("⇧↑↓/^K^J move")
    if on_reset is not None:
        hint_parts.append("^R auto")
    if not number_shortcuts and on_reorder is None:
        hint_parts.append("Enter")
    hint_parts.append("Esc")
    hint_txt = " · ".join(hint_parts)

    def _render() -> ANSI:
        q = str(state["query"])
        vis = _filtered()
        idx = int(state["idx"])
        if vis:
            idx = max(0, min(idx, len(vis) - 1))
            state["idx"] = idx
        else:
            idx = 0
        return ANSI(
            "\n".join(
                _render_select_lines(
                    title,
                    q,
                    vis,
                    idx,
                    max_visible,
                    number_map=_active_numbers(),
                    hint=hint_txt,
                )
            )
        )

    kb = KeyBindings()

    def _up(ev) -> None:
        vis = _filtered()
        if vis:
            state["idx"] = (int(state["idx"]) - 1) % len(vis)
            ev.app.invalidate()

    def _down(ev) -> None:
        vis = _filtered()
        if vis:
            state["idx"] = (int(state["idx"]) + 1) % len(vis)
            ev.app.invalidate()

    pt_expect = {_pt_key(ek) for ek in expect_keys}
    for key in ("up", "c-p"):
        if key not in pt_expect:  # an expect key wins over ^P/^N as up/down
            kb.add(key)(_up)
    for key in ("down", "c-n"):
        if key not in pt_expect:
            kb.add(key)(_down)

    if on_reorder is not None:
        def _move(delta: int):
            def _handler(ev) -> None:
                if str(state["query"]):
                    return
                new_idx, moved = _move_item(plain_items, int(state["idx"]), delta, fixed)
                if moved:
                    state["idx"] = new_idx
                    on_reorder([k for k, _, _ in plain_items if k not in fixed])
                    ev.app.invalidate()
            return _handler

        kb.add("s-up")(_move(-1))
        kb.add("escape", "up")(_move(-1))
        if "c-k" not in pt_expect:
            kb.add("c-k")(_move(-1))
        kb.add("s-down")(_move(1))
        kb.add("escape", "down")(_move(1))
        if "c-j" not in pt_expect:
            kb.add("c-j")(_move(1))

    if on_reset is not None and "c-r" not in pt_expect:
        @kb.add("c-r")
        def _reset(ev) -> None:
            fresh = on_reset()
            plain_items[:] = [(k, lbl, _strip_ansi(lbl).lower()) for k, lbl in fresh]
            state["query"] = ""
            if plain_items:
                state["idx"] = max(0, min(int(state["idx"]), len(plain_items) - 1))
            else:
                state["idx"] = 0
            ev.app.invalidate()

    @kb.add("enter")
    def _accept(ev) -> None:
        vis = _filtered()
        if not vis:
            ev.app.exit(result=(None, ""))
            return
        idx = max(0, min(int(state["idx"]), len(vis) - 1))
        ev.app.exit(result=(vis[idx][0], ""))

    @kb.add("escape")
    @kb.add("c-c")
    def _cancel(ev) -> None:
        ev.app.exit(result=(None, ""))

    @kb.add("backspace")
    def _bs(ev) -> None:
        q = str(state["query"])
        if q:
            state["query"] = q[:-1]
            state["idx"] = 0
            ev.app.invalidate()

    for ek in expect_keys:
        @kb.add(_pt_key(ek))
        def _extra(ev, _ek: str = ek) -> None:
            vis = _filtered()
            if not vis:
                ev.app.exit(result=(None, _ek))
                return
            idx = max(0, min(int(state["idx"]), len(vis) - 1))
            ev.app.exit(result=(vis[idx][0], _ek))

    @kb.add("<any>")
    def _type(ev) -> None:
        ch = ev.data
        if not ch or not ch.isprintable():
            return
        if number_shortcuts and not str(state["query"]) and ch in "123456789":
            nums = _active_numbers()
            slot = int(ch)
            for k, n in nums.items():
                if n == slot:
                    ev.app.exit(result=(k, ""))
                    return
        state["query"] = str(state["query"]) + ch
        state["idx"] = 0
        ev.app.invalidate()

    app: Application[tuple[str | None, str]] = Application(
        layout=Layout(HSplit([Window(content=FormattedTextControl(_render))])),
        key_bindings=kb,
        full_screen=False,
        erase_when_done=True,
        input=input,
        output=output,
    )
    if on_reorder is not None:
        app.ttimeoutlen = 0.05
        app.timeoutlen = 0.1
    return app


async def inline_select_async(
    title: str,
    items: list[tuple[str, str]],
    expect_keys: tuple[str, ...] = (),
    max_visible: int = 10,
    *,
    number_shortcuts: bool = False,
    fixed_keys: set[str] | frozenset[str] = frozenset(),
    on_reorder: Callable[[list[str]], None] | None = None,
    on_reset: Callable[[], list[tuple[str, str]]] | None = None,
    initial_key: str | None = None,
) -> tuple[str | None, str]:
    """Borderless floating inline selector using prompt_toolkit."""
    if not items or not (sys.stdin.isatty() and sys.stdout.isatty()):
        return None, ""
    app = _build_select_app(
        title,
        items,
        expect_keys=expect_keys,
        max_visible=max_visible,
        number_shortcuts=number_shortcuts,
        fixed_keys=fixed_keys,
        on_reorder=on_reorder,
        on_reset=on_reset,
        initial_key=initial_key,
    )
    return await app.run_async()


def inline_select(
    title: str,
    items: list[tuple[str, str]],
    expect_keys: tuple[str, ...] = (),
    max_visible: int = 10,
) -> tuple[str | None, str]:
    """Sync wrapper for `inline_select_async` (used before asyncio loop starts)."""
    if not items or not (sys.stdin.isatty() and sys.stdout.isatty()):
        return None, ""
    return asyncio.run(inline_select_async(title, items, expect_keys=expect_keys, max_visible=max_visible))


async def inline_multiselect_async(
    title: str,
    items: list[tuple[str, str]],
    preselected: set[str] | None = None,
    max_visible: int = 9,
) -> list[str] | None:
    """Borderless floating multi-select inline picker (Space/Tab toggle, ^A all, Enter apply)."""
    if not items or not (sys.stdin.isatty() and sys.stdout.isatty()):
        return None

    state: dict[str, object] = {"query": "", "idx": 0}
    checked: set[str] = set(preselected or set())
    plain_items = [(k, lbl, _strip_ansi(lbl).lower()) for k, lbl in items]

    def _filtered() -> list[tuple[str, str]]:
        return rank_filtered_items(str(state["query"]), plain_items)  # type: ignore[return-value]

    def _render() -> ANSI:
        q = str(state["query"])
        vis = _filtered()
        idx = int(state["idx"])
        if vis:
            idx = max(0, min(idx, len(vis) - 1))
            state["idx"] = idx
        else:
            idx = 0

        lines: list[str] = [
            f"  {C_RULE}{'─' * 68}{RESET}",
            f"  {C_ACCENT}{title}{RESET} {C_MUTED}▸{RESET} {q}{REVERSE} {RESET}  "
            f"{C_MUTED}(Space toggle · ^A all · Enter apply · Esc){RESET}",
        ]
        if not vis:
            lines.append(f"  {C_MUTED}  no matches{RESET}")
        else:
            start = max(0, idx - max_visible + 1) if idx >= max_visible else 0
            window = vis[start : start + max_visible]
            for offset, (k, lbl) in enumerate(window):
                real_i = start + offset
                cur = f"{BOLD}{C_ACCENT}▸{RESET}" if real_i == idx else " "
                if k == "__RAW__":
                    lines.append(f"  {cur}     {lbl}")
                else:
                    mark = f"{C_OK}[✓]{RESET}" if k in checked else f"{C_MUTED}[ ]{RESET}"
                    txt = f"{BOLD}{lbl}{RESET}" if real_i == idx else lbl
                    lines.append(f"  {cur} {mark} {txt}")
        return ANSI("\n".join(lines))

    kb = KeyBindings()

    @kb.add("up")
    @kb.add("c-p")
    def _up(ev) -> None:
        vis = _filtered()
        if vis:
            state["idx"] = (int(state["idx"]) - 1) % len(vis)
            ev.app.invalidate()

    @kb.add("down")
    @kb.add("c-n")
    def _down(ev) -> None:
        vis = _filtered()
        if vis:
            state["idx"] = (int(state["idx"]) + 1) % len(vis)
            ev.app.invalidate()

    @kb.add("space")
    @kb.add("tab")
    def _toggle(ev) -> None:
        vis = _filtered()
        if not vis:
            return
        idx = max(0, min(int(state["idx"]), len(vis) - 1))
        k = vis[idx][0]
        if k == "__RAW__":
            return
        if k in checked:
            checked.remove(k)
        else:
            checked.add(k)
        ev.app.invalidate()

    @kb.add("c-a")
    def _toggle_all(ev) -> None:
        vis = _filtered()
        selectable = [k for k, _ in vis if k != "__RAW__"]
        if not selectable:
            return
        if all(k in checked for k in selectable):
            for k in selectable:
                checked.discard(k)
        else:
            checked.update(selectable)
        ev.app.invalidate()

    @kb.add("enter")
    def _accept(ev) -> None:
        vis = _filtered()
        if not vis:
            ev.app.exit(result=None)
            return
        idx = max(0, min(int(state["idx"]), len(vis) - 1))
        cur_k = vis[idx][0]
        if cur_k == "__RAW__" and not checked:
            ev.app.exit(result=["__RAW__"])
            return
        if checked:
            ev.app.exit(result=[k for k, _ in items if k in checked])
            return
        ev.app.exit(result=[cur_k])

    @kb.add("escape")
    @kb.add("c-c")
    def _cancel(ev) -> None:
        ev.app.exit(result=None)

    @kb.add("backspace")
    def _bs(ev) -> None:
        q = str(state["query"])
        if q:
            state["query"] = q[:-1]
            state["idx"] = 0
            ev.app.invalidate()

    @kb.add("<any>")
    def _type(ev) -> None:
        ch = ev.data
        if ch and ch.isprintable() and ch != " ":
            state["query"] = str(state["query"]) + ch
            state["idx"] = 0
            ev.app.invalidate()

    app: Application[list[str] | None] = Application(
        layout=Layout(HSplit([Window(content=FormattedTextControl(_render))])),
        key_bindings=kb,
        full_screen=False,
        erase_when_done=True,
    )
    return await app.run_async()


async def inline_agent_palette_async(
    engine: WakeupEngine,
    sessions: SessionManager,
    cwd: Path,
    chat_id: str,
) -> SessionConfig | None:
    """Unified 1-screen inline palette: Runtime/Model + Mode (Tab) + Effort (←/→). Opens on the chat's own model."""
    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        return None

    from rat.ui.theme import _fit, _vis_len

    cur = sessions.get_config(cwd, chat_id)
    probed = {r.name: r for r in engine.probe_runtimes()}

    def _empty(name: str | None) -> bool:
        """No quota left in one of the lane's windows (under half a percent shows as 0%)."""
        r = probed.get(name)
        return r is not None and any(v is not None and v < 0.5 for v in (r.d7_rem, r.h5_rem))

    def _status_tag(name: str) -> str:
        r = probed.get(name)
        if not r:
            return ""
        if not r.available:
            return f" {C_ERROR}[not installed]{RESET}" if not r.binary else f" {C_ERROR}[unsupported]{RESET}"
        windows = [(v, w) for v, w in ((r.d7_rem, "7d"), (r.h5_rem, "5h")) if v is not None]
        if not windows:
            return "" if r.healthy else f" {C_WARN}· {r.note}{RESET}"
        left, win = windows[0] if r.healthy else min(windows, key=lambda x: x[0])  # low: the window that stops you
        return f" {C_MUTED if r.healthy else C_WARN}· {left:.0f}% {win} left{RESET}"

    entries: list[tuple[tuple[str | None, str | None], str]] = [
        ((None, None), f"auto          {C_MUTED}smart triage (sticky coding chat + local Q&A){RESET}"),
    ]
    from rat.models import models_for_agent

    _defaults = {
        "agy-claude": "default (Sonnet 5.5)",
        "agy-orch": "default (Orchestrator)",
        "agy-gemini": "default (Carbon)",
        "claude": "default",
    }
    for lane, desc in _defaults.items():
        entries.append(((lane, None), f"{lane:<13} {C_MUTED}{desc}{RESET}"))
        for slug, lbl in models_for_agent(lane):
            if slug != "default":
                entries.append(((lane, slug), f"{lane:<13} {lbl}"))
    for om in list_ollama_models() or [DEFAULT_LOCAL_MODEL]:
        entries.append((("ollama", om), f"ollama        {om} {C_MUTED}(local · ∞){RESET}"))

    seen_pairs = {pair for pair, _ in entries}
    for ag_k, rec_list in (sessions.state.recent_models or {}).items():
        ag_k = lane_name(ag_k)
        for rm in rec_list:
            if (ag_k, rm) not in seen_pairs:
                seen_pairs.add((ag_k, rm))
                entries.append(((ag_k, rm), f"{ag_k:<13} {rm} {C_MUTED}(recent){RESET}"))

    here = (cur.agent, cur.model)
    if here not in seen_pairs:  # a typed model id: without its own row, Enter switched the chat to auto
        entries.insert(1, (here, f"{cur.agent or 'auto':<13} {cur.model}"))

    entries = [(pair, lbl + (_status_tag(pair[0]) if pair[0] in probed else "")) for pair, lbl in entries]
    _off = lambda pair: pair[0] in probed and not probed[pair[0]].available  # noqa: E731
    entries.sort(key=lambda e: (_off(e[0]), _empty(e[0][0])))  # stable: usable lanes, empty ones, uninstalled last

    entries.append((("__CUSTOM__", "__CUSTOM__"), f"custom...     {C_MUTED}type model id for active lane{RESET}"))

    plain_entries = [(pair, lbl, _strip_ansi(lbl).lower()) for pair, lbl in entries]
    fallback_eff = cur.effort if cur.effort in _EFFORTS else "medium"
    efforts_map: dict[tuple[str | None, str | None], str] = {
        pair: get_model_effort(sessions.state, pair[0], pair[1], fallback_eff)
        for pair, _ in entries
    }
    efforts_map[here] = fallback_eff
    dirty_efforts: set[tuple[str | None, str | None]] = set()
    state: dict[str, object] = {
        "query": "",
        "idx": 0,
        "mode": cur.mode if cur.mode in _MODES else "build",
    }
    home = next(i for i, (pair, _lbl) in enumerate(entries) if pair == here)
    state["idx"] = home

    def _current_pair() -> tuple[str | None, str | None]:
        vis = _filtered()
        if not vis:
            return here
        idx = max(0, min(int(state["idx"]), len(vis) - 1))
        return vis[idx][0]

    quota_lines: dict[tuple[str | None, str | None], str] = {}

    def _quota_line_for(pair: tuple[str | None, str | None]) -> str:
        """Which quota the entry under the cursor uses, and what is left (looked up once per entry)."""
        if pair[0] == "__CUSTOM__":
            pair = (cur.agent, None)
        if pair not in quota_lines:
            from rat.ui.dock import selected_quota_line

            try:
                quota_lines[pair] = selected_quota_line(engine, *pair)
            except Exception as exc:
                from rat.log import warn
                warn("rat.picker: %s", exc, once="rat.picker:657")
                quota_lines[pair] = ""
        return quota_lines[pair]

    def _filtered():
        return rank_filtered_items(str(state["query"]), plain_entries)

    def _render() -> ANSI:
        q = str(state["query"])
        m = str(state["mode"])
        vis = _filtered()
        idx = int(state["idx"])
        if vis:
            idx = max(0, min(idx, len(vis) - 1))
            state["idx"] = idx
        else:
            idx = 0
        ef = efforts_map.get(vis[idx][0], fallback_eff) if vis else fallback_eff

        room = shutil.get_terminal_size((80, 24)).columns - 1  # a row that reaches the edge wraps and breaks the redraw
        header = f"  {C_RULE}{'─' * min(68, room - 2)}{RESET}\n" + _fit(
            f"  {C_ACCENT}switch{RESET} {C_MUTED}▸{RESET}  "
            f"mode: {C_WARN}[{m}]{RESET} {C_MUTED}(Tab){RESET}  ·  "
            f"effort: {C_ARCH}[{ef}]{RESET} {C_MUTED}(←/→){RESET}  ·  "
            f"filter: {q}{REVERSE} {RESET}", room)
        lines = [header]
        if not vis:
            lines.append(f"  {C_MUTED}  no matches{RESET}")
        else:
            max_vis = 11
            start = max(0, min(idx - max_vis // 2, len(vis) - max_vis))  # centred: the lane's other models show too
            for offset, (pair, lbl) in enumerate(vis[start : start + max_vis]):
                real_i = start + offset
                cur_mark = "*" if pair == here else " "
                row_ef = efforts_map.get(pair)
                ef_tag = f" {C_MUTED}[{row_ef}]{RESET}" if row_ef and pair[0] != "__CUSTOM__" else ""
                lbl = _fit(lbl, room - 4 - _vis_len(ef_tag))
                if real_i == idx:
                    lines.append(f"  {BOLD}{C_ACCENT}▸{RESET}{cur_mark}{BOLD}{lbl}{RESET}{ef_tag}")
                else:
                    lines.append(f"   {cur_mark}{lbl}{ef_tag}")
            q_line = _quota_line_for(vis[idx][0])
            if q_line:
                lines.append(_fit(f"  {C_RULE}└{RESET} {q_line}", room))
        return ANSI("\n".join(lines))

    kb = KeyBindings()

    @kb.add("up")
    @kb.add("c-p")
    def _up(ev) -> None:
        vis = _filtered()
        if vis:
            state["idx"] = (int(state["idx"]) - 1) % len(vis)
            ev.app.invalidate()

    @kb.add("down")
    @kb.add("c-n")
    def _down(ev) -> None:
        vis = _filtered()
        if vis:
            state["idx"] = (int(state["idx"]) + 1) % len(vis)
            ev.app.invalidate()

    @kb.add("tab")
    @kb.add("s-tab")
    def _cycle_mode(ev) -> None:
        m = str(state["mode"])
        state["mode"] = _MODES[(_MODES.index(m) + 1) % len(_MODES)]
        ev.app.invalidate()

    @kb.add("left")
    def _eff_left(ev) -> None:
        pair = _current_pair()
        ef = efforts_map.get(pair, fallback_eff)
        efforts_map[pair] = _EFFORTS[(_EFFORTS.index(ef) - 1) % len(_EFFORTS)]
        dirty_efforts.add(pair)
        ev.app.invalidate()

    @kb.add("right")
    @kb.add("c-e")
    def _eff_right(ev) -> None:
        pair = _current_pair()
        ef = efforts_map.get(pair, fallback_eff)
        efforts_map[pair] = _EFFORTS[(_EFFORTS.index(ef) + 1) % len(_EFFORTS)]
        dirty_efforts.add(pair)
        ev.app.invalidate()

    @kb.add("enter")
    def _accept(ev) -> None:
        vis = _filtered()
        if not vis:
            ev.app.exit(result=None)
            return
        idx = max(0, min(int(state["idx"]), len(vis) - 1))
        ag, mod = vis[idx][0]
        ef = efforts_map.get((ag, mod), fallback_eff)
        ev.app.exit(result=(ag, mod, str(state["mode"]), ef))

    @kb.add("escape")
    @kb.add("c-c")
    def _cancel(ev) -> None:
        ev.app.exit(result=None)

    @kb.add("backspace")
    def _bs(ev) -> None:
        q = str(state["query"])
        if q:
            state["query"] = q[:-1]
            state["idx"] = 0 if state["query"] else home
            ev.app.invalidate()

    @kb.add("<any>")
    def _type(ev) -> None:
        ch = ev.data
        if ch and ch.isprintable():
            state["query"] = str(state["query"]) + ch
            state["idx"] = 0
            ev.app.invalidate()

    app: Application[tuple[str | None, str | None, str, str] | None] = Application(
        layout=Layout(HSplit([Window(content=FormattedTextControl(_render))])),
        key_bindings=kb,
        full_screen=False,
        erase_when_done=True,
    )
    res = await app.run_async()
    if res is None:
        return None
    ag, mod, m, ef = res
    if ag == "__CUSTOM__":
        custom = input("  model id: ").strip()
        if not custom:
            return None
        ag = cur.agent or "agy-claude"
        mod = custom
        rm = sessions.state.recent_models if isinstance(sessions.state.recent_models, dict) else {}
        lst = [x for x in rm.get(ag, []) if x != custom]
        lst.insert(0, custom)
        rm[ag] = lst[:10]
        sessions.state.recent_models = rm
        sessions.store.save_state(sessions.state)
    for d_ag, d_mod in dirty_efforts:
        if d_ag != "__CUSTOM__" and (d_ag, d_mod) in efforts_map:
            set_model_effort(sessions.state, d_ag, d_mod, efforts_map[(d_ag, d_mod)])
    set_model_effort(sessions.state, ag, mod, ef)
    sessions.store.save_state(sessions.state)
    return SessionConfig(agent=ag, model=mod, mode=m, effort=ef)
