"""Unit tests for expanded agent_p_core token diet strategies:
1. Prompt-cache friendly layout & cross-turn SHA deduplication
2. Multi-language code slicing (TS, JS, Rust, Go + Python)
3. Automatic tool-output & log compression
4. Bypass controls (/raw, /diet off|on|reset, WAKEUP_NO_DIET=1) & event persistence
"""
from __future__ import annotations

import os
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from agent_p_core.commands.cmd_settings import _cmd_diet, _cmd_raw
from agent_p_core.config import WakeupConfig
from agent_p_core.log_compressor import compress_tool_output, looks_like_log_or_tool_output
from agent_p_core.multilang_slicer import (
    IndexedCodeFile,
    detect_language,
    enclosing_code_symbol,
    extract_multilang_symbol,
    multilang_code_outline,
    parse_multilang_symbols,
)
from agent_p_core.prompt_cache import (
    assemble_cache_stable_prompt,
    clear_session_fingerprints,
    deduplicate_attachment_blocks,
    deduplicate_history_turns,
)
from agent_p_core.prompting import check_fix_prompt, frame_prompt
from agent_p_core.store import SessionTurn, WakeupState, WorkspaceStore
from agent_p_core.token_diet import (
    expand_surgical_attachments,
    format_diet_report,
    is_diet_bypassed,
    scout_candidate_targets,
)


def _sample_ts_file() -> str:
    body_lines = [f"  const step{i} = input + {i}; // helper brace {{ ignore }}" for i in range(95)]
    return "\n".join(
        [
            "export interface QuotaConfig {",
            "  limit: number;",
            "  windowSeconds: number;",
            "}",
            "",
            "export class RateLimiter {",
            "  /* block comment with } brace */",
            "  async checkQuota(input: number): Promise<number> {",
            *body_lines,
            "    return step94;",
            "  }",
            "",
            "  reset(): void {",
            "    // reset counters",
            "  }",
            "}",
            "",
            "export const computeScore = (a: number, b: number): number => {",
            *[f"  const v{i} = a + b + {i};" for i in range(110)],
            "  return v109;",
            "};",
        ]
    )


def _sample_rust_file() -> str:
    return "\n".join(
        [
            "pub struct TokenBucket {",
            "    capacity: usize,",
            "}",
            "",
            "impl TokenBucket {",
            "    pub fn try_consume(&mut self, n: usize) -> bool {",
            *[f"        let _x{i} = n + {i};" for i in range(40)],
            "        self.capacity >= n",
            "    }",
            "}",
            "",
            "pub fn helper_fn(v: i32) -> i32 {",
            *[f"    let _y{i} = v + {i};" for i in range(50)],
            "    v + 1",
            "}",
        ]
    )


def _sample_go_file() -> str:
    return "\n".join(
        [
            "package cache",
            "",
            "type Store struct {",
            "    max int",
            "}",
            "",
            "func (s *Store) Lookup(key string) (string, bool) {",
            *[f"    _ = len(key) + {i}" for i in range(45)],
            '    return "", false',
            "}",
            "",
            "func CompactKeys(keys []string) int {",
            *[f"    _ = len(keys) + {i}" for i in range(45)],
            "    return len(keys)",
            "}",
        ]
    )


def test_multilang_symbol_parsing_and_slicing() -> None:
    ts_src = _sample_ts_file()
    assert detect_language("limiter.ts") == "typescript"
    ts_syms = parse_multilang_symbols(ts_src, "typescript")
    ts_names = {s.qualname for s in ts_syms}
    assert "QuotaConfig" in ts_names
    assert "RateLimiter" in ts_names
    assert "RateLimiter.checkQuota" in ts_names
    assert "computeScore" in ts_names

    extracted = extract_multilang_symbol(ts_src, "RateLimiter.checkQuota", "typescript")
    assert extracted is not None
    start, end, snippet = extracted
    assert "async checkQuota" in snippet
    assert end > start + 20

    idx_file = IndexedCodeFile(
        language="typescript",
        mtime_ns=0,
        size=len(ts_src),
        line_count=len(ts_src.splitlines()),
        total_toks=len(ts_src) // 4,
        symbols=ts_syms,
    )
    enc = enclosing_code_symbol(idx_file, start + 10)
    assert enc is not None and enc.qualname == "RateLimiter.checkQuota"

    outline = multilang_code_outline(ts_src, "typescript", {"checkquota"})
    assert outline is not None
    assert "RateLimiter.checkQuota" in outline
    assert len(outline) < len(ts_src) * 0.75

    # Rust
    rs_src = _sample_rust_file()
    rs_syms = parse_multilang_symbols(rs_src, "rust")
    assert any(s.qualname == "TokenBucket.try_consume" for s in rs_syms)
    rs_ext = extract_multilang_symbol(rs_src, "try_consume", "rust")
    assert rs_ext is not None and "try_consume" in rs_ext[2]

    # Go
    go_src = _sample_go_file()
    go_syms = parse_multilang_symbols(go_src, "go")
    assert any(s.qualname == "Store.Lookup" for s in go_syms)
    go_ext = extract_multilang_symbol(go_src, "Store.Lookup", "go")
    assert go_ext is not None and "func (s *Store) Lookup" in go_ext[2]


