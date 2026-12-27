import assert from 'node:assert/strict';
import test from 'node:test';
import {
  acceptSuggestionInOverlay,
  addManualRelationEdge,
  buildChatRelationGraph,
  buildFileHandoffLine,
  computeChatDrift,
  computeYakShaveBreadcrumb,
  createChatOverlayHistory,
  createEmptyChatRelationOverlay,
  detectFileHandoffs24h,
  dismissSuggestionInOverlay,
  filterChatRelationGraph,
  foldBackChatInOverlay,
  graduateSpinoffInOverlay,
  groupChatsForFocusBoard,
  layoutDriftLineageTimeline,
  layoutGravityDriftMap,
  layoutRepoSwimlanes,
  normalizeChatRelationOverlay,
  pushChatOverlayHistory,
  redoChatOverlayHistory,
  reparentChatInOverlay,
  selectCleanDisplayEdges,
  spawnLinkedChatInOverlay,
  toggleQuarantineInOverlay,
  undoChatOverlayHistory,
  type ChatNode,
} from './chatRelationGraph';
import { SAMPLE_CHAT_RELATION_GRAPH } from './chatRelationSample';
import { createDefaultSnapshot, type WorkspaceConversation } from './workspaceStore';
import {
  buildWorkspaceBundle,
  extractSnapshotFromBundle,
  parseImportedWorkspace,
  serializeWorkspaceForExport,
} from './workspaceSync';

test('sample chat constellation models Chat 0 gravity, helpers, spin-off, tangent, and 24h file handoffs', () => {
  assert.ok(SAMPLE_CHAT_RELATION_GRAPH.clusters.length >= 2);
  const authAnchor = SAMPLE_CHAT_RELATION_GRAPH.nodes.find((n) => n.id === 'c0-auth-rotation');
  const helper = SAMPLE_CHAT_RELATION_GRAPH.nodes.find((n) => n.id === 'c1-refresh-race');
  const spinoffCandidate = SAMPLE_CHAT_RELATION_GRAPH.nodes.find((n) => n.id === 'c4-billing-cli');
  const yakShave = SAMPLE_CHAT_RELATION_GRAPH.nodes.find((n) => n.id === 'c5-docker-dns');

  assert.equal(authAnchor?.role, 'anchor');
  assert.equal(authAnchor?.driftScore, 0);
  assert.ok(helper && helper.driftScore < 40, 'direct helper should stay in low drift');
  assert.ok(
    spinoffCandidate && spinoffCandidate.driftScore >= 65,
    'billing CLI should exceed spin-off drift threshold'
  );
  assert.ok(yakShave && yakShave.yakShaveDepth >= 2, 'docker DNS tangent should have yak-shave depth >= 2');

  const handoffs = SAMPLE_CHAT_RELATION_GRAPH.edges.filter(
    (e) => e.kind === 'file_handoff_24h'
  );
  assert.ok(handoffs.length >= 1, 'should detect 24h cross-chat file contact');
  assert.ok(
    handoffs.some((h) => (h.sharedFiles ?? []).includes('src/auth/refresh.ts')),
    'should detect shared edit on src/auth/refresh.ts'
  );
});

test('computeChatDrift differentiates aligned helpers from diverged spin-offs', () => {
  const anchor: ChatNode = {
    id: 'c0',
    title: 'Migrate auth token rotation',
    repoId: 'api-core',
    agent: 'claude',
    role: 'anchor',
    anchorId: 'c0',
    parentChatId: null,
    status: 'running',
    stage: 'do',
    checkVerdict: 'running',
    driftScore: 0,
    driftBand: 'core',
    driftSignals: [],
    yakShaveDepth: 0,
    quarantined: false,
    touchedFiles: ['src/auth/refresh.ts', 'src/auth/token.ts'],
    startedMinutesAgo: 120,
    lastActiveMinutesAgo: 5,
    durationMinutes: 40,
    messageCount: 8,
    summary: 'Implement sliding refresh token rotation safely',
  };

  const alignedHelper: ChatNode = {
    ...anchor,
    id: 'c1',
    title: 'Fix auth refresh token race condition',
    role: 'helper',
    parentChatId: 'c0',
    touchedFiles: ['src/auth/refresh.ts'],
    yakShaveDepth: 1,
    summary: 'Add single-flight lock for refresh token rotation',
  };

  const divergedChat: ChatNode = {
    ...anchor,
    id: 'c2',
    title: 'Build Stripe invoice PDF renderer CLI',
    repoId: 'billing-svc',
    role: 'helper',
    parentChatId: 'c1',
    touchedFiles: ['cli/invoice.ts', 'src/pdf/layout.ts'],
    yakShaveDepth: 2,
    messageCount: 9,
    summary: 'Render custom monthly Stripe PDF invoices from billing database',
  };

  const alignedDrift = computeChatDrift(alignedHelper, anchor, 1);
  const divergedDrift = computeChatDrift(divergedChat, anchor, 2);

  assert.ok(alignedDrift.score < 30, `expected aligned drift < 30, got ${alignedDrift.score}`);
  assert.equal(alignedDrift.band, 'core');
  assert.ok(divergedDrift.score >= 65, `expected diverged drift >= 65, got ${divergedDrift.score}`);
  assert.equal(divergedDrift.band, 'spinoff_zone');
});

