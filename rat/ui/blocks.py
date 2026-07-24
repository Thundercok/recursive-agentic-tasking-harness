"""Blocks printed once into scrollback: chat header, tool line, turn footer."""
from __future__ import annotations

import re
import shutil
from pathlib import Path

from rat.check_finder import find_check
from rat.engine import WakeupEngine
from rat.flow import path_text
from rat.lanes import lane_name
from rat.outcomes import OLD_RED, TurnOutcome
from rat.runtime import ToolEvent
from rat.worktree import git_toplevel
from rat.session import SessionConfig
from rat.ui.text import file_link, _read_git_branch, _short_model_name, _short_unverified, diff_binary_paths, diff_file_stats, file_kind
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
    _format_duration,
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


_DEFAULT_EFFORT = SessionConfig().effort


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


def _not_checked(note: str) -> tuple[str, str]:
    """Why no check ran on a turn that changed files (`TurnOutcome.check_note`), and the command that helps."""
    if note == "none":
        found = find_check(Path.cwd())
        return "this project has no check", f"/check yes runs {_fit_plain(found, 30)}" if found else "/check <cmd>"
    if note.startswith("slow "):
        return f"the check takes {note[5:]}s", "/check <a narrower command>"
    if note.startswith(OLD_RED):
        return note, "/check last"
    return ("" if note == "off" else note), ""


_END_COLOR = {"proven": C_OK, "passed": C_TEXT, "not checked": C_WARN, "failed": C_DANGER, "needs you": C_WARN}
_ORDER_PROOF = {"passed": "check passed", "answered": "no file changed"}


def _took(secs: float) -> str:
    return f"{secs:.0f}s" if 10 <= secs < 60 else _format_duration(secs)


def _who(out: TurnOutcome) -> str:
    effort = out.effort if out.effort != _DEFAULT_EFFORT else ""
    head = " · ".join(x for x in (lane_name(out.result.agent_name), out.model, effort, _took(out.result.wall_seconds)) if x)
    return f"{C_TEXT}{head}{RESET}"


def _files_line(out: TurnOutcome, files: list[tuple[str, int, int]], width: int) -> str:
    """`✎ 1 auth.py +12 -3 · 2 test_auth.py +8 · /diff /undo`: numbered for /open N, as many files as fit."""
    binaries = diff_binary_paths(out.result.diff)
    kinds = [file_kind(p) or ("binary" if p in binaries else "") for p, _, _ in files]
    hints = "/diff /undo"
    if any(kinds):  # no line diff to read: opening it is the way to look
        hints = "/open " + hints
    base = out.worktree_path if out.worktree_path is not None else (git_toplevel(Path.cwd()) or Path.cwd())

    def render(count: int, short: bool, name_cols: int | None = None, wt_cols: int = 24) -> str:
        parts = []
        for n, ((path, a, d), kind) in enumerate(list(zip(files, kinds))[:count], start=1):
            name = Path(path).name if short else path
            if name_cols is not None:
                name = _fit_plain(name, name_cols)
            stat = f"{C_MUTED}{kind}{RESET}" if kind else " ".join(
                x for x in (f"{C_OK}+{a}{RESET}" if a else "", f"{C_DANGER}-{d}{RESET}" if d else "") if x)
            parts.append(f"{C_ACCENT}{n}{RESET} {C_TEXT}{file_link(name, base / path)}{RESET}" + (f" {stat}" if stat else ""))
        if count < len(files):
            parts.append(f"{C_MUTED}+{len(files) - count} more{RESET}")
        where = ""
        if out.worktree_path is not None:  # not in the user's tree yet
            where = (f"{_fit_plain(out.worktree_path.name, wt_cols)} " if wt_cols else "") + "not applied · /apply "
        parts.append(f"{C_MUTED}{where}{hints}{RESET}")
        return f"{C_WARN}✎{RESET} " + f" {C_MUTED}·{RESET} ".join(parts)

    for count, short in [(len(files), False)] + [(n, True) for n in range(len(files), 0, -1)]:
        line = render(count, short)
        if _vis_len(line) <= width:
            return line
    for wt_cols in (24, 12, 0):  # then the worktree's name gives way: /apply finds it without one
        line = render(1, True, max(4, width - _vis_len(render(1, True, 1, wt_cols)) + 1), wt_cols)
        if _vis_len(line) <= width:
            return line
    return _fit(line, width)


