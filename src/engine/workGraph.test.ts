import { chatItems } from './chatTree';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addWorkNodeInOverlay,
  applyArchiveMutationToOverlay,
  applyArchiveMutationToState,
  applyCollapsedGroups,
  buildWorkGraphWorkspace,
  formatNodeEvidence,
  buildWorkNodeHandoffPrompt,
  classifyRepoAntiClutter,
  collapseGroupsInOverlay,
  collectBinnedItemsAcrossRepos,
  computeDagLayout,
  computeLineageSet,
  createEmptyArchiveState,
  createEmptyWorkGraphOverlay,
  deriveCleanNodeTitle,
  deriveDistilledSummary,
  expandStackInOverlay,
  findCollapsibleSettledGroups,
  formatNodeStatusLabel,
  getWaitingNodesAcrossRepos,
  linkNodesInOverlay,
  NODE_HEIGHT,
  NODE_WIDTH,
  normalizeWorkGraphOverlay,
  RANK_STEP_X,
  removeNodeInOverlay,
  searchWorkspaceWithDeepArchive,
  splitTaskIntoSubtasks,
  unlinkNodesInOverlay,
  WORK_GRAPH_OVERLAY_VERSION,
  workNodeArchiveKey,
  wouldCreateCycle,
  type ArchiveEntryRecord,
  type BoardProjectPayload,
  type WorkNode,
  settleStepInOverlay,
  unsentStepInOverlay,
  patchWorkNodeInOverlay,
  putAwayUnsentCopy,
  shownChatName,
  withoutNameLine,
} from './workGraph';
import { SAMPLE_ARCHIVE_ENTRIES, SAMPLE_WORK_GRAPH_REPOS } from './workGraphSample';
import { emptyCounts, type LineData } from './line';
import { createDefaultSnapshot } from './workspaceStore';
import {
  buildWorkspaceBundle,
  extractSnapshotFromBundle,
  parseImportedWorkspace,
  serializeWorkspaceForExport,
} from './workspaceSync';

function makeNode(id: string, parentIds: string[], order = 0, extra: Partial<WorkNode> = {}): WorkNode {
  return {
    id,
    repoId: 'rat',
    parentIds,
    title: `Node ${id}`,
    summary: `Distilled outcome for ${id}.`,
    status: 'proven',
    step: 'you',
    agent: 'claude',
    files: [{ path: `rat/${id}.py`, added: 12, removed: 3 }],
    updatedMinutesAgo: 5,
    createdOrder: order,
    ...extra,
  };
}

function boxesOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
): boolean {
  return !(
    a.x + a.width <= b.x ||
    b.x + b.width <= a.x ||
    a.y + a.height <= b.y ||
    b.y + b.height <= a.y
  );
}

test('computeDagLayout produces non-overlapping 248x92 left-to-right coordinates for chains, 3-way forks, and 2-parent merges', () => {
  const nodes: WorkNode[] = [
    makeNode('root', [], 0),
    makeNode('fork1', ['root'], 1),
    makeNode('fork2', ['root'], 2),
    makeNode('fork3', ['root'], 3),
    makeNode('mergeA', ['fork1', 'fork2'], 4),
    makeNode('branchB', ['fork3'], 5),
    makeNode('leaf', ['mergeA', 'branchB'], 6),
  ];

  const layout = computeDagLayout(nodes);
  assert.equal(layout.nodes.length, 7);
  assert.equal(layout.edges.length, 8);

  const byId = new Map(layout.nodes.map((p) => [p.node.id, p]));
  assert.equal(byId.get('root')!.width, NODE_WIDTH);
  assert.equal(byId.get('root')!.height, NODE_HEIGHT);

  // Strict left-to-right rank progression by RANK_STEP_X (316px)
  assert.equal(byId.get('fork1')!.x - byId.get('root')!.x, RANK_STEP_X);
  assert.equal(byId.get('mergeA')!.x - byId.get('fork1')!.x, RANK_STEP_X);
  assert.equal(byId.get('leaf')!.x - byId.get('mergeA')!.x, RANK_STEP_X);

  // Zero overlapping bounding boxes across all pairs (including all sample repos)
  for (let i = 0; i < layout.nodes.length; i += 1) {
    for (let j = i + 1; j < layout.nodes.length; j += 1) {
      assert.equal(
        boxesOverlap(layout.nodes[i], layout.nodes[j]),
        false,
        `Overlap detected between ${layout.nodes[i].node.id} and ${layout.nodes[j].node.id}`
      );
    }
  }

  for (const repo of SAMPLE_WORK_GRAPH_REPOS) {
    const sampleLayout = computeDagLayout(repo.nodes);
    for (let i = 0; i < sampleLayout.nodes.length; i += 1) {
      for (let j = i + 1; j < sampleLayout.nodes.length; j += 1) {
        assert.equal(
          boxesOverlap(sampleLayout.nodes[i], sampleLayout.nodes[j]),
          false,
          `Overlap in sample repo ${repo.repoId} between ${sampleLayout.nodes[i].node.id} and ${sampleLayout.nodes[j].node.id}`
        );
      }
    }
  }
});

