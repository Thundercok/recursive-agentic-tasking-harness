import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { apiFetch } from '../engine/apiToken';
import { chatMessages } from '../engine/chatLog';
import { openChatFor } from '../engine/openChat';
import type { GraphChatAction } from '../engine/graphChatActions';
import { newChatId, type RepoTurnRequest } from '../engine/repoTurn';
import { modeAfterSend } from '../engine/turnSetup';
import { chatNames, isUntangleChat, untangleDraft, untangleTitle } from '../engine/untangle';
import {
  addWorkNodeInOverlay,
  applyArchiveMutationToOverlay,
  buildWorkNodeHandoffPrompt,
  deriveCleanNodeTitle,
  deriveDistilledSummary,
  patchWorkNodeInOverlay,
  workNodeArchiveKey,
  type RawLogEntry,
  type SubtaskDraft,
  type WorkGraphOverlay,
  type RepoWorkGraph,
  type WorkGraphWorkspaceData,
  type WorkNode,
} from '../engine/workGraph';
import {
  CLI_EFFORTS,
  CLI_LANES,
  CLI_MODES,
  parseWorkGraphSlashCommand,
  type CliEffort,
  type CliLane,
  type CliMode,
} from '../engine/workGraphCli';
import { buildForkedTurnNode } from '../engine/workGraphFocus';
import { pickNextAfterResolve, type WaitingQueueItem } from '../engine/workGraphTriage';
import type { CliDrawerTab } from '../components/CliControlDrawer';
import type { DockAttachmentItem } from '../components/WorkspacePromptDock';
import type { ChatLog } from './useChatLogs';

export interface DispatchWorkStepInput {
  repoId: string;
  chatId: string;
  title: string;
  prompt: string;
  beside?: string[];
  agent?: RepoTurnRequest['agent'];
  model?: string;
  mode?: RepoTurnRequest['mode'];
  effort?: RepoTurnRequest['effort'];
}

export function nodeToMarkdown(node: WorkNode, messages: readonly RawLogEntry[]): string {
  const lines: string[] = [
    `# ${node.title}`,
    '',
    `- Repo: \`${node.repoId}\``,
    `- Status: ${node.status}`,
    `- Agent: ${node.agent}`,
    '',
  ];
  if (node.summary) lines.push(node.summary, '');
  if (node.files.length > 0) {
    lines.push('## Files', ...node.files.map((f) => `- \`${f.path}\``), '');
  }
  if (messages.length > 0) {
    lines.push('## Conversation', '');
    for (const m of messages) {
      lines.push(`### ${m.role === 'user' ? 'You' : m.agent || node.agent}`, '', m.content, '');
    }
  }
  return lines.join('\n');
}

