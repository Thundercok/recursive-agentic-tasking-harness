from __future__ import annotations

import pytest

from rat import local_models
from rat.ptr import summaries
from rat.ptr.cards import card_for
from rat.ptr.hashing import short_id
from rat.ptr.tools import ToolContext
from tests.ptr_fixtures import open_store


@pytest.fixture
def store(tmp_path):
    yield from open_store(tmp_path)


def counting(answer="a model summary"):
    calls = []

    def asker(model, prompt):
        calls.append(prompt)
        return answer
    return asker, calls


def test_summary_is_cached_per_oid_model_prompt(store, tmp_path, monkeypatch):
    monkeypatch.setattr(summaries, "_default_model", lambda: "m1")
    asker, calls = counting()
    ctx = ToolContext(tmp_path, store, asker=asker)
    one = store.put_blob("def f():\n    return 1\n", "code")
    first = summaries.summarize(store, one, ctx=ctx)
    again = summaries.summarize(store, one, ctx=ctx)
    assert (first.cached, again.cached, again.by, again.model, len(calls)) == (False, True, "model", "m1", 1)
    summaries.summarize(store, store.put_blob("def f():\n    return 2\n", "code"), ctx=ctx)
    assert len(calls) == 2
    monkeypatch.setattr(summaries, "SUMMARY_PROMPT_V1", summaries.SUMMARY_PROMPT_V1 + "Be terse.\n")
    summaries.summarize(store, one, ctx=ctx)
    assert len(calls) == 3


def test_fallback_is_not_cached_as_a_model_summary(store, tmp_path, monkeypatch):
    oid = store.put_blob("\nfirst line here\nsecond line\n", "text")
    monkeypatch.setattr(summaries, "_asker", lambda ctx, timeout: None)
    fb = summaries.summarize(store, oid, max_words=3)
    assert (fb.by, fb.model, fb.text) == ("fallback", "fallback", "first line here")
    assert summaries.summarize(store, oid, max_words=3).cached
    asker, calls = counting("now a model")
    monkeypatch.setattr(summaries, "_asker", lambda ctx, timeout: (asker, "m1"))
    got = summaries.summarize(store, oid, max_words=3)
    assert (got.by, got.text, len(calls)) == ("model", "now a model", 1)


def test_cards_use_a_sibling_computed_summary(store, tmp_path, monkeypatch):
    monkeypatch.setattr(summaries, "_default_model", lambda: "m1")
    oid = store.put_blob("line one\nline two\n", "text")
    assert card_for(store, f"ptr://blob/{short_id(oid)}").summary == "line one"
    asker, _ = counting("what a sibling learned")
    summaries.summarize(store, oid, ctx=ToolContext(tmp_path, store, asker=asker))
    assert card_for(store, f"ptr://blob/{short_id(oid)}").summary == "what a sibling learned"


def test_cloud_not_used_unless_flag(store, tmp_path, monkeypatch):
    monkeypatch.setattr(summaries, "_default_model", lambda: "m1")
    monkeypatch.setattr(local_models, "model_ready", lambda model: (False, "no ollama"))
    cloud, calls = counting("from the cloud")
    ctx = ToolContext(tmp_path, store, cloud_asker=cloud)
    monkeypatch.delenv("RAT_PTR_ASK_CLOUD", raising=False)
    assert summaries.summarize(store, store.put_blob("a\n", "text"), ctx=ctx).by == "fallback" and not calls
    monkeypatch.setenv("RAT_PTR_ASK_CLOUD", "1")
    got = summaries.summarize(store, store.put_blob("b\n", "text"), ctx=ctx)
    assert (got.by, got.model, len(calls)) == ("model", "agy-cheap", 1)
