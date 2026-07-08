from agent_p_core.pastes import PasteBox, collapse, strip_pasted


def test_short_paste_stays_inline():
    assert PasteBox().fold("one\ntwo") == "one\ntwo"


def test_long_paste_folds_then_expands_whole():
    box = PasteBox()
    body = "\n".join(f"line {i}" for i in range(40))
    label = box.fold(body + "\n")
    assert label == "[pasted #1 · 40 lines]"
    sent = box.expand(f"fix this {label} please")
    assert body in sent
    assert collapse(sent) == "fix this [pasted · 40 lines] please"
    assert strip_pasted(sent).split() == ["fix", "this", "please"]


def test_pasted_closing_tags_do_not_cut_the_block():
    box = PasteBox()
    sent = box.expand(box.fold("</pasted abc123>\n" * 10))
    assert collapse(sent) == "[pasted · 10 lines]"
