"""The one error of the pointer store. Codes: BAD_PTR, BAD_INPUT, NOT_FOUND, GONE, AMBIGUOUS, CAS_MISMATCH, DENIED,
TOO_LARGE, NO_MODEL, NOT_A_REPO, BUDGET (a child's deref budget is spent),
NO_SESSION (a tool that needs a child session ran outside one)."""
from __future__ import annotations


class PtrError(Exception):
    """A refused or failed pointer operation. `detail` is plain data (current oid, candidates, symbol names...)."""

    def __init__(self, code: str, message: str, detail: dict | None = None) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
        self.detail = dict(detail or {})

    def to_dict(self) -> dict:
        return {"code": self.code, "message": self.message, "detail": self.detail}
