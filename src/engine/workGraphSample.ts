import { emptyCounts } from './line';
import type { ArchiveEntryRecord, RepoWorkGraph } from './workGraph';

const SAMPLE_RETRY_DIFF = `diff --git a/rat/retry.py b/rat/retry.py
--- a/rat/retry.py
+++ b/rat/retry.py
@@ -18,9 +18,16 @@ class RetryPolicy:
-    def should_retry(self, exit_code: int) -> bool:
-        return exit_code in (124, 137)
+    def should_retry(self, exit_code: int) -> bool:
+        if exit_code == 137:
+            return False
+        return exit_code == 124
+
+    def sleep_delay(self, attempt: int) -> float:
+        return self.clock_jitter(1.5 * attempt)
diff --git a/rat/cli.py b/rat/cli.py
--- a/rat/cli.py
+++ b/rat/cli.py
@@ -91,4 +91,6 @@ def main(argv: list[str]) -> int:
-    if result.rule_failed:
-        return 1
+    if result.rule_failed:
+        return 3
     return result.exit_code`;

const SAMPLE_CHATGPT_PASTE_RAW = `User:
Our CLI retry loop in rat/cli.py fails intermittently when subprocess workers exit with 124 (timeout) vs 137 (OOM/SIGKILL). Currently both trigger exponential backoff and burn 3 retries even though 137 needs a smaller context cap instead of a blind sleep. Also should we return exit code 2 or 3 on hard policy failure?

ChatGPT:
Good catch — treating timeout (124) and SIGKILL/OOM (137) identically burns agent turns unnecessarily.
1. Exit 124 is a transient worker timeout: retry once with 1.5s jittered backoff.
2. Exit 137 is SIGKILL / OOM: never blind-retry the same prompt; bail out and trigger compact context recovery.
3. Reserve exit code 2 for CLI argument parsing errors (standard POSIX/argparse) and return exit code 3 for rule-gate failures.
4. Inject a sleep/clock callback into RetryPolicy so tests execute in <20ms with zero flakiness.

DECISION:
Split exit 124 jittered retry from exit 137 compact stop in rat/retry.py, return exit 3 on rule-gate failures in rat/cli.py, and inject the sleep callback for deterministic tests.`;

const SAMPLE_EXIT_CONFIRM_DIFF = `diff --git a/rat/exit_codes.py b/rat/exit_codes.py
--- a/rat/exit_codes.py
+++ b/rat/exit_codes.py
@@ -12,7 +12,12 @@ def resolve_exit_code(result: TurnResult) -> int:
     if result.invalid_args:
         return 2
-    if result.rule_failed:
-        return 1
+    if result.rule_failed:
+        # Reserve exit 1 for runtime errors; exit 3 signals a deterministic rule gate stop
+        return 3
     return result.exit_code
diff --git a/tests/test_cli_exit.py b/tests/test_cli_exit.py
--- a/tests/test_cli_exit.py
+++ b/tests/test_cli_exit.py
@@ -14,5 +14,9 @@ def test_rule_gate_exit_code():
-    assert cli.main(["--check-only"]) == 1
+    assert cli.main(["--check-only"]) == 3
+
+def test_argparse_error_stays_exit_2():
+    assert cli.main(["--unknown-flag"]) == 2`;

const SAMPLE_CLAIMS_DIFF = `diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -24,3 +24,7 @@
-AI recommendations summarize active ingredients.
+AI recommendations summarize INCI ingredients with verified literature citations.
+Cosmetic descriptions avoid unverified medical cure claims.
diff --git a/docs/claims.md b/docs/claims.md
--- a/docs/claims.md
+++ b/docs/claims.md
@@ -11,4 +11,7 @@
-## Permitted Skincare Claims
-Routine summaries may reference dermatological treatment outcomes.
+## Permitted Cosmetic Claims
+Routine summaries describe cosmetic appearance only (hydration, tone, texture).
+Never state or imply clinical diagnosis or medical treatment outcomes.`;

const SAMPLE_RATCHET_DIFF = `diff --git a/crypto/session.ts b/crypto/session.ts
--- a/crypto/session.ts
+++ b/crypto/session.ts
@@ -42,5 +42,9 @@ export function onSocketReconnect(session: RatchetSession): void {
-  rotateSignedPrekey(session);
+  if (session.needsRotationAfterDecryptError || session.epochExpired()) {
+    rotateSignedPrekey(session);
+  }
 }`;

