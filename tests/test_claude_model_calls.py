from rat.adapters.claude_code import _ModelCalls


def _msg(mid, inp=0, out=0, cache=0):
    usage = {"input_tokens": inp, "output_tokens": out, "cache_read_input_tokens": cache}
    return {"id": mid, "usage": usage}


def test_model_calls_sum_every_call_not_just_the_last():
    calls = _ModelCalls()
    calls.observe(_msg("m1", inp=100, out=10))
    calls.observe(_msg("m2", inp=300, out=20, cache=1000))
    calls.observe(_msg("m3", inp=500, out=30, cache=2000))
    assert calls.total == 110 + 1320 + 2530
    assert calls.unmetered == 0


def test_streamed_blocks_of_one_message_count_once():
    calls = _ModelCalls()
    for _ in range(3):  # one API call streamed as three content-block events with the same id and usage
        calls.observe(_msg("m1", inp=100, out=10))
    calls.observe(_msg("m2", inp=200, out=5))
    assert calls.total == 110 + 205


def test_missing_usage_is_unknown_not_zero():
    calls = _ModelCalls()
    calls.observe({"id": "m1"})  # no usage dict at all
    assert calls.total is None
    assert calls.unmetered == 1


def test_partial_usage_sums_metered_calls_and_counts_the_rest():
    calls = _ModelCalls()
    calls.observe(_msg("m1", inp=100, out=10))
    calls.observe({"id": "m2"})
    assert calls.total == 110
    assert calls.unmetered == 1


def test_later_usage_for_an_unmetered_message_clears_it():
    calls = _ModelCalls()
    calls.observe({"id": "m1"})
    calls.observe(_msg("m1", inp=50, out=5))
    assert calls.total == 55
    assert calls.unmetered == 0


def test_zero_usage_message_is_metered_zero_not_unknown():
    calls = _ModelCalls()
    calls.observe(_msg("synthetic", inp=0, out=0))
    assert calls.total == 0
    assert calls.unmetered == 0


def test_messages_without_id_count_per_event():
    calls = _ModelCalls()
    calls.observe({"usage": {"input_tokens": 10, "output_tokens": 1}})
    calls.observe({"usage": {"input_tokens": 10, "output_tokens": 1}})
    assert calls.total == 22


def test_no_calls_observed_means_no_total():
    calls = _ModelCalls()
    assert calls.total is None
    assert calls.unmetered == 0


def test_split_sums_each_kind_once_per_message():
    from rat.adapters.base import TokenSplit

    calls = _ModelCalls()
    for _ in range(2):  # one message streamed twice
        calls.observe({"id": "m1", "usage": {"input_tokens": 5, "output_tokens": 40,
                                             "cache_creation_input_tokens": 9000, "cache_read_input_tokens": 0}})
    calls.observe({"id": "m2", "usage": {"input_tokens": 3, "output_tokens": 60,
                                         "cache_creation_input_tokens": 200, "cache_read_input_tokens": 9000}})
    assert calls.split == TokenSplit(input=8, output=100, cache_write=9200, cache_read=9000)
    assert _ModelCalls().split is None  # no usage seen: unknown, not zero