test('detectFileHandoffs24h respects 24h window and formats concise 1-line RAT handoff note', () => {
  const baseNode = SAMPLE_CHAT_RELATION_GRAPH.nodes[0];
  const prior: ChatNode = {
    ...baseNode,
    id: 'chat-a',
    title: 'Patch token lock',
    lastActiveMinutesAgo: 180,
    checkVerdict: 'proven',
    touchedFiles: ['src/auth/refresh.ts'],
    summary: 'Added single-flight rotation lock',
  };
  const recent: ChatNode = {
    ...baseNode,
    id: 'chat-b',
    title: 'Add revocation sweep',
    lastActiveMinutesAgo: 10,
    checkVerdict: 'running',
    touchedFiles: ['src/auth/refresh.ts', 'src/auth/revocation.ts'],
  };
  const stale: ChatNode = {
    ...baseNode,
    id: 'chat-c',
    title: 'Old refactor from 3 days ago',
    lastActiveMinutesAgo: 4320,
    touchedFiles: ['src/auth/refresh.ts'],
  };

  const contacts = detectFileHandoffs24h([prior, recent, stale]);
  assert.equal(contacts.length, 1);
  assert.equal(contacts[0].fromId, 'chat-a');
  assert.equal(contacts[0].toId, 'chat-b');
  const note = buildFileHandoffLine(prior, ['src/auth/refresh.ts']);
  assert.match(note, /Patch token lock/);
  assert.match(note, /src\/auth\/refresh\.ts/);
  assert.match(note, /check proven/);
});

