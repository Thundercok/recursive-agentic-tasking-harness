from rat.runtime import ParagraphBuffer


def test_flush_does_not_duplicate_a_closing_fence_without_newline():
    pb = ParagraphBuffer()
    out = pb.feed("Here is the fix:\n\n```python\nprint('hi')\n```")
    out.append(pb.flush())
    assert out == ["Here is the fix:", "```python\nprint('hi')\n```"]


def test_flush_still_closes_an_unterminated_fence():
    pb = ParagraphBuffer()
    pb.feed("```python\nprint('hi')\n")
    assert pb.flush() == "```python\nprint('hi')\n```"