export function triggerMarkdownDownload(filename: string, body: string): void {
  const blob = new Blob([body], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export interface UseWorkspaceSlashAndActionsOptions {
  workspace: WorkGraphWorkspaceData;
  activeRepo: RepoWorkGraph;
  visibleRepoNodes: readonly WorkNode[];
  waitingItems: readonly WaitingQueueItem[];
  inspectedNode: WorkNode | null;
  inspectedNodeId: string | null;
  selectedNodes: readonly WorkNode[];
  singleSelectedNeedsYou: WorkNode | null;
  toHomeChat: WorkNode | null;
  mapPartLabel: string | null;
  reachable: boolean;
  selectedAgent: CliLane;
  setSelectedAgent: Dispatch<SetStateAction<CliLane>>;
  selectedModel: string;
  setSelectedModel: Dispatch<SetStateAction<string>>;
  selectedMode: CliMode;
  setSelectedMode: Dispatch<SetStateAction<CliMode>>;
  selectedEffort: CliEffort;
  setSelectedEffort: Dispatch<SetStateAction<CliEffort>>;
  laneSettings: Pick<RepoTurnRequest, 'agent' | 'mode' | 'effort' | 'model'>;
  dockImages: readonly DockAttachmentItem[];
  setDockImages: Dispatch<SetStateAction<DockAttachmentItem[]>>;
  loadedLogs: Record<string, ChatLog>;
  keptTurns: Record<string, readonly RawLogEntry[]>;
  assistBusy: 'split' | 'handoff' | null;
  setAssistBusy: Dispatch<SetStateAction<'split' | 'handoff' | null>>;
  undoPastRef: MutableRefObject<WorkGraphOverlay[]>;
  setOverlay: Dispatch<SetStateAction<WorkGraphOverlay>>;
  onChangeOverlay: (overlay: WorkGraphOverlay) => void;
  commitOverlay: (
    updater: (prev: WorkGraphOverlay) => WorkGraphOverlay,
    toastMessage?: string,
    recordUndo?: boolean
  ) => void;
  setActiveRepoId: Dispatch<SetStateAction<string>>;
  setInspectedNodeId: Dispatch<SetStateAction<string | null>>;
  setSelectedIds: Dispatch<SetStateAction<string[]>>;
  setCheckpointFor: Dispatch<SetStateAction<string | null>>;
  setSplitDrafts: Dispatch<SetStateAction<SubtaskDraft[] | null>>;
  setNewChatIn: Dispatch<SetStateAction<string | null>>;
  setModelPickerOpen: Dispatch<SetStateAction<boolean>>;
  setCliDrawerTab: Dispatch<SetStateAction<CliDrawerTab>>;
  setCliDrawerOpen: Dispatch<SetStateAction<boolean>>;
  setActiveCollision: (value: null) => void;
  setPendingMergePair: Dispatch<SetStateAction<[string, string] | null>>;
  onRecordSentFrom?: (newId: string) => void;
  onDispatchWorkStep: (params: DispatchWorkStepInput) => string;
  onAnswerWorkStep: (
    node: WorkNode,
    reply: string,
    lane?: Pick<RepoTurnRequest, 'agent' | 'mode' | 'effort' | 'model'>
  ) => string;
  sendToNode: (
    node: WorkNode,
    message: string,
    lane?: Pick<RepoTurnRequest, 'agent' | 'mode' | 'effort' | 'model'>
  ) => string;
  handleOpenSplitForNode: (node: WorkNode) => void;
  handleOpenBranchMerge: (firstId: string, secondId: string) => void;
  handleShelveNode: (node: WorkNode) => void;
  handleLaunchRace: (laneA: CliLane, laneB: CliLane, prompt: string) => void;
  pushExternalDraft: (text: string, append?: boolean) => void;
  appendCliLog: (command: string, summary: string, output: string, ok?: boolean) => void;
  showToast: (text: string) => void;
}

export function useWorkspaceSlashAndActions({
  workspace,
  activeRepo,
  visibleRepoNodes,
  waitingItems,
  inspectedNode,
  inspectedNodeId,
  selectedNodes,
  singleSelectedNeedsYou,
  toHomeChat,
  mapPartLabel,
  reachable,
  selectedAgent,
  setSelectedAgent,
  setSelectedModel,
  setSelectedMode,
  setSelectedEffort,
  laneSettings,
  dockImages,
  setDockImages,
  loadedLogs,
  keptTurns,
  assistBusy,
  setAssistBusy,
  undoPastRef,
  setOverlay,
  onChangeOverlay,
  commitOverlay,
  setActiveRepoId,
  setInspectedNodeId,
  setSelectedIds,
  setCheckpointFor,
  setSplitDrafts,
  setNewChatIn,
  setModelPickerOpen,
  setCliDrawerTab,
  setCliDrawerOpen,
  setActiveCollision,
  setPendingMergePair,
  onRecordSentFrom,
  onDispatchWorkStep,
  onAnswerWorkStep,
  sendToNode,
  handleOpenSplitForNode,
  handleOpenBranchMerge,
  handleShelveNode,
  handleLaunchRace,
  pushExternalDraft,
  appendCliLog,
  showToast,
}: UseWorkspaceSlashAndActionsOptions) {
  const copyNodeMarkdown = useCallback(
    (node: WorkNode) => {
      const cached = loadedLogs[node.id];
      const text = nodeToMarkdown(node, chatMessages(node, cached?.messages ?? [], keptTurns[node.id]));
      void navigator.clipboard?.writeText(text).then(() => showToast('Copied markdown.'));
    },
    [keptTurns, loadedLogs, showToast]
  );

  const exportNodeMarkdown = useCallback(
    (node: WorkNode) => {
      const cached = loadedLogs[node.id];
      const text = nodeToMarkdown(node, chatMessages(node, cached?.messages ?? [], keptTurns[node.id]));
      const safe = node.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || node.id;
      triggerMarkdownDownload(`${safe}.md`, text);
      showToast('Exported .md file.');
    },
    [keptTurns, loadedLogs, showToast]
  );

  const handleResolveNeedsYou = useCallback(
    (node: WorkNode, answer: string) => {
      const trimmed = answer.trim();
      if (!trimmed || !reachable) return;
      const convId = onAnswerWorkStep(node, trimmed, laneSettings);
      setSelectedMode((m) => modeAfterSend(m)); // the answer to a plan goes out read-only once, not for every send after it
      commitOverlay(
        (prev) =>
          patchWorkNodeInOverlay(prev, node.id, {
            status: 'running',
            step: 'do',
            needsYouQuestion: null,
            conversationId: convId,
            updatedMinutesAgo: 0,
          }),
        undefined,
        false
      );
      const remaining = waitingItems.filter((w) => w.node.id !== node.id);
      const next = pickNextAfterResolve(remaining, node.id);
      if (next && inspectedNodeId === node.id) {
        setActiveRepoId(next.repoId);
        setInspectedNodeId(next.node.id);
      }
    },
    [commitOverlay, inspectedNodeId, laneSettings, onAnswerWorkStep, reachable, setActiveRepoId, setInspectedNodeId, setSelectedMode, waitingItems]
  );

  const handleSpawnSplitTasks = useCallback(
    (parentNode: WorkNode, drafts: readonly SubtaskDraft[]) => {
      const valid = drafts.filter((d) => d.title.trim() || d.prompt.trim());
      if (valid.length === 0) return;
      for (const d of valid) {
        const prompt = d.prompt.trim() || d.title.trim();
        const newId = newChatId();
        const convId = onDispatchWorkStep({
          repoId: parentNode.repoId,
          chatId: newId,
          title: d.title.trim() || deriveCleanNodeTitle(prompt),
          prompt,
          beside: [parentNode.id],
          ...laneSettings,
        });
        const childNode: WorkNode = {
          id: newId,
          repoId: parentNode.repoId,
          parentIds: [parentNode.id],
          title: d.title.trim() || deriveCleanNodeTitle(prompt),
          summary: deriveDistilledSummary(prompt),
          status: 'running',
          step: 'do',
          agent: selectedAgent,
          files: [],
          rawInput: prompt,
          conversationId: convId,
          updatedMinutesAgo: 0,
          createdOrder: activeRepo.nodes.length + 1,
        };
        commitOverlay((prev) => addWorkNodeInOverlay(prev, childNode), undefined, false);
      }
      setSplitDrafts(null);
      showToast(`Spawned ${valid.length} parallel task(s).`);
    },
    [activeRepo.nodes.length, commitOverlay, laneSettings, onDispatchWorkStep, selectedAgent, setSplitDrafts, showToast]
  );

  const handleAiSplitNode = useCallback(
    async (node: WorkNode) => {
      if (assistBusy) return;
      setAssistBusy('split');
      try {
        const res = await apiFetch('/api/rat/assist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: 'split',
            title: node.title,
            text: node.rawInput || node.summary,
          }),
        });
        const data = (await res.json()) as { ok?: boolean; tasks?: SubtaskDraft[] };
        if (data.ok && Array.isArray(data.tasks) && data.tasks.length > 0) {
          setSplitDrafts(data.tasks);
          setCheckpointFor(node.id);
        } else {
          handleOpenSplitForNode(node);
        }
      } catch {
        handleOpenSplitForNode(node);
      } finally {
        setAssistBusy(null);
      }
    },
    [assistBusy, handleOpenSplitForNode, setAssistBusy, setCheckpointFor, setSplitDrafts]
  );

  const handleForkFromTurn = useCallback(
    (parentNode: WorkNode, turn: RawLogEntry) => {
      const newId = newChatId();
      const forked = buildForkedTurnNode({
        parentNode,
        turn,
        newId,
        createdOrder: activeRepo.nodes.length + 1,
      });
      commitOverlay((prev) => addWorkNodeInOverlay(prev, forked), `Forked "${forked.title}".`, true);
      setSelectedIds([newId]);
      setInspectedNodeId(newId);
    },
    [activeRepo.nodes.length, commitOverlay, setInspectedNodeId, setSelectedIds]
  );

  const handleSmartHandoff = useCallback(
    async (node: WorkNode) => {
      if (assistBusy) return;
      setAssistBusy('handoff');
      try {
        const res = await apiFetch('/api/rat/assist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: 'handoff',
            title: node.title,
            text: node.summary,
            files: node.files.map((f) => f.path),
          }),
        });
        const data = (await res.json()) as { ok?: boolean; engine?: string; handoff?: string };
        if (data.ok && data.handoff) {
          setSelectedIds([node.id]);
          setInspectedNodeId(null);
          pushExternalDraft(data.handoff, false);
          showToast(`Prepared handoff (${data.engine || 'local'}).`);
        }
      } catch {
        showToast('Smart handoff failed.');
      } finally {
        setAssistBusy(null);
      }
    },
    [assistBusy, pushExternalDraft, setAssistBusy, setInspectedNodeId, setSelectedIds, showToast]
  );

  const handleUntangleGraph = useCallback(() => {
    const existing = visibleRepoNodes.find((n) => isUntangleChat(n));
    const titleMap = new Map<string, Pick<WorkNode, 'title'>>();
    for (const w of waitingItems) titleMap.set(w.node.id, w.node);
    for (const n of visibleRepoNodes) titleMap.set(n.id, n);
    const names = chatNames(titleMap);
    const draft = untangleDraft({
      repoId: activeRepo.repoId,
      waiting: waitingItems.map((w) => w.node),
      open: visibleRepoNodes,
      names,
    });
    if (existing) {
      setInspectedNodeId(existing.id);
      pushExternalDraft(draft, false);
      return;
    }
    setInspectedNodeId(null);
    setSelectedIds([]);
    pushExternalDraft(`${untangleTitle(activeRepo.repoId)}\n\n${draft}`, false);
  }, [activeRepo.repoId, pushExternalDraft, setInspectedNodeId, setSelectedIds, visibleRepoNodes, waitingItems]);

  const applyGraphChatActions = useCallback(
    (actions: GraphChatAction[]) => {
      commitOverlay((prev) => {
        let next = prev;
        for (const act of actions) {
          if (act.action === 'rename') {
            next = patchWorkNodeInOverlay(next, act.nodeId, { title: act.title });
          } else if (act.action === 'done') {
            next = patchWorkNodeInOverlay(next, act.nodeId, { status: 'done', step: 'prove' });
          } else if (act.action === 'reopen') {
            next = patchWorkNodeInOverlay(next, act.nodeId, { status: 'queued', step: 'do' });
          } else if (act.action === 'shelve' || act.action === 'bin') {
            const key = workNodeArchiveKey(activeRepo.repoId, act.nodeId);
            next = applyArchiveMutationToOverlay(
              next,
              act.action === 'bin' ? { action: 'bin', key } : { key, visibility: 'shelved' }
            );
          }
        }
        return next;
      }, 'Applied graph changes.', true);
    },
    [activeRepo.repoId, commitOverlay]
  );

  const handleRunSlashCommand = useCallback(
    async (rawInput: string) => {
      const parsed = parseWorkGraphSlashCommand(rawInput);
      if (!parsed) return;
      const { command: rawCommand, args, rawArg } = parsed;
      // Convenient aliases
      const command =
        rawCommand === 'lane' ? 'agent' : rawCommand === 'diet' ? 'compact' : rawCommand;
      const focusedNode = inspectedNode ?? (selectedNodes.length === 1 ? selectedNodes[0] : null);

      if (command === 'mode') {
        const target = (args[0] || '').toLowerCase();
        if ((CLI_MODES as readonly string[]).includes(target)) {
          const nextMode = target as CliMode;
          setSelectedMode(nextMode);
          appendCliLog(rawInput, `Switched mode to /${nextMode}`, `mode = ${nextMode}`);
          showToast(nextMode === 'build' ? 'Mode set to /build.' : `/${nextMode} for the next message.`);
        } else {
          showToast(`Modes: ${CLI_MODES.map((m) => `/${m}`).join(', ')}`);
        }
        return;
      }

      if ((CLI_MODES as readonly string[]).includes(command)) {
        const nextMode = command as CliMode;
        setSelectedMode(nextMode);
        appendCliLog(`/${command}`, `Switched mode to /${nextMode}`, `mode = ${nextMode}`);
        showToast(nextMode === 'build' ? 'Mode set to /build.' : `/${nextMode} for the next message.`);
        return;
      }
      if (command === 'effort') {
        const target = (args[0] || '').toLowerCase();
        if ((CLI_EFFORTS as readonly string[]).includes(target)) {
          setSelectedEffort(target as CliEffort);
          appendCliLog(rawInput, `Effort set to ${target}`, `effort = ${target}`);
          showToast(`Reasoning effort: ${target}.`);
        } else {
          setCliDrawerTab('routing');
          setCliDrawerOpen(true);
        }
        return;
      }
      if (command === 'agent') {
        const target = (args[0] || '').toLowerCase();
        if ((CLI_LANES as readonly string[]).includes(target)) {
          setSelectedAgent(target as CliLane);
          setSelectedModel('');
          appendCliLog(rawInput, `Active lane set to ${target}`, `lane = ${target}`);
          showToast(`Agent: ${target}.`);
        } else {
          setCliDrawerTab('routing');
          setCliDrawerOpen(true);
        }
        return;
      }
      if (command === 'model') {
        if (rawArg) {
          const nextModel = rawArg === 'auto' || rawArg === 'clear' ? '' : rawArg;
          setSelectedModel(nextModel);
          showToast(nextModel ? `Pinned model ${nextModel}.` : 'Model reset to auto.');
        } else {
          setModelPickerOpen(true);
        }
        return;
      }
      if (command === 'race') {
        const l1 = (args[0] || '').toLowerCase();
        const l2 = (args[1] || '').toLowerCase();
        const body = args.slice(2).join(' ').trim();
        if (
          (CLI_LANES as readonly string[]).includes(l1) &&
          (CLI_LANES as readonly string[]).includes(l2) &&
          body
        ) {
          handleLaunchRace(l1 as CliLane, l2 as CliLane, body);
        } else {
          setCliDrawerTab('routing');
          setCliDrawerOpen(true);
        }
        return;
      }
      if (command === 'group' || command === 'autogroup') {
        showToast('Orbit grouping has been retired. Use /merge or /split to organize chats.');
        return;
      }
      if (command === 'merge') {
        if (selectedNodes.length >= 2) handleOpenBranchMerge(selectedNodes[0].id, selectedNodes[1].id);
        else showToast('Select 2 branches first, then run /merge.');
        return;
      }
      if (command === 'split') {
        if (focusedNode) handleOpenSplitForNode(focusedNode);
        else showToast('Select a chat first, then run /split.');
        return;
      }
      if (command === 'clear') {
        setSelectedIds([]);
        setInspectedNodeId(null);
        setActiveCollision(null);
        setPendingMergePair(null);
        showToast('Cleared active selection.');
        return;
      }
      if (command === 'branch') {
        const newId = newChatId();
        const title = rawArg || `Branch from ${focusedNode?.title || activeRepo.repoId}`;
        const branchNode: WorkNode = {
          id: newId,
          repoId: activeRepo.repoId,
          parentIds: focusedNode ? [focusedNode.id] : [],
          title: deriveCleanNodeTitle(title),
          summary: `Branched via /branch${focusedNode ? ` from "${focusedNode.title}"` : ''}.`,
          status: 'queued',
          step: 'do',
          agent: selectedAgent,
          files: [],
          updatedMinutesAgo: 0,
          createdOrder: activeRepo.nodes.length + 1,
        };
        commitOverlay((prev) => addWorkNodeInOverlay(prev, branchNode), `Branched "${branchNode.title}".`, true);
        setSelectedIds([newId]);
        return;
      }
      if (command === 'rewind') {
        const prevOverlay = undoPastRef.current.pop();
        if (prevOverlay) {
          setOverlay(prevOverlay);
          onChangeOverlay(prevOverlay);
          showToast('Rewound last edit.');
        } else {
          showToast('Nothing to rewind.');
        }
        return;
      }
      if (command === 'retry') {
        if (!focusedNode) {
          showToast('Pick a chat to retry.');
          return;
        }
        const retryMsg = rawArg || 'Retry this step cleanly and run verification checks.';
        const convId = sendToNode(focusedNode, retryMsg, laneSettings);
        setSelectedMode((m) => modeAfterSend(m));
        commitOverlay(
          (prev) =>
            patchWorkNodeInOverlay(prev, focusedNode.id, {
              status: 'running',
              step: 'do',
              needsYouQuestion: null,
              conversationId: convId,
              updatedMinutesAgo: 0,
            }),
          `Retrying "${focusedNode.title}".`,
          true
        );
        return;
      }
      if (command === 'steer') {
        if (!focusedNode || !rawArg) {
          showToast('Pick a chat, then: /steer <instruction>');
          return;
        }
        sendToNode(focusedNode, `[STEER] ${rawArg}`, laneSettings);
        setSelectedMode((m) => modeAfterSend(m));
        showToast(`Steered "${focusedNode.title}".`);
        return;
      }
      if (command === 'queue') {
        if (!focusedNode || !rawArg) {
          showToast('Pick a chat, then: /queue <prompt>');
          return;
        }
        const newId = newChatId();
        const queuedNode: WorkNode = {
          id: newId,
          repoId: activeRepo.repoId,
          parentIds: [focusedNode.id],
          title: deriveCleanNodeTitle(rawArg),
          summary: `Queued behind "${focusedNode.title}": ${deriveDistilledSummary(rawArg) || rawArg}`,
          status: 'queued',
          step: 'do',
          agent: selectedAgent,
          files: [],
          rawInput: rawArg,
          updatedMinutesAgo: 0,
          createdOrder: activeRepo.nodes.length + 1,
        };
        commitOverlay((prev) => addWorkNodeInOverlay(prev, queuedNode), `Queued "${queuedNode.title}".`, true);
        return;
      }
      if (command === 'diff') {
        if (focusedNode) {
          setInspectedNodeId(focusedNode.id);
          setCheckpointFor(focusedNode.id);
        } else {
          showToast('Pick a chat to see its changes.');
        }
        return;
      }
      if (command === 'rename') {
        if (!rawArg || !focusedNode) {
          showToast('Usage: select a chat, then /rename <new title>');
          return;
        }
        commitOverlay(
          (prev) => patchWorkNodeInOverlay(prev, focusedNode.id, { title: rawArg }),
          `Renamed to "${rawArg}".`,
          true
        );
        if (!focusedNode.source && !focusedNode.isCollapsedStack) {
          void apiFetch('/api/rat/cli-action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'rename', title: rawArg, project: focusedNode.repoId, chatId: focusedNode.id }),
          })
            .then(async (res) => {
              const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
              if (!res.ok || data.ok === false) {
                // The Desk shows the new name; say that RAT kept the old one
                const why = data.error || `HTTP ${res.status}`;
                appendCliLog(rawInput, `Renamed here only: RAT kept the old name (${why})`, JSON.stringify(data, null, 2), false);
                showToast(`Renamed here only: ${why}`);
              }
            })
            .catch(() => {});
        }
        return;
      }
      if (command === 'shelve') {
        if (focusedNode) handleShelveNode(focusedNode);
        return;
      }
      if (command === 'pin') {
        if (focusedNode) {
          commitOverlay(
            (prev) => patchWorkNodeInOverlay(prev, focusedNode.id, { status: 'pinned', step: 'you' }),
            `Pinned "${focusedNode.title}".`,
            true
          );
        }
        return;
      }
      if (command === 'projects' || command === 'help') {
        if (command === 'projects') {
          appendCliLog(
            '/projects',
            `${workspace.repos.length} repositories discovered`,
            workspace.repos.map((r) => `${r.repoId} (${r.nodes.length} chats)`).join('\n')
          );
        }
        setCliDrawerTab('console');
        setCliDrawerOpen(true);
        return;
      }
      if (command === 'handoff' || command === 'compact' || command === 'trim' || command === 'undo') {
        if (!focusedNode || focusedNode.source || focusedNode.isCollapsedStack) {
          showToast(`Open a RAT chat first: /${command} acts on that chat.`);
          return;
        }
        const url =
          command === 'trim'
            ? '/api/rat-core/trim'
            : command === 'undo'
              ? '/api/rat/chat/undo'
              : '/api/rat-core/handoff';
        try {
          const res = await apiFetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ project: focusedNode.repoId, chatId: focusedNode.id }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            ok?: boolean;
            summary?: string;
            reason?: string;
            error?: string;
            saved?: number;
            files?: string[];
            tokens_before?: number;
            tokens_after?: number;
          };
          const ok = res.ok && data.ok === true;
          const msg = !ok
            ? data.reason || data.error || `/${command} failed.`
            : command === 'trim'
              ? (data.saved ?? 0) > 0
                ? `Trimmed ${data.saved} tokens.`
                : 'Chat already clean.'
              : command === 'undo'
                ? `Undid last turn: ${(data.files ?? []).join(', ') || 'no files'}.`
                : `Handoff done (${data.tokens_before ?? 0} → ${data.tokens_after ?? 0} tokens).`;
          appendCliLog(rawInput, msg, JSON.stringify(data, null, 2), ok);
          showToast(msg);
        } catch {
          if (command === 'handoff' || command === 'compact') void handleSmartHandoff(focusedNode);
          else showToast(`/${command} failed: backend offline.`);
        }
        return;
      }
      if (command === 'status' || command === 'vitals' || command === 'efficiency' || command === 'history') {
        try {
          // The route is POST with argv; a GET answered 404 and the console showed that instead of the output.
          const res = await apiFetch('/api/rat/exec', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ argv: command === 'history' ? ['history', '--limit', '8'] : [command] }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            reason?: string;
            envelope?: { ok?: boolean; data?: { stdout?: string; error?: string; stderr?: string } };
          };
          const out = data.envelope?.data;
          const text = (out?.stdout || out?.error || out?.stderr || data.reason || `HTTP ${res.status}`).trim();
          appendCliLog(`/${command}`, `rat ${command}`, text, res.ok && data.envelope?.ok !== false && !data.reason);
        } catch {
          appendCliLog(`/${command}`, 'Offline', 'Could not reach backend.', false);
        }
        setCliDrawerTab('console');
        setCliDrawerOpen(true);
        return;
      }

      const mappedAction = command === 'health' ? 'doctor' : command === 'ps' ? 'jobs' : command;
      const boolValue = args[0]?.toLowerCase() === 'on' ? true : args[0]?.toLowerCase() === 'off' ? false : null;
      const numericBudget = mappedAction === 'budget' && args[0] !== undefined ? Number(args[0]) : undefined;
      try {
        const res = await apiFetch('/api/rat/cli-action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: mappedAction,
            value: mappedAction === 'budget' ? numericBudget : boolValue,
            // doctor and skills read this chat; without it the server read its own folder's chat.
            ...openChatFor(focusedNode, activeRepo.repoId),
          }),
        });
        const data = (await res.json()) as { ok?: boolean; summary?: string; output?: string; error?: string };
        const summary = data.summary || data.error || `/${command} complete`;
        appendCliLog(rawInput, summary, data.output || summary, Boolean(data.ok !== false));
        showToast(summary);
        if (['quota', 'cost', 'router', 'ladder', 'doctor', 'jobs', 'skills', 'env', 'check'].includes(mappedAction)) {
          setCliDrawerTab('console');
          setCliDrawerOpen(true);
        }
      } catch {
        appendCliLog(rawInput, `Unknown or offline CLI command: /${command}`, 'Open Console tab for commands.', false);
        showToast(`Could not run /${command}.`);
      }
    },
    [
      activeRepo.nodes.length,
      activeRepo.repoId,
      appendCliLog,
      commitOverlay,
      handleLaunchRace,
      handleOpenBranchMerge,
      handleOpenSplitForNode,
      handleShelveNode,
      handleSmartHandoff,
      inspectedNode,
      laneSettings,
      onChangeOverlay,
      selectedAgent,
      selectedNodes,
      sendToNode,
      setActiveCollision,
      setCheckpointFor,
      setCliDrawerOpen,
      setCliDrawerTab,
      setInspectedNodeId,
      setModelPickerOpen,
      setOverlay,
      setPendingMergePair,
      setSelectedAgent,
      setSelectedEffort,
      setSelectedIds,
      setSelectedMode,
      setSelectedModel,
      showToast,
      undoPastRef,
      workspace.repos,
    ]
  );

  const handleSubmitDraft = useCallback(
    (draft: string) => {
      const text = draft.trim();
      const imgPrefix = dockImages.map((img) => img.path).join('\n');
      const raw = [imgPrefix, text].filter(Boolean).join('\n\n');
      if (!raw || !reachable) return;

      if (text.startsWith('/') && dockImages.length === 0) {
        void handleRunSlashCommand(text);
        return;
      }

      const targetChat = inspectedNode ?? toHomeChat;
      if (targetChat) {
        const convId = sendToNode(targetChat, raw, laneSettings);
        if (!inspectedNode) setInspectedNodeId(targetChat.id);
        commitOverlay(
          (prev) =>
            patchWorkNodeInOverlay(prev, targetChat.id, {
              status: 'running',
              step: 'do',
              needsYouQuestion: null,
              conversationId: convId,
              updatedMinutesAgo: 0,
            }),
          undefined,
          false
        );
        setDockImages([]);
        setSelectedMode((m) => modeAfterSend(m));
        return;
      }

      if (singleSelectedNeedsYou) {
        handleResolveNeedsYou(singleSelectedNeedsYou, raw);
        setDockImages([]);
        return;
      }

      const task = mapPartLabel && selectedNodes.length === 0 ? `[${mapPartLabel}] ${raw}` : raw;
      const parentNodes = selectedNodes;
      const parentIds = parentNodes.map((p) => p.id);
      const newId = newChatId();
      const title = deriveCleanNodeTitle(task);
      const summary = deriveDistilledSummary(task);
      const prompt = buildWorkNodeHandoffPrompt({
        repoId: activeRepo.repoId,
        prompt: task,
        parents: parentNodes,
      });

      const convId = onDispatchWorkStep({
        repoId: activeRepo.repoId,
        chatId: newId,
        title,
        prompt,
        beside: parentIds,
        ...laneSettings,
      });

      const nextNode: WorkNode = {
        id: newId,
        repoId: activeRepo.repoId,
        parentIds,
        title,
        summary,
        status: 'running',
        step: 'do',
        agent: selectedAgent,
        files: [],
        rawInput: task,
        conversationId: convId,
        updatedMinutesAgo: 0,
        createdOrder: activeRepo.nodes.length + 1,
      };
      commitOverlay((prev) => addWorkNodeInOverlay(prev, nextNode), undefined, false);
      onRecordSentFrom?.(newId);
      setDockImages([]);
      setNewChatIn(null);
      setSelectedIds([newId]);
      setInspectedNodeId(newId);
      setSelectedMode((m) => modeAfterSend(m));
    },
    [
      activeRepo.nodes.length,
      activeRepo.repoId,
      commitOverlay,
      dockImages,
      handleResolveNeedsYou,
      handleRunSlashCommand,
      inspectedNode,
      laneSettings,
      mapPartLabel,
      onDispatchWorkStep,
      onRecordSentFrom,
      reachable,
      selectedAgent,
      selectedNodes,
      sendToNode,
      setDockImages,
      setInspectedNodeId,
      setNewChatIn,
      setSelectedIds,
      setSelectedMode,
      singleSelectedNeedsYou,
      toHomeChat,
    ]
  );

  const handlePinNote = useCallback(
    (draft: string) => {
      const text = draft.trim();
      if (!text) return;
      const newId = `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      const noteNode: WorkNode = {
        id: newId,
        repoId: activeRepo.repoId,
        parentIds: selectedNodes.map((n) => n.id),
        title: deriveCleanNodeTitle(text, 'Pinned note'),
        summary: deriveDistilledSummary(text) || text,
        status: 'pinned',
        step: 'you',
        agent: 'note',
        files: [],
        rawInput: text,
        updatedMinutesAgo: 0,
        createdOrder: activeRepo.nodes.length + 1,
      };
      commitOverlay((prev) => addWorkNodeInOverlay(prev, noteNode), 'Pinned note.', true);
    },
    [activeRepo.nodes.length, activeRepo.repoId, commitOverlay, selectedNodes]
  );

  return {
    copyNodeMarkdown,
    exportNodeMarkdown,
    handleResolveNeedsYou,
    handleSpawnSplitTasks,
    handleAiSplitNode,
    handleForkFromTurn,
    handleSmartHandoff,
    handleUntangleGraph,
    applyGraphChatActions,
    handleRunSlashCommand,
    handleSubmitDraft,
    handlePinNote,
  };
}
