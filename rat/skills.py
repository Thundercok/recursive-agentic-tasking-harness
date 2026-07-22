"""Reusable skills learned strictly from verified tool traces.

Only runs with `verdict == "verified"` and at least one successful tool trace
step can create or reinforce a skill. File bodies from `write_file`/`edit_file`
are never persisted — only tool names, target paths, line counts, and clipped
command/search hints.
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from rat.config import WakeupConfig, load_config
from rat.jsonio import atomic_write_json, file_lock

_WORD_RE = re.compile(r"[a-z0-9_./-]{2,}")
_STOPWORDS = frozenset({
    "the", "and", "for", "with", "that", "this", "from", "into", "your",
    "have", "will", "not", "but", "are", "was", "were", "can", "all",
    "run", "use", "get", "set", "add", "fix", "make", "need", "want",
    "please", "help", "just", "now", "then", "than", "when", "what",
    "how", "why", "where", "which", "does", "did", "done", "file",
})


@dataclass(frozen=True)
class SkillStep:
    tool: str
    args_hint: dict[str, Any] = field(default_factory=dict)
    ok: bool = True


@dataclass
class Skill:
    skill_id: str
    title: str
    keywords: list[str]
    steps: list[SkillStep]
    source_agent: str = ""
    uses: int = 0
    verified_count: int = 1
    created_at: str = ""
    updated_at: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "skill_id": self.skill_id,
            "title": self.title,
            "keywords": list(self.keywords),
            "steps": [asdict(s) for s in self.steps],
            "source_agent": self.source_agent,
            "uses": self.uses,
            "verified_count": self.verified_count,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Skill:
        steps = [
            SkillStep(
                tool=str(s.get("tool", "")),
                args_hint=dict(s.get("args_hint") or {}),
                ok=bool(s.get("ok", True)),
            )
            for s in (data.get("steps") or [])
            if isinstance(s, dict) and s.get("tool")
        ]
        return cls(
            skill_id=str(data.get("skill_id", "")),
            title=str(data.get("title", "")),
            keywords=[str(k) for k in (data.get("keywords") or []) if str(k).strip()],
            steps=steps,
            source_agent=str(data.get("source_agent", "")),
            uses=int(data.get("uses", 0)),
            verified_count=max(1, int(data.get("verified_count", 1))),
            created_at=str(data.get("created_at", "")),
            updated_at=str(data.get("updated_at", "")),
        )


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _clip(text: str, limit: int = 160) -> str:
    clean = " ".join(str(text or "").split())
    return clean if len(clean) <= limit else clean[: limit - 3] + "..."


def _tokenize(text: str) -> set[str]:
    tokens = set()
    for raw in _WORD_RE.findall(str(text or "").lower()):
        tok = raw.strip(".,:/-_")
        if len(tok) >= 2 and tok not in _STOPWORDS:
            tokens.add(tok)
    return tokens


def _sanitize_args(tool: str, args: dict[str, Any]) -> dict[str, Any]:
    """Keep compact, reusable hints without persisting full file contents."""
    safe: dict[str, Any] = {}
    if not isinstance(args, dict):
        return safe
    norm_tool = tool.lower()
    if norm_tool in ("write_file", "write"):
        path_val = args.get("path") or args.get("file_path") or args.get("Path")
        if path_val:
            safe["path"] = _clip(str(path_val), 120)
        if "content" in args:
            safe["lines"] = str(args["content"]).count("\n") + 1
    elif norm_tool in ("edit_file", "edit"):
        path_val = args.get("path") or args.get("file_path") or args.get("Path")
        if path_val:
            safe["path"] = _clip(str(path_val), 120)
        old_val = args.get("old_text") if "old_text" in args else args.get("old_string")
        new_val = args.get("new_text") if "new_text" in args else args.get("new_string")
        if old_val is not None:
            safe["old_lines"] = str(old_val).count("\n") + 1
        if new_val is not None:
            safe["new_lines"] = str(new_val).count("\n") + 1
    elif norm_tool in ("read_file", "read"):
        path_val = args.get("path") or args.get("file_path") or args.get("Path")
        if path_val:
            safe["path"] = _clip(str(path_val), 120)
        for k in ("start_line", "end_line"):
            if k in args and args[k] is not None:
                safe[k] = args[k]
    elif norm_tool in ("run_command", "bash"):
        cmd_val = args.get("cmd") or args.get("command") or args.get("CommandLine")
        if cmd_val:
            safe["cmd"] = _clip(str(cmd_val), 160)
    elif norm_tool in ("search", "grep"):
        if "pattern" in args:
            safe["pattern"] = _clip(str(args["pattern"]), 100)
        if "glob" in args:
            safe["glob"] = _clip(str(args["glob"]), 60)
    else:
        for k, v in list(args.items())[:5]:
            if isinstance(v, (int, float, bool)):
                safe[k] = v
            elif isinstance(v, str):
                safe[k] = _clip(v, 80)
    return safe


def extract_stream_tool_trace(stdout: str, *, limit: int = 30) -> list[dict[str, Any]]:
    """Extract normalized tool trace entries from AGY or Claude stream-JSON stdout."""
    trace: list[dict[str, Any]] = []
    by_use_id: dict[str, dict[str, Any]] = {}
    for ln in str(stdout or "").splitlines():
        s = ln.strip()
        if not s.startswith("{"):
            continue
        try:
            ev = json.loads(s)
        except json.JSONDecodeError:
            continue
        if not isinstance(ev, dict):
            continue
        # Claude assistant tool_use
        if ev.get("type") == "assistant":
            msg = ev.get("message") or {}
            content = msg.get("content") if isinstance(msg, dict) else None
            if isinstance(content, list):
                for blk in content:
                    if isinstance(blk, dict) and blk.get("type") == "tool_use":
                        name = str(blk.get("name") or "").strip()
                        if not name:
                            continue
                        inp = blk.get("input")
                        entry: dict[str, Any] = {
                            "step": len(trace) + 1,
                            "name": name,
                            "arguments": dict(inp) if isinstance(inp, dict) else {},
                            "ok": True,
                        }
                        trace.append(entry)
                        use_id = str(blk.get("id") or "")
                        if use_id:
                            by_use_id[use_id] = entry
                        if len(trace) >= limit:
                            return trace
        # Claude user tool_result (retroactively mark errored calls ok=False)
        elif ev.get("type") == "user":
            msg = ev.get("message") or {}
            content = msg.get("content") if isinstance(msg, dict) else None
            if isinstance(content, list):
                for blk in content:
                    if isinstance(blk, dict) and blk.get("type") == "tool_result":
                        use_id = str(blk.get("tool_use_id") or "")
                        if use_id in by_use_id and blk.get("is_error"):
                            by_use_id[use_id]["ok"] = False
        # AGY step_update
        su = ev.get("step_update")
        if isinstance(su, dict):
            st_type = str(su.get("step_type") or "")
            if st_type in ("", "agent_response", "thought"):
                continue
            state = str(su.get("state") or "").upper()
            if state in ("RUNNING", "PENDING"):
                continue
            name = str(su.get("tool_name") or st_type).strip()
            ti = su.get("tool_info")
            params: dict[str, Any] = {}
            if isinstance(ti, dict):
                if isinstance(ti.get("parameters"), dict):
                    params = dict(ti["parameters"])
                else:
                    for k in ("command", "CommandLine", "path", "Path", "toolSummary"):
                        if k in ti:
                            params[k] = ti[k]
            trace.append({
                "step": len(trace) + 1,
                "name": name,
                "arguments": params,
                "ok": state not in ("ERROR", "FAILED", "CANCELLED"),
            })
            if len(trace) >= limit:
                return trace
    return trace


def _signature(steps: list[SkillStep]) -> str:
    payload = [
        {"tool": s.tool, "path": s.args_hint.get("path", ""), "cmd": s.args_hint.get("cmd", "")}
        for s in steps
    ]
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True).encode("utf-8")).hexdigest()
    return digest[:12]


def _entry_fields(entry: Any) -> tuple[str, dict[str, Any], bool]:
    if isinstance(entry, dict):
        return (
            str(entry.get("name") or entry.get("tool") or ""),
            dict(entry.get("arguments") or entry.get("args_hint") or {}),
            bool(entry.get("ok", False)),
        )
    return (
        str(getattr(entry, "name", "") or getattr(entry, "tool", "")),
        dict(getattr(entry, "arguments", None) or getattr(entry, "args_hint", None) or {}),
        bool(getattr(entry, "ok", False)),
    )


# Prompts RAT writes itself (ladder continue/escalate, job notices) or that name no procedure (acks, bare pastes,
# questions): a trace under them is not a reusable skill. Dec 2026: "Continue the same task..." x15, "OK", "go".
_AUTO_PROMPT_RE = re.compile(
    r"^\s*(?:Continue the same task from where you stopped|\[JOB [0-9a-f]+ finished|<pasted id=[0-9a-f]+>\s*$)"
    r"|\[Escalated from [^\]]*\]",
    re.IGNORECASE | re.MULTILINE,
)
_ACK_WORDS = frozenset({"ok", "okay", "k", "go", "yes", "y", "no", "n", "sure", "yep", "yeah", "aight", "continue",
                        "thanks", "thx", "done", "next", "proceed", "do", "it", "that", "this", "please", "pls"})


def is_skill_prompt(prompt: str) -> bool:
    """True when `prompt` asks for a task whose tool steps are worth reusing: not RAT's own follow-up prompts, not an
    ack ("OK", "go"), a bare paste or a question."""
    text = str(prompt or "").strip()
    if not text or _AUTO_PROMPT_RE.search(text):
        return False
    first = next((ln.strip() for ln in text.splitlines() if ln.strip()), "")
    if first.endswith("?"):
        return False
    words = [w for w in re.findall(r"[^\W\d_]+", first.lower()) if w not in _ACK_WORDS]
    return len(words) >= 2


def skills_path_for(workdir: Path, cfg: WakeupConfig | None = None) -> Path:
    c = cfg or load_config()
    resolved = str(workdir.resolve())
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", workdir.name or "project").strip("-").lower() or "project"
    h = hashlib.sha256(resolved.encode("utf-8")).hexdigest()[:8]
    return c.state_dir / "skills" / f"{slug}-{h}.json"


def extract_skill(
    prompt: str,
    trace: list[Any],
    *,
    verdict: str,
    agent: str = "",
    max_steps: int = 12,
) -> Skill | None:
    """Build a Skill from a verified run's successful tool trace steps, or None if ineligible."""
    if verdict != "verified" or not trace or not is_skill_prompt(prompt):
        return None
    steps: list[SkillStep] = []
    kw: set[str] = _tokenize(prompt)
    for entry in trace:
        tool, args, ok = _entry_fields(entry)
        if not ok or not tool:
            continue
        safe = _sanitize_args(tool, args)
        steps.append(SkillStep(tool=tool, args_hint=safe, ok=True))
        for val in safe.values():
            if isinstance(val, str):
                kw.update(_tokenize(val))
        if len(steps) >= max_steps:
            break
    if not steps:
        return None
    first_line = next((ln.strip() for ln in str(prompt or "").splitlines() if ln.strip()), "")
    title = _clip(first_line or f"{steps[0].tool} workflow", 80)
    now = _now_iso()
    return Skill(
        skill_id=_signature(steps),
        title=title,
        keywords=sorted(kw)[:32],
        steps=steps,
        source_agent=agent,
        uses=0,
        verified_count=1,
        created_at=now,
        updated_at=now,
    )


