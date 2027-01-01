"""Cards are deterministic and never call a model (rat.ptr.cards)."""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

from rat.ptr import tools
from rat.ptr.cards import card_for, render_card
from rat.ptr.objects import ObjectStore

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture
def store(tmp_path):
    with ObjectStore(tmp_path / "store") as s:
        yield s


def test_card_is_byte_identical_across_calls_and_processes(store):
    oid = store.put_blob("def leaf_prompt():\n    pass\n" * 50, "code", title="leaf_prompt: builds a step prompt",
                         created_by="tree-leaf")
    ptr = f"ptr://blob/{oid}#L10-40"
    first = render_card(card_for(store, ptr))
    assert first == render_card(card_for(store, ptr))
    code = ("import sys; from rat.ptr.objects import ObjectStore; from rat.ptr.cards import card_for, render_card;"
            "print(render_card(card_for(ObjectStore(sys.argv[1]), sys.argv[2])), end='')")
    other = subprocess.run([sys.executable, "-c", code, str(store.root), ptr], cwd=ROOT, capture_output=True,
                           text=True, check=True).stdout
    assert other == first
    assert first.startswith(f"[ptr://blob/{oid[:19]}#L10-40 · code · ")
    assert first.endswith(' tok · "leaf_prompt: builds a step prompt" · by tree-leaf]')


def test_card_uses_title_then_summary_then_first_line(store):
    titled = store.put_blob("body\n", "text", title="the title")
    assert card_for(store, f"ptr://blob/{titled}").summary == "the title"
    plain = store.put_blob("\n\n  first real line " + "x" * 100 + "\nsecond\n", "code")
    assert card_for(store, f"ptr://blob/{plain}").summary == ("first real line " + "x" * 100)[:80]
    answer = store.put_blob("a short summary\n", "text")
    store.derived_put("summary", 1, "m", {}, [plain], answer)
    assert card_for(store, f"ptr://blob/{plain}").summary == "a short summary"


def test_card_never_calls_a_model(store, monkeypatch):
    from rat import local_models

    def boom(*a, **k):
        raise AssertionError("a card called a model")

    monkeypatch.setattr(local_models, "local_text", boom)
    monkeypatch.setattr(local_models, "model_ready", boom)
    monkeypatch.setattr(tools, "_local_asker", boom)
    oid = store.put_blob("no summary yet\n", "text")
    assert '"no summary yet"' in render_card(card_for(store, f"ptr://blob/{oid}"))


def test_untrusted_is_shown(store):
    oid = store.put_blob("from the web\n", "text", taint="untrusted", created_by="fetch")
    assert render_card(card_for(store, f"ptr://blob/{oid}")).endswith("· by fetch · untrusted]")
