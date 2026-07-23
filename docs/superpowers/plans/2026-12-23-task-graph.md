# Task Graph Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/tree` compiles its plan, runs independent steps in parallel worktrees, repairs within bounds, and says whether the result is proven.

**Architecture:** The plan model and its checks move from `rat/tree.py` to a pure module, `rat/graph.py`. Git work for one step lives in `rat/leaf_space.py`. `TreeRun` keeps budget, resume and events, and gains a scheduler. New `Hooks` fields are optional; without them the tree runs one step at a time in the folder, as today.

**Tech Stack:** Python 3.11+, git, jsonschema, pytest. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-23-task-graph-design.md`

## Global Constraints

- Work in a separate git worktree: another session is changing the main checkout.
- **No commit, push or tag** until the user asks (their CLAUDE.md overrides the skill's commit steps). No AI attribution lines.
- Default 3 parallel leaves, allowed 1 to 8; 1 replan per leaf; 2 repair rounds; at most 8 planned leaves.
- Saved trees from before this change must still load and resume.
- Never touch the user's branch, index or stash. Never merge a linked name (`node_modules`, `.venv`, `venv`, `.env`).
- UI stays inline; every row fits 80 columns.
- After each task run its own test files. At the end of tasks 4, 6 and 8 run the whole suite, six processes at a time ("the shards" below):

```bash
ls tests/test_*.py | xargs -n 8 -P 6 uv run python -m pytest -q -p no:cacheprovider; echo "exit $?"
```

Expected: `exit 0`.

## Review Focus

1. The user edits a file while a step changes the same file: their edit survives and the step fails with a merge message (Task 3).
2. The project needs `node_modules` or `.venv` to run its checks: they work in a step's worktree and never enter the patch (Task 3).
3. RAT is killed mid-step: resume removes the leftover worktrees and reruns only unfinished steps (Task 4).
4. Two steps hit the budget cap together: one question at a time, and one yes serves both (Task 4).
5. The project is a subfolder of the repo: `files` are read relative to that subfolder (Task 3).

---

### Task 1: `big` eval tier

**Files:**
- Create: `evals/tasks/big-r9-first-four.toml`, `big-r9-last-four.toml`, `big-r9-all-eight.toml`
- Modify: `rat/evals.py` (`TIERS`)
- Test: `tests/test_evals.py`

**Interfaces:**
- Produces: tier `"big"`; three task ids as above.

| Task | base | fix | Reuses prompts and `check_files` of | timeout_s | est_steps |
|---|---|---|---|---|---|
| first-four | `21fd3d6d^` | `13fadadf` | multi-no-agent, medium-trim-empty, medium-verifier-advice, multi-big-prompt | 1800 | 4 |
| last-four | `e50d6f9d^` | `54b9d4f7` | multi-job-delivery, medium-claude-reset-times, easy-queue-after-bg, multi-apply-binary | 1800 | 4 |
| all-eight | `21fd3d6d^` | `54b9d4f7` | all eight | 3600 | 8 |

- [ ] **Step 1: Failing test.** Rename `test_the_twelve_tasks_load_with_four_per_tier_and_real_commits` to `test_the_tasks_load_by_tier_with_real_commits`; assert 15 tasks and tiers `["big"] * 3 + ["easy"] * 4 + ["medium"] * 4 + ["multi"] * 4`. Keep its commit and file checks.
- [ ] **Step 2:** Run `uv run python -m pytest -q tests/test_evals.py`. Expected: that test fails, 12 is not 15.
- [ ] **Step 3:** `TIERS = ("easy", "medium", "multi", "big")`. Write the three files. Each prompt is `Fix these N independent problems. Add tests for each.` followed by the source prompts, numbered, texts unchanged. `check` runs pytest on all of its `check_files`.
- [ ] **Step 4:** Tests pass. Then validate the three at the same time, each as `uv run rat eval --validate --tasks <id>`. Expected: all valid.

### Task 2: `rat/graph.py`, the plan compiler

**Files:**
- Create: `rat/graph.py`, `tests/test_graph.py`
- Modify: `rat/tree.py` (moved names are imported back, so `from rat.tree import parse_plan, Node` still works), `tests/test_tree.py`

**Interfaces:**
- Moves unchanged from `rat/tree.py`: `Node`, `PLAN_SCHEMA`, `LEAF_SCHEMA`, `MAX_LEAVES`, `MAX_CHILDREN`, `_json_objects`, `_schema_errors`, `_node`, `_graph_errors`, `_expand`, `_leaf_deps`, `_order`, `parse_plan`.
- Produces:
  - `Node.after: list[str]` and `Node.no_check: str`, both empty by default; `no_check` is also a leaf schema property.
  - `leaf_errors(leaf: Node) -> list[str]`: bad paths, missing check. Used by `parse_plan` and by the replan.
  - `may_overlap(a: Node, b: Node) -> bool`: same path, or one is a folder holding the other; no `files` overlaps everything.
  - `serialize_writers(nodes: list[Node], rank: Callable[[Node], int] | None = None) -> list[str]`: adds `after` edges in place, returns one note per edge. Default rank is plan order; the lower rank runs first. A pair already ordered through `depends_on` or `after`, directly or not, gets no edge.
  - `ready_leaves(nodes: list[Node]) -> list[Node]`: `waiting` leaves whose dependencies are `done` and whose `after` leaves are `done`, `failed` or `skipped`.

- [ ] **Step 1: Failing tests** in `tests/test_graph.py`. `mk(id, files=(), deps=(), **kw)` returns a leaf `Node`.

```python
def test_two_steps_on_one_file_are_ordered_and_the_note_says_why():
    a, b = mk("a", ["rat/x.py"]), mk("b", ["rat/x.py"])
    assert serialize_writers([a, b]) == ["b waits for a: both may change rat/x.py"]
    assert (a.after, b.after, b.depends_on) == ([], ["a"], [])

