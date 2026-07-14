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


def test_multiline_template_literal_does_not_close_enclosing_block() -> None:
    src = (
        "export function render(name) {\n"
        "  const html = `\n"
        "    <div class=\"x\">\n"
        "      ${name}\n"
        "    </div>`;\n"
        "  return html;\n"
        "}\n"
        "\n"
        "export const tpl = `\n"
        "export function fake() {\n"
        "`;\n"
        "\n"
        "export class Widget {\n"
        "  draw() {\n"
        "    return `a\n"
        "}`;\n"
        "  }\n"
        "  size() {\n"
        "    return 2;\n"
        "  }\n"
        "}\n"
        "\n"
        "export function last() {\n"
        "  return 3;\n"
        "}\n"
    )
    spans = _spans(src, "javascript")
    assert "fake" not in spans
    assert spans["render"] == (1, 7)
    assert spans["Widget"] == (13, 21)
    assert spans["Widget.draw"] == (14, 17)
    assert spans["Widget.size"] == (18, 20)
    assert spans["last"] == (23, 25)


def test_braces_inside_parameter_list_do_not_end_the_function() -> None:
    src = (
        "export function Button({ label, onClick }: Props) {\n"
        "  const cls = \"btn\";\n"
        "  return <button className={cls} onClick={onClick}>{label}</button>;\n"
        "}\n"
        "\n"
        "function retry(opts: { tries: number }) {\n"
        "  for (let i = 0; i < opts.tries; i++) {\n"
        "    attempt();\n"
        "  }\n"
        "}\n"
        "\n"
        "export function Card({\n"
        "  title,\n"
        "}: CardProps) {\n"
        "  useEffect(() => {\n"
        "    load();\n"
        "  }, []);\n"
        "  return title;\n"
        "}\n"
        "\n"
        "export const Memo = memo(function Memo() {\n"
        "  const a = 1;\n"
        "  return a;\n"
        "});\n"
    )
    spans = _spans(src, "typescript")
    assert spans["Button"] == (1, 4)
    assert spans["retry"] == (6, 10)
    assert spans["Card"] == (12, 19)
    assert spans["Memo"] == (21, 24)
    got = extract_multilang_symbol(src, "Button", "typescript")
    assert got is not None and got[:2] == (1, 4)


def test_multiline_inline_param_type_does_not_end_the_function() -> None:
    src = (
        "function TabButton({\n"
        "  active,\n"
        "  label,\n"
        "}: {\n"
        "  active: boolean;\n"
        "  label: string;\n"
        "}) {\n"
        "  return label;\n"
        "}\n"
    )
    assert _spans(src, "typescript")["TabButton"] == (1, 9)


def test_inline_object_return_type_does_not_end_the_function() -> None:
    src = (
        "export function build(opts: {\n"
        "  raw: string;\n"
        "}): {\n"
        "  messages: Array<{ role: string }>;\n"
        "} {\n"
        "  const { raw } = opts;\n"
        "  return { messages: [] };\n"
        "}\n"
    )
    assert _spans(src, "typescript")["build"] == (1, 8)
