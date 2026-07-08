from agent_p_core.agy_usage import parse_usage

SAMPLE = """Quota:
Gemini Models          Weekly Limit Remaining     48%       2026-12-13 11:02 +07
Gemini Models          Five Hour Limit Remaining  6%        2026-12-07 02:48 +07
Claude and GPT models  Weekly Limit Remaining     0%        2026-12-10 23:02 +07
Claude and GPT models  Five Hour Limit Remaining  disabled
"""


def test_parse_usage_real_output():
    assert parse_usage(SAMPLE) == {
        "agy-gemini": {"seven_day_rem": 48, "five_hour_rem": 6},
        "agy-claude": {"seven_day_rem": 0, "five_hour_rem": None},
    }