def test_expand_surgical_attachments_multilang_and_bypass(tmp_path: Path) -> None:
    ts_file = tmp_path / "limiter.ts"
    ts_file.write_text(_sample_ts_file(), encoding="utf-8")

    # Symbol slice @limiter.ts#RateLimiter.checkQuota
    res = expand_surgical_attachments("fix @limiter.ts#RateLimiter.checkQuota bug", tmp_path)
    assert res.tokens_saved > 50
    assert "RateLimiter.checkQuota" in res.expanded_prompt
    assert any(ev.get("strategy") == "code_slice" for ev in res.events)

    # Large file outline condensation when referencing whole file
    res_outline = expand_surgical_attachments("inspect @limiter.ts", tmp_path)
    assert res_outline.tokens_saved > 50
    assert "outline" in res_outline.expanded_prompt.lower()

    # Bypass returns raw full content with 0 saved tokens
    res_raw = expand_surgical_attachments("inspect @limiter.ts", tmp_path, bypass_diet=True)
    assert res_raw.tokens_saved == 0
    assert "export const computeScore" in res_raw.expanded_prompt
    assert "const v59 = a + b + 59;" in res_raw.expanded_prompt


def test_repo_radar_scouts_typescript_and_tracebacks(tmp_path: Path) -> None:
    src_dir = tmp_path / "src"
    src_dir.mkdir()
    (src_dir / "limiter.ts").write_text(_sample_ts_file(), encoding="utf-8")
    (src_dir / "bucket.rs").write_text(_sample_rust_file(), encoding="utf-8")

    hits = scout_candidate_targets("why does checkQuota fail at src/limiter.ts:15?", tmp_path)
    assert len(hits) >= 1
    assert any("limiter.ts" in h.rel_path and "checkQuota" in h.symbol for h in hits)

    rs_hits = scout_candidate_targets("fix try_consume in TokenBucket", tmp_path)
    assert any("bucket.rs" in h.rel_path and "try_consume" in h.symbol for h in rs_hits)


def test_log_compressor_folds_passing_keeps_failures_and_collapses_repeats() -> None:
    lines = [
        "\x1b[32mPASS\x1b[0m tests/test_a.py::test_1 PASSED",
        *[f"tests/test_suite.py::test_case_{i} PASSED" for i in range(45)],
        *["Downloading crate serde v1.0.210 (12ms)"] * 12,
        "FAILED tests/test_auth.py::test_token_refresh",
        "AssertionError: expected 200 but got 401",
        "E       assert resp.status == 200",
        "=== 45 passed, 1 failed in 3.12s ===",
    ]
    raw = "\n".join(lines)
    assert looks_like_log_or_tool_output(raw)

    comp = compress_tool_output(raw, label="pytest")
    assert comp.compressed is True
    assert comp.saved_tokens > 40
    assert "\x1b[" not in comp.text
    assert "FAILED tests/test_auth.py::test_token_refresh" in comp.text
    assert "AssertionError: expected 200 but got 401" in comp.text
    assert "×12" in comp.text
    assert "passing/chatter lines folded" in comp.text

    # check_fix_prompt automatically compresses noisy check output unless bypassed
    fake_check = SimpleNamespace(cmd="pytest", exit_code=1, timed_out=False, tail=raw)
    prompt_compressed = check_fix_prompt(fake_check)
    prompt_raw = check_fix_prompt(fake_check, bypass_diet=True)
    assert len(prompt_compressed) < len(prompt_raw)
    assert "AssertionError: expected 200 but got 401" in prompt_compressed