def load_skills(path: Path) -> list[Skill]:
    if not path.is_file():
        return []
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    items = raw if isinstance(raw, list) else raw.get("skills", []) if isinstance(raw, dict) else []
    return [Skill.from_dict(x) for x in items if isinstance(x, dict) and x.get("skill_id")]


def save_skill(path: Path, skill: Skill, *, max_skills: int = 100) -> Skill:
    """Persist or reinforce a skill atomically under a file lock."""
    path.parent.mkdir(parents=True, exist_ok=True)
    lock_path = path.with_suffix(".lock")
    with file_lock(lock_path):
        existing = load_skills(path)
        by_id = {s.skill_id: s for s in existing}
        if skill.skill_id in by_id:
            prev = by_id[skill.skill_id]
            merged_kw = sorted(set(prev.keywords) | set(skill.keywords))[:40]
            updated = Skill(
                skill_id=prev.skill_id,
                title=prev.title or skill.title,
                keywords=merged_kw,
                steps=skill.steps or prev.steps,
                source_agent=skill.source_agent or prev.source_agent,
                uses=prev.uses,
                verified_count=prev.verified_count + 1,
                created_at=prev.created_at or skill.created_at,
                updated_at=_now_iso(),
            )
            by_id[skill.skill_id] = updated
            saved = updated
        else:
            by_id[skill.skill_id] = skill
            saved = skill
        ordered = sorted(
            by_id.values(),
            key=lambda s: (s.verified_count, s.updated_at),
            reverse=True,
        )[:max_skills]
        atomic_write_json(path, {"skills": [s.to_dict() for s in ordered]})
        return saved


