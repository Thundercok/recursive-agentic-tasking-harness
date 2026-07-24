"""Runs one chat turn along the graph in `flow`: one attempt after another, until the table says the turn has ended.

An attempt is `engine._execute_chat_turn`; the rules and the project check run inside it (`turn_verify`), because the
verdict, the router and the saved turn need them. Here their results become facts, and `flow.next_edge` decides.
The engine is only used through its methods, so this module imports nothing from it."""
from __future__ import annotations

import os
from dataclasses import replace
from pathlib import Path

from rat import model_ladder
from rat.flow import ENDS, LIMITS, FlowResult, Step, is_bug, next_edge, wants_check_repaired
from rat.log import warn
from rat.outcomes import TurnOutcome
from rat.proof import changed_since, prove_change
from rat.prompting import add_test_prompt, check_fix_prompt, rule_fix_prompt
from rat.store import project_slug
from rat.turn_budget import FIX_DIFF_CAP, claude_default_model, loop_token_budget, turn_failed

PROVE_MAX_CHECK_SECONDS = 30.0  # the proof runs the check twice more, so a slower one is not proven
_PROVE_TIMEOUT = 2 * PROVE_MAX_CHECK_SECONDS  # a clean copy starts cold
_DOCS = (".md", ".txt", ".rst")
_CANNOT_TELL = {"tests_only": "only tests changed", "no_change": "git sees no change"}
ATTEMPTS = ("do", "continue", "stronger", "fix", "add_test")


def _continue_rounds() -> int:
    try:
        return max(0, int(os.environ.get("RAT_AUTO_CONTINUE", "1") or 0))
    except ValueError:
        return 1


def _capped(out) -> bool:
    return out.result.stopped_reason == "turn_cap"


def _changed(out) -> bool:
    return bool(out.changed or out.result.diff.strip() or out.check is not None
                or out.worktree_path is not None)


def _run_failed(out) -> bool:
    """The run itself failed. A red check or a broken rule is not that: `fix` handles those."""
    if _capped(out):
        return False
    if out.result.exit_code != 0:
        return True
    if out.rule_hits or out.rules_error or out.check is not None and not out.check.passed:
        return False
    return out.hook_failed or out.check is None and turn_failed(out.result.exit_code, out.verdict.status)


def _with_diff(text: str, head: str, diff: str) -> str:
    diff = diff.strip()
    return f"{text}\n\n{head}\n```diff\n{diff[:FIX_DIFF_CAP]}\n```" if diff else text


