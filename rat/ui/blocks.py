"""Blocks printed once into scrollback: chat header, tool line, turn footer."""
from __future__ import annotations

import re
import shutil
import textwrap
from pathlib import Path

from rat.check_finder import find_check
from rat.engine import WakeupEngine
from rat.flow import path_text
from rat.outcomes import TurnOutcome
from rat.runtime import ToolEvent
from rat.worktree import git_toplevel
from rat.session import SessionConfig
from rat.ui.text import file_link, _read_git_branch, _short_model_name, _short_unverified, diff_binary_paths, diff_file_stats, diff_stats, file_kind
from rat.ui.theme import (
    C_ACCENT,
    C_BRIGHT,
    C_DANGER,
    C_FAINT,
    C_MUTED,
    C_OK,
    C_RULE,
    C_TEXT,
    C_WARN,
    _fit,
    _pad,
    _vis_len,
)
from rat.style import BOLD, RESET

def chat_tag(chat_id: str) -> str:
    """Short, stable label for a chat, shown in the header and terminal title."""
    return chat_id if len(chat_id) <= 10 else chat_id[:8]


def format_turn_marker(prompt: str, width: int | None = None, queued: bool = False) -> str:
    """One bold line that starts every turn, so a turn is easy to find when scrolling back."""
    cols = width or shutil.get_terminal_size((100, 24)).columns
    first = next((ln.strip() for ln in prompt.splitlines() if ln.strip()), "")
    first = " ".join(first.split())
    lead = "━━ queued ▸ " if queued else "━━ ▸ "
    first = _fit_plain(first, max(20, cols - len(lead) - 2))
    return f"{C_RULE}{lead}{RESET}{BOLD}{C_BRIGHT}{first}{RESET}"


def route_badge(cfg: SessionConfig) -> str:
    """`▸ claude (pinned) · sonnet`, or "" when the router picks: only what you pinned. Mode and effort are on the
    prompt, so the header no longer repeats them."""
    lane = f"{cfg.agent} {C_MUTED}(pinned){RESET}{C_ACCENT}" if cfg.agent else ""
    parts = [x for x in (lane, _short_model_name(cfg.model)) if x]
    return f"{C_ACCENT}▸ {' · '.join(parts)}{RESET}" if parts else ""


def format_header(engine: WakeupEngine, project_dir: Path, chat_id: str, cfg: SessionConfig) -> str:
    cwd = project_dir.resolve()
    cols = shutil.get_terminal_size((100, 24)).columns
    target_w = max(10, cols - 2)  # max(52, ...) drew a header wider than a narrow window, which wrapped it
    n_turns = engine.store.turn_count(cwd, chat_id)  # a line count; parsing every turn here made a switch slower as the chat grew
    ctitle_raw = " ".join((engine.store.get_chat_title(cwd, chat_id, turns=[None] if n_turns else []) or chat_id[:8]).split())
    max_t = max(20, min(44, target_w - 46))
    ctitle = _fit_plain(ctitle_raw, max_t)  # by columns, so a CJK title is not twice as wide as planned
    branch = _read_git_branch(cwd)

    route_lbl = route_badge(cfg)
    turns_part = f" {C_MUTED}· {n_turns}t{RESET}" if n_turns else ""

    if branch:
        b_col = f"{C_OK}" if branch in ("main", "master") else f"{C_WARN}{BOLD}"
        b_flag = "" if branch in ("main", "master") else " !"
        branch_s = f" {b_col}⎇ {branch}{b_flag}{RESET}"
    else:
        branch_s = ""
    tag = chat_tag(chat_id)
    left = f"{C_BRIGHT}{BOLD}{cwd.name}{RESET}{branch_s} {C_MUTED}/{RESET} {C_BRIGHT}{BOLD}{ctitle}{RESET} {C_MUTED}[{tag}]{RESET}"
    right = f"{route_lbl}{turns_part}".strip()
    gap = max(2, target_w - _vis_len(left) - _vis_len(right))
    return f"\n{_fit(left + ' ' * gap + right, target_w)}"  # one line; no rule under it


_RANGE_RE = re.compile(r"(:\d+(?:-\d+)?)$")


_ACTIVITY_LABELS = {
    "read": "Reading",
    "edit": "Editing",
    "write": "Editing",
    "run": "Executing",
    "search": "Searching",
    "plan": "Planning",
    "verify": "Verifying",
}