test('wouldCreateCycle and linkNodesInOverlay reject self-loops, duplicates, and cycles while allowing valid DAG edges', () => {
  const nodes: WorkNode[] = [
    makeNode('a', [], 0),
    makeNode('b', ['a'], 1),
    makeNode('c', ['b'], 2),
    makeNode('d', ['a'], 3),
  ];

  // Valid DAG edge d -> c (creates 2-parent merge on c)
  assert.equal(wouldCreateCycle(nodes, 'd', 'c'), false);
  const valid = linkNodesInOverlay(createEmptyWorkGraphOverlay(), nodes, 'd', 'c');
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.overlay.addedEdges, [{ fromId: 'd', toId: 'c' }]);

  // Cycle c -> a must be rejected
  assert.equal(wouldCreateCycle(nodes, 'c', 'a'), true);
  const cyclic = linkNodesInOverlay(createEmptyWorkGraphOverlay(), nodes, 'c', 'a');
  assert.equal(cyclic.ok, false);

  // Self-loop b -> b must be rejected
  const selfLoop = linkNodesInOverlay(createEmptyWorkGraphOverlay(), nodes, 'b', 'b');
  assert.equal(selfLoop.ok, false);

  // Duplicate a -> b must be rejected
  const dup = linkNodesInOverlay(createEmptyWorkGraphOverlay(), nodes, 'a', 'b');
  assert.equal(dup.ok, false);
});

test('multi-parent context synthesis excludes raw logs/pastes and derives clean 5-7 word titles from long pastes', () => {
  const longPaste = [
    '[pasted · 112 lines]',
    'ChatGPT:',
    'Sure! Here is a complete analysis of the worker timeout architecture.',
    ...Array.from({ length: 105 }, (_, i) => `Detail line ${i + 1} covering backoff curves.`),
    '',
    'DECISION: Separate timeout exit 124 jittered retries from OOM exit 137 stops in rat/retry.py.',
  ].join('\n');

  const title = deriveCleanNodeTitle(longPaste);
  assert.ok(!title.toLowerCase().includes('pasted'));
  assert.ok(title.split(/\s+/).length <= 7);
  assert.ok(title.length <= 54);

  const summary = deriveDistilledSummary(longPaste);
  assert.ok(summary.includes('exit 124'));
  assert.ok(!summary.includes('Detail line 50'));

  const secretTranscript = 'SECRET_RAW_TRANSCRIPT_SHOULD_NEVER_LEAK';
  const parentA = makeNode('a', [], 0, {
    title: 'Split exit-124 vs OOM-137',
    summary: 'Retry 124 once with jitter; bail out on 137.',
    rawInput: secretTranscript,
    rawLog: [{ id: 'm1', role: 'assistant', content: secretTranscript }],
  });
  const parentB = makeNode('b', [], 1, {
    title: 'Inject RetryPolicy clock',
    summary: 'Clock callback injected in rat/retry.py.',
    files: [{ path: 'rat/retry.py', added: 48, removed: 19 }],
  });

  const mergedPrompt = buildWorkNodeHandoffPrompt({
    repoId: 'rat',
    prompt: 'Wire merged retry policy into CLI runner',
    parents: [parentA, parentB],
  });

  assert.ok(mergedPrompt.includes('Merged branch context (rat, 2 parents)'));
  assert.ok(mergedPrompt.includes('Retry 124 once with jitter'));
  assert.ok(mergedPrompt.includes('rat/retry.py +48 −19'));
  assert.ok(mergedPrompt.includes('Wire merged retry policy into CLI runner'));
  assert.ok(!mergedPrompt.includes(secretTranscript));
});

test('lineage highlighting, waiting triage, live ingestion, and backup overlay round-trip all work cleanly', () => {
  const sampleWs = buildWorkGraphWorkspace({
    sampleRepos: SAMPLE_WORK_GRAPH_REPOS,
    lineData: { available: false, projects: [] },
    liveAvailable: false,
  });

  const waiting = getWaitingNodesAcrossRepos(sampleWs);
  assert.ok(waiting.length >= 2);

  const ratRepo = sampleWs.repos.find((r) => r.repoId === 'rat')!;
  const layout = computeDagLayout(ratRepo.nodes);
  const lineage = computeLineageSet(ratRepo.nodes, layout.edges, ['rat-fix-retry']);
  assert.ok(lineage.nodeIds.has('rat-token-diet'));
  assert.ok(lineage.nodeIds.has('rat-exit-policy'));
  assert.ok(lineage.nodeIds.has('rat-extract-clock'));
  assert.ok(lineage.nodeIds.has('rat-queue-docs'));
  assert.ok(lineage.edgeIds.has('edge:rat-exit-policy->rat-fix-retry'));

  // Live ingestion maps jobs and links queued waits_for
  const liveLine: LineData = {
    available: true,
    projects: [
      {
        project: 'rat',
        counts: { ...emptyCounts(), turns: 4 },
        jobs: [
          {
            id: 'j1',
            project: 'rat',
            title: 'Fix retry loop',
            agent: 'claude',
            step: 'do',
            state: 'running',
            note: '12s',
            summary: 'Updating retry loop.',
            minutes: 1,
          },
          {
            id: 'j2',
            project: 'rat',
            title: 'Update retry docs',
            agent: 'agy',
            step: 'do',
            state: 'queued',
            note: 'waits for Fix retry loop',
            summary: 'Waiting on loop fix.',
            minutes: 2,
          },
        ],
      },
    ],
  };

  const liveWs = buildWorkGraphWorkspace({
    sampleRepos: SAMPLE_WORK_GRAPH_REPOS,
    lineData: liveLine,
    liveAvailable: true,
  });
  assert.equal(liveWs.source, 'live');
  assert.deepEqual(liveWs.repos[0].nodes[1].parentIds, ['j1']);

  // Backup round-trip for the WorkGraphOverlay (version 3 since aa7703b)
  let overlay = createEmptyWorkGraphOverlay();
  overlay = addWorkNodeInOverlay(overlay, makeNode('custom-1', ['rat-fix-retry'], 10), { x: 960, y: 120 });
  const snap = { ...createDefaultSnapshot(), workGraphOverlay: overlay };
  const bundle = buildWorkspaceBundle(snap, [], ['documents']);
  const parsed = parseImportedWorkspace(serializeWorkspaceForExport(bundle));
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    const restored = extractSnapshotFromBundle(parsed.bundle);
    assert.equal(restored.workGraphOverlay?.version, 3);
    assert.equal(restored.workGraphOverlay?.addedNodes.length, 1);
    assert.deepEqual(restored.workGraphOverlay?.positions['custom-1'], { x: 960, y: 120 });
  }
  assert.equal(normalizeWorkGraphOverlay({ version: 1 }), null);
});

