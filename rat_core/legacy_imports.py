"""Import aliases for the Agent-P package names (Dec 11-14 2026).

``import agent_p_core.engine`` returns the very module object ``rat_core.engine`` (and ``agent_p.X`` returns
``rat.X``), so monkeypatching, isinstance checks and module-level state stay shared between the two names.
``python -m agent_p_core.cli`` runs ``rat_core.cli`` as ``__main__``. New code imports ``rat`` / ``rat_core``.
"""

from __future__ import annotations

import importlib
import importlib.abc
import importlib.util
import sys


class _AliasLoader(importlib.abc.Loader):
    def __init__(self, target: str) -> None:
        self._target = target

    def create_module(self, spec):
        return importlib.import_module(self._target)

    def exec_module(self, module) -> None:  # the target module is already executed
        pass

    def get_code(self, fullname):
        spec = importlib.util.find_spec(self._target)
        return spec.loader.get_code(self._target)

    def is_package(self, fullname) -> bool:
        spec = importlib.util.find_spec(self._target)
        return spec.submodule_search_locations is not None


class _AliasFinder(importlib.abc.MetaPathFinder):
    def __init__(self, old: str, new: str) -> None:
        self.old = old
        self.new = new

    def find_spec(self, fullname, path=None, target=None):
        if not fullname.startswith(self.old + "."):
            return None
        new_name = self.new + fullname[len(self.old):]
        if importlib.util.find_spec(new_name) is None:
            return None
        return importlib.util.spec_from_loader(fullname, _AliasLoader(new_name))


def install(old: str, new: str) -> None:
    """Make ``old`` and every ``old.X`` resolve to ``new`` / ``new.X``."""
    if not any(isinstance(f, _AliasFinder) and f.old == old for f in sys.meta_path):
        sys.meta_path.insert(0, _AliasFinder(old, new))
    sys.modules[old] = importlib.import_module(new)
