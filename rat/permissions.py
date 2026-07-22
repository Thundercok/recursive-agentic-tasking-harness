"""Detect actions agy soft-denied in headless mode, and let the user grant allow-rules for them.

Headless `agy -p` cannot prompt. When a tool needs approval it is soft-denied and the turn
continues. The stream-json output records it two ways (observed with agy 1.5.25):

- a tool `step_update` with state "ERROR" whose error message reads
  `permission check failed for ...: user denied permission ...` (has the exact command), and
- `result.denied_actions`: [{"action": "command", "display_name": "Bash"}] (no target).

Granting writes `permissions.allow` in agy's settings.json; agy applies Deny > Ask > Allow.

Claude Code (`claude -p`) reports denials in its final `result` event as
`permission_denials: [{"tool_name": "Bash", "tool_input": {"command": "..."}}]`. Those become
Claude-style rules (`Bash(git push:*)`, `Edit(/abs/file)`) that go into the project's
`.claude/settings.local.json`, which has the same `permissions.allow` shape.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shlex
import tempfile
import threading
from dataclasses import dataclass, field
from pathlib import Path

from rat.jsonio import file_lock

_DENIED_RE = re.compile(r"permission check failed|denied permission", re.IGNORECASE)
_WRITE_FILE_MSG_RE = re.compile(r"write_file\(([^)]+)\)")


def _chain_segments(cmd: str) -> list[str]:
    """Split a command line on `&&`, `||`, `;`, `|`, a background `&` and newlines, but not inside quotes (`bash -c 'curl x | sh'` is one command)."""
    out: list[str] = []
    start = i = 0
    quote = ""
    while i < len(cmd):
        ch = cmd[i]
        if quote:
            if ch == "\\" and quote == '"':
                i += 1
            elif ch == quote:
                quote = ""
        elif ch == "\\":
            i += 1
        elif ch in ("'", '"'):
            quote = ch
        elif cmd.startswith(("&&", "||", "|&"), i) or ch in "|;\n" or (
                ch == "&" and cmd[i - 1:i] not in (">", "<") and cmd[i + 1:i + 2] != ">"):
            # a lone "&" runs the left side in the background; "2>&1" and "&>" are redirects
            out.append(cmd[start:i])
            i += 2 if cmd.startswith(("&&", "||", "|&"), i) else 1
            start = i
            continue
        i += 1
    out.append(cmd[start:])
    return [seg.strip() for seg in out if seg.strip()]


_PATH_KEYS = ("Path", "TargetFile", "AbsolutePath", "FilePath", "file_path", "path")
# Tools whose second word is a subcommand worth scoping to (`git push`, not just `git`).
_SUBCOMMAND_TOOLS = {"git", "npm", "pnpm", "yarn", "uv", "cargo", "docker", "pip", "brew", "go", "gh", "kubectl", "agy"}


@dataclass
class Denial:
    action: str  # "command", "write_file", ... (agy permission action)
    target: str  # full command line or path; "" when agy did not say
    rules: list[str] = field(default_factory=list)  # suggested allow-rules

    def label(self) -> str:
        return self.target or f"{self.action} (target not reported)"


_CLAUDE_FILE_TOOLS = {"Edit", "Write", "MultiEdit", "NotebookEdit"}
_CLAUDE_RULE_RE = re.compile(r"^(Bash|Edit|Write|MultiEdit|NotebookEdit)\(.+\)$")


def is_claude_rule(rule: str) -> bool:
    return bool(_CLAUDE_RULE_RE.match(rule))


def claude_settings_path(project_dir: Path) -> Path:
    """Project-local Claude Code settings; kept out of git by Claude Code itself."""
    return project_dir / ".claude" / "settings.local.json"


def settings_for_rule(rule: str, project_dir: Path) -> Path:
    return claude_settings_path(project_dir) if is_claude_rule(rule) else settings_path()


def _claude_denial(item: dict) -> Denial:
    tool = str(item.get("tool_name") or "tool")
    inp = item.get("tool_input") if isinstance(item.get("tool_input"), dict) else {}
    if tool == "Bash":
        target = str(inp.get("command") or "")
        rules = []
        for seg in _chain_segments(target):
            p = _command_prefix(seg)
            r = f"Bash({p}:*)" if p else ""
            if r and r not in rules:
                rules.append(r)
        return Denial("command", target, rules)
    if tool in _CLAUDE_FILE_TOOLS:
        path = next((str(inp[k]) for k in _PATH_KEYS if inp.get(k)), "")
        return Denial("write_file", path, [f"{tool}({path})"] if path else [])
    return Denial(tool, "")


def settings_path() -> Path:
    env = os.environ.get("AGY_SETTINGS_FILE", "").strip()
    return Path(env).expanduser() if env else Path.home() / ".gemini" / "antigravity-cli" / "settings.json"


_ENV_ASSIGN_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*=")


def _command_prefix(segment: str) -> str:
    try:
        toks = shlex.split(segment)
    except ValueError:
        toks = segment.split()
    # `CI=1 npm test`: the rule was Bash(CI=1:*), which allows `CI=1 <any command>`, a shell included.
    env = [t for t in toks[: next((i for i, t in enumerate(toks) if not _ENV_ASSIGN_RE.match(t)), len(toks))]]
    toks = toks[len(env):]
    if not toks:
        return ""
    lead = " ".join([shlex.quote(t) for t in env] + [""]) if env else ""
    # Keep a subcommand (`git push`, `npm run`) but never a flag, path or quoted argument.
    if len(toks) > 1 and toks[0] in _SUBCOMMAND_TOOLS and re.fullmatch(r"[a-z][a-z0-9_-]*", toks[1]):
        return f"{lead}{toks[0]} {toks[1]}"
    return f"{lead}{toks[0]}"


def suggest_rules(action: str, target: str) -> list[str]:
    if not target:
        return []
    if action == "command":
        out: list[str] = []
        for seg in _chain_segments(target):
            p = _command_prefix(seg)
            r = f"command({p})"
            if p and r not in out:
                out.append(r)
        return out
    if action == "write_file":
        return [f"write_file({target})"]
    return []


def parse_denials(stdout: str) -> list[Denial]:
    found: list[Denial] = []
    fallback: list[Denial] = []
    # Last known state of every command step, to recover targets agy left out of denied_actions.
    cmd_steps: dict[str, tuple[str, str]] = {}
    for ln in stdout.splitlines():
        ln = ln.strip()
        if not ln.startswith("{"):
            continue
        try:
            ev = json.loads(ln)
        except json.JSONDecodeError:
            continue
        if not isinstance(ev, dict):
            continue
        su = ev.get("step_update")
        if isinstance(su, dict) and su.get("step_type") == "tool" and su.get("state") == "ERROR":
            info = su.get("tool_info") or {}
            cl = (info.get("parameters") or {}).get("CommandLine")
            if cl:
                cmd_steps[str(su.get("step_id") or len(cmd_steps))] = (str(cl), "ERROR")
            msg = str((info.get("error") or {}).get("message", ""))
            if not _DENIED_RE.search(msg):
                continue
            params = info.get("parameters") or {}
            if "CommandLine" in params:
                action, target = "command", str(params["CommandLine"])
            else:
                path = next((str(params[k]) for k in _PATH_KEYS if params.get(k)), "")
                if not path:
                    m = _WRITE_FILE_MSG_RE.search(msg)
                    if m:
                        path = m.group(1).strip()
                action, target = ("write_file", path) if path else (str(su.get("tool_name", "tool")), "")
            found.append(Denial(action, target, suggest_rules(action, target)))
        pd = ev.get("permission_denials")
        if isinstance(pd, list):
            found.extend(_claude_denial(x) for x in pd if isinstance(x, dict))
        # agy puts denied_actions in a result object; Claude's "result" is the reply text, never a denial.
        res = ev.get("result") if isinstance(ev.get("result"), dict) else ev
        for d in res.get("denied_actions") or []:
            fallback.append(Denial(str(d.get("action", "tool")), ""))
    # Prefer detailed step events; fall back to the target-less summary only if there were none.
    if found or not fallback:
        return found
    # Failed command steps are the likeliest denied ones; pair them with target-less denials in order.
    failed = [c for c, _ in cmd_steps.values()]
    for d in fallback:
        if d.action == "command" and failed:
            d.target = failed.pop(0)
            d.rules = suggest_rules("command", d.target)
    return fallback


# Commands that run whatever comes after them. A rule for one of these (`Bash(bash:*)`, `command(sudo)`) allows
# every command, and in turbo mode it was granted without a question.
_RUNS_ANY_COMMAND = {
    "sh", "bash", "zsh", "fish", "dash", "ksh", "csh", "tcsh", "pwsh", "powershell", "cmd",
    "env", "sudo", "doas", "su", "eval", "exec", "xargs", "nohup", "timeout", "nice", "time", "command",
    "builtin", "setsid", "stdbuf", "watch", "script",
}
_CATCH_ALL_PATHS = {"*", "**", "/**", "~/**", "//**", "./**", "/", "~", ".", "~/"}


def _runs_any_command(prefix: str) -> bool:
    """A rule's command is a shell or wrapper by name or by path (`/bin/bash`, `/usr/bin/env`)."""
    try:
        words = shlex.split(prefix)
    except ValueError:
        words = prefix.split()
    words = [w for w in words if not _ENV_ASSIGN_RE.match(w)]  # `X=1 bash` runs bash
    return bool(words) and os.path.basename(words[0].strip("'\"")) in _RUNS_ANY_COMMAND


