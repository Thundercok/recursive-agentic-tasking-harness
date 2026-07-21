import sys

if not __package__:
    # Run as a folder (`uv run rat`, `python rat`): Python put rat/ itself on sys.path, not the folder that holds it.
    from pathlib import Path

    here = Path(__file__).resolve().parent
    sys.path[:] = [p for p in sys.path if Path(p or ".").resolve() != here]
    sys.path.insert(0, str(here.parent))

from rat.cli import main

raise SystemExit(main())
