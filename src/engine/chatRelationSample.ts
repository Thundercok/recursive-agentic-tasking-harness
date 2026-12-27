import {
  buildChatRelationGraph,
  createEmptyChatRelationOverlay,
  type ChatNode,
  type ChatRelationEdge,
  type ChatRelationGraph,
  type FoldBackRecord,
} from './chatRelationGraph';

const RAW_SAMPLE_NODES: ChatNode[] = [
  {
    id: 'c0-auth-rotation',
    title: 'Auth token rotation across API & Web',
    repoId: 'api-core',
    worktree: 'main',
    agent: 'claude',
    role: 'anchor',
    anchorId: 'c0-auth-rotation',
    parentChatId: null,
    status: 'running',
    stage: 'do',
    checkVerdict: 'running',
    driftScore: 0,
    driftBand: 'core',
    driftSignals: ['Root Chat 0 anchor'],
    yakShaveDepth: 0,
    quarantined: false,
    touchedFiles: ['src/auth/refresh.ts', 'src/auth/session.ts'],
    startedMinutesAgo: 210,
    lastActiveMinutesAgo: 4,
    durationMinutes: 64,
    messageCount: 14,
    hitTokenCap: true,
    summary:
      'Main goal: move access/refresh token rotation to sliding rotation with zero 401 storms across api-core and web-desk.',
    diffPreview: [
      'diff --git a/src/auth/refresh.ts b/src/auth/refresh.ts',
      '--- a/src/auth/refresh.ts',
      '+++ b/src/auth/refresh.ts',
      '@@ -24,6 +24,14 @@ export async function rotateRefreshToken(sessionId: string) {',
      '+  const lock = await acquireRotationLock(sessionId);',
      '+  try {',
      '+    return await issueNextTokenPair(sessionId);',
      '+  } finally {',
      '+    lock.release();',
      '+  }',
      ' }',
    ].join('\n'),
  },
  {
    id: 'c1-refresh-race',
    title: 'Debug 401 race in refresh middleware',
    repoId: 'api-core',
    worktree: 'wt/refresh-lock',
    agent: 'codex',
    role: 'helper',
    anchorId: 'c0-auth-rotation',
    parentChatId: 'c0-auth-rotation',
    status: 'done',
    stage: 'prove',
    checkVerdict: 'proven',
    driftScore: 14,
    driftBand: 'core',
    driftSignals: [],
    yakShaveDepth: 1,
    quarantined: false,
    touchedFiles: ['src/auth/refresh.ts', 'src/auth/refresh.test.ts'],
    startedMinutesAgo: 175,
    lastActiveMinutesAgo: 42,
    durationMinutes: 31,
    messageCount: 6,
    summary:
      'Reproduced concurrent refresh 401 race, added per-session single-flight lock, and proved with 4 concurrency tests.',
    diffPreview: [
      'diff --git a/src/auth/refresh.test.ts b/src/auth/refresh.test.ts',
      '--- a/src/auth/refresh.test.ts',
      '+++ b/src/auth/refresh.test.ts',
      '@@ -1,4 +1,11 @@',
      '+test("concurrent refresh calls reuse single rotated token", async () => {',
      '+  const [a, b] = await Promise.all([rotateRefreshToken("s1"), rotateRefreshToken("s1")]);',
      '+  assert.equal(a.token, b.token);',
      '+});',
    ].join('\n'),
  },
  {
    id: 'c2-web-interceptor',
    title: 'Wire web retry interceptor & session cookie',
    repoId: 'web-desk',
    worktree: 'main',
    agent: 'claude',
    role: 'helper',
    anchorId: 'c0-auth-rotation',
    parentChatId: 'c0-auth-rotation',
    status: 'needs_you',
    stage: 'you',
    checkVerdict: 'passed',
    driftScore: 28,
    driftBand: 'core',
    driftSignals: [],
    yakShaveDepth: 1,
    quarantined: false,
    touchedFiles: ['src/http/authInterceptor.ts', 'src/auth/session.ts'],
    startedMinutesAgo: 130,
    lastActiveMinutesAgo: 9,
    durationMinutes: 28,
    messageCount: 5,
    summary:
      'Waiting on your call: should queued browser requests retry silently on 401 or show an inline re-auth prompt after 1 retry?',
    needsYouQuestion:
      'When refresh rotation returns 401 in web-desk, retry silently once or prompt the user immediately?',
    quickReplies: [
      'Retry silently once, then prompt',
      'Prompt immediately on 401',
    ],
  },
  {
    id: 'c3-redis-vs-cookie',
    title: 'A/B: Stateless JWT vs Redis session store',
    repoId: 'api-core',
    worktree: 'wt/ab-redis',
    agent: 'gemini',
    role: 'competitor',
    anchorId: 'c0-auth-rotation',
    parentChatId: 'c0-auth-rotation',
    status: 'done',
    stage: 'check',
    checkVerdict: 'passed',
    driftScore: 38,
    driftBand: 'supporting',
    driftSignals: [],
    yakShaveDepth: 1,
    quarantined: false,
    touchedFiles: ['src/auth/redisStore.ts', 'bench/rotation-latency.ts'],
    startedMinutesAgo: 155,
    lastActiveMinutesAgo: 68,
    durationMinutes: 26,
    messageCount: 4,
    summary:
      'Benchmarked Redis store vs signed refresh cookie: signed cookie avoids extra hop and cuts p99 latency by 11ms.',
  },
  {
    id: 'c6-auth-handoff',
    title: 'Continue auth rotation after 120k token cap',
    repoId: 'api-core',
    worktree: 'main',
    agent: 'claude',
    role: 'continuation',
    anchorId: 'c0-auth-rotation',
    parentChatId: 'c0-auth-rotation',
    status: 'running',
    stage: 'do',
    checkVerdict: 'running',
    driftScore: 18,
    driftBand: 'core',
    driftSignals: [],
    yakShaveDepth: 1,
    quarantined: false,
    touchedFiles: ['src/auth/refresh.ts', 'src/auth/revocation.ts'],
    startedMinutesAgo: 48,
    lastActiveMinutesAgo: 2,
    durationMinutes: 19,
    messageCount: 4,
    summary:
      'Clean continuation after Chat 0 hit the 120k turn cap. Finishing revocation list sweep and end-to-end rotation check.',
  },
  {
    id: 'c4-billing-cli',
    title: 'Webhook secret check turned into Billing Replay CLI',
    repoId: 'billing-svc',
    worktree: 'wt/billing-cli',
    agent: 'claude',
    role: 'helper',
    anchorId: 'c0-auth-rotation',
    parentChatId: 'c2-web-interceptor',
    status: 'running',
    stage: 'do',
    checkVerdict: 'passed',
    driftScore: 79,
    driftBand: 'spinoff_zone',
    driftSignals: [],
    yakShaveDepth: 2,
    quarantined: false,
    touchedFiles: [
      'cli/replay.ts',
      'src/stripe/signature.ts',
      'src/stripe/ledgerDiff.ts',
    ],
    startedMinutesAgo: 112,
    lastActiveMinutesAgo: 7,
    durationMinutes: 54,
    messageCount: 11,
    summary:
      'Started verifying a webhook header, then grew into a standalone Stripe event replay & invoice diff CLI in billing-svc.',
  },
  {
    id: 'c5-docker-dns',
    title: 'Local Docker bridge DNS timeout rabbit hole',
    repoId: 'infra-ops',
    worktree: 'main',
    agent: 'codex',
    role: 'tangent',
    anchorId: 'c0-auth-rotation',
    parentChatId: 'c1-refresh-race',
    status: 'paused',
    stage: 'check',
    checkVerdict: 'none',
    driftScore: 88,
    driftBand: 'spinoff_zone',
    driftSignals: [],
    yakShaveDepth: 2,
    quarantined: false,
    touchedFiles: ['docker/compose.local.yml', 'infra/coredns.conf'],
    startedMinutesAgo: 145,
    lastActiveMinutesAgo: 55,
    durationMinutes: 35,
    messageCount: 7,
    summary:
      'Went deep debugging macOS Docker bridge DNS flakiness while running an integration test; unrelated to token rotation.',
  },
  {
    id: 'c7-oauth-deadend',
    title: 'Custom OAuth proxy patch (abandoned dead end)',
    repoId: 'api-core',
    worktree: 'wt/oauth-proxy',
    agent: 'codex',
    role: 'dead_end',
    anchorId: 'c0-auth-rotation',
    parentChatId: 'c0-auth-rotation',
    status: 'failed',
    stage: 'check',
    checkVerdict: 'rejected',
    driftScore: 44,
    driftBand: 'margin',
    driftSignals: [],
    yakShaveDepth: 1,
    quarantined: true,
    touchedFiles: ['src/auth/refresh.ts', 'src/proxy/oauthShim.ts'],
    startedMinutesAgo: 195,
    lastActiveMinutesAgo: 150,
    durationMinutes: 22,
    messageCount: 6,
    summary:
      'Proxy shim broke CSRF origin validation and failed 7 tests — superseded cleanly by the single-flight lock in Chat 1.',
  },
  {
    id: 'c0-sdk-v3',
    title: 'TypeScript SDK v3 client generator',
    repoId: 'sdk-ts',
    worktree: 'main',
    agent: 'claude',
    role: 'anchor',
    anchorId: 'c0-sdk-v3',
    parentChatId: null,
    originAnchorId: 'c0-auth-rotation',
    status: 'running',
    stage: 'do',
    checkVerdict: 'passed',
    driftScore: 0,
    driftBand: 'core',
    driftSignals: ['Graduated spin-off project'],
    yakShaveDepth: 0,
    quarantined: false,
    touchedFiles: ['src/codegen/client.ts', 'src/codegen/authHook.ts'],
    startedMinutesAgo: 96,
    lastActiveMinutesAgo: 12,
    durationMinutes: 42,
    messageCount: 9,
    summary:
      'Originally started as a helper for Auth token rotation; graduated into its own standalone SDK v3 generator project.',
  },
  {
    id: 'c8-sdk-streaming-types',
    title: 'Emit typed SSE stream helpers in SDK v3',
    repoId: 'sdk-ts',
    worktree: 'main',
    agent: 'codex',
    role: 'helper',
    anchorId: 'c0-sdk-v3',
    parentChatId: 'c0-sdk-v3',
    status: 'done',
    stage: 'prove',
    checkVerdict: 'proven',
    driftScore: 16,
    driftBand: 'core',
    driftSignals: [],
    yakShaveDepth: 1,
    quarantined: false,
    touchedFiles: ['src/codegen/client.ts', 'src/codegen/sseTypes.ts'],
    startedMinutesAgo: 62,
    lastActiveMinutesAgo: 18,
    durationMinutes: 24,
    messageCount: 5,
    summary:
      'Added typed EventSource reader wrappers and folded type exports back into SDK v3 generator.',
  },
];