def test_a_folder_overlaps_the_files_in_it_but_not_a_similar_name():
    assert may_overlap(mk("a", ["rat/ui/"]), mk("b", ["rat/ui/dock.py"]))
    assert not may_overlap(mk("a", ["rat/ui"]), mk("b", ["rat/ui_text.py"]))

def test_a_step_without_files_runs_alone():
    ns = [mk("a", ["x"]), mk("b"), mk("c", ["y"])]
    serialize_writers(ns)
    assert ready_leaves(ns) == [ns[0]]

def test_an_indirect_dependency_needs_no_edge():
    ns = [mk("a", ["x"]), mk("b", ["y"], deps=["a"]), mk("c", ["x"], deps=["b"])]
    assert serialize_writers(ns) == [] and ns[2].after == []

def test_after_waits_for_the_end_and_depends_on_needs_success():
    a, b, c = mk("a", ["x"], status="failed"), mk("b", ["x"]), mk("c", ["y"], deps=["a"])
    b.after = ["a"]
    assert ready_leaves([a, b, c]) == [b]

@pytest.mark.parametrize("files", [["/etc/x"], ["../x"], ["a/../../x"], ["tests/*.py"]])
def test_bad_paths_are_plan_errors(files):
    assert leaf_errors(mk("a", files, check="true"))

def test_a_step_needs_a_check_or_a_reason():
    assert "check" in leaf_errors(mk("a", ["x"]))[0]
    assert leaf_errors(mk("a", ["x"], no_check="docs only")) == []
