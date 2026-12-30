"""Runs one chat turn along the graph in `flow`: one attempt after another, until the table says the turn has ended.

An attempt is `engine._execute_chat_turn`; the rules and the project check run inside it (`turn_verify`), because the
verdict, the router and the saved turn need them. Here their results become facts, and `flow.next_edge` decides.
The engine is only used through its methods, so this module imports nothing from it.

A go-on order (`rat.order`) walks the same graph in legs: `do`, then up to three `go_on`, each with fresh limits for its
fixes, all judged from where the order began."""
from __future__ import annotations

import os
from contextlib import nullcontext
from dataclasses import replace
from pathlib import Path

from rat import envfile, model_ladder
from rat.ask import parse_ask
from rat.flow import ENDS, LIMITS, FlowResult, Step, after, is_bug, next_edge, wants_check_repaired
from rat.log import warn
from rat.order import (
    MAX_GO_ONS, go_on_text, goal_of, is_whats_next, offers_order, order_line, order_text, parse_order,
)
from rat.outcomes import TurnOutcome, denied_dicts
from rat.proof import changed_since, prove_change
from rat.prompting import add_test_prompt, check_fix_prompt, rule_fix_prompt
from rat.store import limit_hit, project_slug
from rat.turn_budget import FIX_DIFF_CAP, claude_default_model, loop_token_budget, stopped_by_rat, turn_failed
from rat.worktree import ref_damage, ref_state

PROVE_MAX_CHECK_SECONDS = 30.0  # the proof runs the check twice more, so a slower one is not proven
_PROVE_TIMEOUT = 2 * PROVE_MAX_CHECK_SECONDS  # a clean copy starts cold
_DOCS = (".md", ".txt", ".rst")
_CANNOT_TELL = {"tests_only": "only tests changed", "no_change": "git sees no change"}
ATTEMPTS = ("do", "continue", "stronger", "fix", "add_test", "go_on")


def _continue_rounds() -> int:
    try:
        return max(0, int(os.environ.get("RAT_AUTO_CONTINUE", "1") or 0))
    except ValueError:
        return 1


def _capped(out) -> bool:
    return out.result.stopped_reason == "turn_cap"


def _looped(out) -> bool:
    return out.result.stopped_reason == "loop_guard"


def _changed(out) -> bool:
    return bool(out.changed or out.result.diff.strip() or out.check is not None
                or out.worktree_path is not None)


