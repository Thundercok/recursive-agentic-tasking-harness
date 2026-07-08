"""Secret guard: key-like input never reaches the agent or the prompt history."""
from __future__ import annotations

import pytest

from agent_p_core.secret_guard import find_secrets, redact

# Fake values with real-looking shapes (not real keys).
GOOGLE_AQ = "AQ.Ab8RN6Lzzzzzzzzzzz3HQ-9" + "zgZqqaLVYL0MxAJhAWcVW1N1yzz"
GOOGLE_AIZA = "AIzaSyA1" "b2C3d4E5f6G" + "7h8I9j0K1l2M3n4O5p6Q"
OPENAI = "sk-proj-" "abcDEF123gh" + "iJKL456mnoPQR789stu"
ANTHROPIC = "sk-ant-a" "pi03-abcDEF1" + "23ghiJKL456mnoPQR789"
GITHUB = "ghp_abcd" "efghijklmnop" + "qrstuvwxyz0123456789"
HF = "hf_" + "abcdefghijklmnopq" + "rstuvwxyzABCDEFGH"


@pytest.mark.parametrize("value, name", [
    (GOOGLE_AQ, "GEMINI_API_KEY"),
    (GOOGLE_AIZA, "GEMINI_API_KEY"),
    (OPENAI, "OPENAI_API_KEY"),
    (ANTHROPIC, "ANTHROPIC_API_KEY"),
    (GITHUB, "GITHUB_TOKEN"),
    (HF, "HF_TOKEN"),
])
def test_known_key_alone(value, name) -> None:
    found = find_secrets(value)
    assert [(f.value, f.name) for f in found] == [(value, name)]


def test_key_inside_a_sentence() -> None:
    found = find_secrets(f"use this key {GOOGLE_AQ} for the proxy")
    assert len(found) == 1 and found[0].value == GOOGLE_AQ


def test_generic_long_token_alone() -> None:
    found = find_secrets("Zx9QpL2mT7vR4kW8sN1bY6cH3jD5fG0aE")
    assert len(found) == 1 and found[0].name == "API_KEY"


@pytest.mark.parametrize("text", [
    "ok go on, what's next",
    "a3f9c2e1b4d5a6f7e8c9b0a1d2e3f4a5b6c7d8e9",  # git sha: hex only
    "123e4567-e89b-12d3-a456-426614174000",  # uuid
    "/Users/me/Documents/Github/deterministic-local-assistant/agent_p_core",  # path
    "agent_p_core/ui/dock.py",
    "https://github.com/google-research/ple/tree/main/sample_submissions",
    "pe_last_exam/my_harness/submission_yaml_settings_file",  # snake case words
])
def test_ordinary_input_is_not_a_secret(text) -> None:
    assert find_secrets(text) == []


def test_redact_replaces_each_value_with_its_name() -> None:
    text = f"key {GOOGLE_AQ} and {GITHUB}"
    assert redact(text, find_secrets(text)) == "key [GEMINI_API_KEY] and [GITHUB_TOKEN]"


# ── wiring: the prompt guard, /env set, and the prompt history ──────────────────────────────

from pathlib import Path  # noqa: E402

from rich.console import Console  # noqa: E402

from agent_p_core import envfile  # noqa: E402
from agent_p_core.commands import CommandContext, dispatch_command  # noqa: E402
from agent_p_core.commands.cmd_env import guard_prompt  # noqa: E402
from agent_p_core.config import WakeupConfig  # noqa: E402
from agent_p_core.engine import WakeupEngine  # noqa: E402
from agent_p_core.runtime import ExecutionManager  # noqa: E402
from agent_p_core.session import SessionManager  # noqa: E402
from agent_p_core.ui import ShellEventView  # noqa: E402


@pytest.fixture
def ctx(tmp_path: Path) -> CommandContext:
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    return CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), tmp_path, "c1")


def test_bare_key_is_saved_and_nothing_is_sent(ctx, capsys) -> None:
    assert guard_prompt(ctx, GOOGLE_AQ, ask=lambda _p: "") is None
    assert envfile.read(ctx.cwd)["GEMINI_API_KEY"] == GOOGLE_AQ
    assert GOOGLE_AQ not in capsys.readouterr().out


def test_key_in_a_sentence_is_swapped_for_a_note(ctx) -> None:
    out = guard_prompt(ctx, f"use this key {GOOGLE_AQ} for the proxy please", ask=lambda _p: "")
    assert out == "use this key [GEMINI_API_KEY in .env] for the proxy please"


def test_drop_saves_nothing(ctx) -> None:
    assert guard_prompt(ctx, GOOGLE_AQ, ask=lambda _p: "n") is None
    assert "GEMINI_API_KEY" not in envfile.read(ctx.cwd)


def test_other_name(ctx) -> None:
    guard_prompt(ctx, OPENAI, ask=lambda _p: "MY_KEY")
    assert envfile.read(ctx.cwd)["MY_KEY"] == OPENAI


def test_plain_prompt_passes_untouched(ctx) -> None:
    assert guard_prompt(ctx, "ok go on", ask=lambda _p: pytest.fail("asked")) == "ok go on"


def test_env_set_with_a_value_instead_of_a_name(ctx, monkeypatch) -> None:
    monkeypatch.setattr("builtins.input", lambda _p: "")
    dispatch_command(f"/env SET {GOOGLE_AQ}", ctx)
    assert envfile.read(ctx.cwd)["GEMINI_API_KEY"] == GOOGLE_AQ


def test_env_set_name_equals_value(ctx) -> None:
    dispatch_command(f"/env set HF_TOKEN={HF}", ctx)
    assert envfile.read(ctx.cwd)["HF_TOKEN"] == HF


def test_history_skips_lines_with_keys(tmp_path) -> None:
    from agent_p_core.ui.prompter import _safe_history

    path = tmp_path / "hist"
    h = _safe_history(str(path))
    h.append_string("ok go on")
    h.append_string(f"key {GOOGLE_AQ}")
    text = path.read_text()
    assert "ok go on" in text and GOOGLE_AQ not in text