def clear_skills(path: Path) -> int:
    """Remove all stored skills at `path`. Returns how many were deleted."""
    if not path.is_file():
        return 0
    lock_path = path.with_suffix(".lock")
    with file_lock(lock_path):
        existing = load_skills(path)
        count = len(existing)
        atomic_write_json(path, {"skills": []})
        return count


def delete_skill(path: Path, ref: str) -> Skill | None:
    """Delete one skill by 1-based index, exact skill_id, or unique skill_id prefix."""
    key = str(ref or "").strip()
    if not key or not path.is_file():
        return None
    lock_path = path.with_suffix(".lock")
    with file_lock(lock_path):
        existing = load_skills(path)
        target: Skill | None = None
        if key.isdigit():
            idx = int(key) - 1
            if 0 <= idx < len(existing):
                target = existing[idx]
        else:
            exact = [s for s in existing if s.skill_id == key]
            matches = exact or [s for s in existing if s.skill_id.startswith(key)]
            if len(matches) == 1:
                target = matches[0]
        if target is None:
            return None
        remaining = [s for s in existing if s.skill_id != target.skill_id]
        atomic_write_json(path, {"skills": [s.to_dict() for s in remaining]})
        return target


def record_verified_skill(
    workdir: Path,
    prompt: str,
    trace: list[Any],
    *,
    verdict: str,
    agent: str = "",
    cfg: WakeupConfig | None = None,
) -> Skill | None:
    """Extract and store a skill when the turn is verified with real tool evidence."""
    skill = extract_skill(prompt, trace, verdict=verdict, agent=agent)
    if skill is None:
        return None
    return save_skill(skills_path_for(workdir, cfg=cfg), skill)