test('real /api/rat/board schema maps sessions, couplings, queued edges, and shared_file arcs', () => {
  const boardPayload: BoardProjectPayload = {
    available: true,
    project: 'rat',
    windowHours: 24,
    sessions: [
      {
        id: 's1',
        title: 'Fix retry timeout',
        agent: 'claude',
        status: 'running',
        activeNode: 'check',
        touchedFiles: ['rat/cli.py'],
        updatedAtMinutesAgo: 2,
      },
      {
        id: 's2',
        title: 'Audit exit codes',
        agent: 'agy',
        status: 'running',
        activeNode: 'do',
        touchedFiles: ['rat/cli.py'],
        updatedAtMinutesAgo: 3,
      },
      {
        id: 's3',
        title: 'Update queue docs',
        agent: 'claude',
        status: 'queued',
        queuedBehindId: 's1',
        updatedAtMinutesAgo: 4,
      },
    ],
    couplings: [
      { fromId: 's1', toId: 's2', kind: 'same_file', sharedFiles: ['rat/cli.py'] },
    ],
  };

  const ws = buildWorkGraphWorkspace({
    sampleRepos: SAMPLE_WORK_GRAPH_REPOS,
    lineData: {
      available: true,
      projects: [{ project: 'rat', counts: emptyCounts(), jobs: [] }],
    },
    boardPayloads: [boardPayload],
    liveAvailable: true,
  });

  assert.equal(ws.source, 'live');
  const ratNodes = ws.repos[0].nodes;
  assert.equal(ratNodes.length, 3);
  const s3 = ratNodes.find((n) => n.id === 's3')!;
  assert.deepEqual(s3.parentIds, ['s1']);

  const layout = computeDagLayout(ratNodes, {}, new Set(), boardPayload.couplings);
  const sharedArc = layout.edges.find((e) => e.kind === 'shared_file');
  assert.ok(sharedArc, 'Expected shared_file collision arc');
  assert.equal(sharedArc.label, 'cli.py');
});

