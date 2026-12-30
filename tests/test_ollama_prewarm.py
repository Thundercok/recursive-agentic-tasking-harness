from __future__ import annotations

import json
import urllib.error
import urllib.request

from rat.adapters import ollama


class _FakeResp:
    status = 200

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def test_prewarm_ollama_posts_empty_prompt_and_keep_alive(monkeypatch):
    seen: list[tuple[str, dict]] = []

    def fake_urlopen(req, timeout=0):
        seen.append((req.full_url, json.loads(req.data.decode("utf-8"))))
        return _FakeResp()

    monkeypatch.setattr(ollama.shutil, "which", lambda _name: "/usr/local/bin/ollama")
    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)

    assert ollama.prewarm_ollama("qwen3:4b-instruct", keep_alive="15m") is True
    assert seen == [
        (
            "http://127.0.0.1:11434/api/generate",
            {"model": "qwen3:4b-instruct", "prompt": "", "stream": False, "keep_alive": "15m"},
        )
    ]


def test_prewarm_ollama_skips_when_binary_missing(monkeypatch):
    monkeypatch.setattr(ollama.shutil, "which", lambda _name: None)
    assert ollama.prewarm_ollama("qwen3:4b-instruct") is False
    assert ollama.prewarm_ollama_async("qwen3:4b-instruct") is None


def test_prewarm_ollama_swallows_connection_errors(monkeypatch):
    def fake_urlopen(req, timeout=0):
        raise urllib.error.URLError("connection refused")

    monkeypatch.setattr(ollama.shutil, "which", lambda _name: "/usr/local/bin/ollama")
    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)

    assert ollama.prewarm_ollama("qwen3:4b-instruct") is False