def match_skills(
    prompt: str,
    path: Path,
    *,
    limit: int = 3,
    min_score: float = 0.2,
) -> list[Skill]:
    """Return top matching verified skills ranked by token overlap and verification count."""
    query = _tokenize(prompt)
    if not query:
        return []
    scored: list[tuple[float, Skill]] = []
    for skill in load_skills(path):
        if not is_skill_prompt(skill.title):  # stored before the filter existed
            continue
        hay = set(skill.keywords) | _tokenize(skill.title)
        if not hay:
            continue
        overlap = len(query & hay) / max(1, len(query))
        if overlap < min_score:
            continue
        boost = min(0.25, 0.05 * max(0, skill.verified_count - 1))
        scored.append((overlap + boost, skill))
    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [s for _, s in scored[:limit]]


def format_skills_block(skills: list[Skill]) -> str:
    """Format matched skills into a compact prompt block."""
    if not skills:
        return ""
    lines = ["[VERIFIED SKILLS — reuse steps if relevant]"]
    for s in skills:
        step_parts: list[str] = []
        for st in s.steps[:6]:
            target = st.args_hint.get("path") or st.args_hint.get("cmd") or st.args_hint.get("pattern") or ""
            step_parts.append(f"{st.tool}({target})" if target else st.tool)
        arrow = " -> ".join(step_parts)
        lines.append(f"- {s.title} (x{s.verified_count}): {arrow}")
    return "\n".join(lines)