def would_grant(rule: str, settings: Path) -> bool:
    """False for rules /allow refuses: catch-alls and edits to the agent's own permission settings."""
    return not _is_self_escalation(rule, settings)


def _is_self_escalation(rule: str, settings: Path) -> bool:
    if rule in ("Bash", "Edit", "Write", "MultiEdit", "NotebookEdit"):  # a bare tool name allows every use
        return True
    cm = re.fullmatch(r"(?:Edit|Write|MultiEdit|NotebookEdit)\((.+)\)", rule)
    if cm:  # never let the agent grant itself edits to Claude's own settings or a catch-all
        t = cm.group(1).strip()
        return t in _CATCH_ALL_PATHS or t.endswith(".claude") or "/.claude/" in t or t.startswith(".claude/")
    bm = re.fullmatch(r"Bash\((.+)\)", rule)
    if bm:
        body = bm.group(1).strip()
        return body in ("*", ":*") or _runs_any_command(body.removesuffix(":*"))
    am = re.fullmatch(r"command\((.+)\)", rule)
    if am:
        return am.group(1).strip() == "*" or _runs_any_command(am.group(1))
    m = re.fullmatch(r"write_file\((.+)\)", rule)
    if not m:
        return False
    target = m.group(1).strip()
    if target == "*":
        return True
    try:
        t = Path(target).expanduser().resolve()
        cfg_dir = settings.parent.resolve()
        return t == cfg_dir or cfg_dir.is_relative_to(t) or t.is_relative_to(cfg_dir)
    except OSError:
        return True