def _in_flow(out: TurnOutcome) -> bool:
    """The turn went through the graph and changed files, or was a go-on order: its path and ending are the verdict."""
    return out.flow is not None and (out.flow.changed or out.flow.order)


def _flow_line(out: TurnOutcome, icon: str, moved: str, width: int) -> str:
    """The verdict line of a turn that changed files: who, the way through the graph, how it ended. The ending always
    shows; a path that does not fit is in /graph."""
    res, flow = out.result, out.flow
    end = flow.end
    if flow.order:  # "done" is the agent's word, so what RAT proved stands next to it
        end += f": {_ORDER_PROOF.get(flow.proof, flow.proof) if end == 'done' else flow.reason}"
    elif end == "not checked":
        why, cmd = _not_checked(out.check_note) if out.check_note else (flow.reason, "")
        end += f": {why}" if why and not cmd else ""  # with a command it is on the notice line
    elif end not in ("proven", "stopped"):
        end += f": {flow.reason}"
    end = f"{_END_COLOR.get(flow.proof if flow.end == 'done' else flow.end, C_MUTED)}{end}{RESET}"
    path = f"{C_MUTED}{path_text(flow.path)}{RESET}  "
    short = f"{icon} {C_TEXT}{lane_name(res.agent_name)} · {_took(res.wall_seconds)}{RESET}{moved} {C_MUTED}·{RESET} "
    full = f"{icon} {_who(out)}{moved} {C_MUTED}·{RESET} "
    for line in (full + path + end, short + path + end, full + end, short + end):
        if _vis_len(line) <= width:
            return line
    return _fit(f"{icon} {end}", width)


def _notices(out: TurnOutcome, listed: set[str]) -> list[tuple[str, str, str, str]]:
    """What failed, was blocked or needs you, most urgent first: (colour, head, detail, command)."""
    from rat.permissions import parse_denials

    res, chk = out.result, out.verdict.check
    capped = res.stopped_reason == "turn_cap"
    rows: list[tuple[str, str, str, str]] = []
    if out.rule_hits:
        more = f" · {len(out.rule_hits) - 1} more" if len(out.rule_hits) > 1 else ""
        rows.append((C_DANGER, "✕ rule:", out.rule_hits[0] + more, ""))
    if chk is not None and not chk.passed:
        how = "timed out" if chk.timed_out else f"exit {chk.exit_code}"
        rows.append((C_DANGER, f"✕ check failed ({how}):", chk.cmd + (f" — {chk.last_line}" if chk.last_line else ""), "/check last"))
    if res.stopped_reason == "loop_guard":  # rat stopped it: say why, a bare ✕ looked like the agent failed
        rows.append((C_WARN, "■ stopped by rat:", f"{res.stopped_detail or 'the agent repeated the same call'} (RAT_CLAUDE_LOOP_LIMIT)", ""))
    if capped:
        rows.append((C_WARN, "⏸", "paused at safety cap" + (f" ({res.stopped_detail})" if res.stopped_detail else ""), "say continue"))
    denials = parse_denials(res.stdout or "")
    if denials:
        more = f" (+{len(denials) - 1})" if len(denials) > 1 else ""
        rows.append((C_DANGER, "× blocked:", " ".join(denials[0].label().split()) + more, "/allow"))
    unchecked, cmd = _not_checked(out.check_note)
    if out.check_note and (cmd or not _in_flow(out)):
        said = "" if _in_flow(out) else "not checked: " if unchecked else "not checked"
        rows.append((C_WARN, "!", said + unchecked, cmd))
    claims = out.verdict.unsupported_claims
    if len(claims) == 1:
        rows.append((C_WARN, "! unverified:", _short_unverified(claims[0]), "/why"))
    elif claims:
        rows.append((C_WARN, "!", f"{len(claims)} unverified claims", "/why"))
    elif not _in_flow(out) and not out.check_note and out.verdict.status != "verified" and (chk is None or chk.passed) and not capped:
        rows.append((C_WARN, "!", out.verdict.summary, "/why"))
    asks = _reply_asks(out.response_text or "", listed)
    if asks:
        rows.append((C_ACCENT, "→ reply asks for:", asks, "/do"))
    if "escalation" in out.epistemic_note and not out.escalated_from:
        rows.append((C_WARN, "!", out.epistemic_note, ""))
    if out.rotated_from_tokens:
        why = out.context_reason or f"old one hit {out.rotated_from_tokens // 1000}k tokens (RAT_ROTATE_TOKENS)"
        rows.append((C_WARN, "↻ fresh agent chat:", why, ""))
    elif out.context_action == "isolate_subchat" and out.context_reason:
        rows.append((C_MUTED, "↳", out.context_reason, "/sub"))
    return rows