const RAW_SAMPLE_EDGES: ChatRelationEdge[] = [
  {
    id: 'sample-serves-c1',
    fromId: 'c1-refresh-race',
    toId: 'c0-auth-rotation',
    kind: 'serves',
    confirmed: true,
    label: 'Unblocks 401 race',
  },
  {
    id: 'sample-returns-c1',
    fromId: 'c1-refresh-race',
    toId: 'c0-auth-rotation',
    kind: 'returns_to',
    confirmed: true,
    label: 'Folded lock + tests',
    reason: 'Merged single-flight lock pattern back into Chat 0',
  },
  {
    id: 'sample-serves-c2',
    fromId: 'c2-web-interceptor',
    toId: 'c0-auth-rotation',
    kind: 'serves',
    confirmed: true,
    label: 'Web client side',
  },
  {
    id: 'sample-serves-c3',
    fromId: 'c3-redis-vs-cookie',
    toId: 'c0-auth-rotation',
    kind: 'serves',
    confirmed: true,
    label: 'A/B benchmark',
  },
  {
    id: 'sample-competes-c3',
    fromId: 'c3-redis-vs-cookie',
    toId: 'c1-refresh-race',
    kind: 'competes_with',
    confirmed: true,
    label: 'A/B benchmark',
  },
  {
    id: 'sample-continues-c6',
    fromId: 'c0-auth-rotation',
    toId: 'c6-auth-handoff',
    kind: 'continues',
    confirmed: true,
    label: '120k cap handoff',
  },
  {
    id: 'sample-serves-c7',
    fromId: 'c7-oauth-deadend',
    toId: 'c0-auth-rotation',
    kind: 'serves',
    confirmed: true,
    label: 'Early attempt',
  },
  {
    id: 'sample-supersedes-c1-c7',
    fromId: 'c1-refresh-race',
    toId: 'c7-oauth-deadend',
    kind: 'supersedes',
    confirmed: true,
    label: 'Replaced proxy shim',
  },
  {
    id: 'sample-serves-c4',
    fromId: 'c4-billing-cli',
    toId: 'c2-web-interceptor',
    kind: 'serves',
    confirmed: true,
    label: 'Started as webhook check',
  },
  {
    id: 'sample-serves-c5',
    fromId: 'c5-docker-dns',
    toId: 'c1-refresh-race',
    kind: 'serves',
    confirmed: true,
    label: 'Yak-shave detour',
  },
  {
    id: 'sample-spinoff-sdk',
    fromId: 'c0-auth-rotation',
    toId: 'c0-sdk-v3',
    kind: 'spun_off_from',
    confirmed: true,
    label: 'Graduated project',
  },
  {
    id: 'sample-serves-c8',
    fromId: 'c8-sdk-streaming-types',
    toId: 'c0-sdk-v3',
    kind: 'serves',
    confirmed: true,
    label: 'SSE types',
  },
  {
    id: 'sample-returns-c8',
    fromId: 'c8-sdk-streaming-types',
    toId: 'c0-sdk-v3',
    kind: 'returns_to',
    confirmed: true,
    label: 'Folded exports',
  },
];