class _Turn:
    def __init__(self, engine, prompt: str, workdir: Path, args: tuple, kwargs: dict):
        self.engine, self.prompt, self.workdir, self.args, self.kwargs = engine, prompt, workdir, args, kwargs
        self.on_node = kwargs.get("on_node")
        self.chat_id = str(args[0] if args else kwargs.get("chat_id") or "default")
        self.cancel = kwargs.get("cancel_event")
        self.role = kwargs.get("role", "primary")
        self.visits: dict[str, int] = {}
        self.limits = {**LIMITS, "continue": _continue_rounds()}
        self.path: list[Step] = []
        self.out: TurnOutcome | None = None
        self.tokens = 0
        self.start_tree = ""
        self.changed = False
        self.last_text: str | None = None
        self.lane: str | None = None  # the lane the second fix moved the turn to
        self.no_proof: str | None = None  # `_why_no_proof` of this attempt: it asks git, so once is enough
        self.routes: list[tuple[dict, bool]] = []  # each attempt's routing row, and whether its check was red
        self.end = ""
        self.why = ""  # what `prove` found, or why it was passed over

    # ── what is open now ──────────────────────────────────────────────────────

    def _cancelled(self) -> bool:
        return bool(self.cancel is not None and self.cancel.is_set()) or self.out.check_note == "cancelled"

    def _on_ladder(self) -> bool:
        return f"{project_slug(self.workdir.resolve())}:{self.chat_id}" in self.engine._ladder_turns()

    def _offer(self):
        """The rung to climb to, when the ladder has one."""
        offer = self.out.ladder_offer
        return offer if offer is not None and offer.kind == "escalate" else None

    def _pinned_model(self) -> str | None:
        return self.kwargs.get("model") or (self.args[3] if len(self.args) >= 4 else None)

    def _unpinned_haiku(self) -> bool:
        return (not self._pinned_model() and self.out.result.agent_name in ("claude", "claude_code")
                and claude_default_model() == "haiku")

    def _shut(self) -> frozenset[str]:
        """The nodes this turn cannot enter now, whatever their limits say."""
        ladder, broke = self._on_ladder(), self.tokens >= loop_token_budget()
        shut = set()
        if self._why_no_proof():
            shut.add("prove")
        if self.role != "primary" or broke or os.environ.get("RAT_FIX_CHECK", "1") == "0":
            shut.add("add_test")
        if self.role != "primary" or broke or not (self._offer() if ladder else self._unpinned_haiku()):
            shut.add("stronger")
        if os.environ.get("RAT_FIX_CHECK", "1") == "0" or self.out.worktree_path is not None:
            shut.add("fix")
        elif self.visits.get("fix"):  # the second fix is another rung, or another lane
            off = os.environ.get("RAT_ESCALATE_CHECK", "1") == "0"
            if broke or off or not (self._offer() if ladder else self._other_lane()):
                shut.add("fix")
        return frozenset(shut)

    def _why_no_proof(self) -> str:
        """Why the change is not tried on the old code, or ""."""
        if self.no_proof is None:
            self.no_proof = self._find_why_no_proof()
        return self.no_proof

    def _find_why_no_proof(self) -> str:
        check = self.out.check
        if check is None or not check.passed or not self.start_tree or self.out.worktree_path is not None:
            return "the check passed"
        if check.seconds > PROVE_MAX_CHECK_SECONDS:
            return f"not proven: the check takes {check.seconds:.0f}s"
        files = changed_since(self.workdir, self.start_tree)
        return "only docs changed" if files and all(f.lower().endswith(_DOCS) for f in files) else ""

    def _other_lane(self) -> str | None:
        return self.engine._escalation_lane(self.out.result.agent_name)

    # ── the attempts ──────────────────────────────────────────────────────────

    def _attempt(self, prompt: str, *, lane: str | None = None, model: str | None = None, **over) -> None:
        args, kwargs = list(self.args), {**self.kwargs, **over}
        for place, name, value in ((2, "pinned_agent", lane), (3, "model", model)):
            if value is None:
                continue
            if len(args) > place:
                args[place] = value
            else:
                kwargs[name] = value
        if self.start_tree:
            kwargs["turn_start"] = self.start_tree
        if wants_check_repaired(self.prompt):
            kwargs["repairs"] = True
        self.last_text = self.out.response_text if self.out is not None else None
        self.out = self.engine._execute_chat_turn(prompt, self.workdir, *args, **kwargs)
        if self.out.route_row is not None:
            check = self.out.check
            self.routes.append((self.out.route_row, check is not None and not check.passed))
        self.no_proof = None
        self.tokens += self.out.result.tokens or 0
        self.start_tree = self.start_tree or self.out.start_tree
        self.changed = self.changed or _changed(self.out)

    def _say_switch(self, new: str, model: str | None, reason: str) -> None:
        if (notify := self.kwargs.get("on_switch")) is not None:
            notify(self.out.result.agent_name, new, model, reason)

    def _climb(self) -> None:
        offer = self._offer()
        try:
            model_ladder.keep_rung(self.engine.store, self.workdir, self.chat_id, offer.rung)
        except OSError:
            warn("ladder: could not keep the new rung, not climbing")
            return  # the same outcome again: its limit is used up, so the turn ends
        self._say_switch(self.out.result.agent_name, offer.label, f"{offer.from_label} → {offer.label}: {offer.reason}")
        # from the user's own prompt: the ladder remembers the last one it planned, which may be a "continue"
        self._attempt(model_ladder.escalation_prompt(self.prompt, offer.from_label, offer.reason, self._edits()),
                      role="escalation")

    def _do(self) -> None:
        self._attempt(self.prompt)

    def _continue(self) -> None:
        if (tell := self.kwargs.get("on_continue")) is not None:
            tell(self.visits["continue"], self.limits["continue"])
        self._attempt(model_ladder.CONTINUE_PROMPT)

    def _stronger(self) -> None:
        if self._on_ladder():
            return self._climb()
        lane = self.out.result.agent_name
        self._say_switch(lane, "sonnet", "haiku failed")
        self._attempt(self.prompt, lane=lane, model="sonnet", role="escalation")

    def _edits(self) -> str:
        """The diff of the whole turn so far."""
        return self.out.result.diff if self.out.turn_diff is None else self.out.turn_diff

    def _whats_wrong(self) -> str:
        if self.out.rule_hits:
            return rule_fix_prompt(self.out.rule_hits)
        return check_fix_prompt(self.out.check, bypass_diet=bool(self.kwargs.get("bypass_diet", False)))

    def _fix(self) -> None:
        wrong, diff, lane = self._whats_wrong(), self._edits(), self.out.result.agent_name
        if self.visits["fix"] == 1:
            return self._attempt(_with_diff(wrong, "Your edits this turn:", diff), lean=True, role="check_fix")
        if self._on_ladder():
            return self._climb()
        other = self.lane = self._other_lane()
        what = "broke rules of this project" if self.out.rule_hits else "did not pass the project check"
        ask = f"{self.prompt}\n\nTwo earlier attempts by {lane} {what}.\n{wrong}"
        self._say_switch(other, None, "still breaks a rule" if self.out.rule_hits else "check still failing")
        self._attempt(_with_diff(ask, "Their edits so far:", diff), lane=other, role="check_escalation")

    def _add_test(self) -> None:
        self._attempt(add_test_prompt(), lane=self.lane, lean=True, role="check_fix")

    # ── facts ─────────────────────────────────────────────────────────────────

    def _attempt_facts(self, node: str) -> set[str]:
        out, facts = self.out, {"changed" if self.changed else "unchanged"}
        if _capped(out):
            facts.add("capped")
            if node == "continue" and out.response_text.strip() == (self.last_text or "").strip():
                facts.add("stalled")
        if (offer := self._offer()) is not None and offer.reason.startswith("model asked"):
            facts.add("asked")
        if _run_failed(out):
            facts.add("failed")
        if node in ("fix", "add_test"):
            facts.add("changed")  # judge the whole turn again, whatever this attempt did
        if node == "add_test" and not out.result.diff.strip():
            facts.add("idle")
        return facts

    def _visit(self, node: str) -> tuple[set[str], Step]:
        """Run `node` and say what happened."""
        if self.on_node is not None and node in (*ATTEMPTS, "prove"):
            self.on_node(node)
        if node in ATTEMPTS:
            getattr(self, f"_{node}")()
            facts = self._attempt_facts(node)
            return facts, Step(node, ok=not facts & {"capped", "failed"}, note=self.out.result.agent_name)
        if node == "rules":
            fact = "unreadable" if self.out.rules_error else "broken" if self.out.rule_hits else "fine"
            return {fact}, Step(node, ok=fact == "fine", note=self.out.rules_error or next(iter(self.out.rule_hits), ""))
        check = self.out.check
        if node == "prove":
            found = prove_change(self.workdir, self.start_tree, check.cmd, _PROVE_TIMEOUT, cancel_event=self.cancel)
            if found == "not_proven":
                fact = "old_passes_bug" if is_bug(self.prompt) else "old_passes"
            else:
                fact = "old_fails" if found == "proven" else "unknown"
            self.why = _CANNOT_TELL.get(found, "")
            return {fact}, Step(node, ok=fact == "old_fails")
        if check is None:
            return {"unchecked"}, Step(node, note=self.out.check_note)
        return {"green" if check.passed else "red"}, Step(node, ok=check.passed, note=f"{check.seconds:.1f}s")

    def _tell_ceiling(self, facts: set[str]) -> None:
        """The ladder has no higher rung for a run that needs one: say so once."""
        offer = self.out.ladder_offer
        needs_one = facts & {"failed", "asked"} or offer is not None and offer.reason.startswith("model asked") \
            or "red" in facts and self.visits.get("fix")
        if offer is not None and offer.kind == "at_ceiling" and self.role == "primary" and needs_one:
            lane = self.out.result.agent_name
            self._say_switch(lane, None,
                             f"{offer.reason} · {offer.from_label} is "
                             + ("the model you pinned (/model)" if self._pinned_model() else
                                "this chat's ceiling (/ladder top)"))
            self.out = replace(self.out, ladder_offer=None)

    # ── the walk ──────────────────────────────────────────────────────────────

    def run(self) -> TurnOutcome:
        node = "do"
        while True:
            facts, step = self._visit(node)
            if self._cancelled():
                facts.add("cancelled")
            else:
                self._tell_ceiling(facts)
            edge = next_edge(node, frozenset(facts), self.visits, self.limits, self._shut())
            self.path.append(replace(step, fact=edge.fact))
            if edge.to in ENDS:
                break
            self.visits[edge.to] = self.visits.get(edge.to, 0) + 1
            node = edge.to
        flow = FlowResult(edge.to, self._reason(edge), tuple(self.path), self.changed)
        self.end = flow.end
        self._log(flow)
        return replace(self.out, result=replace(self.out.result, diff=self._edits()), flow=flow, ladder_offer=None,
                       route_row=None)

    def log_routes(self) -> None:
        if self.routes:
            self.engine._log_routes(self.routes, self.end)

    def _log(self, flow: FlowResult) -> None:
        store = getattr(self.engine, "store", None)
        if store is None or self.role != "primary":
            return
        check = self.out.check
        try:
            store.append_flow(self.workdir, self.chat_id, flow, tokens=self.tokens,
                              check_seconds=round(check.seconds, 1) if check is not None else None)
        except OSError as exc:
            warn("flow: could not log the turn: %s", exc)

    def _reason(self, edge) -> str:
        if edge.fact == "unreadable":
            return self.out.rules_error
        if edge.fact == "unchecked":
            return self.out.check_note or edge.reason
        if edge.fact in ("red", "broken"):
            n = self.visits.get("fix", 0)
            return f"{edge.reason}{f' after {n} fix' + 'es' * (n > 1) if n else ''} · /tree can split the task"
        if edge.fact == "green":
            return self._why_no_proof() or edge.reason
        return self.why if edge.fact == "unknown" and self.why else edge.reason


def run_flow(engine, prompt: str, workdir: Path, args: tuple, kwargs: dict) -> TurnOutcome:
    """The whole user turn. The outcome is the last attempt's, with `flow` saying how the turn went and ended."""
    turn = _Turn(engine, prompt, workdir, args, kwargs)
    try:
        return turn.run()
    finally:  # also when an attempt raised: the ones before it were routed
        turn.log_routes()