def _notice_line(rows: list[tuple[str, str, str, str]], width: int) -> str:
    """The first notice in full, the others whole while they fit, then `+N more` with their commands, so
    nothing that needs you is hidden."""
    def styled(row: tuple[str, str, str, str], detail: str) -> str:
        col, head, _, cmd = row
        return f"{col}{head}{RESET} {C_TEXT}{detail}{RESET}" + (f" {C_MUTED}· {cmd}{RESET}" if cmd else "")

    def rest(shown: int) -> str:
        cmds = " ".join(dict.fromkeys(r[3] for r in rows[shown:] if r[3])) or "/why"
        return f" {C_MUTED}· +{len(rows) - shown} more {cmds}{RESET}" if shown < len(rows) else ""

    details = [" ".join(d.split()) for _, _, d, _ in rows]
    for count in range(len(rows), 0, -1):
        line = f" {C_MUTED}·{RESET} ".join(styled(r, d) for r, d in zip(rows[:count], details)) + rest(count)
        if _vis_len(line) <= width:
            return line
    tail = rest(1)
    room = width - _vis_len(styled(rows[0], "")) - _vis_len(tail)
    return _fit(styled(rows[0], _fit_plain(details[0], max(8, room))) + tail, width)


def format_turn_footer(out: TurnOutcome, width: int | None = None,
                       prev: tuple[str, str, str] | None = None) -> str:
    """The end of a turn: a verdict line, a files line, and one notice line only when something needs you.

    Tokens, cache and the routing reason are in /why.
    """
    cols = min(width or shutil.get_terminal_size((100, 24)).columns, 110) - 1
    res = out.result
    chk = out.verdict.check
    if res.stopped_reason == "turn_cap":
        icon = f"{C_MUTED}⏸{RESET}"  # paused at the cap: cut off, not wrong
    elif out.verdict.status == "verified":
        icon = f"{C_OK}✓{RESET}"
    else:
        icon = f"{C_WARN}◐{RESET}" if out.verdict.status == "low" else f"{C_DANGER}✕{RESET}"
    moved = ""
    if out.escalated_from:
        moved += f" {C_WARN}(escalated from {out.escalated_from}){RESET}"
    elif out.triaged_local:
        moved += f" {C_MUTED}(local){RESET}"
    if prev and any(prev) and prev != (res.agent_name, out.model, out.effort):
        moved += f" {C_WARN}⇄ was {' · '.join(x for x in (lane_name(prev[0]), *prev[1:]) if x)}{RESET}"
    if _in_flow(out):
        lines = [_flow_line(out, icon, moved, cols)]
    else:
        checked = f"{C_TEXT} · {C_OK}check passed{RESET}" if chk is not None and chk.passed else ""
        lines = [_fit(f"{icon} {_who(out)}{checked}{moved}", cols)]
    files = diff_file_stats(res.diff) if res.diff.strip() else []
    if files:
        lines.append(_files_line(out, files, cols))
    notices = _notices(out, {p for p, _, _ in files})
    if notices:
        lines.append(_notice_line(notices, cols))
    return "\n".join(lines)
