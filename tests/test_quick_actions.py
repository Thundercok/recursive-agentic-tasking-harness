"""/env and /do: set a key the agent asked for, run a command it suggested or open a link, without leaving RAT."""
from __future__ import annotations

from pathlib import Path

import pytest
from rich.console import Console

from rat import envfile
from rat.commands import CommandContext, dispatch_command
from rat.commands import cmd_env
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.quick_actions import Action, extract_actions
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.ui import ShellEventView

# Trimmed from a real agy reply (wip-agent-harness, 2026-12-08).
REPLY = """ADC is now set up, but billing is off.

* **Action needed (in your terminal):** Run `gcloud auth application-default login` to create ADC.
* **Fastest workaround:** Export `GEMINI_API_KEY` (Google AI Studio) and run `uv run python -m kit check`.
* Link billing at https://console.cloud.google.com/billing.
* Missing: HF_TOKEN and VERTEXAI_PROJECT aren't exported yet.

```bash
export MODEL_PROXY_URL=<your url>
kit/model_proxy/start.sh
```
Files: `rat/engine.py`, value `42`, word `ok`.
"""


@pytest.fixture
def ctx(tmp_path: Path) -> CommandContext:
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    return CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), tmp_path, "c1")


def _project(tmp_path: Path) -> Path:
    script = tmp_path / "kit" / "model_proxy" / "start.sh"
    script.parent.mkdir(parents=True)
    script.write_text("#!/bin/sh\necho started\n")
    script.chmod(0o755)
    return tmp_path