test('pinned 0-token notes, live conversation sync, subtask splitting, collapse/expand, and unlink/delete work cleanly', () => {
  // Status labels never show "• You" on settled nodes
  assert.equal(formatNodeStatusLabel(makeNode('p1', [], 0, { status: 'proven' })), '✓ Proven');
  assert.equal(formatNodeStatusLabel(makeNode('d1', [], 0, { status: 'done' })), '✓ Done');
  assert.equal(formatNodeStatusLabel(makeNode('n1', [], 0, { status: 'pinned' })), '◆ Note · 0 tok');
  assert.equal(formatNodeStatusLabel(makeNode('y1', [], 0, { status: 'needs_you' })), '● Needs you');

  // Split tasks produces clean subtasks locally (0 tokens)
  const subtasks = splitTaskIntoSubtasks('- Split exit 124 policy\n- Add clock injection tests\n- Update CLI docs');
  assert.equal(subtasks.length, 3);
  assert.ok(subtasks[0].title.includes('Split exit 124'));

  // Pinned note passes distilled summary into handoff prompt
  const note = makeNode('note-1', [], 0, {
    status: 'pinned',
    title: 'External design note',
    summary: 'Keep retry policy pure with injectable sleep.',
  });
  const handoff = buildWorkNodeHandoffPrompt({
    repoId: 'rat',
    prompt: 'Implement RetryPolicy',
    parents: [note],
  });
  assert.ok(handoff.includes('Keep retry policy pure with injectable sleep.'));

  // Live conversation sync transitions addedNodes from running -> done
  let overlay = createEmptyWorkGraphOverlay();
  const spawned = makeNode('added-1', [], 1, {
    status: 'running',
    step: 'do',
    conversationId: 'conv-live-1',
  });
  overlay = addWorkNodeInOverlay(overlay, spawned);
  const ws = buildWorkGraphWorkspace({
    sampleRepos: SAMPLE_WORK_GRAPH_REPOS,
    lineData: { available: false, projects: [] },
    liveAvailable: false,
    overlay,
    conversations: [
      {
        id: 'conv-live-1',
        projectId: 'p-rat',
        title: 'Spawned task',
        archived: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        messages: [
          { id: 'm1', role: 'user', content: 'Do it', createdAt: new Date().toISOString() },
          {
            id: 'm2',
            role: 'assistant',
            content: 'Finished updating retry policy and all tests pass.',
            createdAt: new Date().toISOString(),
            streaming: false,
            execution: {
              agent: 'claude',
              routeKind: 'manual',
              escalated: false,
              stage: 'completed',
              processStatus: 'ok',
              exitCode: 0,
              verification: { status: 'verified', label: 'Verified' },
              steps: [],
              diff: '',
              stdout: '',
              stderr: '',
            },
          },
        ],
      },
    ],
  });
  const synced = ws.repos.find((r) => r.repoId === 'rat')!.nodes.find((n) => n.id === 'added-1')!;
  assert.equal(synced.status, 'proven');
  assert.ok(synced.summary.includes('Finished updating retry policy'));

  // Collapse & expand upstream settled chains
  const ratNodes = ws.repos.find((r) => r.repoId === 'rat')!.nodes;
  const groups = findCollapsibleSettledGroups(ratNodes);
  assert.ok(groups.length >= 1);
  const collapsed = applyCollapsedGroups(ratNodes, groups);
  assert.ok(collapsed.nodes.some((n) => n.isCollapsedStack));
  const cOverlay = collapseGroupsInOverlay(overlay, groups);
  const eOverlay = expandStackInOverlay(cOverlay, groups[0]);
  assert.equal((eOverlay.collapsedGroups ?? []).length, groups.length - 1);

  // Unlink & delete
  const unlinked = unlinkNodesInOverlay(
    { ...createEmptyWorkGraphOverlay(), addedEdges: [{ fromId: 'a', toId: 'b' }] },
    'a',
    'b'
  );
  assert.equal(unlinked.addedEdges.length, 0);
  const removed = removeNodeInOverlay(overlay, 'added-1');
  assert.equal(removed.addedNodes.length, 0);
});