def test_cache_stable_prompt_and_cross_turn_dedup() -> None:
    clear_session_fingerprints("sess-test")
    p_build = frame_prompt("fix parser", mode="build")
    p_plan = frame_prompt("fix parser", mode="plan")
    # Invariant [REPLY STYLE: ...] prefix must come first and match across modes
    assert p_build.startswith("[REPLY STYLE:")
    assert p_plan.startswith("[REPLY STYLE:")
    assert p_build.split("\n\n")[0] == p_plan.split("\n\n")[0]

    # Attachment deduplication across turns
    big_body = "\n".join(f"line {i}: some stable code context value = {i}" for i in range(40))
    prompt = f"check this\n\n--- File: src/demo.ts ---\n{big_body}"
    first = deduplicate_attachment_blocks("sess-test", prompt, turn_index=1)
    assert first.saved_tokens == 0
    assert big_body in first.text

    second = deduplicate_attachment_blocks("sess-test", prompt, turn_index=2)
    assert second.saved_tokens > 40
    assert "unchanged since turn #1" in second.text

    # History turn deduplication
    repeated_prompt = "Explain the caching pipeline " + ("details " * 40)
    turns = [
        ("gemini", repeated_prompt, "First answer"),
        ("gemini", repeated_prompt, "Second answer"),
    ]
    dedup_turns, hist_saved = deduplicate_history_turns(turns)
    assert hist_saved > 20
    assert "repeat of turn #1" in dedup_turns[1][1]

    # 3-zone ordering
    assembled = assemble_cache_stable_prompt(
        reply_style="Lead with the answer.",
        history_block="[HISTORY]\nTurn 1",
        mode_notice="[MODE: BUILD]",
        user_prompt="Do X",
    )
    assert assembled.index("[REPLY STYLE:") < assembled.index("[HISTORY]") < assembled.index("[MODE: BUILD]")


def test_store_diet_events_and_cli_bypass_commands(tmp_path: Path) -> None:
    cfg = WakeupConfig(state_dir=tmp_path)
    store = WorkspaceStore(cfg)
    st = store.load_state()

    for i in range(25):
        store.record_diet_event(
            st,
            category="slice_saved_tokens",
            strategy="code_slice",
            label=f"file_{i}.ts",
            original_tokens=200,
            compressed_tokens=60,
            saved_tokens=140,
            language="typescript",
            preview_note="outline",
        )

    reloaded = store.load_state()
    assert reloaded.diet_stats["slice_saved_tokens"] == 25 * 140
    assert reloaded.diet_stats["baseline_input_tokens"] == 25 * 200
    assert len(reloaded.diet_events) == 20  # capped ring buffer

    report = format_diet_report(reloaded.diet_stats, paused=False)
    assert "Token Diet Ledger" in report
    total_line = next(line for line in report.splitlines() if "total saved" in line)
    assert f"{25 * 140:,}" in total_line

    # Cache reads are shown but never counted as saved.
    cache_report = format_diet_report({"cache_read_tokens": 1_000_000}, paused=False)
    assert "kv cache reads (not counted)" in cache_report
    assert "total saved:" in cache_report and "0 tok" in cache_report.split("total saved:")[1]

    # /diet off, /diet on, /diet reset & /raw
    dummy_ctx = SimpleNamespace(
        engine=SimpleNamespace(store=store),
        sessions=SimpleNamespace(state=reloaded),
        runtime=mock.MagicMock(),
        cwd=tmp_path,
        chat_id="default",
    )
    _cmd_diet("/diet off", dummy_ctx)
    assert dummy_ctx.sessions.state.diet_paused is True
    assert is_diet_bypassed(dummy_ctx.sessions.state) is True

    _cmd_diet("/diet on", dummy_ctx)
    assert dummy_ctx.sessions.state.diet_paused is False
    assert is_diet_bypassed(dummy_ctx.sessions.state) is False

    with mock.patch.dict(os.environ, {"WAKEUP_NO_DIET": "1"}):
        assert is_diet_bypassed(dummy_ctx.sessions.state) is True

    raw_res = _cmd_raw("/raw inspect full @limiter.ts", dummy_ctx)
    assert raw_res is not None
    assert raw_res.bypass_diet is True
    assert raw_res.ready_prompt == "inspect full @limiter.ts"

    _cmd_diet("/diet reset", dummy_ctx)
    after_reset = store.load_state()
    assert after_reset.diet_stats == {}
    assert after_reset.diet_events == []