```

  Also test that ids `fix1` and `root` are rejected by `parse_plan`, that a group needs no check, and that a group's `depends_on` reaches its children in `ready_leaves`.
- [ ] **Step 2:** Run `uv run python -m pytest -q tests/test_graph.py`. Expected: import error.
- [ ] **Step 3:** Implement. `rat/graph.py` imports nothing from `rat`.
- [ ] **Step 4:** In `rat/tree.py`: call `serialize_writers` after a valid plan and emit one `plan_note` event per note; `format_event` prints `  order: <note>`. `PLAN_PROMPT` rules now say: list every file the step may change, tests included, as files or folders and never wildcards; steps that share no file run at the same time; give `check`, or `no_check` with the reason. The replan rejects a leaf with `leaf_errors`.
- [ ] **Step 5:** Test helpers `leaf()` in `tests/test_tree.py` and `PLAN` in `tests/test_tree_cli.py` (and any other plan fixture that fails) add `"no_check": "test"` when `check` is empty. Run `tests/test_graph.py tests/test_tree.py tests/test_tree_cli.py tests/test_tree_view.py tests/test_evals.py`. Expected: pass.

### Task 3: `rat/leaf_space.py`, one worktree per step

**Files:**
- Create: `rat/leaf_space.py`, `tests/test_leaf_space.py`

**Interfaces:**
- Consumes: `create_worktree`, `cleanup_worktree`, `snapshot_tree`, `repo_toplevel`, `has_commit`, `_run_git`, `_DIFF_ARGS` from `rat/worktree.py`.
- Produces:
  - `LINKED = ("node_modules", ".venv", "venv", ".env")`
  - `@dataclass LeafSpace: workdir: Path; path: Path; base_tree: str; wt: TaskWorktree` (`path` is the step's equivalent of `workdir`)
  - `open_space(workdir: Path, name: str, tree: str | None = None) -> LeafSpace | None`: `tree` defaults to a snapshot of now; `None` outside a repo or before the first commit.
  - `changed_files(s: LeafSpace) -> list[str]`: relative to `workdir`; a file outside it starts with `../`.
  - `patch(s: LeafSpace) -> bytes`: binary-safe, linked names excluded.
  - `merge(s: LeafSpace) -> tuple[bool, str]`: applies the patch to the folder, all or nothing; the string is git's reason.
  - `close(s: LeafSpace) -> None`; `remove_leftovers(workdir: Path, prefix: str) -> None`.
- The chain is proven in a scratch repo: `snapshot_tree`, `git commit-tree <tree> -p HEAD`, `git worktree add --detach`, `git diff --binary <base> <after> -- . ':(exclude)<name>'`, `git apply`. `diff_between` drops binary files and cuts at 2 MB, and `_run_git` decodes output as text, which damages files that are not UTF-8: make and apply the patch as raw bytes, uncut. Run git diff and apply from the repo root. A linked name is excluded at `workdir`'s level.

- [ ] **Step 1: Failing tests** against real temporary repos:
  - `test_the_space_has_uncommitted_and_untracked_work`
  - `test_merge_brings_text_binary_new_and_deleted_files_and_leaves_head_index_and_branches_alone`: compare `git rev-parse HEAD`, `git diff --cached`, `git branch` before and after.
  - `test_linked_folders_work_in_the_space_and_never_reach_the_patch`: ignore rule `node_modules/`; a file inside is readable in the space; `changed_files` is `[]`.
  - `test_a_user_edit_made_meanwhile_survives_and_the_merge_fails`: both change line 1 of `a.txt`; `merge` returns `False`, the user's text is still there and no other file of the patch was applied.
  - `test_a_project_in_a_subfolder_uses_its_own_paths`: `sub/s.txt` reads as `s.txt`, a root file as `../a.txt`.
  - `test_a_latin1_file_and_a_3_mb_change_merge_byte_for_byte`
  - `test_no_repo_or_no_commit_gives_none`
  - `test_leftovers_with_the_prefix_go_and_others_stay`
- [ ] **Step 2:** Run the file. Expected: import error.
- [ ] **Step 3:** Implement. `git commit-tree` passes its own `user.name` and `user.email` (`rat`, `rat@localhost`), since the user may have none set.
- [ ] **Step 4:** Run the file. Expected: pass.

### Task 4: Parallel scheduler

**Files:**
- Modify: `rat/tree.py` (`Tree`, `Hooks`, `TreeRun`, `engine_hooks`, `run_tree`, `parse_tree_args`), `rat/engine.py` (`_execute_once`), `rat/cli.py`, `rat/commands/cmd_session.py` (both `/tree` paths)
- Test: `tests/test_tree_parallel.py` (new), `tests/test_tree.py`, `tests/test_tree_cli.py`

**Interfaces:**
- Consumes: `ready_leaves`, `serialize_writers`, `leaf_errors` (Task 2); `LeafSpace` and its functions (Task 3).
- Produces:
  - `Tree.parallel: int = 3`, saved. `new_tree(..., parallel=3)`, `run_tree(..., parallel: int | None = None)`, `--parallel N`; `parse_tree_args` returns key `parallel` (`None` when absent, `ValueError` outside 1 to 8).
  - `Hooks.open_space: Callable[[Node], LeafSpace | None] | None = None`. In a space, `call` gets `meta["workdir"]` (a `Path`) and `check` is called as `check(cmd, cwd)`; otherwise both are called as today.
  - `execute_once(..., record_workdir: Path | None = None)`: the folder written to the raw file, so a step is recorded under its project.

**Rules:**
- The scheduler thread starts every `ready_leaves` node up to `parallel`, waits for one to end, closes groups, marks dependents of failed leaves `skipped`, repeats.
- `fork`, or `open_space` missing or returning `None`: one at a time, in the folder, no file limit.
- A leaf passes in this order: agent finished, only its own files changed, check passed, merge applied. Out-of-scope error line: `changed <path>, which is not one of this step's files`. A leaf with no `files` has no limit.
- The space stays open for the leaf's replan attempt. A fresh one opens if the merge failed or the replacement has new dependencies. After a replan, `serialize_writers` runs again with running and ended leaves ranked first, then the replanned leaf, then waiting ones; if that makes it wait for a running leaf, it goes back to `waiting`.
- On final failure the patch is saved as `trees/<tree id>.<leaf id>.patch` and `result` names it.
- Opening a space and merging share one lock. `emit`, including `on_event`, runs under one re-entrant lock, so listeners see events in `seq` order. Questions share another lock, and the cap is checked again once it is held.
- After a `_Stop` in one leaf no new leaf starts; running ones finish and keep their result; then the first `_Stop` is raised. A cancel already reaches running calls through the cancel event.
- `run()` starts with `remove_leftovers` for this tree's prefix `tree-<id>-`.