test('Slice 3 anti-clutter: orthogonal shelved/binned state, 3-tier ghost attachment, Deep archive search, and v3 overlay round-trip', () => {
  const sampleWs = buildWorkGraphWorkspace({
    sampleRepos: SAMPLE_WORK_GRAPH_REPOS,
    lineData: { available: false, projects: [] },
    liveAvailable: false,
  });
  const ratRepo = sampleWs.repos.find((r) => r.repoId === 'rat')!;

  // 1. Default sample classification: foreground chips + node-attached ghosts + repo ghost + deep background
  const initial = classifyRepoAntiClutter({
    repo: ratRepo,
    archiveEntries: SAMPLE_ARCHIVE_ENTRIES,
  });
  assert.equal(initial.foregroundNodes.length, ratRepo.nodes.length);
  // Both explicit related_node_id ('claude:rat-retry-backoff-notes') and shared rat/cli.py ('rat_state:rat-sigkill-cap') attach to rat-fix-retry
  assert.equal((initial.ghostByNodeId['rat-fix-retry'] ?? []).length, 2);
  assert.equal((initial.ghostByNodeId['rat-exit-confirm'] ?? []).length, 1);
  // Unattached recent open item sits at repo-level pill
  assert.equal(initial.repoGhostItems.length, 1);
  assert.equal(initial.repoGhostItems[0].key, 'rat_state:rat-worktree-prune');
  // Done & abandoned archive entries stay hidden in Deep background
  assert.equal(initial.deepBackgroundItems.length, 2);
  assert.ok(initial.deepBackgroundItems.some((i) => i.key === 'claude:rat-legacy-benchmark'));
  assert.ok(initial.deepBackgroundItems.some((i) => i.key === 'rat_state:rat-old-daemon-experiment'));

  // 2. Title/token overlap attachment + old unrelated drop to Deep background
  const customEntries: ArchiveEntryRecord[] = [
    {
      key: 'claude:token-overlap',
      source: 'claude',
      id: 'token-overlap',
      repo: 'rat',
      title: 'Queue docs worktree walkthrough',
      summary: 'Notes on documenting worktree queues.',
      visibility: 'shelved',
      work_status: 'open',
      updatedMinutesAgo: 30,
    },
    {
      key: 'claude:old-unrelated',
      source: 'claude',
      id: 'old-unrelated',
      repo: 'rat',
      title: 'Completely unrelated vintage experiment',
      summary: 'Old scratchpad from two months ago.',
      visibility: 'shelved',
      work_status: 'open',
      updatedMinutesAgo: 60 * 24 * 60,
    },
  ];
  const tokenCheck = classifyRepoAntiClutter({
    repo: ratRepo,
    archiveEntries: customEntries,
  });
  assert.ok(
    (tokenCheck.ghostByNodeId['rat-queue-docs'] ?? []).some((i) => i.key === 'claude:token-overlap'),
    'Expected token-overlap shelved item to attach to rat-queue-docs'
  );
  assert.ok(
    tokenCheck.deepBackgroundItems.some((i) => i.key === 'claude:old-unrelated'),
    'Expected old unrelated shelved item to fall into deep_background'
  );

  // 3. Shelving an unfinished foreground node moves it off-canvas into ghost badge (NOT done)
  const queueKey = workNodeArchiveKey('rat', 'rat-queue-docs');
  let state = createEmptyArchiveState();
  state.available = true;
  state = applyArchiveMutationToState(state, {
    key: queueKey,
    visibility: 'shelved',
    workStatus: 'paused',
    relatedNodeId: 'rat-fix-retry',
    repo: 'rat',
    title: 'Write the queue docs',
  });
  const afterShelve = classifyRepoAntiClutter({
    repo: ratRepo,
    archiveEntries: SAMPLE_ARCHIVE_ENTRIES,
    archiveState: state,
  });
  assert.ok(!afterShelve.foregroundNodes.some((n) => n.id === 'rat-queue-docs'));
  assert.ok(
    (afterShelve.ghostByNodeId['rat-fix-retry'] ?? []).some((i) => i.key === queueKey),
    'Shelved unfinished node should attach as ghost on its related foreground node'
  );

  // 4. Restoring an external archive entry materializes it cleanly in foreground
  state = applyArchiveMutationToState(state, {
    key: 'claude:rat-retry-backoff-notes',
    visibility: 'active',
    workStatus: 'open',
    relatedNodeId: 'rat-fix-retry',
    repo: 'rat',
    title: 'Jitter curve notes for exit-124 retry',
  });
  const afterRestore = classifyRepoAntiClutter({
    repo: ratRepo,
    archiveEntries: SAMPLE_ARCHIVE_ENTRIES,
    archiveState: state,
  });
  assert.ok(
    afterRestore.foregroundNodes.some((n) => n.id === 'claude:rat-retry-backoff-notes'),
    'Restored archive entry should appear on foreground canvas'
  );

  // 5. Binning hides item from foreground, ghosts, AND Deep archive search, and appears in Binned list
  state = applyArchiveMutationToState(state, {
    key: 'claude:rat-legacy-benchmark',
    action: 'bin',
    repo: 'rat',
    title: 'Legacy token diet benchmark sweep',
  });
  const searchBeforeUnbin = searchWorkspaceWithDeepArchive({
    workspace: sampleWs,
    archiveEntries: SAMPLE_ARCHIVE_ENTRIES,
    archiveState: state,
    query: 'token diet benchmark',
  });
  assert.equal(searchBeforeUnbin.activeHits.length, 0);
  assert.equal(searchBeforeUnbin.deepArchiveHits.length, 0);

  const binnedList = collectBinnedItemsAcrossRepos({
    workspace: sampleWs,
    archiveEntries: SAMPLE_ARCHIVE_ENTRIES,
    archiveState: state,
  });
  assert.equal(binnedList.length, 1);
  assert.equal(binnedList[0].key, 'claude:rat-legacy-benchmark');

  // Unbinning restores it back into Deep archive search
  state = applyArchiveMutationToState(state, {
    key: 'claude:rat-legacy-benchmark',
    action: 'unbin',
  });
  const searchAfterUnbin = searchWorkspaceWithDeepArchive({
    workspace: sampleWs,
    archiveEntries: SAMPLE_ARCHIVE_ENTRIES,
    archiveState: state,
    query: 'token diet benchmark',
  });
  assert.equal(searchAfterUnbin.deepArchiveHits.length, 1);
  assert.equal(searchAfterUnbin.deepArchiveHits[0].key, 'claude:rat-legacy-benchmark');

  // 6. Archived backend sessions (?archived=1) default to shelved visibility
  const archivedLine: LineData = {
    available: true,
    projects: [
      {
        project: 'rat',
        counts: emptyCounts(),
        jobs: [
          {
            id: 'live-1',
            project: 'rat',
            title: 'Active CLI fix',
            agent: 'claude',
            step: 'do',
            state: 'running',
            note: '10s',
            summary: 'Fixing CLI.',
            minutes: 1,
          },
          {
            id: 'arch-1',
            project: 'rat',
            title: 'Archived CLI draft',
            agent: 'claude',
            step: 'do',
            state: 'queued',
            note: 'paused',
            summary: 'Paused CLI draft.',
            minutes: 90,
            archived: true,
          },
        ],
      },
    ],
  };
  const archivedWs = buildWorkGraphWorkspace({
    sampleRepos: SAMPLE_WORK_GRAPH_REPOS,
    lineData: archivedLine,
    liveAvailable: true,
  });
  const archClassified = classifyRepoAntiClutter({ repo: archivedWs.repos[0] });
  assert.equal(archClassified.foregroundNodes.length, 1);
  assert.equal(archClassified.foregroundNodes[0].id, 'live-1');
  assert.equal(archClassified.allShelvedItems.length, 1);
  assert.equal(archClassified.allShelvedItems[0].entryId, 'arch-1');

  // 7. Overlay fallback preserves WORK_GRAPH_OVERLAY_VERSION = 3 and survives JSON round-trip
  let overlay = createEmptyWorkGraphOverlay();
  overlay = applyArchiveMutationToOverlay(overlay, {
    key: queueKey,
    visibility: 'shelved',
    workStatus: 'open',
    repo: 'rat',
    title: 'Write the queue docs',
  });
  overlay = applyArchiveMutationToOverlay(overlay, {
    key: 'claude:rat-old-daemon-experiment',
    action: 'bin',
    repo: 'rat',
    title: 'Old daemon',
  });
  const normalized = normalizeWorkGraphOverlay(JSON.parse(JSON.stringify(overlay)));
  assert.ok(normalized);
  assert.equal(normalized.version, WORK_GRAPH_OVERLAY_VERSION);
  assert.equal(normalized.archiveItems?.[queueKey]?.visibility, 'shelved');
  assert.deepEqual(normalized.binnedKeys, ['claude:rat-old-daemon-experiment']);
});


