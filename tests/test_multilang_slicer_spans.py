"""Regression tests: symbol spans from the TS/JS/Rust/Go slicer."""
from __future__ import annotations

from rat.multilang_slicer import extract_multilang_symbol, parse_multilang_symbols


def _spans(src: str, lang: str) -> dict[str, tuple[int, int]]:
    return {s.qualname: (s.start_line, s.end_line) for s in parse_multilang_symbols(src, lang)}


def test_rust_lifetimes_are_not_char_literals() -> None:
    src = (
        "pub fn first<'a>(x: &'a str) -> &'a str {\n"
        "    let n = x.len();\n"
        "    &x[..n]\n"
        "}\n"
        "\n"
        "pub struct Parser<'a> {\n"
        "    src: &'a str,\n"
        "}\n"
        "\n"
        "impl<'a> Parser<'a> {\n"
        "    pub fn peek(&self) -> &'a str {\n"
        "        self.src\n"
        "    }\n"
        "\n"
        "    pub fn next(&mut self) -> Option<char> {\n"
        "        let c = '{';\n"
        "        None\n"
        "    }\n"
        "}\n"
        "\n"
        "pub fn name() -> &'static str {\n"
        "    \"x\"\n"
        "}\n"
    )
    spans = _spans(src, "rust")
    assert spans["first"] == (1, 4)
    assert spans["Parser"] == (6, 8)
    assert spans["impl:Parser"] == (10, 19)
    assert spans["Parser.peek"] == (11, 13)
    assert spans["Parser.next"] == (15, 18)
    assert spans["name"] == (21, 23)
