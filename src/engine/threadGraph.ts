import type { ActiveCoreTask } from './raceProgress';
import { computeDiffStats } from './ratCoreBridge';
import type { TreeData, TreeEvent, TreeNode } from './treeView';
import type { WorkspaceConversation } from './workspaceStore';

function clipLine(text: string, max = 72): string {
  const first = (text || '').trim().split(/\r?\n/)[0] || '';
  if (first.length <= max) return first;
  return `${first.slice(0, max - 1)}…`;
}

/**
 * Synthesizes a live DAG topology (`TreeData` + `TreeEvent[]`) directly from the active
 * conversation's turns, parallel races, verifier outcomes, and in-flight execution task.
 * Lets engineers visualize every prompt -> router -> lane(s) -> verifier -> diff as a graph.
 */
export function buildThreadExecutionGraph(
  conversation: WorkspaceConversation | undefined,
  projectName: string,
  activeTask: ActiveCoreTask | null
): { tree: TreeData; events: TreeEvent[] } {
  const messages = conversation?.messages ?? [];
  const title = conversation?.title || 'Active Session';
  const nodes: TreeNode[] = [];
  const events: TreeEvent[] = [];
  let seq = 1;
  let totalTokens = 0;

  events.push({
    seq: seq++,
    kind: 'tree_start',
    detail: `${projectName} · ${title}`,
  });

  let prevTailIds: string[] = ['root'];
  let turnIndex = 0;

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role === 'user') {
      turnIndex += 1;
      const promptNodeId = `t${turnIndex}`;
      const nextAssistant = messages[i + 1]?.role === 'assistant' ? messages[i + 1] : null;
      const exec = nextAssistant?.execution;
      const coreRun = nextAssistant?.coreRun;

      const isStreaming = Boolean(nextAssistant?.streaming);
      const hasError = Boolean(nextAssistant?.error);
      const status = isStreaming
        ? 'running'
        : hasError
          ? 'failed'
          : nextAssistant
            ? 'done'
            : 'waiting';

      // Case 1: Parallel multi-agent race turn -> fan-out into candidate lane nodes + verifier merge
      if (coreRun?.candidates && coreRun.candidates.length > 1) {
        const groupId = `t${turnIndex}-race`;
        nodes.push({
          id: groupId,
          goal: `Race: ${clipLine(msg.content, 52)}`,
          group: true,
          depends_on: [...prevTailIds],
          status: status === 'running' ? 'running' : 'done',
        });

        const laneIds: string[] = [];
        for (const cand of coreRun.candidates) {
          const cid = `t${turnIndex}-${cand.agent}`;
          laneIds.push(cid);
          const diffStats = cand.diff ? computeDiffStats(cand.diff) : null;
          totalTokens += cand.tokens ?? 0;
          const candStatus =
            cand.verdict === 'rejected' || cand.exit_code !== 0
              ? 'failed'
              : cand.is_winner
                ? 'done'
                : 'done';

          nodes.push({
            id: cid,
            parent: groupId,
            goal: `${cand.agent}${cand.is_winner ? ' (winner)' : ''}: ${clipLine(msg.content, 44)}`,
            depends_on: [...prevTailIds],
            status: candStatus,
            lane: cand.agent,
            model: cand.version || cand.agent,
            calls: 1,
            attempts: 1,
            seconds: cand.seconds,
            tokens: cand.tokens ?? undefined,
            diff_stat: diffStats && diffStats.files > 0 ? `+${diffStats.additions} -${diffStats.deletions}` : undefined,
            diff: cand.diff || undefined,
            check: `verifier: ${cand.verdict} (exit ${cand.exit_code})`,
            result: clipLine(cand.response || 'Completed candidate run', 120),
            error_lines: cand.unsupported_claims.length ? cand.unsupported_claims : undefined,
          });

          events.push({
            seq: seq++,
            kind: 'node_end',
            node: cid,
            status: candStatus,
            detail: `${cand.agent} · ${cand.verdict} · ${cand.seconds}s`,
          });
        }

        const verifyId = `t${turnIndex}-verify`;
        const winner = coreRun.winner;
        const verifyStatus =
          winner?.verdict === 'rejected'
            ? 'failed'
            : winner?.verdict === 'verified'
              ? 'done'
              : 'needs_you';
        nodes.push({
          id: verifyId,
          goal: `Verify & select winner (${winner?.agent ?? 'none'})`,
          depends_on: laneIds,
          status: verifyStatus,
          lane: winner?.agent ?? 'verifier',
          check: winner ? `verdict=${winner.verdict}` : 'no winning candidate',
          result: winner ? `Selected ${winner.agent} (${winner.verdict})` : 'All candidates rejected',
        });
        events.push({
          seq: seq++,
          kind: 'node_end',
          node: verifyId,
          status: verifyStatus,
          detail: winner ? `winner: ${winner.agent} (${winner.verdict})` : 'no winner',
        });
        prevTailIds = [verifyId];
      } else {
        // Case 2: Single routed turn
        const diffText = coreRun?.winner?.diff || exec?.diff || '';
        const diffStats = diffText ? computeDiffStats(diffText) : null;
        const tokens = exec?.tokens ?? coreRun?.winner?.tokens ?? undefined;
        totalTokens += tokens ?? 0;

        const nodeStatus =
          isStreaming
            ? 'running'
            : hasError || exec?.verification.status === 'rejected'
              ? 'failed'
              : nextAssistant?.reviewStatus === 'signed' || exec?.verification.status === 'verified'
                ? 'done'
                : nextAssistant
                  ? 'done'
                  : 'waiting';

        nodes.push({
          id: promptNodeId,
          goal: clipLine(msg.content, 64),
          depends_on: [...prevTailIds],
          status: nodeStatus,
          lane: exec?.agent || 'auto',
          model: coreRun?.winner?.version || exec?.agent || 'default',
          calls: nextAssistant ? 1 : 0,
          attempts: 1,
          seconds: exec?.seconds ?? undefined,
          tokens,
          check: exec ? `${exec.verification.status} · ${exec.verification.label}` : undefined,
          diff_stat: diffStats && diffStats.files > 0 ? `+${diffStats.additions} -${diffStats.deletions}` : undefined,
          diff: diffText || undefined,
          result: nextAssistant ? clipLine(nextAssistant.content, 140) : 'Pending execution',
          error_lines: nextAssistant?.error ? [nextAssistant.error] : exec?.verification.unsupportedClaims,
        });

        events.push({
          seq: seq++,
          kind: isStreaming ? 'node_start' : 'node_end',
          node: promptNodeId,
          status: nodeStatus,
          detail: `${exec?.agent || 'router'} · ${clipLine(msg.content, 48)}`,
        });

        prevTailIds = [promptNodeId];
      }
    }
  }

  // Append active in-flight core task if not already represented by a streaming node
  if (activeTask) {
    const liveGroupId = activeTask.isRace ? 'live-race' : null;
    if (liveGroupId) {
      nodes.push({
        id: liveGroupId,
        goal: `Live Race (${activeTask.lanes.length} lanes)`,
        group: true,
        depends_on: [...prevTailIds],
        status: 'running',
      });
    }
    for (const lane of activeTask.lanes) {
      const lid = activeTask.isRace ? `live-${lane}` : 'live-run';
      const elapsedSec = Math.max(0, Math.round((Date.now() - activeTask.startedAt) / 1000));
      nodes.push({
        id: lid,
        parent: liveGroupId ?? undefined,
        goal: `${lane}: ${activeTask.phaseDetail || activeTask.phase}`,
        depends_on: [...prevTailIds],
        status: 'running',
        lane,
        calls: 1,
        seconds: elapsedSec,
        result: `Phase: ${activeTask.phase}`,
      });
      events.push({
        seq: seq++,
        kind: 'node_start',
        node: lid,
        status: 'running',
        detail: `${lane} · ${activeTask.phaseDetail || activeTask.phase}`,
      });
    }
  }

  const anyRunning = Boolean(activeTask) || nodes.some((n) => n.status === 'running');
  const anyFailed = nodes.some((n) => n.status === 'failed');
  const treeStatus = anyRunning ? 'running' : anyFailed ? 'failed' : nodes.length > 0 ? 'done' : 'waiting';

  const tree: TreeData = {
    id: `thread-${(conversation?.id || 'live').slice(0, 8)}`,
    goal: `${projectName}: ${title}`,
    status: treeStatus,
    phase: anyRunning ? 'leaves' : 'root_check',
    plan_why:
      nodes.length > 0
        ? `Live execution topology synthesized from ${turnIndex} turn${turnIndex === 1 ? '' : 's'} in "${title}".`
        : 'Send a prompt, /race, or /rat command in the Console to stream live nodes into this graph.',
    root: {
      id: 'root',
      goal: `${projectName} · ${title}`,
      status: nodes.length > 0 ? (anyRunning ? 'running' : 'done') : 'waiting',
      lane: 'router',
      calls: turnIndex,
      tokens: totalTokens,
      result: `${turnIndex} turn${turnIndex === 1 ? '' : 's'} recorded`,
    },
    nodes,
    budget: {
      max_usd: 2,
      max_tokens: 4_000_000,
      spent_usd: 0,
      spent_tokens: totalTokens,
      calls: turnIndex,
    },
  };

  return { tree, events };
}