const RAW_SAMPLE_FOLDBACKS: FoldBackRecord[] = [
  {
    id: 'fold-sample-1',
    fromChatId: 'c1-refresh-race',
    toChatId: 'c0-auth-rotation',
    note: 'Single-flight lock in src/auth/refresh.ts resolved the concurrent 401 race (4 tests proven).',
    createdAt: '2026-12-27T08:40:00.000Z',
  },
  {
    id: 'fold-sample-2',
    fromChatId: 'c8-sdk-streaming-types',
    toChatId: 'c0-sdk-v3',
    note: 'Exported typed SSE reader helpers into src/codegen/client.ts.',
    createdAt: '2026-12-27T09:15:00.000Z',
  },
];

const BASE_SAMPLE_GRAPH: ChatRelationGraph = {
  clusters: [],
  nodes: RAW_SAMPLE_NODES,
  edges: RAW_SAMPLE_EDGES,
  suggestions: [],
  foldBacks: RAW_SAMPLE_FOLDBACKS,
  source: 'sample',
};

export interface SampleChatTurn {
  id: string;
  role: 'user' | 'assistant';
  agent?: string;
  content: string;
}

export const SAMPLE_CHAT_TURNS: Record<string, SampleChatTurn[]> = {
  'c0-auth-rotation': [
    {
      id: 'st-c0-1',
      role: 'user',
      content:
        'Let’s migrate our access/refresh tokens to sliding rotation across `api-core` and `web-desk` without causing 401 storms when tabs refresh together.',
    },
    {
      id: 'st-c0-2',
      role: 'assistant',
      agent: 'claude',
      content:
        'I’ve sketched the sliding rotation flow in `src/auth/refresh.ts` and `src/auth/session.ts`. We need a single-flight lock for concurrent refreshes on the backend and a retry interceptor in `web-desk`. Ready to branch those two pieces or continue right here.',
    },
  ],
  'c1-refresh-race': [
    {
      id: 'st-c1-1',
      role: 'user',
      content:
        'Reproduce the concurrent 401 race in `src/auth/refresh.ts` and add a per-session single-flight lock with tests.',
    },
    {
      id: 'st-c1-2',
      role: 'assistant',
      agent: 'codex',
      content:
        'Reproduced with two parallel refresh calls invalidating the same token. Added `acquireRotationLock(sessionId)` and 4 passing concurrency tests in `src/auth/refresh.test.ts`. Results are merged back into the main auth thread.',
    },
  ],
  'c2-web-interceptor': [
    {
      id: 'st-c2-1',
      role: 'user',
      content:
        'Wire the axios/fetch retry interceptor in `web-desk` so queued API calls wait for the new session cookie instead of failing.',
    },
    {
      id: 'st-c2-2',
      role: 'assistant',
      agent: 'claude',
      content:
        'Queueing in `src/http/authInterceptor.ts` is wired up. One product call before I finalize error handling — see the question above.',
    },
  ],
  'c3-redis-vs-cookie': [
    {
      id: 'st-c3-1',
      role: 'user',
      content:
        'Quick A/B benchmark: stateless signed refresh cookie vs Redis session store for rotation latency.',
    },
    {
      id: 'st-c3-2',
      role: 'assistant',
      agent: 'gemini',
      content:
        'Benchmarked 5k rotations in `bench/rotation-latency.ts`: signed cookie skips the Redis hop and cuts p99 latency by **11ms** while keeping revocation checks simple.',
    },
  ],
  'c4-billing-cli': [
    {
      id: 'st-c4-1',
      role: 'user',
      content:
        'While checking the auth webhook header in `billing-svc`, can we also replay failed Stripe events and diff invoices from a local CLI?',
    },
    {
      id: 'st-c4-2',
      role: 'assistant',
      agent: 'claude',
      content:
        'Built `cli/replay.ts` with signature verification (`src/stripe/signature.ts`) and invoice diffing (`src/stripe/ledgerDiff.ts`). This now lives cleanly inside `billing-svc` and can stand on its own as a separate project.',
    },
  ],
  'c5-docker-dns': [
    {
      id: 'st-c5-1',
      role: 'user',
      content:
        'The local integration test timed out resolving `api.local` inside Docker Desktop on macOS — check the bridge DNS config.',
    },
    {
      id: 'st-c5-2',
      role: 'assistant',
      agent: 'codex',
      content:
        'Pinned CoreDNS upstream forwarders in `infra/coredns.conf` and `docker/compose.local.yml`. This was an environment detour unrelated to token rotation.',
    },
  ],
  'c6-auth-handoff': [
    {
      id: 'st-c6-1',
      role: 'user',
      content:
        'Main chat hit the 120k context limit. Pick up from `src/auth/refresh.ts` and finish the revocation list sweep.',
    },
    {
      id: 'st-c6-2',
      role: 'assistant',
      agent: 'claude',
      content:
        'Picked up the rotation lock state cleanly. Implementing sliding window revocation cleanup in `src/auth/revocation.ts` next.',
    },
  ],
  'c7-oauth-deadend': [
    {
      id: 'st-c7-1',
      role: 'user',
      content:
        'Try intercepting refresh tokens through a custom OAuth proxy shim first.',
    },
    {
      id: 'st-c7-2',
      role: 'assistant',
      agent: 'codex',
      content:
        'The proxy shim in `src/proxy/oauthShim.ts` broke CSRF origin validation and failed 7 tests. Superseded by the single-flight lock approach.',
    },
  ],
  'c0-sdk-v3': [
    {
      id: 'st-c0-sdk-1',
      role: 'user',
      content:
        'Spin out the TypeScript SDK v3 client generator into its own clean project with typed auth hooks.',
    },
    {
      id: 'st-c0-sdk-2',
      role: 'assistant',
      agent: 'claude',
      content:
        'Initialized the standalone generator in `sdk-ts` (`src/codegen/client.ts` & `src/codegen/authHook.ts`). Typed SSE helpers were just merged back in.',
    },
  ],
  'c8-sdk-streaming-types': [
    {
      id: 'st-c8-1',
      role: 'user',
      content:
        'Add strongly typed SSE stream reader helpers to the SDK v3 codegen output.',
    },
    {
      id: 'st-c8-2',
      role: 'assistant',
      agent: 'codex',
      content:
        'Generated `EventSource` async-iterator wrappers in `src/codegen/sseTypes.ts` with full unit coverage and exported them back into `src/codegen/client.ts`.',
    },
  ],
};

export const SAMPLE_CHAT_RELATION_GRAPH: ChatRelationGraph =
  buildChatRelationGraph({
    sampleGraph: BASE_SAMPLE_GRAPH,
    overlay: createEmptyChatRelationOverlay(),
  });