test('a failed job is red without any board data, and a finished one is not', () => {
  const job = (id: string, note: string) => ({
    id,
    title: id,
    project: 'rat',
    agent: 'claude',
    step: 'you' as const,
    state: 'finished' as const,
    note,
    summary: 'The last reply.',
    minutes: 3,
  });
  const ws = buildWorkGraphWorkspace({
    sampleRepos: SAMPLE_WORK_GRAPH_REPOS,
    lineData: {
      available: true,
      projects: [
        {
          project: 'rat',
          counts: emptyCounts(),
          jobs: [job('a', 'failed'), job('b', 'proven'), job('c', 'green, no proof'), job('d', '12 min')],
        },
      ],
    },
    liveAvailable: true,
  });
  assert.deepEqual(ws.repos[0].nodes.map((n) => n.status), ['red', 'proven', 'done', 'done']);
});

test('a message that could not be sent does not turn a finished chat red', () => {
  const made = (status: WorkNode['status']): WorkNode => ({ ...makeNode('c-00ff00', [], 1), repoId: 'rat', status });
  const sent = (status: WorkNode['status']) => {
    const overlay = addWorkNodeInOverlay(createEmptyWorkGraphOverlay(), made(status));
    return unsentStepInOverlay(
      { ...overlay, nodePatches: { 'c-00ff00': { status: 'running', conversationId: 'conv-2' } } },
      'c-00ff00',
      'Could not reach the server.'
    ).nodePatches['c-00ff00'];
  };
  assert.equal(sent('done'), undefined); // answered before: it goes back to what RAT knows
  assert.equal(sent('running')?.status, 'red'); // its very first message
});

test('a chat cut off at its token limit is stopped, not failed', () => {
  const ws = buildWorkGraphWorkspace({
    sampleRepos: SAMPLE_WORK_GRAPH_REPOS,
    lineData: { available: true, projects: [{ project: 'rat', counts: emptyCounts(), jobs: [] }] },
    boardPayloads: [
      { available: true, project: 'rat', sessions: [{ id: 'cut', title: 'Cut', agent: 'agy-gemini', status: 'stopped' }], couplings: [] },
    ],
    liveAvailable: true,
  });
  assert.equal(formatNodeStatusLabel(ws.repos[0].nodes[0]), '■ Stopped');
});

test('a step made here and its real RAT chat are one step, with the real state', () => {
  const made: WorkNode = {
    ...makeNode('c-00ff00', ['c-parent'], 1),
    repoId: 'rat',
    status: 'running',
    conversationId: 'conv-1',
  };
  let overlay = addWorkNodeInOverlay(createEmptyWorkGraphOverlay(), made);
  overlay = { ...overlay, nodePatches: { 'c-00ff00': { status: 'running', conversationId: 'conv-1', title: 'Mine' } } };
  const job = {
    id: 'c-00ff00',
    title: 'Fix it',
    project: 'rat',
    agent: 'claude',
    step: 'you' as const,
    state: 'needs_you' as const,
    note: 'waits',
    question: 'Ship it?',
    summary: 'Ready.',
    minutes: 1,
  };
  const build = (o: typeof overlay) =>
    buildWorkGraphWorkspace({
      sampleRepos: [],
      lineData: { available: true, projects: [{ project: 'rat', counts: emptyCounts(), jobs: [job] }] },
      conversations: [],
      liveAvailable: true,
      overlay: o,
    }).repos[0].nodes;
  assert.equal(build(overlay)[0].status, 'running'); // assumed while the turn runs
  const nodes = build(settleStepInOverlay(overlay, 'c-00ff00'));
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].status, 'needs_you');
  assert.equal(nodes[0].needsYouQuestion, 'Ship it?');
  assert.equal(nodes[0].title, 'Mine'); // the user's own rename stays
  assert.deepEqual(nodes[0].parentIds, ['c-parent']);
});

test('an answer that was not sent leaves no second step on the canvas', () => {
  const said = { id: 'm1', role: 'user' as const, content: '1', createdAt: '' };
  const copy = {
    id: 'conv-1', projectId: 'p', title: '[rat] Fix it', archived: false, createdAt: '', updatedAt: '',
    messages: [said, { id: 'm2', role: 'assistant' as const, content: 'Could not reach the server.', error: 'x', createdAt: '' }],
  };
  const none = createEmptyWorkGraphOverlay();
  assert.deepEqual(putAwayUnsentCopy([copy], none, 'conv-1', 'c-00ff00', ''), []);
  // what the agent already said is kept, off the canvas
  assert.deepEqual(putAwayUnsentCopy([copy], none, 'conv-1', 'c-00ff00', 'Half a reply').map((c) => c.archived), [true]);
  // a step made here has only this copy, and so does a conversation that is a step itself
  const made = addWorkNodeInOverlay(none, { ...makeNode('c-00ff00', [], 1), repoId: 'rat', status: 'running', conversationId: 'conv-1' });
  assert.deepEqual(putAwayUnsentCopy([copy], made, 'conv-1', 'c-00ff00', ''), [copy]);
  assert.deepEqual(putAwayUnsentCopy([copy], none, 'conv-1', 'conv-node-conv-1', ''), [copy]);
  // another answer to the same step still runs in it
  const busy = { ...copy, messages: [...copy.messages, { id: 'm3', role: 'assistant' as const, content: '', createdAt: '', streaming: true }] };
  assert.deepEqual(putAwayUnsentCopy([busy], none, 'conv-1', 'c-00ff00', ''), [busy]);
});