def _run_failed(out) -> bool:
    """The run itself failed. A red check or a broken rule is not that: `fix` handles those. Nor is a stop by rat."""
    if stopped_by_rat(out.result.stopped_reason):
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
        self.order, goal = self._read_order()
        self.request = goal if self.order else prompt  # what the user asked for
        self.task = order_text(goal, self.order) if self.order else prompt  # what the agent is told
        self.step = 0  # go-ons made
        self.proof = ""  # the good end the current step reached
        self.last_node = ""
        self.offered = None  # the last question of this step that names a safe next one
        self.no_go_on = ""  # why the order's limit says stop
        self.refs = ref_state(workdir) if self.order else None
        self.damage = ""  # what an order did to git that needed the user's yes
        if self.order and self.on_node is not None:
            self.kwargs = {**kwargs, "on_node": self._tell_node}

    # ── a go-on order ─────────────────────────────────────────────────────────

    def _read_order(self):
        """(the order in the prompt, its goal), or (None, "") for a normal message."""
        order = parse_order(self.prompt) if self.role == "primary" else None
        if order is None:
            return None, ""
        goal = goal_of(self.engine.store.load_turns(self.workdir, chat_id=self.chat_id))
        if not goal and order.finish.casefold() == "done":
            return None, ""  # nothing to go on with
        return order, goal or order.finish

    def _tell_node(self, node: str) -> None:
        """The running line: which node, and in an order how far it is."""
        if self.on_node is None:
            return
        if self.order:
            at = f"order {self.step}/{MAX_GO_ONS}" if self.step else "order"
            at += f" · {self.tokens // 1_000}k of {self.order.max_tokens // 1_000}k"
            node = at if node in ("do", "go_on") else f"{at} · {node}"
        self.on_node(node)

    def _why_shut_order(self) -> str:
        """Why this order cannot go on by itself at all, or ""."""
        if self.out.worktree_path is not None or self.kwargs.get("use_worktree"):
            return "the turn ran in its own copy of the project, a next step would start without these edits"
        mode = self.kwargs.get("mode") or "build"
        return "" if mode == "build" else f"a {mode} turn cannot edit"

    def _ask_facts(self) -> set[str]:
        """What the question at the end of the reply means for the order."""
        if denied_dicts(self.out):
            return {"yours"}  # a tool was blocked: only the user can allow it
        _, ask = parse_ask(self.out.response_text or "")
        if ask is None:
            ask = self.offered  # a fix does not repeat the question that the step ended with
        if ask is None:
            return {"no_question"}
        if is_whats_next(ask):
            return {"whats_next"}
        if not offers_order(ask):
            return {"yours"}
        facts = {"go"}
        if self.last_node == "go_on" and not self.out.result.diff.strip():
            facts.add("idle")
        if self.tokens >= self.order.max_tokens:
            facts.add("spent")
        elif not self._why_shut_order():
            self.no_go_on = self.engine._no_go_on(self.workdir, self.chat_id, self.out.result.agent_name,
                                                  self.out.model or None, bool(self.kwargs.get("bypass_budget")))
            if self.no_go_on:
                facts.add("spent")
        return facts

    def _go_on(self) -> None:
        if (tell := self.kwargs.get("on_continue")) is not None:
            tell(self.step, MAX_GO_ONS, "order")
        self._attempt(go_on_text(self.request, self.order), role="go_on")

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
        budget = self.order.max_tokens if self.order else loop_token_budget()
        ladder, broke = self._on_ladder(), self.tokens >= budget
        shut = {"go_on"} if self.order and self._why_shut_order() else set()
        if self._why_no_proof():
            shut.add("prove")
        if self.role != "primary" or broke or os.environ.get("RAT_FIX_CHECK", "1") == "0":
            shut.add("add_test")
        if self.role != "primary" or broke or not (self._offer() if ladder else self._unpinned_haiku()):
            shut.add("stronger")
        if _run_failed(self.out) and limit_hit(self.out.response_text):
            shut.add("stronger")  # a bigger model of the same agent draws from the same empty limit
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
        if wants_check_repaired(self.request):
            kwargs["repairs"] = True
        if self.order:  # every attempt: /retry sends the last saved message again, and that must be the order
            kwargs.update(route_text=self.request, saved_as=order_line(self.order, self.step))
        self.last_text = self.out.response_text if self.out is not None else None
        self.out = self.engine._execute_chat_turn(prompt, self.workdir, *args, **kwargs)
        if self.out.route_row is not None:
            check = self.out.check
            self.routes.append((self.out.route_row, check is not None and not check.passed))
        if self.order:
            _, ask = parse_ask(self.out.response_text or "")
            self.offered = ask if offers_order(ask) else self.offered if ask is None else None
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
        self._attempt(model_ladder.escalation_prompt(self.task, offer.from_label, offer.reason, self._edits()),
                      role="escalation")

    def _do(self) -> None:
        self._attempt(self.task)

    def _continue(self) -> None:
        if (tell := self.kwargs.get("on_continue")) is not None:
            tell(self.visits["continue"], self.limits["continue"])
        self._attempt(model_ladder.CONTINUE_PROMPT, role="continue")

    def _stronger(self) -> None:
        if self._on_ladder():
            return self._climb()
        lane = self.out.result.agent_name
        self._say_switch(lane, "sonnet", "haiku failed")
        self._attempt(self.task, lane=lane, model="sonnet", role="escalation")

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
        ask = f"{self.task}\n\nTwo earlier attempts by {lane} {what}.\n{wrong}"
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
        if _looped(out):
            facts.add("looped")  # rat stopped a repeated tool call: not a failure, and a continue would repeat it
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
            self._tell_node(node)
        if node in ATTEMPTS:
            self.last_node = node
            getattr(self, f"_{node}")()
            facts = self._attempt_facts(node)
            if self.order and (damage := ref_damage(self.workdir, self.refs)):
                self.damage = damage
                facts.add("refs")
            return facts, Step(node, ok=not facts & {"capped", "failed"}, note=self.out.result.agent_name)
        if node == "rules":
            fact = "unreadable" if self.out.rules_error else "broken" if self.out.rule_hits else "fine"
            return {fact}, Step(node, ok=fact == "fine", note=self.out.rules_error or next(iter(self.out.rule_hits), ""))
        if node == "ask":
            return self._ask_facts(), Step(node)
        check = self.out.check
        if node == "prove":
            found = prove_change(self.workdir, self.start_tree, check.cmd, _PROVE_TIMEOUT, cancel_event=self.cancel)
            if found == "not_proven":
                fact = "old_passes_bug" if is_bug(self.request) else "old_passes"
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
            node = after(edge, bool(self.order))
            if node in ENDS:
                break
            if node == "ask":
                self.proof = edge.to
            elif node == "go_on":  # a new step: its fixes count from zero, and it has shown nothing yet
                self.step += 1
                self.visits, self.proof, self.offered, self.lane = {"go_on": self.step - 1}, "", None, None
            self.visits[node] = self.visits.get(node, 0) + 1
        flow = FlowResult(node, self._reason(edge), tuple(self.path), self.changed, bool(self.order), self.proof)
        self.end = flow.proof or flow.end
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
                              check_seconds=round(check.seconds, 1) if check is not None else None,
                              order_max=self.order.max_tokens if self.order else 0)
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
        if edge.fact == "refs":
            return self.damage or edge.reason
        if edge.fact == "spent":
            return self.no_go_on or edge.reason
        if edge.node == "ask" and edge.fact == "go":
            return self._why_shut_order() or edge.reason
        return self.why if edge.fact == "unknown" and self.why else edge.reason


def run_flow(engine, prompt: str, workdir: Path, args: tuple, kwargs: dict) -> TurnOutcome:
    """The whole user turn. The outcome is the last attempt's, with `flow` saying how the turn went and ended."""
    turn = _Turn(engine, prompt, workdir, args, kwargs)
    try:
        with envfile.no_push() if turn.order else nullcontext():
            return turn.run()
    finally:  # also when an attempt raised: the ones before it were routed
        turn.log_routes()
