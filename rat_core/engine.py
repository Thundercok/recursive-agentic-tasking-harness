"""Pure headless multi-agent engine: auto-triage, routing, chat health, handoff, execution."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Literal

from rat_core.adapters import get_adapter
from rat_core.adapters.base import AgentResult, Budget
from rat_core.config import RUNTIME_BINARIES, WakeupConfig, load_config
from rat_core.health import ChatHealth, ChatHealthLevel, evaluate_chat_health
from rat_core.token_diet import build_repo_radar, expand_surgical_attachments
from rat_core.warm_pool import WarmProcessPool
from rat_core.ledger import (
    SessionState,
    StateEvent,
    extract_diff_events,
    extract_ollama_events,
    render_state_block,
    replay_ledger,
)
from rat_core.runlog import RunLogEntry, append_entry
from rat_core.store import SessionTurn, WakeupState, WorkspaceStore, project_slug
from rat_core.verifier import VerificationReport, verify_result
from rat_core.permissions import parse_denials
from rat_core.vitals import estimate_tokens, is_correction
from rat_core.worktree import cleanup_worktree, create_worktree, diff_between, snapshot_tree

ChatHealthLevel = Literal["ok", "drifting", "rot"]
IntentKind = Literal["local", "repo"]

_SUB_BLOCKS = (" ", "▏", "▎", "▍", "▌", "▋", "▊", "▉", "█")
_DIFF_FILE_RE = re.compile(r"^(?:\+\+\+\s+b/|diff --git a/\S+\s+b/)(.+)$", re.MULTILINE)
_REPO_SIGNAL_RE = re.compile(
    r"(\.[a-z]{1,5}\b|/|\\|\b(?:git|commit|push|pull|diff|branch|merge|rebase|pytest|test|tests|"
    r"fix|bug|error|traceback|refactor|implement|edit|modify|create|delete|build|run|install|"
    r"deploy|script|function|class|module|file|folder|repo|code|patch|audit|benchmark|kaggle|"
    r"sửa|viết|chạy|tạo|xóa|kiểm tra|lỗi|cập nhật|đẩy|gộp|tối ưu|code)\b)",
    re.IGNORECASE,
)


def smooth_bar(remaining_pct: float, width: int = 10) -> str:
    """80-step sub-block progress bar (visibly moves on every ~1.25% change)."""
    clamped = max(0.0, min(100.0, remaining_pct))
    eighths = round((clamped / 100.0) * width * 8)
    full, rem = divmod(eighths, 8)
    if full >= width:
        return "█" * width
    if rem > 0:
        return ("█" * full) + _SUB_BLOCKS[rem] + ("░" * (width - full - 1))
    return ("█" * full) + ("░" * (width - full))


def diff_stats(diff_text: str) -> tuple[int, int, int]:
    """Return (files_changed, insertions, deletions) from a unified git diff."""
    files: set[str] = set()
    adds = dels = 0
    for ln in diff_text.splitlines():
        if ln.startswith("diff --git "):
            files.add(ln)
        elif ln.startswith("+") and not ln.startswith("+++"):
            adds += 1
        elif ln.startswith("-") and not ln.startswith("---"):
            dels += 1
    return len(files), adds, dels


_GREETING_RE = re.compile(
    r"^(?:hi|hello|hey|yo|sup|ping|thanks|thank\s+you|thx|xin\s+chào|chào(?:\s+bạn)?|cảm\s+ơn|cam\s+on)[!?.]*$",
    re.IGNORECASE,
)
_CONCEPT_QA_RE = re.compile(
    r"^(?:what\s+is|what\s+are|explain|how\s+does|how\s+do|why\s+does|difference\s+between|define|giải\s+thích)\b|"
    r"\b(?:là\s+gì|khác\s+nhau\s+thế\s+nào)\b",
    re.IGNORECASE,
)
_LIGHT_LOCAL_RE = re.compile(
    r"^(?:summarize|summarise|translate|rephrase|draft\s+(?:a\s+)?commit|commit\s+message|regex\s+for|tóm\s+tắt|dịch)\b",
    re.IGNORECASE,
)
_REPO_REF_RE = re.compile(
    r"\.[a-z]{1,5}\b|/|\\|`|\b(?:this|that|it|here|our|my|repo|repository|project|codebase|file|files|pytest|traceback)\b",
    re.IGNORECASE,
)


def classify_intent(prompt: str) -> IntentKind:
    """Return "local" for standalone general/concept questions, otherwise "repo".

    Action commands ("fix it", "run tests", "do that") and any repo/context references
    stay on the coding agent so conversation state and tools are never split.
    """
    text = prompt.strip()
    if not text:
        return "local"
    if _GREETING_RE.match(text):
        return "local"
    if "\n" in text or len(text) >= 240 or _REPO_REF_RE.search(text):
        return "repo"
    if _CONCEPT_QA_RE.search(text) or _LIGHT_LOCAL_RE.search(text):
        return "local"
    return "repo"


_AT_FILE_RE = re.compile(r"(?:^|\s)@([^\s]+)")
_ABS_PATH_RE = re.compile(r"(?:^|\s)(/(?:Users|tmp|var|opt|private)[^\s'\"]+)")


_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}


def expand_file_attachments(
    prompt: str,
    workdir: Path,
    max_bytes_per_file: int = 24_000,
    max_files: int = 4,
) -> tuple[str, list[tuple[Path, int, bool]]]:
    """Resolve `@rel/path[:start-end][#symbol]` or dragged `/abs/path` tokens."""
    res = expand_surgical_attachments(prompt, workdir, max_bytes_per_file=max_bytes_per_file, max_files=max_files)
    return res.expanded_prompt, res.attached


@dataclass(frozen=True)
class RuntimeStatus:
    name: str
    available: bool
    binary: str | None
    healthy: bool
    note: str
    d7_rem: float | None = None
    h5_rem: float | None = None
    quota_source: Literal["exact", "estimated", "unlimited", "none"] = "none"
    quota_age_seconds: int | None = None


@dataclass(frozen=True)
class RouteDecision:
    agent: str
    reason: str
    runtimes: tuple[RuntimeStatus, ...]
    triaged_local: bool = False


@dataclass(frozen=True)
class ChatHealth:
    level: ChatHealthLevel
    turns: int
    corrections: int
    recent_corrections: int
    verifier_flags: int
    last_tokens: int
    total_tokens: int
    token_cap: int
    remaining_tokens: int
    tokens_exact: bool
    reason: str

    @property
    def remaining_pct(self) -> float:
        return max(0.0, min(100.0, (self.remaining_tokens / max(1, self.token_cap)) * 100.0))

    def short_badge(self) -> str:
        glyph = {"ok": "●", "drifting": "◐", "rot": "✕"}[self.level]
        tilde = "" if self.tokens_exact else "~"
        rem_k = f"{tilde}{self.remaining_tokens // 1000}k left"
        used_k = f"{tilde}{self.last_tokens // 1000}k/{self.token_cap // 1000}k"
        fix_s = f" · fix {self.corrections}" if self.corrections > 0 else ""
        if self.level == "rot":
            return f"{glyph} {rem_k} ({used_k}){fix_s} · /handoff"
        if self.level == "drifting":
            return f"{glyph} {rem_k} ({used_k}){fix_s}"
        if self.last_tokens == 0:
            return f"{glyph} {self.token_cap // 1000}k cap"
        return f"{glyph} {rem_k} ({used_k}){fix_s}"


def format_age(seconds: int | None) -> str:
    if seconds is None or seconds < 0:
        return ""
    if seconds < 60:
        return "just now"
    if seconds < 3600:
        return f"{seconds // 60}m ago"
    if seconds < 86400:
        return f"{seconds // 3600}h ago"
    return f"{seconds // 86400}d ago"


@dataclass(frozen=True)
class TurnOutcome:
    task_id: str
    result: AgentResult
    verdict: VerificationReport
    raw_path: Path
    response_text: str
    triaged_local: bool = False
    epistemic_label: Literal["verified", "low", ""] = ""
    epistemic_note: str = ""
    escalated_from: str | None = None
    ledger_added: int = 0
    worktree_path: Path | None = None
    worktree_branch: str | None = None


# Prepended to every agent prompt. Override with WAKEUP_REPLY_STYLE (set it to "" to disable).
DEFAULT_REPLY_STYLE = (
    "Lead with the answer or outcome in 1-2 sentences. Then at most 5 short bullets. "
    "No preamble, no recap of every step. Skip narration between tool calls. "
    "Offer details instead of including them, unless asked."
)


def _denied_dicts(outcome: "TurnOutcome") -> list[dict]:
    return [{"action": d.action, "target": d.target, "rules": d.rules} for d in parse_denials(outcome.result.stdout or "")]


_UNCERTAINTY_RE = re.compile(
    r"\b(i'?m not sure|i am not sure|i cannot access|i don'?t have access|cannot see your files|"
    r"can'?t access local|please provide the file|without seeing the code|i may be wrong|"
    r"không chắc|không có quyền truy cập|không thể đọc file|bạn gửi file)\b",
    re.IGNORECASE,
)
_WORD_TOK_RE = re.compile(r"[a-zA-Z0-9_./-]{3,}")


def assess_local_confidence(
    prompt: str,
    response: str,
    other_responses: list[str] | None = None,
) -> tuple[Literal["verified", "low"], str]:
    """SLSC-style epistemic check on local Ollama output(s): returns ('verified'|'low', reason)."""
    text = (response or "").strip()
    if len(text) < 12:
        return "low", "empty/too-short local output"
    if _UNCERTAINTY_RE.search(text):
        return "low", "local agent signaled missing context/uncertainty"
    if other_responses:
        base_toks = set(_WORD_TOK_RE.findall(text.lower()))
        if not base_toks:
            return "low", "no substantive tokens"
        overlaps: list[float] = []
        for other in other_responses:
            ot = set(_WORD_TOK_RE.findall((other or "").lower()))
            union = base_toks | ot
            overlaps.append(len(base_toks & ot) / max(1, len(union)))
        avg_ov = sum(overlaps) / len(overlaps)
        if avg_ov < 0.28:
            return "low", f"local self-consistency low ({avg_ov:.0%} overlap)"
        return "verified", f"local consensus ({avg_ov:.0%} overlap)"
    return "verified", "local confident"


@dataclass(frozen=True)
class HandoffOutcome:
    new_chat_id: str
    summary: str
    tokens_before: int
    tokens_after: int
    used_ollama: bool
    ledger_events_carried: int = 0


def build_contextual_prompt(
    user_prompt: str,
    recent_turns: list[SessionTurn],
    max_chars: int = 2400,
    state_block: str = "",
) -> str:
    prefix_parts: list[str] = []
    if state_block.strip():
        prefix_parts.append(state_block.strip())

    if recent_turns:
        blocks: list[str] = []
        used = 0
        for t in reversed(recent_turns[-5:]):
            resp_snip = t.response.strip()
            if len(resp_snip) > 500:
                resp_snip = resp_snip[:500] + "..."
            chunk = f"User: {t.prompt.strip()}\nAssistant ({t.agent}): {resp_snip}"
            if used + len(chunk) > max_chars and blocks:
                break
            blocks.append(chunk)
            used += len(chunk)
        blocks.reverse()
        prefix_parts.append("Conversation context from earlier turns in this project:\n" + "\n\n".join(blocks))

    if not prefix_parts:
        return user_prompt
    return "\n\n".join(prefix_parts) + f"\n\nCurrent user request:\n{user_prompt}"


def score_candidate(outcome: TurnOutcome) -> tuple[int, int, int, float]:
    rank = {"verified": 2, "low": 1, "rejected": 0}.get(outcome.verdict.status, 0)
    return (
        rank,
        1 if outcome.result.exit_code == 0 else 0,
        -len(outcome.verdict.unsupported_claims),
        -outcome.result.wall_seconds,
    )


class WakeupEngine:
    """Single headless engine powering both `wakeup` CLI subcommands and 2-pane TUI."""

    def __init__(self, cfg: WakeupConfig | None = None, store: WorkspaceStore | None = None) -> None:
        self.cfg = cfg or load_config()
        self.store = store or WorkspaceStore(self.cfg)
        self.warm_pool = WarmProcessPool()

    # ── Runtime probing & routing ───────────────────────────────────────────

    def probe_runtimes(self) -> tuple[RuntimeStatus, ...]:
        import time

        h5_c, d7_c = self.store.read_claude_limits()
        agy_raw = self.store.read_agy_limits()
        now = int(time.time())
        claude_age: int | None = None
        if self.cfg.claude_limits_file.is_file():
            try:
                cd = json.loads(self.cfg.claude_limits_file.read_text(encoding="utf-8"))
                if isinstance(cd.get("updated_at"), int):
                    claude_age = max(0, now - int(cd["updated_at"]))
            except Exception:
                pass

        floor = self.cfg.quota_floor_pct
        out: list[RuntimeStatus] = []

        for name, bin_name in RUNTIME_BINARIES.items():
            path = shutil.which(bin_name)
            if not path:
                out.append(RuntimeStatus(name, False, None, False, "not installed"))
                continue

            healthy = True
            note = "ready"
            d7_rem: float | None = None
            h5_rem: float | None = None
            q_src: Literal["exact", "estimated", "unlimited", "none"] = "none"
            q_age: int | None = None

            if name in ("agy-claude", "agy-gemini", "agy-orch"):
                q_lane = "agy-gemini" if name == "agy-orch" else name
                d7_rem, h5_rem = self.store.effective_agy_quota(q_lane)
                if d7_rem is not None:
                    q_src = "estimated"
                    upd = (agy_raw.get(q_lane) or {}).get("updated_at")
                    if isinstance(upd, (int, float)):
                        q_age = max(0, now - int(upd))
                low: list[str] = []
                if d7_rem is not None and d7_rem <= 0.0:
                    healthy = False
                    cred = self.store.read_credits()
                    note = f"on credits (~{cred} left)" if cred is not None else "0% included -> burning credits"
                else:
                    if d7_rem is not None and d7_rem < floor:
                        healthy = False
                        low.append(f"7d ~{d7_rem:.0f}%")
                    if h5_rem is not None and h5_rem < floor:
                        healthy = False
                        low.append(f"5h ~{h5_rem:.0f}%")
                    if low:
                        note = "quota low (" + ", ".join(low) + ")"
                    elif d7_rem is not None:
                        note = f"7d ~{d7_rem:.0f}%" + (f" · 5h ~{h5_rem:.0f}%" if h5_rem is not None else "")
            elif name == "claude":
                d7_rem, h5_rem = d7_c, h5_c
                if d7_rem is not None or h5_rem is not None:
                    q_src = "exact"
                    q_age = claude_age
                low = []
                if d7_rem is not None and d7_rem < floor:
                    healthy = False
                    low.append(f"7d {d7_rem:.0f}%")
                if h5_rem is not None and h5_rem < floor:
                    healthy = False
                    low.append(f"5h {h5_rem:.0f}%")
                if low:
                    note = "quota low (" + ", ".join(low) + ")"
                elif d7_rem is not None or h5_rem is not None:
                    note = f"7d {d7_rem:.0f}% · 5h {h5_rem:.0f}%" if (d7_rem is not None and h5_rem is not None) else "ready"
            elif name == "gemini":
                if not os.environ.get("GEMINI_API_KEY"):
                    healthy = False
                    note = "needs GEMINI_API_KEY"
            elif name == "ollama":
                q_src = "unlimited"
                note = f"∞ local · 0 quota · {self.cfg.local_model}"

            out.append(RuntimeStatus(name, True, path, healthy, note, d7_rem=d7_rem, h5_rem=h5_rem, quota_source=q_src, quota_age_seconds=q_age))
        return tuple(out)

    def choose_agent(
        self,
        prompt: str = "",
        preferred: str | None = None,
        local_only: bool = False,
        runtimes: tuple[RuntimeStatus, ...] | None = None,
        allow_local_triage: bool = True,
    ) -> RouteDecision:
        probed = runtimes if runtimes is not None else self.probe_runtimes()
        by_name = {r.name: r for r in probed}
        agy_avail = any((by_name.get(k) and by_name[k].available) for k in ("agy-claude", "agy-gemini"))

        if preferred:
            aliases = {
                "agy": "agy-claude",
                "antigravity": "agy-claude",
                "orch": "agy-orch",
                "orchestrator": "agy-orch",
                "cheap": "agy-cheap",
                "claude_code": "claude",
                "local": "ollama",
            }
            key = aliases.get(preferred.strip().lower(), preferred.strip().lower())
            if key == "agy-cheap":
                if not agy_avail:
                    raise RuntimeError("Agent `agy-cheap` requires `agy` on PATH.")
                return RouteDecision(agent="agy-cheap", reason="pinned (cheap low-effort model)", runtimes=probed)
            st = by_name.get(key)
            if st is None:
                raise ValueError(f"Unknown agent `{preferred}` (known: {', '.join(by_name)}, agy-cheap)")
            if not st.available:
                raise RuntimeError(f"Agent `{key}` not found on PATH.")
            return RouteDecision(agent=key, reason=f"pinned ({st.note})", runtimes=probed)

        if local_only:
            st = by_name.get("ollama")
            if not st or not st.available:
                raise RuntimeError("`ollama` not found on PATH for --local.")
            return RouteDecision(agent="ollama", reason="forced --local (0 quota)", runtimes=probed, triaged_local=True)

        # Local-first: short general questions go to Ollama (0 quota); the shell may escalate if confidence is low.
        if prompt and self.cfg.auto_triage and allow_local_triage and classify_intent(prompt) == "local":
            st = by_name.get("ollama")
            if st and st.available:
                return RouteDecision("ollama", "local-first: short general question", probed, triaged_local=True)

        for name in self.cfg.default_order:
            st = by_name.get(name)
            if st and st.available and st.healthy:
                return RouteDecision(agent=name, reason=f"auto ({st.note})", runtimes=probed)

        for name in self.cfg.default_order:
            st = by_name.get(name)
            if st and st.available:
                return RouteDecision(agent=name, reason=f"fallback ({st.note})", runtimes=probed)

        raise RuntimeError("No supported agent CLI found on PATH.")

    # ── Chat Health & Zero-Quota Handoff ────────────────────────────────────

    def assess_chat_health(self, turns: list[SessionTurn], lane: str | None = None) -> ChatHealth:
        eff_lane = lane or (turns[-1].agent if turns else None)
        return evaluate_chat_health(turns, self.cfg.chat_cap_for(eff_lane))

    def trim_chat(self, project_dir: Path, chat_id: str, state: WakeupState) -> tuple[int, int]:
        """Drop hidden upstream tool sludge in-place while keeping the exact same chat_id."""
        proj = project_dir.resolve()
        turns = self.store.load_turns(proj, chat_id=chat_id)
        health = self.assess_chat_health(turns)
        tokens_before = health.last_tokens
        skey = f"{project_slug(proj)}:{chat_id}"
        self.warm_pool.close_session(skey)
        self.store.clear_conversation_ids_for_chat(proj, state, chat_id=chat_id)

        st_led = self.store.get_session_state(proj, chat_id=chat_id)
        summary_block = render_state_block(st_led, proj.name) or f"Trimmed {len(turns)} turns in {proj.name}."
        est_after = max(400, estimate_tokens(summary_block))
        self.store.append_turn(
            proj,
            SessionTurn.make(
                agent="trim",
                prompt="[TRIMMED: dropped hidden tool sludge in-place]",
                response=summary_block,
                verdict="verified",
                tokens=est_after,
            ),
            chat_id=chat_id,
        )
        saved = max(0, tokens_before - est_after)
        if saved > 0:
            self.store.record_diet_savings(state, "handoff_saved_tokens", saved)
        return tokens_before, est_after

    def run_handoff(
        self,
        project_dir: Path,
        old_chat_id: str,
        state: WakeupState,
        use_ollama: bool = True,
        timeout: float = 25.0,
    ) -> HandoffOutcome:
        turns = self.store.load_turns(project_dir, chat_id=old_chat_id)
        health = self.assess_chat_health(turns)
        tokens_before = max(health.last_tokens, sum(estimate_tokens(t.prompt) + estimate_tokens(t.response) for t in turns))

        files: list[str] = []
        seen_f: set[str] = set()
        for t in turns:
            for m in _DIFF_FILE_RE.finditer(t.diff or ""):
                p = m.group(1).strip()
                if p and p != "/dev/null" and p not in seen_f:
                    seen_f.add(p)
                    files.append(p)

        used_ollama = False
        summary = ""
        if turns and use_ollama and shutil.which("ollama"):
            snippets = [
                f"[{i}] User: {t.prompt.strip()[:220]}\nAgent ({t.agent}, {t.verdict}): {t.response.strip()[:260]}"
                for i, t in enumerate(turns[-10:], 1)
            ]
            prompt = (
                "Distill this coding session into a CLEAN, FACTUAL handoff for a fresh chat.\n"
                "STRICT RULES:\n"
                "- DROP failed attempts, apologies, dead ends, and user corrections.\n"
                "- Keep ONLY 4 short bullet lines: Goal, Confirmed State, Files, Next Step.\n"
                "- Max 120 words total. No preamble.\n\n"
                f"Project: {project_dir.name}\n"
                f"Diff files: {', '.join(files[:8]) if files else 'none'}\n\n"
                + "\n\n".join(snippets)
            )
            try:
                proc = subprocess.run(
                    ["ollama", "run", self.cfg.local_model, prompt],
                    stdin=subprocess.DEVNULL,
                    capture_output=True,
                    text=True,
                    timeout=timeout,
                    check=False,
                )
                if proc.returncode == 0 and len(proc.stdout.strip()) >= 20:
                    summary = proc.stdout.strip()
                    used_ollama = True
            except Exception:
                pass

        if not summary:
            goal = turns[0].prompt.strip().splitlines()[0][:140] if turns else "(none)"
            verified = [t for t in turns if t.verdict == "verified" and t.response.strip()]
            last_good = verified[-1].response.strip().splitlines()[0][:180] if verified else "(none)"
            summary = (
                f"Project: {project_dir.name}\n"
                f"Goal: {goal}\n"
                f"State: {last_good}\n"
                f"Files: {', '.join(files[:8]) if files else '(none)'}"
            )

        old_events = self.store.load_ledger(project_dir, chat_id=old_chat_id)
        for fp in files:
            if not any(e.type == "file_touched" and e.key == fp for e in old_events):
                old_events.append(StateEvent(turn=len(turns), type="file_touched", key=fp, value=fp, source="handoff"))
        replayed_state = replay_ledger(old_events)
        ledger_block = render_state_block(replayed_state, project_dir.name)
        if ledger_block:
            summary = f"{ledger_block}\n\n{summary}" if summary else ledger_block

        tokens_after = estimate_tokens(summary)
        old_title = self.store.get_chat_title(project_dir, old_chat_id)
        new_cid = self.store.create_chat(project_dir, state, title=f"handoff: {old_title[:24]}")
        if old_events:
            self.store.append_ledger_events(project_dir, old_events, chat_id=new_cid)
        self.store.append_turn(
            project_dir,
            SessionTurn.make(
                agent="handoff",
                prompt="[State Handoff from previous chat]",
                response=summary,
                verdict="verified",
                tokens=tokens_after,
            ),
            chat_id=new_cid,
        )
        return HandoffOutcome(new_cid, summary, tokens_before, tokens_after, used_ollama, len(old_events))

    # ── Task Execution (single turn & parallel race) ────────────────────────

    def _cheap_agy_model(self) -> str:
        """Pick the cheapest AGY model without accidentally burning AI Credits when included quota exists."""
        from rat_core.adapters import DEFAULT_AGY_CHEAP_CLAUDE_MODEL, DEFAULT_AGY_CHEAP_MODEL

        g_d7, _ = self.store.effective_agy_quota("agy-gemini")
        c_d7, _ = self.store.effective_agy_quota("agy-claude")
        if (g_d7 is not None and g_d7 <= 0) and (c_d7 is None or c_d7 >= self.cfg.quota_floor_pct):
            return DEFAULT_AGY_CHEAP_CLAUDE_MODEL
        return DEFAULT_AGY_CHEAP_MODEL

    def execute_once(
        self,
        agent: str,
        prompt: str,
        workdir: Path,
        budget: Budget | None = None,
        model: str | None = None,
        use_worktree: bool = True,
        keep_worktree: bool = False,
        conversation_id: str | None = None,
        triaged_local: bool = False,
        on_delta=None,
        base_ctx_tokens: int = 0,
        on_progress=None,
        effort: str | None = None,
        mode: str = "build",
        on_tool=None,
        on_step=None,
        cancel_event=None,
        lean_mode: bool = True,
        warm_key: str | None = None,
        diet_state: WakeupState | None = None,
    ) -> TurnOutcome:
        b = budget or Budget(max_steps=10, max_seconds=self.cfg.default_timeout, max_tokens=16000)
        task_id = f"heyrat-{agent}-{uuid.uuid4().hex[:6]}"
        is_git = (workdir / ".git").exists()
        wt = create_worktree(workdir, task_id) if (is_git and use_worktree) else None
        run_dir = wt.path if wt else workdir
        self.cfg.raw_dir.mkdir(parents=True, exist_ok=True)
        raw_out = self.cfg.raw_dir / f"{task_id}.json"
        preserved_wt = False

        try:
            eff_model = model or (
                self.cfg.local_model if agent == "ollama" else (self._cheap_agy_model() if agent == "agy-cheap" else None)
            )
            persist_claude = conversation_id == "__NEW__" or bool(conversation_id)
            eff_conv_id = None if conversation_id == "__NEW__" else conversation_id
            adp = get_adapter(
                agent,
                model=eff_model,
                conversation_id=eff_conv_id,
                effort=effort,
                mode=mode,
            )
            if agent in ("claude", "claude_code") and hasattr(adp, "persist_session"):
                adp.persist_session = persist_claude  # type: ignore[attr-defined]
            if hasattr(adp, "lean_mode"):
                adp.lean_mode = lean_mode  # type: ignore[attr-defined]

            if (
                warm_key
                and agent in ("agy", "agy-claude", "agy-gemini", "agy-orch", "agy-cheap")
                and getattr(adp, "binary", None) == "agy"
            ):
                res, cache_read_tok = self.warm_pool.run_turn(
                    skey=warm_key,
                    binary="agy",
                    agent_name=agent,
                    workdir=run_dir,
                    model=eff_model,
                    effort=effort,
                    mode=mode,
                    lean_mode=lean_mode,
                    conversation_id=eff_conv_id,
                    prompt=prompt,
                    budget=b,
                    on_delta=on_delta,
                    base_ctx_tokens=base_ctx_tokens,
                    on_progress=on_progress,
                    on_tool=on_tool,
                    on_step=on_step,
                    cancel_event=cancel_event,
                )
                if cache_read_tok > 0:
                    self.store.record_diet_savings(diet_state or self.store.load_state(), "cache_read_tokens", cache_read_tok)
            elif (on_delta is not None or on_tool is not None or on_step is not None) and agent in ("agy", "agy-claude", "agy-gemini", "agy-orch", "agy-cheap", "claude", "claude_code"):
                res = adp.run(
                    prompt,
                    run_dir,
                    b,
                    on_delta=on_delta,
                    base_ctx_tokens=base_ctx_tokens,
                    on_progress=on_progress,
                    on_tool=on_tool,
                    on_step=on_step,
                    cancel_event=cancel_event,
                )  # type: ignore[call-arg]
            elif on_delta is not None and agent == "ollama":
                res = adp.run(prompt, run_dir, b, on_delta=on_delta, cancel_event=cancel_event)  # type: ignore[call-arg]
            elif cancel_event is not None and agent in ("agy", "agy-claude", "agy-gemini", "agy-cheap", "claude", "claude_code", "ollama"):
                res = adp.run(prompt, run_dir, b, cancel_event=cancel_event)  # type: ignore[call-arg]
            else:
                res = adp.run(prompt, run_dir, b)
            verdict = verify_result(res)
            resp_text = (
                res.response_text
                if res.response_text
                else ("\n".join(res.reported_claims) if res.reported_claims else res.stdout.strip())
            )

            raw_out.write_text(
                json.dumps(
                    {
                        "task_id": task_id,
                        "agent": res.agent_name,
                        "version": res.agent_version,
                        "workdir": str(workdir),
                        "task": prompt,
                        "exit_code": res.exit_code,
                        "stdout": res.stdout,
                        "stderr": res.stderr,
                        "diff": res.diff,
                        "verdict": verdict.status,
                        "unsupported_claims": verdict.unsupported_claims,
                    },
                    indent=2,
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            append_entry(
                self.cfg.runlog_file,
                RunLogEntry(
                    task_id=task_id,
                    agent=res.agent_name,
                    version=res.agent_version,
                    budget={"max_steps": b.max_steps, "max_seconds": b.max_seconds, "max_tokens": b.max_tokens},
                    tokens=res.tokens,
                    seconds=res.wall_seconds,
                    verdict=verdict.status,
                    raw_log_paths=[str(raw_out)],
                ),
            )
            billable = res.uncached_tokens if res.uncached_tokens is not None else res.tokens
            if billable == 0 and res.cache_read_tokens > 0:
                billable = max(1, res.cache_read_tokens // 10)
            if agent in ("agy-claude", "agy-gemini") and billable:
                self.store.record_agy_usage(agent, billable)
            elif agent == "agy-orch" and billable:
                self.store.record_agy_usage("agy-gemini", billable)
            elif agent == "agy-cheap" and billable:
                lane_key = "agy-claude" if (eff_model or "").startswith("claude") else "agy-gemini"
                self.store.record_agy_usage(lane_key, billable)

            # Never silently discard generated changes in an isolated worktree.
            if wt is not None and (keep_worktree or bool(res.diff.strip())):
                preserved_wt = True

            return TurnOutcome(
                task_id,
                res,
                verdict,
                raw_out,
                resp_text,
                triaged_local=triaged_local,
                worktree_path=wt.path if preserved_wt else None,
                worktree_branch=wt.branch if preserved_wt else None,
            )
        finally:
            if wt is not None and not preserved_wt:
                cleanup_worktree(wt)

    def execute_chat_turn(
        self,
        prompt: str,
        workdir: Path,
        chat_id: str,
        state: WakeupState,
        pinned_agent: str | None = None,
        model: str | None = None,
        effort: str | None = None,
        mode: str = "build",
        on_delta=None,
        on_progress=None,
        auto_escalate: bool = True,
        extract_state: bool = True,
        use_worktree: bool = False,
        on_tool=None,
        on_step=None,
        cancel_event=None,
    ) -> TurnOutcome:
        all_turns = self.store.load_turns(workdir, chat_id=chat_id)
        recent_turns = all_turns[-5:]
        has_cloud_thread = any(t.agent not in ("ollama", "handoff") for t in recent_turns)
        decision = self.choose_agent(
            prompt=prompt,
            preferred=pinned_agent,
            allow_local_triage=not has_cloud_thread,
        )
        agent = decision.agent
        is_stateful = agent.startswith("agy") or agent in ("claude", "claude_code")
        conv_id = self.store.get_conversation_id(workdir, agent, state, chat_id=chat_id) if is_stateful else None
        base_ctx = self.assess_chat_health(recent_turns, lane=agent).last_tokens
        session_state = self.store.get_session_state(workdir, chat_id=chat_id)
        state_block = render_state_block(session_state, workdir.name)
        if conv_id:
            synced_n = self.store.get_synced_turn_count(workdir, agent, state, chat_id=chat_id)
            if synced_n < len(all_turns):
                missed = all_turns[synced_n:]
                m_blocks: list[str] = []
                used_c = 0
                for mt in missed[-4:]:
                    snip = mt.response.strip()
                    if len(snip) > 360:
                        snip = snip[:360] + "..."
                    chunk = f"User: {mt.prompt.strip()}\nAssistant ({mt.agent}): {snip}"
                    if used_c + len(chunk) > 1600 and m_blocks:
                        break
                    m_blocks.append(chunk)
                    used_c += len(chunk)
                full_prompt = (
                    "[MISSED TURNS FROM OTHER AGENTS]\n"
                    + "\n\n".join(m_blocks)
                    + f"\n[/MISSED TURNS]\n\nCurrent user request:\n{prompt}"
                )
            else:
                full_prompt = prompt
        else:
            full_prompt = build_contextual_prompt(prompt, recent_turns, state_block=state_block)
        if mode == "plan":
            full_prompt = f"[MODE: PLAN — Read-only planning mode. Analyze and propose a concrete step-by-step plan. Do NOT modify files.]\n\n{full_prompt}"
        elif mode == "ask":
            full_prompt = f"[MODE: ASK — Read-only Q&A mode. Answer concisely with file references. Do NOT modify files.]\n\n{full_prompt}"
        elif mode == "architect":
            full_prompt = f"[MODE: ARCHITECT — Read-only architecture mode. Focus on system design, interfaces, and trade-offs. Switch to build mode when ready to edit.]\n\n{full_prompt}"
        reply_style = os.environ.get("WAKEUP_REPLY_STYLE", DEFAULT_REPLY_STYLE).strip()
        if reply_style:
            full_prompt = f"[REPLY STYLE: {reply_style}]\n\n{full_prompt}"

        radar_saved = 0
        if getattr(state, "assist_mode", True) and os.environ.get("WAKEUP_NO_ASSIST") != "1" and agent != "ollama":
            radar_block, _r_hits, radar_saved = build_repo_radar(prompt, workdir, recent_turns)
            if radar_block:
                full_prompt = f"{full_prompt}\n\n{radar_block}"

        eff_conv_arg = conv_id if conv_id else ("__NEW__" if agent in ("claude", "claude_code") else None)
        snapshot_before = snapshot_tree(workdir)
        outcome = self.execute_once(
            agent=agent,
            prompt=full_prompt,
            workdir=workdir,
            model=model,
            use_worktree=use_worktree,
            conversation_id=eff_conv_arg,
            triaged_local=decision.triaged_local,
            on_delta=on_delta,
            base_ctx_tokens=base_ctx,
            on_progress=on_progress,
            effort=effort,
            mode=mode,
            on_tool=on_tool,
            on_step=on_step,
            cancel_event=cancel_event,
            lean_mode=getattr(state, "lean_mode", True),
            warm_key=f"{project_slug(workdir.resolve())}:{chat_id}" if not use_worktree else None,
            diet_state=state,
        )

        cancelled = bool(cancel_event is not None and cancel_event.is_set())
        ep_label: Literal["verified", "low", ""] = ""
        ep_note = ""
        escalated_from: str | None = None

        if not cancelled and decision.triaged_local and agent == "ollama":
            ep_label, ep_note = assess_local_confidence(prompt, outcome.response_text)
            if ep_label == "low" and auto_escalate:
                try:
                    cloud_dec = self.choose_agent(prompt=prompt, preferred=None, allow_local_triage=False)
                except (RuntimeError, ValueError) as exc:
                    cloud_dec = None
                    ep_note = f"{ep_note}; escalation unavailable: {exc}"
                if cloud_dec is not None and cloud_dec.agent == "ollama":
                    cloud_dec = None
                    ep_note = f"{ep_note}; escalation unavailable: no cloud agent"
                if cloud_dec is not None:
                    c_agent = cloud_dec.agent
                    c_conv = self.store.get_conversation_id(workdir, c_agent, state, chat_id=chat_id) if c_agent.startswith("agy") else None
                    c_prompt = prompt if c_conv else build_contextual_prompt(prompt, recent_turns, state_block=state_block)
                    try:
                        cloud_outcome = self.execute_once(
                            agent=c_agent,
                            prompt=c_prompt,
                            workdir=workdir,
                            use_worktree=False,
                            conversation_id=c_conv,
                            triaged_local=False,
                            on_delta=on_delta,
                            effort=effort,
                            mode=mode,
                            on_tool=on_tool,
                            cancel_event=cancel_event,
                        )
                    except Exception as exc:  # keep the local result; report the failure
                        cloud_outcome = None
                        ep_note = f"{ep_note}; escalation to {c_agent} failed: {exc}"
                    if cloud_outcome is not None and cloud_outcome.result.exit_code == 0:
                        outcome = cloud_outcome
                        agent = c_agent
                        escalated_from = "ollama"
                        ep_label = ""  # cloud answer is not independently verified
                        ep_note = f"auto-escalated from local ({ep_note})"
                    elif cloud_outcome is not None:
                        ep_note = f"{ep_note}; escalation to {c_agent} failed (exit {cloud_outcome.result.exit_code})"

        # Task-scoped diff: only what this turn changed, so /undo never touches earlier edits.
        snapshot_after = snapshot_tree(workdir)
        if snapshot_before and snapshot_after:
            turn_diff = diff_between(workdir, snapshot_before, snapshot_after)
            outcome = replace(outcome, result=replace(outcome.result, diff=turn_diff))

        if outcome.result.conversation_id and (agent.startswith("agy") or agent in ("claude", "claude_code")):
            self.store.set_conversation_id(workdir, agent, outcome.result.conversation_id, state, chat_id=chat_id)
        if not cancelled and is_stateful:
            self.store.set_synced_turn_count(workdir, agent, len(all_turns) + 1, state, chat_id=chat_id)
        if not cancelled and getattr(state, "lean_mode", True) and not conv_id and is_stateful:
            self.store.record_diet_savings(state, "lean_saved_tokens", 12_000)
        if not cancelled and radar_saved > 0:
            self.store.record_diet_savings(state, "radar_saved_tokens", radar_saved)

        if cancelled:
            if outcome.result.diff.strip():
                self.store.append_turn(
                    workdir,
                    SessionTurn.make(
                        agent=outcome.result.agent_name,
                        prompt=prompt,
                        response=outcome.response_text or "(cancelled)",
                        verdict="cancelled",
                        diff=outcome.result.diff,
                        tokens=outcome.result.tokens,
                        denied=_denied_dicts(outcome),
                    ),
                    chat_id=chat_id,
                )
            return outcome

        self.store.append_turn(
            workdir,
            SessionTurn.make(
                agent=outcome.result.agent_name,
                prompt=prompt,
                response=outcome.response_text,
                verdict=outcome.verdict.status,
                diff=outcome.result.diff,
                tokens=outcome.result.tokens,
                cache_read_tokens=outcome.result.cache_read_tokens or None,
                unsupported_claims=outcome.verdict.unsupported_claims,
                denied=_denied_dicts(outcome),
            ),
            chat_id=chat_id,
        )
        self.store.set_active_chat(workdir, chat_id, state)

        # Deterministic SLSC ledger update (diff files always immediate; Ollama extraction optional & non-blocking)
        turn_num = len(self.store.load_turns(workdir, chat_id=chat_id))
        diff_evs = extract_diff_events(outcome.result.diff or "", turn=turn_num)
        if diff_evs:
            self.store.append_ledger_events(workdir, diff_evs, chat_id=chat_id)

        if extract_state and outcome.result.exit_code == 0 and shutil.which("ollama"):
            import threading

            def _bg_extract() -> None:
                evs = extract_ollama_events(prompt, outcome.response_text, turn=turn_num, local_model=self.cfg.local_model)
                if evs:
                    self.store.append_ledger_events(workdir, evs, chat_id=chat_id)

            threading.Thread(target=_bg_extract, daemon=True).start()

        return TurnOutcome(
            task_id=outcome.task_id,
            result=outcome.result,
            verdict=outcome.verdict,
            raw_path=outcome.raw_path,
            response_text=outcome.response_text,
            triaged_local=outcome.triaged_local,
            epistemic_label=ep_label,
            epistemic_note=ep_note,
            escalated_from=escalated_from,
            ledger_added=len(diff_evs),
        )

    def execute_slsc_verify(
        self,
        prompt: str,
        workdir: Path,
        k: int = 3,
    ) -> tuple[str, Literal["verified", "low"], str, list[str]]:
        """Run k local Ollama samples and score SLSC self-consistency ('verified' vs 'low')."""
        b = Budget(max_steps=4, max_seconds=45, max_tokens=2048)
        adp = get_adapter("ollama", model=self.cfg.local_model)
        samples: list[str] = []
        for _ in range(max(2, k)):
            res = adp.run(prompt, workdir, b)
            samples.append(res.stdout.strip())
        ep_label, ep_note = assess_local_confidence(prompt, samples[0], other_responses=samples[1:])
        return samples[0], ep_label, ep_note, samples

    def execute_race(
        self,
        agents: list[str],
        prompt: str,
        workdir: Path,
        budget: Budget | None = None,
    ) -> tuple[list[TurnOutcome], TurnOutcome]:
        with ThreadPoolExecutor(max_workers=len(agents)) as pool:
            futs = [
                pool.submit(self.execute_once, ag, prompt, workdir, budget, None, True, False, None, False)
                for ag in agents
            ]
            outcomes = [f.result() for f in futs]
        winner = max(outcomes, key=score_candidate)
        for o in outcomes:
            if o is not winner and o.worktree_path is not None and o.worktree_branch is not None:
                from rat_core.worktree import TaskWorktree

                cleanup_worktree(TaskWorktree(workdir, o.worktree_path, o.worktree_branch))
        return outcomes, winner