test('spawn, fold-back, graduate spin-off, quarantine, and undo/redo work end to end', () => {
  let history = createChatOverlayHistory();
  const anchor = SAMPLE_CHAT_RELATION_GRAPH.nodes.find((n) => n.id === 'c0-auth-rotation')!;
  const spinoffCandidate = SAMPLE_CHAT_RELATION_GRAPH.nodes.find((n) => n.id === 'c4-billing-cli')!;

  // Spawn helper
  const spawnedOverlay = spawnLinkedChatInOverlay(
    history.present,
    anchor,
    { title: 'Check mobile cookie flags', repoId: 'mobile-app', role: 'helper' },
    'chat-spawned-1'
  );
  history = pushChatOverlayHistory(history, spawnedOverlay);

  let g = buildChatRelationGraph({
    sampleGraph: SAMPLE_CHAT_RELATION_GRAPH,
    overlay: history.present,
  });
  const spawnedNode = g.nodes.find((n) => n.id === 'chat-spawned-1');
  assert.ok(spawnedNode);
  assert.equal(spawnedNode?.parentChatId, anchor.id);

  // Fold back into Chat 0
  const foldedOverlay = foldBackChatInOverlay(
    history.present,
    spawnedNode!,
    anchor.id,
    'SameSite=Lax verified on iOS WebView.'
  );
  history = pushChatOverlayHistory(history, foldedOverlay);
  g = buildChatRelationGraph({
    sampleGraph: SAMPLE_CHAT_RELATION_GRAPH,
    overlay: history.present,
  });
  assert.ok(
    g.edges.some(
      (e) =>
        e.kind === 'returns_to' &&
        e.fromId === 'chat-spawned-1' &&
        e.toId === anchor.id
    )
  );

  // Graduate diverged chat into own Anchor Chat 0
  const graduatedOverlay = graduateSpinoffInOverlay(history.present, spinoffCandidate);
  history = pushChatOverlayHistory(history, graduatedOverlay);
  g = buildChatRelationGraph({
    sampleGraph: SAMPLE_CHAT_RELATION_GRAPH,
    overlay: history.present,
  });
  const promoted = g.nodes.find((n) => n.id === spinoffCandidate.id);
  assert.equal(promoted?.role, 'anchor');
  assert.equal(promoted?.anchorId, spinoffCandidate.id);
  assert.ok(
    g.edges.some(
      (e) =>
        e.kind === 'spun_off_from' &&
        e.fromId === 'c0-auth-rotation' &&
        e.toId === spinoffCandidate.id
    )
  );

  // Quarantine tangent
  const parkedOverlay = toggleQuarantineInOverlay(history.present, ['c5-docker-dns'], true);
  history = pushChatOverlayHistory(history, parkedOverlay);
  g = buildChatRelationGraph({
    sampleGraph: SAMPLE_CHAT_RELATION_GRAPH,
    overlay: history.present,
  });
  assert.equal(g.nodes.find((n) => n.id === 'c5-docker-dns')?.quarantined, true);

  // Undo & Redo
  history = undoChatOverlayHistory(history);
  g = buildChatRelationGraph({
    sampleGraph: SAMPLE_CHAT_RELATION_GRAPH,
    overlay: history.present,
  });
  assert.equal(g.nodes.find((n) => n.id === 'c5-docker-dns')?.quarantined, false);

  history = redoChatOverlayHistory(history);
  g = buildChatRelationGraph({
    sampleGraph: SAMPLE_CHAT_RELATION_GRAPH,
    overlay: history.present,
  });
  assert.equal(g.nodes.find((n) => n.id === 'c5-docker-dns')?.quarantined, true);
});

test('reparentChatInOverlay blocks cycles and computeYakShaveBreadcrumb resolves chain safely', () => {
  const overlay = createEmptyChatRelationOverlay();
  // c0 -> c1 -> c5; reparenting c0 under c5 must be rejected
  const cycleRes = reparentChatInOverlay(
    overlay,
    SAMPLE_CHAT_RELATION_GRAPH,
    'c0-auth-rotation',
    'c5-docker-dns'
  );
  assert.equal(cycleRes.ok, false);

  const byId = new Map(SAMPLE_CHAT_RELATION_GRAPH.nodes.map((n) => [n.id, n]));
  const chain = computeYakShaveBreadcrumb('c5-docker-dns', byId);
  assert.deepEqual(
    chain.map((n) => n.id),
    ['c0-auth-rotation', 'c1-refresh-race', 'c5-docker-dns']
  );
});

test('soft suggestions can be accepted or dismissed cleanly', () => {
  const spinoffSug = SAMPLE_CHAT_RELATION_GRAPH.suggestions.find(
    (s) => s.kind === 'promote_spinoff' && s.sourceChatId === 'c4-billing-cli'
  );
  assert.ok(spinoffSug, 'sample should surface spin-off suggestion for c4-billing-cli');

  const dismissed = dismissSuggestionInOverlay(
    createEmptyChatRelationOverlay(),
    spinoffSug.id
  );
  const afterDismiss = buildChatRelationGraph({
    sampleGraph: SAMPLE_CHAT_RELATION_GRAPH,
    overlay: dismissed,
  });
  assert.equal(
    afterDismiss.suggestions.some((s) => s.id === spinoffSug.id),
    false
  );

  const accepted = acceptSuggestionInOverlay(
    createEmptyChatRelationOverlay(),
    spinoffSug,
    SAMPLE_CHAT_RELATION_GRAPH
  );
  const afterAccept = buildChatRelationGraph({
    sampleGraph: SAMPLE_CHAT_RELATION_GRAPH,
    overlay: accepted,
  });
  assert.equal(
    afterAccept.nodes.find((n) => n.id === 'c4-billing-cli')?.role,
    'anchor'
  );
});