test('the line that names a chat is not shown while the reply arrives', () => {
  assert.equal(withoutNameLine('Done.\n\n<chat-name>Fix the shuffle</chat-name>'), 'Done.');
  assert.equal(withoutNameLine('Done.\n<chat-na'), 'Done.');
  assert.equal(withoutNameLine('a < b'), 'a < b');
  assert.equal(withoutNameLine('Ready.\n\n<ask>\nGo on?\n1. Yes *\n2. No\n</ask>'), 'Ready.');
  assert.equal(withoutNameLine('Ready.\n<ask>\nGo'), 'Ready.');
  assert.equal(withoutNameLine('Ready.\n<as'), 'Ready.');
});

test('a chat keeps its whole name, and only a pasted text is shortened to one', () => {
  assert.equal(shownChatName('Hold back when the photo is not certain at all'), 'Hold back when the photo is not certain at all');
  assert.equal(shownChatName('Does recursion really save tokens?'), 'Does recursion really save tokens?');
  assert.equal(shownChatName('## Fix the `m` command'), 'Fix the m command');
  assert.equal(shownChatName('  ', 'c-1'), 'c-1');
  assert.ok(shownChatName('First line of a long note about many things at once\nand a second line').length <= 54);
});

test('the last line of a card does not repeat its status', () => {
  const card = (over: Partial<WorkNode>): WorkNode => ({ ...makeNode('c-1', [], 1), files: [], sharedFile: undefined, updatedMinutesAgo: 660, ...over });
  assert.equal(formatNodeEvidence(card({ status: 'red' })), '11h');
  assert.equal(formatNodeEvidence(card({ status: 'done', files: [{ path: 'src/App.tsx' }] as WorkNode['files'] })), 'src/App.tsx');
  assert.equal(formatNodeEvidence(card({ status: 'needs_you', sharedFile: 'rat/line.py' })), 'shared rat/line.py');
});

test('a step whose agent works says so, and what it does just now', () => {
  const node: WorkNode = { ...makeNode('c-1', [], 1), status: 'running', step: 'do', sharedFile: 'x.ts', logIsCopy: true, rawLog: [
    { id: 'u', role: 'user', content: 'go' }, { id: 'a', role: 'assistant', content: 'Read src/App.tsx\nmore' }] };
  assert.equal(formatNodeStatusLabel(node), '● Working');
  assert.equal(formatNodeEvidence(node), 'Read src/App.tsx');
  assert.equal(formatNodeStatusLabel({ ...node, status: 'red', summary: 'Stopped. What it already changed in the files stays.' }), '■ Stopped');
  assert.equal(formatNodeStatusLabel({ ...node, status: 'red', summary: 'claude exited' }), '✕ Failed');
});

test('a step made here whose chat is no longer in RAT does not work for ever', () => {
  const step = (id: string, over: Partial<WorkNode> = {}): WorkNode => ({ ...makeNode(id, [], 1), repoId: 'rat', status: 'running', conversationId: `conv-${id}`, ...over });
  const overlay = [step('c-gone'), step('c-now'), step('note-1', { status: 'pinned', conversationId: undefined })].reduce(
    (o, n) => addWorkNodeInOverlay(o, n), createEmptyWorkGraphOverlay());
  const turn = { id: 'conv-c-now', projectId: 'p', title: '[rat] x', archived: false, createdAt: '', updatedAt: '',
    messages: [{ id: 'm', role: 'assistant' as const, content: 'Starting…', createdAt: '', streaming: true }] };
  const build = (liveAvailable: boolean) => buildWorkGraphWorkspace({
    sampleRepos: [], conversations: [turn], liveAvailable, overlay,
    lineData: { available: true, projects: [{ project: 'rat', counts: emptyCounts(), jobs: [] }] },
  }).repos.flatMap((r) => r.nodes.map((n) => n.id));
  assert.deepEqual(build(true), ['c-now', 'note-1']);
  // one whose turn has just ended stays, also when RAT's list does not have it yet
  const ended = settleStepInOverlay(overlay, 'c-gone');
  assert.equal(ended.addedNodes.find((n) => n.id === 'c-gone')?.status, 'done');
  assert.equal(ended.addedNodes.find((n) => n.id === 'c-now')?.status, 'running');
});

