"""`python -m rat.desk <module>.<function>`: run one Web Desk route, its JSON payload on stdin.
`python -m rat.desk --serve`: run routes one after another in one process (rat/desk/serve.py)."""
from __future__ import annotations

import json
import sys

from rat.desk import resolve


def main(argv: list[str]) -> int:
    if argv == ["--serve"]:
        from rat.desk.serve import serve
        return serve()
    if len(argv) != 1:
        print("usage: python -m rat.desk <module>.<function>  (JSON payload on stdin) | --serve", file=sys.stderr)
        return 2
    try:
        fn = resolve(argv[0])
    except LookupError as exc:
        print(exc, file=sys.stderr)
        return 2
    fn(json.loads(sys.stdin.read() or "{}"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
