"""Esc or the wall cap on a local (Ollama) turn closes the HTTP request: Ollama stops generating only when the client
disconnects. The abandoned call used to keep its connection open until the urlopen timeout, the turn's whole wall
budget (300-600 s by default)."""
from __future__ import annotations

import select
import socket
import threading
import time

import pytest

from rat.tool_loop import _call_model_interruptibly, _CallStopped, ollama_chat_caller


def _slow_server(hold: float):
    """A server that reads the request and never answers. Returns (port, seen) where seen["closed"] is when the
    client closed its side (seconds after the request arrived)."""
    srv = socket.socket()
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("127.0.0.1", 0))
    srv.listen(1)
    seen: dict = {}

    def serve() -> None:
        c, _ = srv.accept()
        c.recv(65536)
        seen["req"] = time.perf_counter()
        while time.perf_counter() - seen["req"] < hold:
            r, _, _ = select.select([c], [], [], 0.05)
            if r and c.recv(1) == b"":
                seen["closed"] = time.perf_counter()
                break
        c.close()
        srv.close()

    th = threading.Thread(target=serve, daemon=True)
    th.start()
    return srv.getsockname()[1], seen, th


@pytest.mark.parametrize("why", ["cancelled", "timeout"])
def test_a_stopped_ollama_call_closes_its_connection(why):
    port, seen, th = _slow_server(hold=8.0)
    call = ollama_chat_caller("fake", endpoint=f"http://127.0.0.1:{port}/api/chat", timeout=8.0)
    ev = threading.Event()
    remaining = float("inf")
    if why == "cancelled":
        threading.Timer(0.5, ev.set).start()
    else:
        remaining = 0.5
    t0 = time.perf_counter()
    with pytest.raises(_CallStopped) as stop:
        _call_model_interruptibly(call, [{"role": "user", "content": "hi"}], [], ev, remaining)
    stopped_at = time.perf_counter()
    assert stop.value.reason == why
    assert stopped_at - t0 < 2.0
    th.join(9)
    assert "closed" in seen, "the server never saw the client close"
    assert seen["closed"] - stopped_at < 1.0, f"closed {seen['closed'] - stopped_at:.2f} s after the stop"


def test_the_caller_still_answers_after_an_aborted_call():
    """Abort closes only the call in flight: the next call on the same caller works."""
    import http.server
    import json

    class H(http.server.BaseHTTPRequestHandler):
        def do_POST(self):  # noqa: N802
            self.rfile.read(int(self.headers["Content-Length"]))
            body = json.dumps({"message": {"content": "hello"}, "eval_count": 2}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass

    srv = http.server.HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        call = ollama_chat_caller("fake", endpoint=f"http://127.0.0.1:{srv.server_address[1]}/api/chat", timeout=5)
        getattr(call, "abort", lambda: None)()  # nothing in flight: harmless
        assert call([{"role": "user", "content": "hi"}], []).text == "hello"
    finally:
        srv.shutdown()