- [ ] **Step 1: Failing tests** in `tests/test_tree_parallel.py`. Fake calls write real files in `meta["workdir"]`; use `threading.Barrier` or `Event` with a 5 s time-out, never sleeps.
  - `test_independent_steps_overlap_and_both_land`: a two-party barrier inside `call`.
  - `test_never_more_than_parallel_at_once`: 5 leaves, `parallel=2`, highest count is 2.
  - `test_steps_on_one_file_never_overlap_and_the_second_sees_the_first`
  - `test_a_dependent_step_starts_from_its_dependencys_result`
  - `test_a_file_outside_the_step_fails_it_and_never_reaches_the_folder`: the replan prompt has the exact error line.
  - `test_the_retry_continues_in_the_same_space`: the file from attempt 1 exists in attempt 2.
  - `test_a_failed_step_leaves_a_patch_and_an_untouched_folder`
  - `test_a_step_ordered_after_a_failed_one_still_runs`
  - `test_two_steps_at_the_cap_ask_once`: one yes, both finish, `ask` ran once.
  - `test_a_stop_keeps_the_sibling_that_was_running`
  - `test_resume_after_a_kill_removes_leftovers_and_reruns_only_unfinished_steps`
  - `test_events_reach_the_listener_in_order`
  - `test_a_tree_saved_before_this_change_still_resumes`: JSON without `parallel`, `after`, `no_check`.
  - `test_fork_and_folders_without_git_run_one_at_a_time_in_the_folder`
- [ ] **Step 2:** Run the file. Expected: failures on the missing `parallel` and `open_space`.
- [ ] **Step 3:** Implement the scheduler, then wire `engine_hooks`, `record_workdir` and `--parallel`. Turn hooks run in the step's folder.
- [ ] **Step 4:** Add `"parallel": None` to the expected dict in `test_parse_tree_args`. Run `tests/test_tree*.py`, then the shards. Expected: pass.

### Task 5: Repair and ask

**Files:**
- Modify: `rat/tree.py`, `rat/ui/tree_view.py` (footer, about line 207)
- Test: `tests/test_tree.py`, `tests/test_tree_view.py`

**Interfaces:**
- Produces: `MAX_FIX_ROUNDS = 2`; repair nodes `fix1`, `fix2`… in `Tree.nodes`; ask kind `"stuck"`.

**Rules:**
- The whole-project check fails after the leaves: add the next `fix<N>` node with the check's error lines, run it alone in the folder with no check of its own, then run the project check again. At most 2 per run; a resume may add 2 more.
- Leaves failed and nothing is ready: `ask("stuck", "<ids> could not be finished: <first error line>. Try them again?")`, once per run. Yes sets failed and skipped leaves to `waiting` with `replans = 0`. No, or nobody to ask, ends the tree as today.
- Footer for `stuck`: `a try again · x stop`.

- [ ] **Step 1: Failing tests:** `test_a_failed_project_check_is_repaired_and_checked_again` (checks fail, fail, pass; roles end in one `fix1` call; `done`), `test_repair_stops_after_two_rounds`, `test_stuck_steps_ask_once_and_a_yes_reruns_only_them`, `test_stuck_without_an_asker_fails_and_stays_resumable`, and in the view test the footer text at 80 columns.
- [ ] **Step 2:** Run them. Expected: fail.
- [ ] **Step 3:** Implement. `test_root_check_failing_after_the_leaves_fails_the_tree` still passes.
- [ ] **Step 4:** Run `tests/test_tree*.py`. Expected: pass.

### Task 6: Proof