test('all 4 lens layouts and scope filters produce valid geometry and buckets', () => {
  const gravity = layoutGravityDriftMap(SAMPLE_CHAT_RELATION_GRAPH);
  assert.equal(gravity.nodes.length, SAMPLE_CHAT_RELATION_GRAPH.nodes.length);
  assert.ok((gravity.driftBands?.length ?? 0) === 4);
  assert.ok(gravity.bounds.width > 1000);

  const lineage = layoutDriftLineageTimeline(SAMPLE_CHAT_RELATION_GRAPH);
  assert.equal(lineage.points.length, SAMPLE_CHAT_RELATION_GRAPH.nodes.length);
  assert.ok(lineage.clusters.length >= 2);

  const swimlanes = layoutRepoSwimlanes(SAMPLE_CHAT_RELATION_GRAPH);
  assert.equal(swimlanes.nodes.length, SAMPLE_CHAT_RELATION_GRAPH.nodes.length);
  assert.ok((swimlanes.repoLanes?.length ?? 0) >= 3);

  const board = groupChatsForFocusBoard(SAMPLE_CHAT_RELATION_GRAPH);
  assert.ok(board.anchors.length >= 2);
  assert.ok(board.serving.length >= 2);
  assert.ok(board.spinoffs.length >= 1);
  assert.ok(board.margin.length >= 1);

  const noMargin = filterChatRelationGraph(SAMPLE_CHAT_RELATION_GRAPH, {
    anchorId: null,
    repoId: null,
    roleFilter: 'all',
    needsYouOnly: false,
    hideMargin: true,
    showSoftWires: true,
    query: '',
  });
  assert.equal(
    noMargin.nodes.some((n) => n.driftBand === 'margin'),
    false
  );
});

test('live conversations build a live chat relation graph with auto-extracted files', () => {
  const now = new Date().toISOString();
  const convs: WorkspaceConversation[] = [
    {
      id: 'live-1',
      projectId: 'p1',
      title: 'Fix payment webhook verification',
      archived: false,
      createdAt: new Date(Date.now() - 45 * 60000).toISOString(),
      updatedAt: now,
      messages: [
        {
          id: 'm1',
          role: 'user',
          content: 'Check src/stripe/verify.ts for signature bug',
          createdAt: now,
        },
      ],
    },
    {
      id: 'live-2',
      projectId: 'p1',
      title: 'Add unit tests for stripe verify',
      archived: false,
      createdAt: new Date(Date.now() - 20 * 60000).toISOString(),
      updatedAt: now,
      messages: [
        {
          id: 'm2',
          role: 'user',
          content: 'Cover edge cases in src/stripe/verify.ts',
          createdAt: now,
        },
      ],
    },
  ];

  const graph = buildChatRelationGraph({
    sampleGraph: SAMPLE_CHAT_RELATION_GRAPH,
    conversations: convs,
    projects: [
      { id: 'p1', name: 'billing-svc', description: '', createdAt: now, updatedAt: now },
    ],
    liveAvailable: true,
  });

  assert.equal(graph.source, 'live');
  assert.equal(graph.nodes.length, 2);
  assert.ok(
    graph.edges.some(
      (e) =>
        e.kind === 'file_handoff_24h' &&
        (e.sharedFiles ?? []).includes('src/stripe/verify.ts')
    )
  );
});

test('workspace backup export/import round-trips chatRelationOverlay and ignores legacy v1 overlay', () => {
  const snap = createDefaultSnapshot();
  const overlay = addManualRelationEdge(
    createEmptyChatRelationOverlay(),
    'c2-web-interceptor',
    'c0-auth-rotation',
    'returns_to',
    'Folded interceptor'
  );
  const bundle = buildWorkspaceBundle(
    { ...snap, chatRelationOverlay: overlay },
    [],
    ['notes']
  );
  const exported = serializeWorkspaceForExport(bundle);
  const parsed = parseImportedWorkspace(exported);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    const restored = extractSnapshotFromBundle(parsed.bundle);
    assert.equal(restored.chatRelationOverlay?.version, 2);
    assert.equal(restored.chatRelationOverlay?.confirmedEdges.length, 1);
    assert.equal(restored.chatRelationOverlay?.confirmedEdges[0].kind, 'returns_to');
  }

  // Legacy v1 overlay is safely dropped without crashing
  assert.equal(normalizeChatRelationOverlay({ version: 1, addedNodes: [] }), null);
});

