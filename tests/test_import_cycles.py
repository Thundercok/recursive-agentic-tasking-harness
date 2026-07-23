"""No module of rat joins an import cycle. The files are parsed, never imported."""
from __future__ import annotations

import ast
from pathlib import Path

# The modules that were already cyclic. Only take names out: a new cycle gets fixed, not listed.
KNOWN_CYCLIC: frozenset[str] = frozenset("""
    rat.application rat.commands.cmd_session rat.commands.cmd_settings rat.commands.dispatch
    rat.commands.find_file rat.commands.open_file rat.commands.pickers rat.commands.registry rat.commands.types
    rat.context_controller rat.engine rat.escalation rat.health rat.intent rat.probe rat.resource_policy
    rat.routing rat.runtime rat.token_diet rat.token_diet_radar rat.tree rat.turn_context rat.turn_plan rat.ui
    rat.ui.blocks rat.ui.dock rat.ui.events rat.ui.prompter rat.ui.tree_view rat.watcher
""".split())


def _runtime_imports(node: ast.AST):
    """Every import that can run, those inside functions too."""
    if isinstance(node, (ast.Import, ast.ImportFrom)):
        yield node
    children = ast.iter_child_nodes(node)
    if isinstance(node, ast.If) and ast.unparse(node.test) in ("TYPE_CHECKING", "typing.TYPE_CHECKING"):
        children = node.orelse  # only the else branch runs
    for child in children:
        yield from _runtime_imports(child)


def import_graph(root: Path) -> dict[str, set[str]]:
    """Module -> the modules of the package at `root` that its code names."""
    paths = {}
    for path in root.rglob("*.py"):
        parts = path.relative_to(root.parent).with_suffix("").parts
        paths[".".join(parts[:-1] if parts[-1] == "__init__" else parts)] = path
    graph = {}
    for module, path in paths.items():
        package = module if path.name == "__init__.py" else module.rpartition(".")[0]
        targets = set()
        for node in _runtime_imports(ast.parse(path.read_bytes())):
            if isinstance(node, ast.Import):
                targets.update(alias.name for alias in node.names)
                continue
            base = node.module or ""
            if node.level:
                parents = package.split(".")
                base = ".".join(parents[:len(parents) - node.level + 1] + ([base] if base else []))
            # `from x import y` names the submodule x.y if there is one, else something defined in x
            targets.update(f"{base}.{a.name}" if f"{base}.{a.name}" in paths else base for a in node.names)
        graph[module] = targets & paths.keys()
    return graph


def shortest_cycle(graph: dict[str, set[str]], start: str) -> list[str] | None:
    """The shortest chain of imports from `start` back to itself, or None."""
    queue, seen = [[start]], set()
    for chain in queue:  # grows while we walk it: breadth first
        for target in sorted(graph[chain[-1]]):
            if target == start:
                return chain + [start]
            if target not in seen:
                seen.add(target)
                queue.append(chain + [target])
    return None


def cycles(root: Path) -> dict[str, str]:
    """Each module that is in an import cycle -> one short cycle through it."""
    graph = import_graph(root)
    found = {module: shortest_cycle(graph, module) for module in sorted(graph)}
    return {module: " -> ".join(chain) for module, chain in found.items() if chain}


def test_no_new_import_cycles():
    found = cycles(Path(__file__).resolve().parents[1] / "rat")
    errors = [f"{module} is now in an import cycle: {cycle}. Move the shared code to a module both can import."
              for module, cycle in found.items() if module not in KNOWN_CYCLIC]
    errors += [f"{module} is no longer in an import cycle: delete it from KNOWN_CYCLIC."
               for module in sorted(KNOWN_CYCLIC - found.keys())]
    assert not errors, "\n".join(errors)


def test_the_check_sees_a_cycle_closed_inside_a_function(tmp_path):
    toy = tmp_path / "toy"
    toy.mkdir()
    (toy / "__init__.py").write_text("")
    (toy / "a.py").write_text("from toy import b\n")
    (toy / "b.py").write_text("def late():\n    from .a import thing\n")
    assert cycles(toy) == {"toy.a": "toy.a -> toy.b -> toy.a", "toy.b": "toy.b -> toy.a -> toy.b"}

    # an import for the type checker alone never runs, so it closes no cycle
    (toy / "b.py").write_text("from typing import TYPE_CHECKING\nif TYPE_CHECKING:\n    import toy.a\n")
    assert cycles(toy) == {}
