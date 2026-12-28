"""What the user's own Claude Code transcripts (`~/.claude/projects`) say about how they work.

Learns which short messages only ever ended in a `git push`, so RAT can offer the push here instead of paying for a
turn. Once a day a low-priority process reads the transcripts that changed. What it keeps, in the state folder, is
counts under a hash of each message: no text leaves the transcripts, and nothing is sent anywhere.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
import time
import unicodedata
from collections import Counter
from pathlib import Path

from rat.jsonio import atomic_write_json, read_json_dict
from rat.worktree import _git

FILE = "claude_habits.json"  # {transcript: [mtime, size, {message hash: [turns that ran a tool, of them only a push]}]}
REFRESH_S = 24 * 3600
KEEP_DAYS = 90  # older habits may have changed
MAX_CHARS = 40
MIN_TURNS, MIN_SHARE = 5, 0.7
_GIT = r"\bgit\s+(?:-C\s+\S+\s+)?"
_PUSH = re.compile(_GIT + r"push\b(?![^;&|\n]*\s(?:-f\b|--force|--tags|--delete))")
_MORE = re.compile(_GIT + r"(?:commit|merge|rebase|tag|push\b[^;&|\n]*\s(?:-f\b|--force|--tags|--delete))|\bgh\s+pr\s+merge\b")
_EDITS = {"Edit", "Write", "NotebookEdit"}


def claude_home() -> Path:
    return Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude").expanduser()


def _words(message: str) -> str:
    text = " ".join(unicodedata.normalize("NFC", message).lower().split()).strip(" .!?")
    return re.sub(r"(?:\s+(?:đi|luôn))+$", "", text)  # "push đi" is "push" said as an order


def _key(message: str) -> str:
    return hashlib.sha256(_words(message).encode()).hexdigest()[:12]


def typed_text(row: dict) -> str | None:
    """What a person typed in this row; "" for a prompt that a program sent; None for a tool result or a note."""
    message = row.get("message")
    content = message.get("content") if isinstance(message, dict) else None
    if isinstance(content, list):
        blocks = [b for b in content if isinstance(b, dict)]
        if any(b.get("type") == "tool_result" for b in blocks):
            return None
        content = "\n".join(str(b.get("text") or "") for b in blocks if b.get("type") == "text")
    if not isinstance(content, str) or row.get("isMeta"):
        return None
    return content.strip() if row.get("turnOrigin") == "human" else ""


def _count(transcript: Path) -> dict[str, list[int]]:
    """Per short message typed in this transcript: [turns that ran a tool, of them turns that only pushed]."""
    out: dict[str, list[int]] = {}
    message, tools, commands = "", set(), []

    def close() -> None:
        if message and tools:
            run = "\n".join(commands)
            seen = out.setdefault(_key(message), [0, 0])
            seen[0] += 1
            seen[1] += bool(_PUSH.search(run) and not _MORE.search(run) and not tools & _EDITS)

    with open(transcript, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            if '"type":"user"' not in line and '"type":"assistant"' not in line:
                continue  # most of a transcript is other rows, and parsing them all takes minutes
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if not isinstance(row, dict) or row.get("isSidechain"):
                continue
            if row.get("type") == "user":
                text = typed_text(row)
                if text is not None:
                    close()
                    message, tools, commands = text if len(text) <= MAX_CHARS else "", set(), []
            elif message and isinstance(row.get("message"), dict):
                for b in row["message"].get("content") or []:
                    if isinstance(b, dict) and b.get("type") == "tool_use":
                        tools.add(str(b.get("name")))
                        if isinstance(b.get("input"), dict):
                            commands.append(str(b["input"].get("command") or ""))
    close()
    return out


def refresh(state_dir: Path, home: Path | None = None) -> None:
    """Read the transcripts that changed since the last time."""
    old, new = read_json_dict(state_dir / FILE), {}
    for fp in sorted(((home or claude_home()) / "projects").glob("*/*.jsonl")):
        try:
            st = fp.stat()
            if time.time() - st.st_mtime > KEEP_DAYS * 86400:
                continue
            stamp, last = [st.st_mtime, st.st_size], old.get(str(fp))
            new[str(fp)] = last if isinstance(last, list) and last[:2] == stamp else [*stamp, _count(fp)]
        except OSError:
            continue
    atomic_write_json(state_dir / FILE, new)


def refresh_in_background(state_dir: Path, home: Path | None = None) -> None:
    """Start `refresh` in a process of its own when the last one is over a day old. Never waits for it."""
    home, habits = home or claude_home(), state_dir / FILE
    try:
        if not (home / "projects").is_dir() or (habits.exists() and time.time() - habits.stat().st_mtime < REFRESH_S):
            return
        habits.parent.mkdir(parents=True, exist_ok=True)
        habits.touch()  # another shell that opens now does not start a second one
        subprocess.Popen(
            [sys.executable, "-m", "rat.claude_log", str(state_dir), str(home)], cwd=Path(__file__).resolve().parents[1],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
        )
    except OSError:
        return  # a habit not learned today costs nothing


def means_push(message: str, state_dir: Path) -> bool:
    """Did this short message nearly always end in a plain `git push` and nothing else?"""
    if not message.strip() or len(message.strip()) > MAX_CHARS:
        return False
    key, total = _key(message), Counter()
    for entry in read_json_dict(state_dir / FILE).values():
        counts = entry[2] if isinstance(entry, list) and len(entry) == 3 else None
        seen = counts.get(key) if isinstance(counts, dict) else None
        if isinstance(seen, list) and len(seen) == 2:
            total["turns"] += seen[0]
            total["pushes"] += seen[1]
    return total["turns"] >= MIN_TURNS and total["pushes"] >= MIN_SHARE * total["turns"]


def learned_push(message: str, workdir: Path, state_dir: Path) -> tuple[str, str] | None:
    """The local command for a message that means "push", when a plain push is all there is to do: every change is
    committed and the branch is only ahead. Anything else is the agent's to look at."""
    if not means_push(message, state_dir):
        return None
    status = _git(workdir, "status", "--porcelain=v2", "--branch")
    if status.returncode != 0:
        return None
    info, dirty = {}, False
    for line in status.stdout.splitlines():
        if line.startswith("# branch."):
            name, _, value = line[len("# branch."):].partition(" ")
            info[name] = value
        else:
            dirty = True
    ahead, _, behind = info.get("ab", "").partition(" ")
    if dirty or ahead in ("", "+0") or behind != "-0":
        return None
    if "main" in _words(message).split() and info.get("head") != "main":
        return None
    n = int(ahead)
    return "!git push", f"run `git push` locally: {n} commit{'' if n == 1 else 's'} to {info.get('upstream')} (0 tok)"


if __name__ == "__main__":
    os.nice(10)
    refresh(Path(sys.argv[1]), Path(sys.argv[2]))