test('selectCleanDisplayEdges deduplicates serves+returns_to and keeps cross-links quiet until focused', () => {
  const idle = selectCleanDisplayEdges(SAMPLE_CHAT_RELATION_GRAPH.edges, null, false);
  // c1-refresh-race has both serves and returns_to -> only returns_to should render
  assert.equal(
    idle.some(
      (e) =>
        e.fromId === 'c1-refresh-race' &&
        e.toId === 'c0-auth-rotation' &&
        e.kind === 'serves'
    ),
    false
  );
  assert.equal(
    idle.some(
      (e) =>
        e.fromId === 'c1-refresh-race' &&
        e.toId === 'c0-auth-rotation' &&
        e.kind === 'returns_to'
    ),
    true
  );
  // 24h file handoff spaghetti stays hidden when idle, then appears when focused
  assert.equal(idle.some((e) => e.kind === 'file_handoff_24h'), false);
  const focused = selectCleanDisplayEdges(
    SAMPLE_CHAT_RELATION_GRAPH.edges,
    'c6-auth-handoff',
    false
  );
  assert.equal(focused.some((e) => e.kind === 'file_handoff_24h'), true);
});

test('layoutDriftLineageTimeline guarantees zero overlapping card boxes and truthful 65% divider', () => {
  const lineage = layoutDriftLineageTimeline(SAMPLE_CHAT_RELATION_GRAPH);
  for (let i = 0; i < lineage.points.length; i += 1) {
    for (let j = i + 1; j < lineage.points.length; j += 1) {
      const a = lineage.points[i];
      const b = lineage.points[j];
      const xOverlap = Math.abs(a.x - b.x) < 210;
      const yOverlap = Math.abs(a.y - b.y) < 58;
      assert.equal(
        xOverlap && yOverlap,
        false,
        `Timeline cards "${a.node.id}" and "${b.node.id}" overlapped at (${a.x},${a.y}) vs (${b.x},${b.y})`
      );
    }
  }

  // Truthful 65% divider sits strictly below all serving (<65%) rows and strictly above all diverged (>=65%) rows
  for (const cluster of lineage.clusters) {
    if (cluster.spinoffDividerY === null) continue;
    const members = lineage.points.filter((p) => p.node.anchorId === cluster.anchorId);
    for (const pt of members) {
      if (pt.tier === 'anchor' || pt.tier === 'serving') {
        assert.ok(
          pt.y < cluster.spinoffDividerY,
          `Serving chat "${pt.node.id}" (${pt.node.driftScore}%) should stay above 65% divider`
        );
      } else if (pt.tier === 'diverged') {
        assert.ok(
          pt.y > cluster.spinoffDividerY,
          `Diverged chat "${pt.node.id}" (${pt.node.driftScore}%) should sit below 65% divider`
        );
      }
    }
  }
});

test('every sample child chat connects structurally when idle and parking a tangent moves it to margin', () => {
  const idleEdges = selectCleanDisplayEdges(SAMPLE_CHAT_RELATION_GRAPH.edges, null, false);
  for (const node of SAMPLE_CHAT_RELATION_GRAPH.nodes) {
    if (node.role === 'anchor') continue;
    const connected = idleEdges.some((e) => e.fromId === node.id || e.toId === node.id);
    assert.equal(connected, true, `Sample child "${node.id}" must not float disconnected when idle`);
  }

  // Un-parked tangent starts in spinoff_zone, then moves to margin when parked
  const before = SAMPLE_CHAT_RELATION_GRAPH.nodes.find((n) => n.id === 'c5-docker-dns');
  assert.equal(before?.quarantined, false);
  assert.equal(before?.driftBand, 'spinoff_zone');

  const parkedOverlay = toggleQuarantineInOverlay(
    createEmptyChatRelationOverlay(),
    ['c5-docker-dns'],
    true
  );
  const afterPark = buildChatRelationGraph({
    sampleGraph: SAMPLE_CHAT_RELATION_GRAPH,
    overlay: parkedOverlay,
  });
  assert.equal(afterPark.nodes.find((n) => n.id === 'c5-docker-dns')?.driftBand, 'margin');
});

