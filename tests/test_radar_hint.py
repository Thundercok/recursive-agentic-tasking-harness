"""The "⊹ radar ▸" hint is found off the prompt thread, so the next prompt is not held up by it."""
from __future__ import annotations

import threading
from pathlib import Path
from types import SimpleNamespace

from rat import shell


def test_radar_hint_does_not_block_the_prompt_and_prints_when_found(monkeypatch, capsys, tmp_path: Path) -> None:
    release, done = threading.Event(), threading.Event()
    hit = SimpleNamespace(rel_path="rat/x.py", symbol="f", start_line=1, end_line=2)

    def slow_radar(prompt, cwd, turns):
        release.wait(2)
        return "", [hit], 0

    monkeypatch.setattr(shell, "build_repo_radar", slow_radar)
    ctx = SimpleNamespace(cwd=tmp_path, chat_id="c1", engine=SimpleNamespace(store=SimpleNamespace(load_turns=lambda *a, **k: [])))
    real_print = print
    monkeypatch.setattr("builtins.print", lambda *a, **k: (real_print(*a, **k), done.set()))
    shell._print_radar_hint_later(ctx, "fix x")  # returns while the radar is still running
    assert not done.is_set()
    release.set()
    assert done.wait(2)
    assert "rat/x.py#f" in capsys.readouterr().out
