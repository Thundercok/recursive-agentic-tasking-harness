"""The pointer grammar (rat.ptr.pointer)."""
from __future__ import annotations

import pytest

from rat.ptr.errors import PtrError
from rat.ptr.pointer import Pointer, format_pointer, parse_pointer

OID = "sha256:" + "ab" * 32


@pytest.mark.parametrize("text", [
    f"ptr://blob/{OID}",
    "ptr://blob/sha256:9f2c1a0b3d4e#L10-40",
    "ptr://blob/sha256:9f2c1a0b#sym=Foo.run",
    "ptr://tree/sha256:9f2c1a0b3d4e",
    "ptr://tree/sha256:9f2c1a0b3d4e/src/main.py",
    "ptr://repo/rat/cli.py@wt",
    "ptr://repo/rat/cli.py#L1-20@8d55b10fd",
    "ptr://repo/rat/cli.py#sym=main@wt",
    "ptr://ref/tree/ab12/leaf-3/result",
    "ptr://ref/task/t1@sha256:9f2c1a0b3d4e",
    "ptr://derived/summary/v1/sha256:9f2c1a0b3d4e",
])
def test_round_trip(text):
    assert format_pointer(parse_pointer(text)) == text


def test_parts_are_parsed():
    p = parse_pointer("ptr://repo/a/b.py#L3-9@wt")
    assert p == Pointer("repo", "a/b.py", (3, 9), None, "wt")


@pytest.mark.parametrize("text", [
    "ptr://agent/x",
    "ptr://blob/notahash",
    "ptr://blob/sha256:9f2c1a0b#L5-2",
    "blob/sha256:9f2c1a0b",
    "ptr://ref/has space",
    "ptr://repo/a.py",
    "ptr://ref/x#L1-2",
])
def test_bad_pointers_are_refused(text):
    with pytest.raises(PtrError) as err:
        parse_pointer(text)
    assert err.value.code == "BAD_PTR"
