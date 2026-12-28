from rat.pastes import PasteBox, collapse, strip_pasted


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


def test_a_task_sent_as_a_paste_is_named_by_its_first_line():
    from rat.pastes import headline

    box = PasteBox()
    sent = box.expand(box.fold("\n\n# Let the export read images\n" + "more\n" * 10))
    assert headline(sent) == "Let the export read images"
    assert headline("fix this " + sent) == "fix this [pasted · 11 lines]"
    assert headline("\n  plain  request \nmore") == "plain request"
    assert headline("[pasted · 8 lines]") == "[pasted · 8 lines]" and headline("") == ""


def test_the_chat_and_its_turn_line_carry_that_name(tmp_path):
    from rat.config import WakeupConfig
    from rat.store import SessionTurn, WorkspaceStore
    from rat.ui.blocks import format_turn_marker

    box = PasteBox()
    sent = box.expand(box.fold("Let the export read images\n" + "more\n" * 10))
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    store.ensure_chat(tmp_path, "c-new", sent)
    store.append_turn(tmp_path, SessionTurn.make("claude", sent, "ok", "verified"), chat_id="c-new")
    store.append_turn(tmp_path, SessionTurn.make("claude", sent, "ok", "verified"), chat_id="c-old")
    store.rename_chat(tmp_path, "c-old", "[pasted · 8 lines]")  # a title saved before this
    for cid in ("c-new", "c-old"):
        assert store.get_chat_title(tmp_path, cid) == "Let the export read images"
    assert {c.title for c in store.list_chats(tmp_path)} == {"Let the export read images"}
    assert "Let the export read images" in format_turn_marker(sent, width=100)
