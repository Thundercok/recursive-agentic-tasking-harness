from pathlib import Path

from rat.ui.text import short_paths


def test_cwd_at_filesystem_root_keeps_slashes():
    assert short_paths("Reading /etc/nginx/nginx.conf", Path("/")) == "Reading /etc/nginx/nginx.conf"


def test_cwd_inside_project_still_shortens(tmp_path):
    assert short_paths(f"Reading {tmp_path.resolve()}/a/b.py", tmp_path) == "Reading a/b.py"
