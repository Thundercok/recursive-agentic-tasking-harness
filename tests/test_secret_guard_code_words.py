from pathlib import Path
from types import SimpleNamespace

from rat import envfile
from rat.commands import cmd_env
from rat.secret_guard import find_secrets


def test_type_annotations_and_prose_are_not_secrets():
    assert find_secrets("access_token: Optional[str] = None") == []
    assert find_secrets("interface U { password: undefined }") == []
    assert find_secrets("Validate the token: signature mismatch on login") == []


def test_real_values_are_still_found():
    assert [f.value for f in find_secrets("DB_PASSWORD: correcthorsebattery")] == ["correcthorsebattery"]
    assert [f.value for f in find_secrets("API_TOKEN=hunter2hunter2")] == ["hunter2hunter2"]


def test_env_set_with_a_space_is_caught_and_saved(tmp_path: Path, monkeypatch):
    line = "/env set STRIPE_WEBHOOK_KEY Zq8vR2mXkT4pL9wN3bY7cH1dF6gJ0sA5"
    found = find_secrets(line)
    assert [f.value for f in found] == ["Zq8vR2mXkT4pL9wN3bY7cH1dF6gJ0sA5"]
    monkeypatch.setattr(cmd_env, "getpass", lambda _p="": (_ for _ in ()).throw(AssertionError("no prompt")))
    ctx = SimpleNamespace(cwd=tmp_path, engine=SimpleNamespace(warm_pool=SimpleNamespace(close_project=lambda *_: None)))
    cmd_env._cmd_env(line, ctx)
    assert envfile.read(tmp_path) == {"STRIPE_WEBHOOK_KEY": "Zq8vR2mXkT4pL9wN3bY7cH1dF6gJ0sA5"}


def test_env_set_short_value_with_a_space_is_kept_out_of_history_and_saved(tmp_path: Path, capsys):
    line = "/env set MODE fast"
    assert [f.value for f in find_secrets(line)] == ["fast"]  # so the prompt history skips the line
    ctx = SimpleNamespace(cwd=tmp_path, engine=SimpleNamespace(warm_pool=SimpleNamespace(close_project=lambda *_: None)))
    cmd_env._cmd_env(line, ctx)
    assert envfile.read(tmp_path) == {"MODE": "fast"}
    assert "fast" not in capsys.readouterr().out
