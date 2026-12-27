import { emptyCounts } from './line';
import type { RepoWorkGraph } from './workGraph';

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

const SAMPLE_CLAIMS_DIFF = `diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -24,3 +24,7 @@
-AI recommendations summarize active ingredients.
+AI recommendations summarize INCI ingredients with verified literature citations.
+Cosmetic descriptions avoid unverified medical cure claims.`;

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
            content:
              'Implemented sliding history cap in rat/context.py and AST symbol outline slicer in rat/slicer.py. Token payload dropped 61% and proof tests pass.',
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
          'Moved RetryPolicy into rat/retry.py with injectable clock callback so retry tests run deterministically in <20ms.',
        status: 'proven',
        step: 'you',
        agent: 'agy',
        files: [
          { path: 'rat/retry.py', added: 48, removed: 19 },
          { path: 'tests/test_retry.py', added: 36, removed: 0 },
        ],
        diff: SAMPLE_RETRY_DIFF,
        updatedMinutesAgo: 26,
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
            content:
              'Attempt 1 failed on test_oom_no_backoff because CLI still caught SIGKILL as generic TimeoutError. Patching runner dispatch now.',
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
        agent: 'claude',
        files: [{ path: 'rat/cli.py', added: 15, removed: 9 }],
        sharedFile: 'rat/cli.py',
        updatedMinutesAgo: 2,
        createdOrder: 4,
      },
      {
        id: 'rat-queue-docs',
        repoId: 'rat',
        parentIds: ['rat-fix-retry'],
        title: 'Write the queue docs',
        summary:
          'Queued behind Fix the red retry test to document exit 124/137 recovery and worktree queues.',
        status: 'queued',
        step: 'do',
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
        title: 'Confirm exit-3 breaking change',
        summary:
          'CLI suite is green with exit code 3 for rule-gate failures. Waiting for sign-off before updating CI scripts.',
        status: 'needs_you',
        step: 'you',
        agent: 'claude',
        files: [{ path: 'rat/cli.py', added: 12, removed: 4 }],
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
];
