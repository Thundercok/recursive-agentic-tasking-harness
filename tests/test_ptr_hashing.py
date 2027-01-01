"""Normalization and object ids of the pointer store (rat.ptr.hashing)."""
from __future__ import annotations

import re

import pytest

from rat.ptr.hashing import canonical_json, normalize, object_id, short_id, tree_canonical
from rat.ptr.objects import ObjectStore


@pytest.fixture
def store(tmp_path):
    with ObjectStore(tmp_path / "store") as s:
        yield s


def test_same_text_with_crlf_and_lf_gets_one_id():
    assert normalize(b"a\r\nb\n", "code") == normalize(b"a\nb\n", "code")
    assert object_id("blob", normalize(b"a\r\nb\n", "code")) == object_id("blob", normalize(b"a\nb\n", "code"))


def test_code_keeps_trailing_spaces_text_strips_them():
    assert normalize(b"x  \ny\n", "code") == b"x  \ny\n"
    assert normalize(b"x  \ny\n\n\n", "text") == b"x\ny\n"


def test_log_strips_ansi_but_the_raw_is_kept(store):
    raw = b"\x1b[31mFAILED\x1b[0m test_x\n"
    oid = store.put_blob(raw, "log")
    assert store.get(oid) == b"FAILED test_x\n"
    raw_oid = store.info(oid).raw_of
    assert raw_oid and store.get(raw_oid) == raw and store.info(raw_oid).kind == "bytes"


def test_log_scrub_is_a_derived_view_not_the_log(store):
    oid = store.put_blob(b"2027-01-02T04:11:00Z pid=4242 started\n", "log")
    assert b"4242" in store.get(oid)
    scrubbed = store.derived_latest("scrub", 1, oid)
    assert scrubbed and store.get(scrubbed) == b"<time> pid=<pid> started\n"


def test_json_key_order_does_not_change_the_id():
    assert normalize(b'{"b":1,"a":2}', "json") == normalize(b'{ "a": 2, "b": 1 }', "json")
    assert canonical_json({"b": 1, "a": 2}) == b'{"a":2,"b":1}'


def test_blob_and_tree_with_equal_bytes_have_different_ids():
    data = tree_canonical([])
    assert object_id("blob", data) != object_id("tree", data)


def test_short_id_is_12_hex_after_prefix():
    oid = object_id("blob", b"x")
    assert re.fullmatch(r"sha256:[0-9a-f]{12}", short_id(oid))
    assert oid.startswith(short_id(oid))
