from agent_p_core.routing_log import append_routing, error_report, read_routing, snippet


def _row(tmp_path, **kw):
    base = dict(turn_id="t", prompt="hi", intent="local", route_agent="ollama", route_reason="r", triaged_local=True,
                epistemic_label="verified", escalated=False, final_agent="ollama", completed=True)
    base.update(kw)
    append_routing(tmp_path / "r.jsonl", **base)


def test_snippet_truncates_and_redacts():
    key = "sk-ant-" + "a" * 30
    out = snippet(f"use {key} " + "x" * 500)
    assert key not in out and len(out) <= 200


def test_error_report_counts_both_directions(tmp_path):
    _row(tmp_path)  # local
    _row(tmp_path, triaged_local=False, route_agent="claude", final_agent="claude")  # cloud
    rows = read_routing(tmp_path / "r.jsonl")
    rows[0]["label"] = "cloud"  # local answer that needed cloud
    rows[1]["label"] = "local"  # cloud call that could be local
    rep = error_report(rows)
    assert rep["local_should_have_been_cloud"] == 1 and rep["cloud_could_have_been_local"] == 1