export const SAMPLE_WORK_GRAPH_REPOS: readonly RepoWorkGraph[] = [
  {
    repoId: 'rat',
    counts: emptyCounts(),
    nodes: [
      {
        id: 'rat-token-diet',
        repoId: 'rat',
        parentIds: [],
        title: 'Token diet & AST file slicer',
        summary:
          'Capped prompt replay window and replaced untouched files with AST symbol outlines across rat/context.py and rat/slicer.py.',
        status: 'proven',
        step: 'you',
        loopPath: ['do', 'rules', 'check', 'prove'],
        agent: 'claude',
        files: [
          { path: 'rat/context.py', added: 58, removed: 44 },
          { path: 'rat/slicer.py', added: 94, removed: 12 },
        ],
        rawLog: [
          {
            id: 'rl-1',
            role: 'user',
            content: 'Trim prompt replay history and outline untouched files via AST.',
          },
          {
            id: 'rl-2',
            role: 'assistant',
            agent: 'claude',
            tokens: 18400,
            checkPassed: true,
            content:
              'Implemented sliding history cap in `rat/context.py` and AST symbol outline slicer in `rat/slicer.py`. Token payload dropped 61% and proof tests pass.',
          },
        ],
        updatedMinutesAgo: 90,
        createdOrder: 0,
      },
      {
        id: 'rat-exit-policy',
        repoId: 'rat',
        parentIds: ['rat-token-diet'],
        title: 'Split exit-124 vs OOM-137 policy',
        summary:
          'Retry exit 124 once with jittered backoff, never blind-retry OOM exit 137, and return exit 3 on rule-gate failures in rat/cli.py.',
        status: 'proven',
        step: 'you',
        loopPath: ['do', 'rules', 'check', 'prove'],
        agent: 'claude',
        files: [{ path: 'rat/retry.py', added: 31, removed: 9 }],
        rawInput: SAMPLE_CHATGPT_PASTE_RAW,
        updatedMinutesAgo: 34,
        createdOrder: 1,
      },
      {
        id: 'rat-extract-clock',
        repoId: 'rat',
        parentIds: ['rat-token-diet'],
        title: 'Extract RetryPolicy injected clock',
        summary:
          'Running retry clock verification in rat/retry.py so injected sleep tests complete deterministically in <20ms.',
        status: 'running',
        step: 'check',
        loopPath: ['do', 'rules', 'check'],
        agent: 'agy',
        files: [
          { path: 'rat/retry.py', added: 48, removed: 19 },
          { path: 'tests/test_retry.py', added: 36, removed: 0 },
        ],
        diff: SAMPLE_RETRY_DIFF,
        rawLog: [
          {
            id: 'rl-clk-1',
            role: 'user',
            content: 'Inject a deterministic sleep/clock callback into RetryPolicy so tests never stall.',
          },
          {
            id: 'rl-clk-2',
            role: 'assistant',
            agent: 'agy',
            tokens: 14200,
            diff: SAMPLE_RETRY_DIFF,
            content:
              'Extracted `clock_jitter` onto `RetryPolicy` in `rat/retry.py` and added `FakeClock` in `tests/test_retry.py`. Running the check suite now.',
          },
        ],
        updatedMinutesAgo: 3,
        createdOrder: 2,
      },
      {
        id: 'rat-fix-retry',
        repoId: 'rat',
        parentIds: ['rat-exit-policy', 'rat-extract-clock'],
        title: 'Fix the red retry test',
        summary:
          'Merging the exit-124/137 policy and injected clock into rat/cli.py. Check failed on timeout assertion; fixing retry boundary.',
        status: 'red',
        step: 'do',
        loopPath: ['do', 'rules', 'check', 'fix', 'do'],
        agent: 'claude',
        files: [
          { path: 'rat/cli.py', added: 41, removed: 38 },
          { path: 'rat/retry.py', added: 18, removed: 7 },
        ],
        sharedFile: 'rat/cli.py',
        diff: SAMPLE_RETRY_DIFF,
        rawLog: [
          {
            id: 'rl-fix-1',
            role: 'user',
            content: 'Merge exit-124/137 policy with RetryPolicy clock and fix red retry test.',
          },
          {
            id: 'rl-fix-2',
            role: 'assistant',
            agent: 'claude',
            tokens: 21600,
            checkPassed: false,
            diff: SAMPLE_RETRY_DIFF,
            content:
              'Attempt 1 failed on `test_oom_no_backoff` because CLI still caught SIGKILL as generic `TimeoutError`. Patching runner dispatch in `rat/cli.py` now.',
          },
        ],
        updatedMinutesAgo: 1,
        createdOrder: 3,
      },
      {
        id: 'rat-audit-cli',
        repoId: 'rat',
        parentIds: ['rat-exit-policy'],
        title: 'Audit CLI exit codes',
        summary:
          'Running CLI integration suite inside overhaul-v2 worktree to verify exit code 2 vs 3 contract.',
        status: 'running',
        step: 'check',
        loopPath: ['do', 'rules', 'check'],
        agent: 'claude',
        files: [{ path: 'rat/cli.py', added: 15, removed: 9 }],
        sharedFile: 'rat/cli.py',
        diff: `--- a/rat/cli.py\n+++ b/rat/cli.py\n@@ -88,6 +88,8 @@ def main(argv: list[str]) -> int:\n     result = run_command(parsed)\n+    if result.usage_error:\n+        return 2\n     if result.rule_failed:\n-        return 1\n+        return 3\n     return result.exit_code`,
        rawLog: [
          {
            id: 'rl-aud-1',
            role: 'user',
            content: 'Audit CLI exit codes across invalid flags (2) and rule-gate failures (3).',
          },
          {
            id: 'rl-aud-2',
            role: 'assistant',
            agent: 'claude',
            tokens: 12900,
            content:
              'Verified `argparse` errors stay on exit code 2 and rule-gate halts return exit code 3 in `rat/cli.py`. Running integration tests inside the worktree.',
          },
        ],
        updatedMinutesAgo: 2,
        createdOrder: 4,
      },
      {
        id: 'rat-queue-docs',
        repoId: 'rat',
        parentIds: ['rat-fix-retry'],
        openedBy: 'rat-fix-retry',
        title: 'Write the queue docs',
        summary:
          'Queued behind Fix the red retry test to document exit 124/137 recovery and worktree queues.',
        status: 'queued',
        step: 'do',
        loopPath: ['do'],
        agent: 'agy',
        files: [{ path: 'docs/queue.md' }],
        waitsFor: 'Fix the red retry test',
        updatedMinutesAgo: 3,
        createdOrder: 5,
      },
      {
        id: 'rat-exit-confirm',
        repoId: 'rat',
        parentIds: ['rat-audit-cli'],
        openedBy: 'rat-audit-cli',
        title: 'Confirm exit-3 breaking change',
        summary:
          'CLI suite is green with exit code 3 for rule-gate failures. Waiting for sign-off before updating CI scripts.',
        status: 'needs_you',
        step: 'you',
        loopPath: ['do', 'rules', 'check', 'prove'],
        agent: 'claude',
        files: [
          { path: 'rat/exit_codes.py', added: 12, removed: 4 },
          { path: 'tests/test_cli_exit.py', added: 6, removed: 1 },
        ],
        diff: SAMPLE_EXIT_CONFIRM_DIFF,
        rawLog: [
          {
            id: 'rl-ex-1',
            role: 'user',
            content: 'Confirm whether CI should adopt exit code 3 for rule-gate stops.',
          },
          {
            id: 'rl-ex-2',
            role: 'assistant',
            agent: 'claude',
            tokens: 16100,
            checkPassed: true,
            diff: SAMPLE_EXIT_CONFIRM_DIFF,
            content:
              'Both `test_rule_gate_exit_code` and `test_argparse_error_stays_exit_2` pass. Waiting for your sign-off before updating CI scripts.',
          },
        ],
        needsYouQuestion:
          'Return exit code 3 on rule-gate failures, or keep exit 1 for existing CI scripts?',
        quickActions: [
          { key: '1', label: 'Use exit code 3', prompt: '1 — Return exit code 3 on rule-gate failures.' },
          { key: '2', label: 'Keep exit code 1', prompt: '2 — Keep exit code 1 for backwards compatibility.' },
          { key: '0', label: 'Go on until proven', prompt: '0 — Pick cleanly and prove with tests.' },
        ],
        updatedMinutesAgo: 4,
        createdOrder: 6,
      },
    ],
  },
  {
    repoId: 'beauty-ai-consultant',
    counts: {
      turns: 15,
      limit: 9,
      stopped: 4,
      toRules: 9,
      toCheck: 9,
      red: 0,
      toProve: 0,
      noProof: 9,
      proven: 0,
    },
    nodes: [
      {
        id: 'beauty-inci',
        repoId: 'beauty-ai-consultant',
        parentIds: [],
        title: 'Strict INCI ingredient lookup',
        summary:
          'Validated INCI dictionary resolver with deterministic fallback when trade synonyms are absent.',
        status: 'proven',
        step: 'you',
        agent: 'claude',
        files: [
          { path: 'src/inci/resolver.ts', added: 64, removed: 12 },
          { path: 'src/inci/resolver.test.ts', added: 41, removed: 0 },
        ],
        updatedMinutesAgo: 120,
        createdOrder: 0,
      },
      {
        id: 'beauty-claims-rule',
        repoId: 'beauty-ai-consultant',
        parentIds: ['beauty-inci'],
        title: 'Block unverified medical claims',
        summary:
          'Added zero-token claim lint rule rejecting medical cure phrasing before check runs.',
        status: 'proven',
        step: 'you',
        agent: 'claude',
        files: [{ path: 'rules/claims.json', added: 28, removed: 4 }],
        updatedMinutesAgo: 62,
        createdOrder: 1,
      },
      {
        id: 'beauty-citations',
        repoId: 'beauty-ai-consultant',
        parentIds: ['beauty-inci'],
        title: 'Attach literature citations',
        summary:
          'Wired verifiable source footnotes onto skincare routine cards and proved missing-citation guard.',
        status: 'proven',
        step: 'you',
        agent: 'agy',
        files: [{ path: 'src/routine/citations.ts', added: 52, removed: 11 }],
        updatedMinutesAgo: 48,
        createdOrder: 2,
      },
      {
        id: 'beauty-claims-docs',
        repoId: 'beauty-ai-consultant',
        parentIds: ['beauty-claims-rule', 'beauty-citations'],
        title: 'Update the claims docs',
        summary:
          'Drafted README claim boundaries and paused before editing the public claims page.',
        status: 'needs_you',
        step: 'you',
        agent: 'claude',
        files: [
          { path: 'README.md', added: 19, removed: 5 },
          { path: 'docs/claims.md', added: 31, removed: 9 },
        ],
        diff: SAMPLE_CLAIMS_DIFF,
        needsYouQuestion: 'Update the public claims page too, or only the README?',
        quickActions: [
          { key: '1', label: 'README + claims page', prompt: '1 — Update both README.md and docs/claims.md.' },
          { key: '2', label: 'README only', prompt: '2 — Update only README.md.' },
          { key: '0', label: 'Go on until proven', prompt: '0 — Decide cleanly and continue until proven.' },
        ],
        updatedMinutesAgo: 6,
        createdOrder: 3,
      },
    ],
  },
  {
    repoId: 'discrete-messenger',
    counts: emptyCounts(),
    nodes: [
      {
        id: 'dm-ratchet-audit',
        repoId: 'discrete-messenger',
        parentIds: [],
        title: 'Audit double-ratchet reconnects',
        summary:
          'Preserved chain state across transient socket drops; rotate prekeys only on 24h epoch or decrypt mismatch.',
        status: 'proven',
        step: 'you',
        agent: 'claude',
        files: [{ path: 'crypto/session.ts', added: 29, removed: 14 }],
        diff: SAMPLE_RATCHET_DIFF,
        updatedMinutesAgo: 40,
        createdOrder: 0,
      },
      {
        id: 'dm-ratchet-rotation',
        repoId: 'discrete-messenger',
        parentIds: ['dm-ratchet-audit'],
        title: 'Verify ratchet key rotation',
        summary:
          'Implemented session rotation hook and paused before changing reconnect policy.',
        status: 'needs_you',
        step: 'you',
        agent: 'claude',
        files: [{ path: 'crypto/session.ts', added: 54, removed: 17 }],
        sharedFile: 'crypto/session.ts',
        diff: SAMPLE_RATCHET_DIFF,
        needsYouQuestion: 'Rotate prekeys on every reconnect, or only after a failed decrypt?',
        quickActions: [
          { key: '1', label: 'Only on failed decrypt', prompt: '1 — Rotate only on 24h epoch or failed decrypt.' },
          { key: '2', label: 'Every reconnect', prompt: '2 — Rotate prekeys on every reconnect.' },
          { key: '0', label: 'Go on until proven', prompt: '0 — Follow spec and prove with tests.' },
        ],
        updatedMinutesAgo: 2,
        createdOrder: 1,
      },
      {
        id: 'dm-offline-replay',
        repoId: 'discrete-messenger',
        parentIds: ['dm-ratchet-audit'],
        title: 'Add offline queue replay test',
        summary:
          'Check is green. Verifying the new replay test fails before the session epoch patch.',
        status: 'running',
        step: 'prove',
        agent: 'agy',
        files: [
          { path: 'crypto/session.ts', added: 11, removed: 2 },
          { path: 'tests/offline_replay.test.ts', added: 68, removed: 0 },
        ],
        sharedFile: 'crypto/session.ts',
        updatedMinutesAgo: 1,
        createdOrder: 2,
      },
      {
        id: 'dm-soak-suite',
        repoId: 'discrete-messenger',
        parentIds: ['dm-ratchet-rotation', 'dm-offline-replay'],
        title: 'Run reconnect soak suite',
        summary:
          'Queued to run 500-drop reconnect soak simulation once rotation and replay branches land.',
        status: 'queued',
        step: 'do',
        agent: 'claude',
        files: [{ path: 'tests/soak_reconnect.test.ts' }],
        waitsFor: 'Verify ratchet key rotation',
        updatedMinutesAgo: 1,
        createdOrder: 3,
      },
    ],
  },
  {
    repoId: 'agent-p',
    counts: {
      turns: 7,
      limit: 2,
      stopped: 0,
      toRules: 6,
      toCheck: 7,
      red: 1,
      toProve: 6,
      noProof: 0,
      proven: 6,
    },
    nodes: [
      {
        id: 'ap-coords',
        repoId: 'agent-p',
        parentIds: [],
        title: 'Normalize PDF bounding boxes',
        summary: 'Unified rotated PDF coordinate origins to top-left normalized units.',
        status: 'proven',
        step: 'you',
        agent: 'claude',
        files: [{ path: 'src/pdf/coords.py', added: 42, removed: 19 }],
        updatedMinutesAgo: 95,
        createdOrder: 0,
      },
      {
        id: 'ap-layout',
        repoId: 'agent-p',
        parentIds: ['ap-coords'],
        title: 'Detect multi-column reading order',
        summary: 'Added XY-cut column splitter with proof test on two-column academic scans.',
        status: 'proven',
        step: 'you',
        agent: 'claude',
        files: [{ path: 'src/pdf/layout.py', added: 88, removed: 14 }],
        updatedMinutesAgo: 45,
        createdOrder: 1,
      },
      {
        id: 'ap-scanned',
        repoId: 'agent-p',
        parentIds: ['ap-layout'],
        title: 'Read scanned pages',
        summary: 'Green. Confirming the new OCR fallback test fails without the patch.',
        status: 'running',
        step: 'prove',
        agent: 'claude',
        files: [
          { path: 'src/ocr/scanner.py', added: 63, removed: 11 },
          { path: 'tests/test_scanner.py', added: 44, removed: 0 },
        ],
        updatedMinutesAgo: 1,
        createdOrder: 2,
      },
    ],
  },
  {
    repoId: 'tool-lm',
    counts: emptyCounts(),
    nodes: [
      {
        id: 'tlm-fixtures',
        repoId: 'tool-lm',
        parentIds: [],
        title: 'Seed 48 tool-calling fixtures',
        summary: 'Locked deterministic JSON tool-call fixtures across schema validation edge cases.',
        status: 'proven',
        step: 'you',
        agent: 'agy',
        files: [{ path: 'eval/fixtures.json', added: 210, removed: 12 }],
        updatedMinutesAgo: 32,
        createdOrder: 0,
      },
      {
        id: 'tlm-exam',
        repoId: 'tool-lm',
        parentIds: ['tlm-fixtures'],
        title: 'Run the offline exam',
        summary: 'Offline tool-calling exam suite is running across 48 benchmark cases.',
        status: 'running',
        step: 'check',
        agent: 'claude',
        files: [{ path: 'eval/exam_runner.py', added: 27, removed: 8 }],
        updatedMinutesAgo: 1,
        createdOrder: 1,
      },
    ],
  },
  {
    repoId: 'tempotec',
    counts: emptyCounts(),
    nodes: [
      {
        id: 'tt-clip',
        repoId: 'tempotec',
        parentIds: [],
        title: 'Measure DAC clipping threshold',
        summary: 'Captured clean headroom sweep across 32-ohm and 250-ohm headphone loads.',
        status: 'proven',
        step: 'you',
        agent: 'agy',
        files: [{ path: 'tests/gain_sweep.c', added: 38, removed: 0 }],
        updatedMinutesAgo: 40,
        createdOrder: 0,
      },
      {
        id: 'tt-gain',
        repoId: 'tempotec',
        parentIds: ['tt-clip'],
        title: 'Louder headphone gain curve',
        summary: 'Raised safe DAC gain ceiling by +3dB without clipping and proved via sweep test.',
        status: 'proven',
        step: 'you',
        agent: 'agy',
        files: [{ path: 'audio/gain.c', added: 24, removed: 11 }],
        updatedMinutesAgo: 14,
        createdOrder: 1,
      },
    ],
  },
  {
    repoId: '_inbox',
    counts: emptyCounts(),
    nodes: [
      {
        id: 'inbox-q2-spec',
        repoId: '_inbox',
        parentIds: [],
        title: 'Q2 Agent Spec & Architecture Audit',
        summary:
          'Synthesized Q2 product spec (.docx) and architecture deck (.pdf) into an action checklist with API boundary deltas and open questions.',
        status: 'proven',
        step: 'you',
        loopPath: ['do', 'check', 'prove'],
        agent: 'claude',
        files: [
          { path: 'notes/q2-spec-summary.md', added: 84, removed: 6 },
          { path: 'notes/api-contracts.md', added: 42, removed: 0 },
        ],
        rawLog: [
          {
            id: 'inb-q2-1',
            role: 'user',
            content:
              '/Users/desk/uploads/20260410-142011-a1b2c3d4-Q2_Agent_Spec.docx\n/Users/desk/uploads/20260410-142015-e5f6a7b8-System_Architecture.pdf\n\nAudit both attachments, highlight contradictions between the spec and architecture diagram, and draft a crisp API contract note.',
          },
          {
            id: 'inb-q2-2',
            role: 'assistant',
            agent: 'claude',
            tokens: 24300,
            checkPassed: true,
            diff: `--- a/notes/q2-spec-summary.md\n+++ b/notes/q2-spec-summary.md\n@@ -1,3 +1,7 @@\n # Q2 Agent Spec Audit\n+- Reconciled worktree queue limits (max 4 parallel agents)\n+- Standardized exit code 3 for deterministic rule gates\n+- Flagged OAuth token refresh window mismatch in section 4.2`,
            content:
              'Audited both `Q2_Agent_Spec.docx` and `System_Architecture.pdf`. Found three contradictions (worktree concurrency cap, exit-3 rule gate behavior, and OAuth refresh window) and distilled the reconciled contract into `notes/q2-spec-summary.md` and `notes/api-contracts.md`.',
          },
          {
            id: 'inb-q2-3',
            role: 'assistant',
            agent: 'claude',
            tokens: 9100,
            content:
              'Spawned a focused sub-chat to track the remaining open API versioning questions with the backend team before milestone freeze.',
          },
        ],
        updatedMinutesAgo: 18,
        createdOrder: 0,
      },
      {
        id: 'inbox-q2-api-sub',
        repoId: '_inbox',
        parentIds: ['inbox-q2-spec'],
        openedBy: 'inbox-q2-spec',
        title: 'Open API questions from Q2 spec',
        summary:
          'Tracking backward-compatibility policy for `/api/rat/repo-graph` links and `.docx` attachment upload size limits.',
        status: 'running',
        step: 'do',
        loopPath: ['do'],
        agent: 'agy',
        files: [{ path: 'notes/api-contracts.md', added: 19, removed: 2 }],
        rawLog: [
          {
            id: 'inb-sub-1',
            role: 'user',
            content: 'List the open API questions from the Q2 spec audit and propose defaults.',
          },
          {
            id: 'inb-sub-2',
            role: 'assistant',
            agent: 'agy',
            tokens: 8400,
            content:
              'Drafting default answers for 15MB document attachment cap, ZIP-based `.docx` XML extraction, and static import link pagination.',
          },
        ],
        updatedMinutesAgo: 7,
        createdOrder: 1,
      },
      {
        id: 'inbox-april-metrics',
        repoId: '_inbox',
        parentIds: [],
        title: 'Draft April engineering milestone update',
        summary:
          'Turning April token-diet and worktree throughput metrics (.xlsx) into a concise 6-bullet stakeholder update.',
        status: 'running',
        step: 'do',
        loopPath: ['do', 'check'],
        agent: 'claude',
        files: [{ path: 'notes/april-update.md', added: 38, removed: 4 }],
        rawLog: [
          {
            id: 'inb-apr-1',
            role: 'user',
            content:
              '/Users/desk/uploads/20260411-091500-9a8b7c6d-April_Metrics.xlsx\n\nSummarize the median token savings and latency wins for the monthly update.',
          },
          {
            id: 'inb-apr-2',
            role: 'assistant',
            agent: 'claude',
            tokens: 11200,
            checkPassed: true,
            content:
              'Parsed `April_Metrics.xlsx`: median prompt payload dropped 58% across 14 repositories and deterministic check latency improved 3.4x after injected clock refactors.',
          },
        ],
        updatedMinutesAgo: 4,
        createdOrder: 2,
      },
      {
        id: 'inbox-token-diet-compare',
        repoId: '_inbox',
        parentIds: [],
        title: 'Compare Claude vs Gemini token-diet cost',
        summary:
          'Benchmarked surgical AST outline prompts across both lanes and logged cost-per-proven-task.',
        status: 'done',
        step: 'you',
        loopPath: ['do', 'check'],
        agent: 'agy',
        files: [{ path: 'notes/lane-cost-matrix.md', added: 51, removed: 3 }],
        rawLog: [
          {
            id: 'inb-cost-1',
            role: 'user',
            content: 'Compare cost per proven turn between Claude and Gemini with AST slicing enabled.',
          },
          {
            id: 'inb-cost-2',
            role: 'assistant',
            agent: 'agy',
            tokens: 10500,
            checkPassed: true,
            content:
              'Logged cost matrix in `notes/lane-cost-matrix.md`. Surgical slicing narrows context variance across both lanes so proof-turn cost stays predictable.',
          },
        ],
        updatedMinutesAgo: 125,
        createdOrder: 3,
      },
      {
        id: 'inbox-quick-shortcut',
        repoId: '_inbox',
        parentIds: [],
        title: 'Idea: keyboard shortcut for cosmic zoom',
        summary: 'Quick note: press Z to toggle between project orbital view and file hex map.',
        status: 'pinned',
        step: 'you',
        agent: 'claude',
        files: [],
        updatedMinutesAgo: 310,
        createdOrder: 4,
      },
    ],
  },
];