def _tool_head(verb: str, detail: str) -> tuple[str, str]:
    """Greyed-out tool activity line (`│ ...`) using unified lifecycle labels."""
    label = _ACTIVITY_LABELS.get(verb, verb)
    if verb == "run":
        return f"{C_MUTED}$ {label}{RESET}", (f" {C_FAINT}{detail}{RESET}" if detail else "")
    if verb in ("edit", "write"):
        return f"{C_MUTED}✎ {label}{RESET}", (f" {C_FAINT}{detail}{RESET}" if detail else "")
    if verb == "search":
        return f"{C_MUTED}⌕ {label}{RESET}", (f" {C_FAINT}{detail}{RESET}" if detail else "")
    if not detail:
        return f"{C_MUTED}· {label}{RESET}", ""
    m = _RANGE_RE.search(detail)
    path, rng = (detail[: m.start()], m.group(1)) if m and " " not in detail else (detail, "")
    return f"{C_MUTED}· {label}{RESET}", f" {C_FAINT}{path}{RESET}" + (f"{C_MUTED}{rng}{RESET}" if rng else "")


_GUTTER = f"  {C_RULE}│{RESET} "


def format_live_tool_line(ev: ToolEvent, width: int) -> str:
    """One greyed-out scrollback line per tool call as it happens, including +ins -dels when edited."""
    detail = " ".join(ev.detail.split())
    stat_parts = []
    if getattr(ev, "ins", 0) > 0:
        stat_parts.append(f"+{ev.ins}")
    if getattr(ev, "dels", 0) > 0:
        stat_parts.append(f"-{ev.dels}")
    stat_suffix = f" {C_MUTED}{' '.join(stat_parts)}{RESET}" if stat_parts else ""
    head, det = _tool_head(ev.verb, detail)
    line = f"{_GUTTER}{head}{det}{stat_suffix}"
    room = max(20, width - 1)
    if _vis_len(line) <= room:
        return line
    stat_w = _vis_len(stat_suffix)
    keep = max(8, room - _vis_len(f"{_GUTTER}{head}") - stat_w - 1)
    head, det = _tool_head(ev.verb, detail[: keep - 1] + "…")
    return f"{_GUTTER}{head}{det}{stat_suffix}"


_CARD_MAX_FILES = 4


def _fit_plain(text: str, room: int) -> str:
    """Cut to `room` terminal columns (not characters), so wide glyphs cannot overflow the line."""
    if _vis_len(text) <= room:
        return text
    out, w = "", 0
    for ch in text:
        cw = _vis_len(ch)
        if w + cw > max(1, room - 1):
            break
        out, w = out + ch, w + cw
    return out + "…"


def _reply_asks(text: str, listed: set[str] = frozenset()) -> str:
    """What /do could act on in the reply, in a few words: key names, then how many commands, files and links.
    Files in `listed` (already on the card) are not counted again."""
    from pathlib import Path

    from rat.quick_actions import extract_actions

    acts = [a for a in extract_actions(text, Path.cwd())
            if not (a.kind == "file" and a.value.split(":")[0] in listed)]
    keys = [a.value for a in acts if a.kind == "env"]
    parts = keys[:3] + ([f"+{len(keys) - 3} keys"] if len(keys) > 3 else [])
    for kind, word in (("run", "command"), ("file", "file"), ("open", "link")):
        n = sum(a.kind == kind for a in acts)
        if n:
            parts.append(f"{n} {word}{'s' if n != 1 else ''}")
    return " · ".join(parts)


def where_label(worktree_path: Path | None, limit_cols: int) -> str:
    """Where a turn's changes live: a worktree path (keeps its end) or your own tree. Shared by the card and the stop line."""
    if worktree_path is None:
        return "your tree"
    where = str(worktree_path).replace(str(Path.home()), "~", 1)
    limit = max(10, limit_cols)
    shown = where if len(where) <= limit else "…" + where[-(limit - 1):]  # keep the end: the folder name identifies it
    return f"worktree {shown} · not applied"


def _not_checked(note: str) -> str:
    """What the card says when files changed and no check ran (`TurnOutcome.check_note`)."""
    if not note:
        return ""
    if note == "none":
        found = find_check(Path.cwd())
        return f"not checked: this project has no check · /check yes runs {found}" if found else \
            "not checked: this project has no check · /check <cmd>"
    if note.startswith("slow "):
        return f"not checked: the check takes {note[5:]}s · /check <a narrower command>"
    return "not checked" if note == "off" else f"not checked: {note}"


_END_COLOR = {"proven": C_OK, "passed": C_TEXT, "not checked": C_WARN, "failed": C_DANGER}


