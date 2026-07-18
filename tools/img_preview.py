"""Print the terminal preview of an image: python tools/img_preview.py FILE [COLS] [ROWS]."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from rat.image_info import default_mode, render_preview  # noqa: E402

a = sys.argv[1:]
if not a or a[0] in ("-h", "--help"):
    print("usage: python tools/img_preview.py FILE [COLS] [ROWS]", file=sys.stderr)
    sys.exit(2)
if not Path(a[0]).is_file():
    print(f"img_preview: no such file: {a[0]}", file=sys.stderr)
    sys.exit(1)
print(render_preview(Path(a[0]), int(a[1]) if len(a) > 1 else 64, int(a[2]) if len(a) > 2 else 14, default_mode()) or "(no preview: NO_COLOR set, Pillow missing, or file unreadable)")