**Files:**
- Create: `rat/proof.py`, `tests/test_proof.py`
- Modify: `rat/tree.py`

**Interfaces:**
- Consumes: `open_space`, `close` (Task 3); `run_check` from `rat/verifier.py`.
- Produces:
  - `is_test_file(path: str) -> bool`: a `tests`, `test` or `__tests__` folder, or a name like `test_*.py`, `*_test.py`, `*_test.go`, `*.test.*`, `*.spec.*`.
  - `prove_change(workdir: Path, start_tree: str, cmd: str, timeout: float) -> str`: `proven`, `not_proven`, `tests_only`, `no_change` or `unknown`.
  - `Hooks.prove: Callable[[str, str], str] | None = None`, called as `prove(start_tree, cmd)`; `Tree.start_tree: str = ""` (snapshot taken before the direct attempt, kept on resume); `Tree.proof: str = ""`.

**Rules:**
- Old code plus changed test files first, deleted tests removed. If the check passes there: `not_proven`. If it fails, run it in a clean space of the current files: passes gives `proven`, fails gives `unknown`. Any time-out gives `unknown`.
- Applies wherever the tree would end `done` by the project check, the direct attempt included. No hook or no `start_tree`: ends as today.
- Status and reason follow the spec's table; the exact added phrases are `a test fails without this change`, `no test fails without this change`, `nothing changed`, `could not be tested on the old code`.

- [ ] **Step 1: Failing tests:** one per result in a real temporary repo with a small Python check, including `test_a_check_that_needs_something_missing_from_a_clean_copy_is_unknown_not_proven`; `is_test_file` over the names above plus `rat/testing_tools.py` as `False`; and in `tests/test_tree.py`, that `not_proven` ends `unverified` and `proven` ends `done` with those phrases.
- [ ] **Step 2:** Run them. Expected: import error.
- [ ] **Step 3:** Implement and wire `engine_hooks`.
- [ ] **Step 4:** Run `tests/test_proof.py tests/test_tree*.py tests/test_evals.py`, then the shards. Expected: pass.

### Task 7: No new import cycles

**Files:**
- Create: `tests/test_import_cycles.py`

**Interfaces:**
- Produces: `KNOWN_CYCLIC: frozenset[str]` in the test file.

- [ ] **Step 1:** Write a test that parses `rat/**/*.py` with `ast`, counts imports inside functions too, and finds every module in an import cycle. It fails on a module missing from `KNOWN_CYCLIC` with `<module> is now in an import cycle: <cycle>. Move the shared code to a module both can import.` It also fails on a listed module that is no longer cyclic, saying to delete it from the list. Add a self-test on a three-file toy package.
- [ ] **Step 2:** Run with an empty list. Expected: fails, naming about 32 modules (groups of 25, 5 and 2 on 2026-12-23).
- [ ] **Step 3:** Fill the list from that output. `rat.graph`, `rat.leaf_space` and `rat.proof` must not be in it.
- [ ] **Step 4:** Run. Expected: pass.

### Task 8: Measure and decide

**Files:**
- Modify: `rat/evals.py` (variant), `tests/test_evals.py`, `docs/EXPERIMENTS.md`, `ARCHITECTURE.md`, the docstring of `rat/tree.py`

**Interfaces:**
- Produces: variant `"tree-serial"`: `_tree` with `parallel=1`.

- [ ] **Step 1:** Test that `tree-serial` passes `parallel=1` to `run_tree`; see it fail; add the variant; see it pass.
- [ ] **Step 2:** One real smoke run on a throwaway copy of a small repo: `rat tree --split --max-usd 1 "<two independent edits>"`. Expected: two rows running together, both edits in the folder, no `tree-` folder left in `.rat_worktrees`.
- [ ] **Step 3:** Run `uv run rat eval --tasks big --variants direct,tree,tree-serial --trials 3 --dry-run`. **Show the user the estimate and wait for a yes**: this spends their quota.
- [ ] **Step 4:** Run it in the background with the approved `--max-usd`. Trials stay sequential, since running them side by side would distort the wall times.
- [ ] **Step 5:** Apply the spec's gate, set the default of `parallel`, and record pass rate, dollars and wall time in `docs/EXPERIMENTS.md`, including a losing result. Update `ARCHITECTURE.md` and the docstring to the new flow.
- [ ] **Step 6:** Run the shards, `uv run python tools/gen_config_doc.py --check`, and the lint line from `.github/workflows/ci.yml`. Then ask the user about committing.