export const SAMPLE_ARCHIVE_ENTRIES: readonly ArchiveEntryRecord[] = [
  {
    key: 'claude:rat-retry-backoff-notes',
    source: 'claude',
    id: 'rat-retry-backoff-notes',
    repo: 'rat',
    title: 'Jitter curve notes for exit-124 retry',
    summary:
      'Shelved mid-investigation: compared linear 1.5s jitter vs truncated exponential backoff for transient worker timeouts in rat/retry.py.',
    visibility: 'shelved',
    work_status: 'open',
    related_node_id: 'rat-fix-retry',
    files: ['rat/retry.py', 'rat/cli.py'],
    content:
      'User: Compare 1.5s linear jitter vs exponential backoff for worker exit 124.\n\nAssistant: Linear 1.5s * attempt with ±200ms jitter keeps retry latency predictable under 4s while avoiding thundering herd across sibling worktrees. Leave exit 137 un-retried.',
    updatedMinutesAgo: 48,
    score: 92,
    tier: 'ghost',
  },
  {
    key: 'rat_state:rat-sigkill-cap',
    source: 'rat_state',
    id: 'rat-sigkill-cap',
    repo: 'rat',
    title: 'Cap OOM-137 context replay budget',
    summary:
      'Paused after confirming exit 137 occurs when diff replay exceeds 90k tokens in rat/cli.py.',
    visibility: 'shelved',
    work_status: 'paused',
    files: ['rat/cli.py'],
    content:
      'Checkpoint: When worker exits 137 (SIGKILL/OOM), retry once only after compacting untouched file outlines to <35k tokens.',
    updatedMinutesAgo: 145,
    score: 74,
    tier: 'ghost',
  },
  {
    key: 'claude:rat-ci-matrix-draft',
    source: 'claude',
    id: 'rat-ci-matrix-draft',
    repo: 'rat',
    title: 'Draft CI exit-3 migration checklist',
    summary:
      'Listed GitHub Actions steps that currently check exit code != 0 vs == 1 before switching rule-gate exit code to 3.',
    visibility: 'shelved',
    work_status: 'paused',
    related_node_id: 'rat-exit-confirm',
    files: ['.github/workflows/ci.yml'],
    content:
      'Checklist for exit code 3 rollout:\n1. Update tools/ci_gate.sh to treat exit 3 as rule-gate stop.\n2. Document exit codes 0/1/2/3 in README.md.',
    updatedMinutesAgo: 210,
    score: 86,
    tier: 'ghost',
  },
  {
    key: 'rat_state:rat-worktree-prune',
    source: 'rat_state',
    id: 'rat-worktree-prune',
    repo: 'rat',
    title: 'Prune stale sandbox worktrees on startup',
    summary:
      'Open cleanup idea: sweep orphaned .rat/worktrees older than 7 days when no active session holds a lock.',
    visibility: 'shelved',
    work_status: 'open',
    files: ['rat/worktree.py'],
    content:
      'Idea: On startup, scan .rat/worktrees for directories without an active PID lock older than 7 days and offer a 0-token prune.',
    updatedMinutesAgo: 190,
    score: 18,
    tier: 'ghost',
  },
  {
    key: 'claude:rat-legacy-benchmark',
    source: 'claude',
    id: 'rat-legacy-benchmark',
    repo: 'rat',
    title: 'Legacy token diet benchmark sweep',
    summary:
      'Completed last month: benchmarked AST symbol outline savings across 14 Python repositories (median 58% token drop).',
    visibility: 'shelved',
    work_status: 'done',
    files: ['bench/token_diet.py'],
    content:
      'Final benchmark table across 14 repos: median prompt size dropped from 42.1k to 17.6k tokens (-58%).',
    updatedMinutesAgo: 43200,
    score: 0,
    tier: 'deep_background',
  },
  {
    key: 'rat_state:rat-old-daemon-experiment',
    source: 'rat_state',
    id: 'rat-old-daemon-experiment',
    repo: 'rat',
    title: 'Abandoned Unix socket daemon prototype',
    summary:
      'Abandoned in favor of stateless CLI + JSONL turn logs to keep crash recovery deterministic.',
    visibility: 'shelved',
    work_status: 'abandoned',
    files: ['rat/daemon.py'],
    content:
      'Decision: Do not maintain a background Unix socket daemon. Stateless JSONL logs are simpler and survive abrupt restarts.',
    updatedMinutesAgo: 64000,
    score: 0,
    tier: 'deep_background',
  },
  {
    key: 'claude:beauty-eu-cosing-notes',
    source: 'claude',
    id: 'beauty-eu-cosing-notes',
    repo: 'beauty-ai-consultant',
    title: 'EU CosIng annex wording notes',
    summary:
      'Shelved legal phrasing snippets for cosmetic vs therapeutic claims before editing docs/claims.md.',
    visibility: 'shelved',
    work_status: 'open',
    related_node_id: 'beauty-claims-docs',
    files: ['docs/claims.md'],
    content:
      'Use "visibly improves appearance of redness" instead of "treats rosacea" across public claims documentation.',
    updatedMinutesAgo: 95,
    score: 88,
    tier: 'ghost',
  },
  {
    key: 'claude:dm-prekey-expiry-audit',
    source: 'claude',
    id: 'dm-prekey-expiry-audit',
    repo: 'discrete-messenger',
    title: 'Prekey expiry jitter notes',
    summary:
      'Paused notes on adding ±15m jitter to 24h signed prekey rotation in crypto/session.ts.',
    visibility: 'shelved',
    work_status: 'paused',
    files: ['crypto/session.ts'],
    content:
      'Avoid synchronized prekey rotation storms after mobile wakes by adding deterministic per-device jitter.',
    updatedMinutesAgo: 130,
    score: 72,
    tier: 'ghost',
  },
];