test('the second message to a step made here is shown while it runs', () => {
  const made: WorkNode = { ...makeNode('c-1', [], 1), repoId: 'rat', status: 'done', conversationId: 'conv-first' };
  const overlay = patchWorkNodeInOverlay(addWorkNodeInOverlay(createEmptyWorkGraphOverlay(), made), 'c-1', { status: 'running', conversationId: 'conv-second' });
  const second = { id: 'conv-second', projectId: 'p', title: '[rat] x', archived: false, createdAt: '', updatedAt: '',
    messages: [{ id: 'm', role: 'user' as const, content: 'fix it', createdAt: '' }, { id: 'n', role: 'assistant' as const, content: 'Starting…', createdAt: '', streaming: true }] };
  const job = { id: 'c-1', title: 'X', project: 'rat', agent: 'claude', step: 'you' as const, state: 'needs_you' as const, note: '', minutes: 1 };
  const [node, ...others] = buildWorkGraphWorkspace({ sampleRepos: [], conversations: [second], liveAvailable: true, overlay,
    lineData: { available: true, projects: [{ project: 'rat', counts: emptyCounts(), jobs: [job] }] } as never }).repos[0].nodes;
  assert.deepEqual([node.status, node.logIsCopy, node.rawLog?.map((m) => m.content), others.length], ['running', true, ['fix it', 'Starting…'], 0]);
});

test('smaller chats hang under the chat that opened them and say what they wait for', () => {
  const job = (id: string, over: object) => ({
    id, project: 'app', title: id, agent: 'claude', step: 'do' as const, state: 'finished' as const, note: '', summary: id, minutes: 1, ...over,
  });
  const jobs = [
    job('second', { openedBy: 'top', state: 'queued', note: 'waits its turn' }),
    job('first', { openedBy: 'top' }),
    job('top', { state: 'queued', note: '1 of 2 smaller chats done' }),
    job('other', {}),
  ];
  const lineData = { available: true, projects: [{ project: 'app', counts: {}, jobs }] };
  const nodes = buildWorkGraphWorkspace({ sampleRepos: [], lineData: lineData as never, liveAvailable: true }).repos[0].nodes;
  const tree = chatItems(nodes.map((node) => ({ node }))).map((i) => [i.label, i.inside.map((k) => k.label)]);
  assert.deepEqual(tree, [['top', ['first', 'second']], ['other', []]]);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  assert.deepEqual(byId.get('first')!.parentIds, ['top']);
  assert.equal(formatNodeEvidence(byId.get('top')!), '1 of 2 smaller chats done');
});

test('a question without listed answers offers none, instead of an "Option 1" that means nothing', () => {
  const lineData = {
    projects: [
      {
        project: 'app',
        counts: emptyCounts(),
        jobs: [{ id: 'c-1', title: 'Explain', project: 'app', agent: 'claude', step: 'you', state: 'needs_you', note: '', minutes: 0, question: 'Want more detail?' }],
      },
    ],
  };
  const node = buildWorkGraphWorkspace({ sampleRepos: [], lineData: lineData as never, liveAvailable: true }).repos[0].nodes[0];
  assert.equal(node.status, 'needs_you');
  assert.ok(!(node.quickActions ?? []).some((a) => /^Option/.test(a.label)));
});

test('RAT\'s own files and chats already on the map are not shown as shelved chats', () => {
  const repo = { ...SAMPLE_WORK_GRAPH_REPOS[0], nodes: [{ ...SAMPLE_WORK_GRAPH_REPOS[0].nodes[0], id: 'c-1' }] };
  const entry = (id: string) => ({ ...SAMPLE_ARCHIVE_ENTRIES[0], key: `rat_state:${id}`, source: 'rat_state' as const, id, repo: repo.repoId, visibility: 'shelved' as const });
  const { allShelvedItems } = classifyRepoAntiClutter({
    repo,
    archiveEntries: ['flows.log', '_chats.json', 'c-2.ledger.json', 'c-1.jsonl', 'c-2.jsonl'].map((f) => entry(`sessions/app_1/${f}`)),
  });
  assert.deepEqual(allShelvedItems.map((i) => i.entryId), ['sessions/app_1/c-2.jsonl']);
});

test('a chat on the line takes its summary from the job when its board row leaves `settled` out (sent once)', () => {
  const job = (id: string, title: string) => ({
    id,
    title,
    project: 'rat',
    agent: 'claude',
    step: 'you' as const,
    state: 'finished' as const,
    note: '3 min',
    summary: 'Fixed the parser and added a test.',
    minutes: 3,
  });
  const session = (id: string, title: string) => ({
    id,
    title,
    agent: 'claude',
    status: 'done' as const,
    loopPath: ['do' as const],
    touchedFiles: [],
    importedFiles: [],
    updatedAtMinutesAgo: 3,
  });
  const build = (withSettled: boolean) =>
    buildWorkGraphWorkspace({
      sampleRepos: SAMPLE_WORK_GRAPH_REPOS,
      lineData: {
        available: true,
        projects: [{ project: 'rat', counts: emptyCounts(), jobs: [job('a', 'Plain'), job('b', '[Pasted text #1]')] }],
      },
      boardPayloads: [
        {
          available: true,
          project: 'rat',
          sessions: [session('a', 'Plain'), session('b', '[Pasted text #1]')].map((s) =>
            withSettled ? { ...s, settled: 'Fixed the parser and added a test.' } : s
          ),
          couplings: [],
        },
      ],
      liveAvailable: true,
    }).repos[0].nodes.map((n) => [n.id, n.title, n.summary]);
  assert.deepEqual(build(false), build(true));
  assert.equal(build(false)[0][2], 'Fixed the parser and added a test.');
});
