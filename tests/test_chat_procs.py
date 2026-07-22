"""Agent processes per chat: a process is owned by the chat whose worker thread started it."""
from __future__ import annotations

import subprocess
import sys

from rat import lifeline
from rat.procs import Proc, owned_counts


def test_owned_counts_adds_the_agent_and_its_helpers_per_chat():
    table = [
        Proc(10, 1, "00:01", "agy --task a"),
        Proc(11, 10, "00:01", "helper a1"),
        Proc(12, 11, "00:01", "helper a2"),
        Proc(20, 1, "00:02", "claude -p b"),
        Proc(30, 1, "00:03", "unrelated"),
    ]
    counts, gone = owned_counts({10: "chat-a", 20: "chat-b", 99: "chat-c"}, table)
    assert counts == {"chat-a": 3, "chat-b": 1}
    assert gone == [99]  # a chat whose agent has ended is reported so the owner can be forgotten


def test_popen_records_the_chat_only_inside_run_owned():
    code = "import time; time.sleep(30)"
    def start():
        child = lifeline.popen([sys.executable, "-c", code], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               start_new_session=True)
        return child

    owned = lifeline.run_owned("proj:chat-1", start)
    child = owned()
    try:
        assert lifeline.owners().get(child.pid) == "proj:chat-1"
    finally:
        child.kill()
        child.wait()
        lifeline.forget_owners([child.pid])

    plain = lifeline.popen([sys.executable, "-c", code], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           start_new_session=True)
    try:
        assert plain.pid not in lifeline.owners()
    finally:
        plain.kill()
        plain.wait()
        lifeline.forget_owners([plain.pid])