def _flow_rows(out: TurnOutcome, room: int) -> list[str]:
    """The turn's way through the graph and how it ended: one row when it fits."""
    flow = out.flow
    if flow.end == "not checked":
        end = _not_checked(out.check_note) or f"not checked: {flow.reason}"
    else:
        end = flow.end if flow.end in ("proven", "stopped") else f"{flow.end}: {flow.reason}"
    color = _END_COLOR.get(flow.end, C_MUTED)
    path = path_text(flow.path)
    if _vis_len(path) + 2 + _vis_len(end) <= room:
        return [f"{C_MUTED}{path}{RESET}  {color}{end}{RESET}"]
    rows = textwrap.wrap(path.replace(" → ", " →\0").replace(" ", "\1").replace("\0", " "), room, break_long_words=False)
    return [*(f"{C_MUTED}{r.replace(chr(1), ' ')}{RESET}" for r in rows), f"{color}{_fit_plain(end, room)}{RESET}"]


def format_turn_footer(out: TurnOutcome, width: int | None = None,
                       prev: tuple[str, str, str] | None = None) -> str:
    """End-of-turn card: verdict and cost, numbered changed files, evidence, and the hints that apply.

    A turn that changed nothing and raised nothing stays one quiet line.
    """
    cols = width or shutil.get_terminal_size((100, 24)).columns
    room = max(30, min(cols, 110) - 6)
    res = out.result
    capped = res.stopped_reason == "turn_cap"
    ic = (
        f"{C_MUTED}⏸{RESET}"  # paused at the cap: cut off, not wrong
        if capped
        else f"{C_OK}✓{RESET}"
        if out.verdict.status == "verified"
        else (f"{C_WARN}◐{RESET}" if out.verdict.status == "low" else f"{C_DANGER}✕{RESET}")
    )
    if out.escalated_from:
        tag = f" {C_WARN}(escalated: {out.escalated_from} -> {res.agent_name}){RESET}"
    elif out.triaged_local:
        tag = f" {C_MUTED}(local){RESET}"
    else:
        tag = f" · {res.tokens // 1000}k tok" if res.tokens else ""
    ca_tag = ""
    if res.cache_read_tokens > 0 and res.tokens:
        ca_pct = min(100, int((res.cache_read_tokens / max(1, res.tokens)) * 100))
        if ca_pct >= 10:
            ca_tag = f" · {C_OK}{ca_pct}% cached{RESET}"
    who = " · ".join(x for x in (res.agent_name, out.model, out.effort) if x)
    why = f" {C_MUTED}({_fit_plain(out.route_reason, 50)}){RESET}" if out.route_reason and not out.route_reason.startswith("pinned") else ""
    now = (res.agent_name, out.model, out.effort)
    moved = f" {C_WARN}⇄ was {' · '.join(x for x in prev if x)}{RESET}" if prev and prev != now and any(prev) else ""
    head = f"{ic} {C_TEXT}{who} · {res.wall_seconds:.1f}s{tag}{RESET}{ca_tag}{moved}{why}"

    rows: list[str] = []
    hints: list[str] = []

    files = diff_file_stats(res.diff) if res.diff.strip() else []
    if files:
        _, ins, dels = diff_stats(res.diff)
        loc = where_label(out.worktree_path, room - 50)
        binaries = diff_binary_paths(res.diff)
        count_txt = f"{len(files)} file{'s' if len(files) != 1 else ''}"
        # no line counts at all (only binaries): leave +0 -0 out
        stat_plain = f"+{ins} -{dels}  " if ins or dels else ""
        stat_styled = f"{C_OK}+{ins}{RESET} {C_DANGER}-{dels}{RESET}  " if ins or dels else ""
        plain_head = f"✎ {count_txt}  {stat_plain}· {loc}"
        if _vis_len(plain_head) <= room:
            rows.append(f"{C_WARN}✎{RESET} {C_TEXT}{count_txt}{RESET}  "
                        f"{stat_styled}{C_MUTED}· {loc}{RESET}")
        else:  # location on its own row: the header row would overflow the card
            rows.append(f"{C_WARN}✎{RESET} {C_TEXT}{count_txt}{RESET}"
                        + (f"  {C_OK}+{ins}{RESET} {C_DANGER}-{dels}{RESET}" if ins or dels else ""))
            rows.append(f"{C_MUTED}  {_fit_plain(loc, room - 2)}{RESET}")
        base = out.worktree_path if out.worktree_path is not None else (git_toplevel(Path.cwd()) or Path.cwd())
        name_w = min(max(_vis_len(p) for p, _, _ in files[:_CARD_MAX_FILES]), room - 16)
        for n, (path, a, d) in enumerate(files[:_CARD_MAX_FILES], start=1):
            kind = file_kind(path) or ("binary" if path in binaries else "")
            if kind:  # no line diff to count: say what it is, not +0 -0
                counts = f"{C_MUTED}{kind} · open to view{RESET}"
            else:
                counts = (f"{C_OK}+{a}{RESET}" if a else "") + (" " if a and d else "") + (f"{C_DANGER}-{d}{RESET}" if d else "")
            shown_path = _fit_plain(path, name_w)  # long names truncate, so the +/- counts stay on the row
            label = file_link(shown_path, base / path)  # click to open; pad by the visible width
            pad = " " * max(0, name_w - _vis_len(shown_path))
            rows.append(f"  {C_ACCENT}{n}{RESET} {C_TEXT}{label}{RESET}{pad}  {counts}")
        if len(files) > _CARD_MAX_FILES:
            rows.append(f"  {C_MUTED}+{len(files) - _CARD_MAX_FILES} more (/diff){RESET}")
        hints += ["/open N" if len(files) > 1 else "/open", "/diff", "/undo"]
        if out.worktree_path is not None:
            hints.append("/apply")

    in_flow = out.flow is not None and out.flow.changed  # its row says what came of the check
    if in_flow:
        rows += _flow_rows(out, room)
    if out.rule_hits:
        more = f" · {len(out.rule_hits) - 1} more" if len(out.rule_hits) > 1 else ""
        rows.append(f"{C_DANGER}✕ rule{RESET} {C_TEXT}{_fit_plain(out.rule_hits[0], room - 7 - len(more))}{RESET}{C_MUTED}{more}{RESET}")
    chk = out.verdict.check
    if chk is not None:
        if chk.passed and in_flow:
            pass
        elif chk.passed:
            rows.append(f"{C_OK}✓ check{RESET} {C_MUTED}{_fit_plain(chk.cmd, room - 20)} · {chk.seconds:.1f}s{RESET}")
        else:
            how = "timed out" if chk.timed_out else f"exit {chk.exit_code}"
            tail = f" — {chk.last_line}" if chk.last_line else ""
            rows.append(f"{C_DANGER}✕ check{RESET} {C_TEXT}{chk.cmd}{RESET} {C_MUTED}({how}){_fit_plain(tail, max(10, room - len(chk.cmd) - 20))}{RESET}")
            hints.append("/check last")

    not_checked = "" if in_flow else _not_checked(out.check_note)
    if not_checked:
        rows.append(f"{C_WARN}! {_fit_plain(not_checked, room - 4)}{RESET}")

    if capped:  # one row: a second "stopped at turn safety cap — send continue" row said the same thing again
        why_cap = f" ({res.stopped_detail})" if res.stopped_detail else ""
        rows.append(f"{C_MUTED}⏸ paused at safety cap{why_cap} · say{RESET} {C_TEXT}continue{RESET} {C_MUTED}to resume on a fresh thread{RESET}")
    claims = out.verdict.unsupported_claims
    if len(claims) == 1:
        rows.append(f"{C_WARN}! unverified:{RESET} {C_MUTED}{_fit_plain(_short_unverified(claims[0]), room - 14)}{RESET}")
    elif claims:  # one line; /why lists them
        rows.append(f"{C_WARN}! {len(claims)} unverified claims{RESET}")
    if out.verdict.unsupported_claims:
        hints.append("/why")
    elif not in_flow and not not_checked and out.verdict.status != "verified" and (chk is None or chk.passed) and res.stopped_reason != "turn_cap":
        rows.append(f"{C_WARN}! {_fit_plain(out.verdict.summary, room - 4)}{RESET}")

    from rat.permissions import parse_denials

    denials = parse_denials(res.stdout or "")
    for d in denials:
        rows.append(f"{C_DANGER}× blocked:{RESET} {C_TEXT}{_fit_plain(' '.join(d.label().split()), room - 12)}{RESET}")
    if denials:
        hints.append("/allow")
    if out.rotated_from_tokens:
        why = out.context_reason or f"old one hit {out.rotated_from_tokens // 1000}k tokens (RAT_ROTATE_TOKENS)"
        rows.append(f"{C_WARN}↻{RESET} {C_TEXT}fresh agent chat: {why}{RESET}")
    elif out.context_action == "isolate_subchat" and out.context_reason:
        rows.append(f"{C_MUTED}↳ {out.context_reason}{RESET}")
        hints.append("/sub")
    if "escalation" in out.epistemic_note and not out.escalated_from:
        rows.append(f"{C_WARN}! {out.epistemic_note}{RESET}")

    asks = _reply_asks(out.response_text or "", {p for p, _, _ in files})
    if asks:
        rows.append(f"{C_ACCENT}→{RESET} {C_TEXT}reply asks for: {_fit_plain(asks, room - 20)}{RESET}")
        hints.append("/do")

    if not rows:
        return f"  {head}"
    bar = f"{C_RULE}│{RESET}"
    lines = [f"  {C_RULE}╭─{RESET} {head}"] + [f"  {bar} {r}" for r in rows]
    tail_hint = f" {C_MUTED}{' · '.join(hints)}{RESET}" if hints else ""
    lines.append(f"  {C_RULE}╰─{RESET}{tail_hint}")
    return "\n".join(lines)