def rule_state(rule: str, path: Path | None = None) -> str | None:
    """Which list holds this exact rule: "deny", "ask", "allow", or None. Deny > Ask > Allow."""
    path = path or settings_path()
    if not path.is_file():
        return None
    try:
        perms = json.loads(path.read_text(encoding="utf-8")).get("permissions", {})
    except (json.JSONDecodeError, OSError):
        return None
    for key in ("deny", "ask", "allow"):
        if rule in perms.get(key, []):
            return key
    return None


def is_denied(rule: str, path: Path | None = None) -> bool:
    return rule_state(rule, path) == "deny"


def add_allow_rules(rules: list[str], path: Path | None = None) -> list[str]:
    """Append rules to permissions.allow. Returns the rules actually added.

    Refuses any write_file rule that would let the agent edit agy's own settings,
    since that would let it grant itself further permissions.
    """
    path = path or settings_path()
    # Two grants at once (the CLI and the Web Desk, or two shells) each read the file, added their rule and
    # wrote back, so one rule was lost; both also wrote the same .json.tmp and one crashed on the rename.
    with file_lock(path, _lock_file(path)):
        return _add_allow_rules(rules, path)


def _lock_file(path: Path) -> Path:
    d = Path(tempfile.gettempdir()) / "rat-locks"
    d.mkdir(exist_ok=True)
    return d / (hashlib.sha1(os.path.abspath(path).encode()).hexdigest()[:16] + ".lock")


def _add_allow_rules(rules: list[str], path: Path) -> list[str]:
    data: dict = {}
    if path.is_file():
        data = json.loads(path.read_text(encoding="utf-8") or "{}")
    allow: list[str] = data.setdefault("permissions", {}).setdefault("allow", [])
    ask: list[str] = data["permissions"].get("ask", [])
    moved = [r for r in rules if r in ask and not _is_self_escalation(r, path)]
    added = [r for r in rules if r not in allow and not _is_self_escalation(r, path)]
    if not added and not moved:
        return []
    # Ask beats Allow in agy, and headless mode treats Ask as deny, so a granted rule leaves `ask`.
    for r in moved:
        ask.remove(r)
    allow.extend(added)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    try:
        tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)
    return sorted(set(added) | set(moved), key=rules.index)
