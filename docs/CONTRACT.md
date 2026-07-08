# Agent-P Case Contract (`case_brief` / `case_report`)

This contract defines the JSON boundary between any frontend (`agent_p_ui` or `cli`) and the benchmark-gated `agent_p_core` harness.

## 1. Input: `case_brief`
Schema: [`docs/schemas/case_brief.schema.json`](schemas/case_brief.schema.json)

Required fields:
- `case_id` (`string`): unique task identifier.
- `created_at` (`string`, ISO-8601 date-time): creation timestamp.
- `source` (`"agent_p_ui" | "cli"`): origin of the request.
- `question` (`string`): concrete task or question to solve.
- `evidence` (`array`): initial context items `{path, excerpt, score}`.
- `attempts_tried` (`array[string]`): prior attempts or commands already tried.
- `budget` (`object`): `{max_steps, max_seconds, max_tokens}`.
- `consent` (`object`): `{approved_by_user, preview_hash}` confirming user approval before executing mutating/external actions.

## 2. Output: `case_report`
Schema: [`docs/schemas/case_report.schema.json`](schemas/case_report.schema.json)

Required fields:
- `case_id` (`string`): matches the input `case_brief.case_id`.
- `status` (`"solved" | "partial" | "failed"`): final task outcome.
- `answer` (`string`): concise human-readable summary.
- `claims` (`array`): every claim object MUST include `text` and `evidence_refs` (`minItems: 1`) referencing at least one raw evidence or artifact ID.
- `cost` (`object`): `{tokens, seconds, agents: [{name, version}]}`.
- `verifier_verdict` (`object`): `{status: "verified" | "low" | "rejected", unsupported_claims: [...]}` emitted deterministically by `agent_p_core.verifier`.