def test_extracts_keys_commands_and_links(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    on_path = {"gcloud", "uv"}
    monkeypatch.setattr("rat.quick_actions.shutil.which", lambda b: f"/bin/{b}" if b in on_path else None)
    acts = extract_actions(REPLY, _project(tmp_path))
    assert [(a.kind, a.value) for a in acts] == [
        ("env", "GEMINI_API_KEY"),
        ("env", "HF_TOKEN"),
        ("env", "VERTEXAI_PROJECT"),
        ("env", "MODEL_PROXY_URL"),
        ("run", "gcloud auth application-default login"),
        ("run", "uv run python -m kit check"),
        ("run", "kit/model_proxy/start.sh"),
        ("open", "https://console.cloud.google.com/billing"),
    ]


def test_env_set_reads_a_hidden_value_and_never_prints_it(ctx, monkeypatch, capsys) -> None:
    monkeypatch.setattr(cmd_env, "getpass", lambda _p="": "AIza-secret")
    dispatch_command("/env set GEMINI_API_KEY", ctx)
    out = capsys.readouterr().out
    assert envfile.read(ctx.cwd) == {"GEMINI_API_KEY": "AIza-secret"}
    assert "AIza-secret" not in out and "GEMINI_API_KEY" in out
    dispatch_command("/env", ctx)
    listing = capsys.readouterr().out
    assert "GEMINI_API_KEY" in listing and "AIza-secret" not in listing


def test_env_set_refuses_a_value_typed_on_the_line(ctx, capsys) -> None:
    # A value the secret guard doesn't spot would land in the prompt history file.
    dispatch_command("/env set GEMINI_API_KEY=short", ctx)
    assert envfile.read(ctx.cwd) == {}
    assert "hidden prompt" in capsys.readouterr().out


def test_env_set_saves_a_value_the_guard_kept_out_of_history(ctx) -> None:
    # The prompter skips history for lines with a spotted secret, so this one is safe to save.
    from rat.secret_guard import find_secrets

    line = "/env set GEMINI_API_KEY=AIza-secret"
    assert find_secrets(line)
    dispatch_command(line, ctx)
    assert envfile.read(ctx.cwd) == {"GEMINI_API_KEY": "AIza-secret"}


def test_env_rm(ctx) -> None:
    envfile.set_key(ctx.cwd, "A", "1")
    dispatch_command("/env rm A", ctx)
    assert envfile.read(ctx.cwd) == {}


def test_do_lists_then_runs_by_number(ctx, monkeypatch, capsys) -> None:
    _project(ctx.cwd)
    monkeypatch.setattr(cmd_env, "last_reply", lambda _ctx: "Now run `kit/model_proxy/start.sh` please.")
    dispatch_command("/do", ctx)
    assert "1" in capsys.readouterr().out
    ran: list = []
    monkeypatch.setattr(cmd_env, "run_inline_shell", lambda cmd, cwd: ran.append((cmd, cwd)))
    dispatch_command("/do 1", ctx)
    assert ran == [("kit/model_proxy/start.sh", ctx.cwd)]


def test_do_sets_a_key_the_reply_asked_for(ctx, monkeypatch) -> None:
    monkeypatch.setattr(cmd_env, "last_reply", lambda _ctx: "Export `HF_TOKEN` first.")
    monkeypatch.setattr(cmd_env, "getpass", lambda _p="": "hf_x")
    dispatch_command("/do 1", ctx)
    assert envfile.read(ctx.cwd) == {"HF_TOKEN": "hf_x"}


def test_do_opens_links(ctx, monkeypatch) -> None:
    monkeypatch.setattr(cmd_env, "last_reply", lambda _ctx: "See https://example.com/a).")
    opened: list = []
    monkeypatch.setattr(cmd_env.webbrowser, "open", lambda u: opened.append(u) or True)
    dispatch_command("/do 1", ctx)
    assert opened == ["https://example.com/a"]


def test_do_out_of_range(ctx, monkeypatch, capsys) -> None:
    monkeypatch.setattr(cmd_env, "last_reply", lambda _ctx: "nothing here")
    dispatch_command("/do 3", ctx)
    assert "nothing to do" in capsys.readouterr().out


def _files(root: Path, *rels: str) -> None:
    for rel in rels:
        fp = root / rel
        fp.parent.mkdir(parents=True, exist_ok=True)
        fp.write_text("x\n")


def test_extracts_files_the_reply_names_that_exist(tmp_path: Path) -> None:
    _files(tmp_path, "rat/engine.py", "README.md")
    text = ("The bug is in `rat/engine.py:120`; README.md explains it. "
            "Also see `missing/file.py`, os.path and https://example.com/a.py.")
    acts = extract_actions(text, tmp_path)
    assert [(a.kind, a.value) for a in acts if a.kind == "file"] == [
        ("file", "rat/engine.py:120"),
        ("file", "README.md"),
    ]
    assert Action("file", "README.md").label == "edit README.md"


def test_a_script_to_run_is_not_also_listed_as_a_file(tmp_path: Path) -> None:
    acts = extract_actions("Run `kit/model_proxy/start.sh` now.", _project(tmp_path))
    assert [(a.kind, a.value) for a in acts] == [("run", "kit/model_proxy/start.sh")]


def test_files_outside_the_project_are_skipped(tmp_path: Path) -> None:
    proj = tmp_path / "proj"
    _files(tmp_path, "secret.txt")
    proj.mkdir()
    assert extract_actions("Look at `../secret.txt`.", proj) == []


def test_do_opens_a_named_file_at_its_line(ctx, monkeypatch) -> None:
    _files(ctx.cwd, "rat/engine.py")
    monkeypatch.setattr(cmd_env, "last_reply", lambda _ctx: "Fix `rat/engine.py:120`.")
    opened: list = []
    monkeypatch.setattr(cmd_env, "open_in_editor", lambda target, cwd: opened.append((target, cwd)))
    dispatch_command("/do 1", ctx)
    assert opened == [("rat/engine.py:120", ctx.cwd)]


def test_markdown_wrapped_links_drop_the_markers(tmp_path) -> None:
    text = "See **https://console.anthropic.com/settings/keys** for a key, _https://x.io/y_ or __https://x.io/snake_case__."
    assert [a.value for a in extract_actions(text, tmp_path)] == [
        "https://console.anthropic.com/settings/keys", "https://x.io/y", "https://x.io/snake_case"]
    assert [a.value for a in extract_actions("Plain https://x.io/snake_case_ here.", tmp_path)] == [
        "https://x.io/snake_case_"]
