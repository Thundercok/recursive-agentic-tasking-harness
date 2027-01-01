declare const __RAT_BACKEND_REVISION__: string;
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { apiFetch, saveApiToken } from './engine/apiToken';
import { makeId, type ConversationMessage, type WorkspaceConversation } from './engine/workspaceStore';
import { patchGraphSnapshot, readGraphSnapshot } from './engine/graphCache';
import { hasChat, SAMPLE_LINE_DATA, type LineData } from './engine/line';
import {
  appendArchivePage,
  ARCHIVE_PAGE_SIZE,
  archivePageUrl,
  loadMoreLabel,
  parseArchivePage,
  readArchivePages,
  type ArchivePaging,
} from './engine/archivePaging';
import { readKeepAwakePref, writeKeepAwakePref } from './engine/pwaHelpers';
import { stoppedTurnStored, type RepoTurnRequest } from './engine/repoTurn';
import { familyLines, followFamily } from './engine/familyProgress';
import { useReachable } from './hooks/useReachable';
import { lastUserMessageOf, STOPPED, STOPPED_STORED, stopChatElsewhere, stopRepoTurns, useRepoTurns } from './hooks/useRepoTurns';
import { useWakeLock } from './hooks/useWakeLock';
import { useWorkspacePersistence } from './hooks/useWorkspacePersistence';
import { clearStreamingReply, setStreamingReply } from './hooks/streamingReplyStore';
import { ErrorBoundary } from './components/ErrorBoundary';
import { WorkGraphWorkspace, type DispatchWorkStep } from './components/WorkGraphWorkspace';
import type { UsagePool } from './engine/usage';
import {
  applyArchiveMutationToOverlay,
  applyArchiveMutationToState,
  createEmptyArchiveState,
  createEmptyWorkGraphOverlay,
  putAwayUnsentCopy,
  settleStepInOverlay,
  unsentStepInOverlay,
  type ArchiveEntryRecord,
  type ArchiveStateData,
  type ArchiveStateMutation,
  type BoardProjectPayload,
  type WorkGraphOverlay,
  type WorkNode,
} from './engine/workGraph';
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView }))
);

const ONLY_A_SAMPLE = 'These projects are a sample. RAT is not running, so nothing was sent.';

function sameGraphConversationSnapshot(
  previous: readonly WorkspaceConversation[],
  next: readonly WorkspaceConversation[]
): boolean {
  if (previous === next) return true;
  if (previous.length !== next.length) return false;

  for (let i = 0; i < previous.length; i++) {
    const before = previous[i];
    const after = next[i];
    if (before === after) continue;
    if (
      before.id !== after.id ||
      before.projectId !== after.projectId ||
      before.title !== after.title ||
      before.archived !== after.archived ||
      before.createdAt !== after.createdAt ||
      before.updatedAt !== after.updatedAt ||
      before.messages.length !== after.messages.length
    ) {
      return false;
    }

    for (let j = 0; j < before.messages.length; j++) {
      const oldMessage = before.messages[j];
      const newMessage = after.messages[j];
      if (oldMessage === newMessage) continue;
      const isStreamingTextDelta =
        j === before.messages.length - 1 &&
        oldMessage.streaming === true &&
        newMessage.streaming === true &&
        oldMessage.id === newMessage.id &&
        oldMessage.role === newMessage.role &&
        oldMessage.createdAt === newMessage.createdAt &&
        oldMessage.error === newMessage.error &&
        oldMessage.execution === newMessage.execution;
      if (!isStreamingTextDelta) return false;
    }
  }

  return true;
}

function RatApp() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Open on the graph as it was last seen; the refresh below replaces it within seconds
  const [remembered] = useState(() => readGraphSnapshot<LineData>());
  const [lineData, setLineData] = useState<LineData>(remembered?.line ?? SAMPLE_LINE_DATA);
  const [boardPayloads, setBoardPayloads] = useState<BoardProjectPayload[]>(remembered?.boards ?? []);
  const [archiveState, setArchiveState] = useState<ArchiveStateData>(createEmptyArchiveState);
  const [archiveEntries, setArchiveEntries] = useState<ArchiveEntryRecord[]>([]);
  // The archive comes a page at a time; "Load more" in the rail reads the next one
  const [archivePaging, setArchivePaging] = useState<ArchivePaging | null>(null);
  const [archiveLoadingMore, setArchiveLoadingMore] = useState(false);
  const archiveCountRef = useRef(0);
  archiveCountRef.current = archiveEntries.length;
  const [usage, setUsage] = useState<UsagePool[] | null>(null);
  const [lineIsSample, setLineIsSample] = useState(!remembered?.line);
  // Never substitute example projects for a failed load without a deliberate choice.
  const [showExamples, setShowExamples] = useState(false);
  const [lineLoading, setLineLoading] = useState(false);
  const refreshInFlightRef = useRef(false);
  const [authRequired, setAuthRequired] = useState(false);
  const [offlineReason, setOfflineReason] = useState('');
  const [offlineDetailsOpen, setOfflineDetailsOpen] = useState(false);
  const [tokenDraft, setTokenDraft] = useState('');
  const [stubMode, setStubMode] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [keepAwakeEnabled, setKeepAwakeEnabled] = useState(() => readKeepAwakePref(window.localStorage));
  const [touch] = useState(() => window.matchMedia?.('(pointer: coarse)').matches ?? false);

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  const persistence = useWorkspacePersistence(notify);
  const { workspace, setWorkspace } = persistence;
  const graphConversationsRef = useRef(workspace.conversations);
  if (!sameGraphConversationSnapshot(graphConversationsRef.current, workspace.conversations)) {
    graphConversationsRef.current = workspace.conversations;
  }
  const graphConversations = graphConversationsRef.current;
  const lineRef = useRef(lineData);
  lineRef.current = lineData;

  const working = useMemo(
    () => workspace.conversations.some((c) => c.messages.some((m) => m.streaming)),
    [workspace.conversations]
  );
  const wakeLock = useWakeLock({ superviseMode: touch, keepAwakeEnabled, hasActiveRun: working });

  // The browser tab says when an agent works, and that it finished while nobody looked
  const [finishedUnseen, setFinishedUnseen] = useState(false);
  const wasWorkingRef = useRef(false);
  useEffect(() => {
    if (wasWorkingRef.current && !working && document.hidden) setFinishedUnseen(true);
    wasWorkingRef.current = working;
  }, [working]);
  useEffect(() => {
    const seen = () => {
      if (!document.hidden) setFinishedUnseen(false);
    };
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, []);
  useEffect(() => {
    document.title = working ? 'Running · RAT' : finishedUnseen ? 'Done · RAT' : 'RAT';
  }, [finishedUnseen, working]);

  const [backendOutdated, setBackendOutdated] = useState(false);
  const readHealth = useCallback(async () => {
    try {
      const res = await apiFetch('/api/health');
      const data = res.ok ? ((await res.json()) as { stubMode?: boolean; backendRevision?: string }) : null;
      if (data && import.meta.env.PROD && typeof __RAT_BACKEND_REVISION__ !== 'undefined') {
        setBackendOutdated(data.backendRevision !== __RAT_BACKEND_REVISION__);
      }
      if (typeof data?.stubMode === 'boolean') setStubMode(data.stubMode);
    } catch {
      // the graph says it when the server is out of reach
    }
  }, []);
  useEffect(() => {
    void readHealth();
  }, [readHealth]);

  const refreshUsage = useCallback(async (opts?: { sync?: boolean }) => {
    try {
      const vr = opts?.sync
        ? await apiFetch('/api/rat/vitals/sync', { method: 'POST' })
        : await apiFetch('/api/rat/vitals');
      if (!vr.ok) return;
      const data = (await vr.json()) as { available?: boolean; usage?: UsagePool[] };
      if (data.available && Array.isArray(data.usage)) setUsage(data.usage);
    } catch {
      // Keep the last reading when core is temporarily unreachable.
    }
  }, []);

  const refreshArchiveData = useCallback(async () => {
    try {
      // As many entries as are loaded now, so a refresh keeps what "Load more" added
      const [stateRes, pages] = await Promise.all([
        apiFetch('/api/rat/archive/state'),
        readArchivePages(async (url) => {
          const res = await apiFetch(url);
          return res.ok ? res.json() : null;
        }, archiveCountRef.current),
      ]);
      if (stateRes.ok) {
        const sPayload = (await stateRes.json()) as Partial<ArchiveStateData>;
        if (sPayload && typeof sPayload.available === 'boolean') {
          setArchiveState({
            available: sPayload.available,
            items: sPayload.items ?? {},
            binnedIds: Array.isArray(sPayload.binnedIds) ? sPayload.binnedIds : [],
          });
        }
      }
      if (pages) {
        setArchiveEntries(pages.entries);
        setArchivePaging(pages.paging);
      }
    } catch {
      // Keep previous archive data silently when core is offline.
    }
  }, []);

  const loadMoreArchive = useCallback(async () => {
    const from = archivePaging?.nextOffset;
    if (from === null || from === undefined || archiveLoadingMore) return;
    setArchiveLoadingMore(true);
    try {
      const res = await apiFetch(archivePageUrl(from, ARCHIVE_PAGE_SIZE, archivePaging?.asOf));
      const page = res.ok ? parseArchivePage(await res.json()) : null;
      if (page) {
        setArchiveEntries((prev) => appendArchivePage(prev, page.entries));
        setArchivePaging((prev) => ({ nextOffset: page.nextOffset, total: page.total, asOf: prev?.asOf ?? page.asOf }));
      } else {
        notify('The archive did not answer; try Load more again.');
      }
    } catch {
      notify('Could not reach the server.');
    } finally {
      setArchiveLoadingMore(false);
    }
  }, [archiveLoadingMore, archivePaging, notify]);

  const refreshLineData = useCallback(async (opts?: { light?: boolean }) => {
    // A timed refresh may be skipped; one after a finished turn may not, or its result stays hidden
    while (refreshInFlightRef.current) {
      if (opts?.light) return;
      await new Promise((r) => window.setTimeout(r, 150));
    }
    refreshInFlightRef.current = true;
    const isLight = opts?.light === true;
    if (!isLight) setLineLoading(true);
    void refreshUsage();
    if (!isLight) void refreshArchiveData();
    try {
      // The graph route budgets 12s for Python. A stalled connection must release the refresh lock too.
      const res = await apiFetch(`/api/rat/line?archived=1${isLight ? '' : '&boards=10'}`, {
        signal: AbortSignal.timeout(20_000),
      });
      setAuthRequired(res.status === 401);
      if (!res.ok) {
        setOfflineReason(res.status === 401 ? '' : `Project request failed (HTTP ${res.status}).`);
        return;
      }
      const payload = (await res.json()) as Partial<LineData> & { boards?: BoardProjectPayload[] };
      if (payload?.available && Array.isArray(payload.projects)) {
        setOfflineReason('');
        setShowExamples(false);
        setLineData({ available: true, projects: payload.projects });
        setLineIsSample(false);
        patchGraphSnapshot({ line: { available: true, projects: payload.projects } });
        // A background tick leaves the boards out: they are most of the work and change with a turn, not with time
        if (!isLight) {
          const boards = (payload.boards ?? []).filter((b) => b.available);
          setBoardPayloads(boards);
          patchGraphSnapshot({ boards });
        }
      } else {
        setOfflineReason(payload?.reason || 'RAT returned no project list.');
      }
    } catch (error) {
      setOfflineReason(error instanceof Error ? error.message : 'The project request failed.');
    } finally {
      refreshInFlightRef.current = false;
      if (!isLight) setLineLoading(false);
    }
  }, [refreshArchiveData, refreshUsage]);

  useEffect(() => {
    void refreshLineData();
  }, [refreshLineData]);

  const reachable = useReachable(() => {
    void refreshLineData();
    void readHealth();
  });

  // The health endpoint can answer while the graph is still starting or after one lost request.
  useEffect(() => {
    if (!offlineReason || authRequired || !reachable || lineLoading) return;
    const retry = () => {
      if (!document.hidden && !refreshInFlightRef.current) void refreshLineData();
    };
    const timer = window.setTimeout(retry, 15_000);
    document.addEventListener('visibilitychange', retry);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', retry);
    };
  }, [offlineReason, authRequired, reachable, lineLoading, refreshLineData]);

  useEffect(() => {
    if (!reachable || authRequired || lineIsSample) return;
    const tick = () => { if (!document.hidden) void refreshLineData({ light: true }); };
    const timer = window.setInterval(tick, 15_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [reachable, authRequired, lineIsSample, refreshLineData]);

  const handleSaveApiToken = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      if (!saveApiToken(tokenDraft)) return;
      setTokenDraft('');
      void refreshLineData();
      void readHealth();
      notify('API token saved.');
    },
    [notify, readHealth, refreshLineData, tokenDraft]
  );

  const handleToggleKeepAwake = useCallback(() => {
    setKeepAwakeEnabled((prev) => {
      writeKeepAwakePref(!prev, window.localStorage);
      return !prev;
    });
  }, []);

  const handleToggleStubMode = useCallback(async () => {
    const next = !stubMode;
    try {
      const resp = await apiFetch('/api/stub-mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next }),
      });
      const data = (await resp.json()) as { ok?: boolean; enabled?: boolean; error?: string };
      if (!resp.ok || !data.ok) {
        notify(data.error || 'Could not update stubs setting.');
        return;
      }
      setStubMode(Boolean(data.enabled));
      notify(data.enabled ? 'Stubs turned on.' : 'Stubs turned off.');
    } catch {
      notify('Could not reach server.');
    }
  }, [notify, stubMode]);

  const handleEnsureConversationForWorkNode = useCallback(
    (node: WorkNode): string => {
      if (node.conversationId) {
        const existing = workspace.conversations.find((c) => c.id === node.conversationId);
        if (existing) return existing.id;
      }
      const now = new Date().toISOString();
      const convId = makeId('conv');
      const projectId = workspace.activeProjectId;
      const created: WorkspaceConversation = {
        id: convId,
        projectId,
        title: `[${node.repoId}] ${node.title}`,
        archived: false,
        createdAt: now,
        updatedAt: now,
        messages: [],
      };
      setWorkspace((prev) => ({
        ...prev,
        conversations: [created, ...prev.conversations],
      }));
      return convId;
    },
    [setWorkspace, workspace.activeProjectId, workspace.conversations]
  );

  const startRepoTurn = useRepoTurns();
  const [undelivered, setUndelivered] = useState<{ nodeId: string; text: string } | null>(null);
  /** Why the last message of a chat came to nothing; shown in that chat until the next one. */
  const [turnNotes, setTurnNotes] = useState<Record<string, string>>({});

  // The step's own chat, in its own repo. The conversation here only shows the turn while it runs: once RAT has
  // saved the turn, the chat on the canvas is the real one and this copy goes away.
  const runStepTurn = useCallback(
    async (convId: string, request: RepoTurnRequest) => {
      const now = new Date().toISOString();
      const replyId = makeId('msg');
      const note = (text: string) => setTurnNotes(({ [request.chatId]: _old, ...rest }) => (text ? { ...rest, [request.chatId]: text } : rest));
      note('');
      const patchReply = (patch: Partial<ConversationMessage>) =>
        setWorkspace((prev) => {
          const convIndex = prev.conversations.findIndex((c) => c.id === convId);
          if (convIndex === -1) return prev;
          const conv = prev.conversations[convIndex];
          const msgIndex = conv.messages.findIndex((m) => m.id === replyId);
          if (msgIndex === -1) return prev;
          const existing = conv.messages[msgIndex];
          const unchanged = (Object.keys(patch) as Array<keyof ConversationMessage>).every(
            (k) => existing[k] === patch[k]
          );
          if (unchanged) return prev;
          const nextMessages = conv.messages.slice();
          nextMessages[msgIndex] = { ...existing, ...patch };
          const nextConversations = prev.conversations.slice();
          nextConversations[convIndex] = { ...conv, messages: nextMessages };
          return { ...prev, conversations: nextConversations };
        });
      setWorkspace((prev) => ({
        ...prev,
        conversations: prev.conversations.map((c) =>
          c.id === convId
            ? {
                ...c,
                updatedAt: now,
                messages: [
                  ...c.messages,
                  { id: makeId('msg'), role: 'user' as const, content: request.prompt, createdAt: now },
                  { id: replyId, role: 'assistant' as const, content: 'Starting…', createdAt: now, streaming: true },
                ],
              }
            : c
        ),
      }));
      setStreamingReply(replyId, 'Starting…');
      let familySteps = 0;
      const done = await startRepoTurn(request, (view) => {
        const content = view.text || view.note;
        setStreamingReply(replyId, content);
        patchReply({ content });
        if ((view.familySteps ?? 0) > familySteps) {
          familySteps = view.familySteps ?? 0;
          void refreshLineData({ light: true }); // the smaller chats appear and change state while this turn runs
        }
      });
      if (done.stub) {
        // Without a saved chat this copy is all there is of the step; in a real chat it would stay as if it had been said
        const onlyHere = !hasChat(lineRef.current, request.chatId);
        if (onlyHere) patchReply({ content: done.text, streaming: false });
        setWorkspace((prev) => ({
          ...prev,
          ...(onlyHere ? {} : { conversations: prev.conversations.filter((c) => c.id !== convId) }),
          workGraphOverlay: prev.workGraphOverlay && settleStepInOverlay(prev.workGraphOverlay, request.chatId),
        }));
        clearStreamingReply(replyId);
        note('Stubs are on: no agent ran. Turn them off in Settings.');
        return;
      }
      // Put the copy away once the chat shows the turn: RAT has saved it
      const settleCopy = (finalText: string) =>
        setWorkspace((prev) => {
          const conv = prev.conversations.find((c) => c.id === convId);
          // Another answer to the same step is still running: it cleans up when it ends
          if (conv?.messages.some((m) => m.streaming && m.id !== replyId)) {
            return {
              ...prev,
              conversations: prev.conversations.map((c) =>
                c.id === convId
                  ? {
                      ...c,
                      messages: c.messages.map((m) =>
                        m.id === replyId ? { ...m, content: finalText, streaming: false } : m
                      ),
                    }
                  : c
              ),
            };
          }
          return {
            ...prev,
            conversations: prev.conversations.filter((c) => c.id !== convId),
            workGraphOverlay: prev.workGraphOverlay
              ? settleStepInOverlay(prev.workGraphOverlay, request.chatId)
              : prev.workGraphOverlay,
          };
        });
      if (done.stopped) {
        // A stopped turn is stored ("cancelled", with what it changed) unless it never started: read the chat again,
        // and give the prompt back only when the turn is not in it, or sending it again would run the task twice.
        const ran = done.stopped.ran;
        const lastAsked = ran === null ? await lastUserMessageOf(request.project, request.chatId) : null;
        if (stoppedTurnStored(ran, lastAsked, request.prompt)) {
          await refreshLineData();
          settleCopy(done.text);
          note(STOPPED_STORED);
          return;
        }
      }
      if (!done.saved || done.refused) setUndelivered({ nodeId: request.chatId, text: request.prompt });
      if (!done.saved) {
        patchReply({ content: done.text || done.error, error: done.error, streaming: false });
        setWorkspace((prev) => ({
          ...prev,
          conversations: putAwayUnsentCopy(prev.conversations, prev.workGraphOverlay, convId, request.chatId, done.text),
          ...(prev.workGraphOverlay && !prev.conversations.find((c) => c.id === convId)?.messages.some((m) => m.streaming && m.id !== replyId)
            ? { workGraphOverlay: unsentStepInOverlay(prev.workGraphOverlay, request.chatId, done.error) }
            : {}),
        }));
        clearStreamingReply(replyId);
        note(done.error);
        if (done.error !== STOPPED) notify(`${request.title || 'The turn'}: ${done.error}`);
        return;
      }
      if (done.refused) {
        note('Not delivered: the agent is out of turns.');
        notify("Not delivered: the agent is out of turns. Your message is back in that chat's box.");
      }
      if (!done.refused && !done.text.trim()) {
        note('The agent ended without an answer.');
        setUndelivered({ nodeId: request.chatId, text: request.prompt });
      }
      // The smaller chats this turn opened are run by the folder's runner after the turn: show them while they run.
      if (!done.refused) {
        const answer = done.text;
        await followFamily(request.chatId, (progress) => {
          const content = [answer.trimEnd(), ...familyLines(progress)].filter(Boolean).join('\n\n');
          setStreamingReply(replyId, content);
          patchReply({ content });
          void refreshLineData({ light: true }); // the smaller chats appear and change state while the runner works
        });
      }
      await refreshLineData();
      settleCopy(done.text);
      clearStreamingReply(replyId);
    },
    [notify, refreshLineData, setWorkspace, startRepoTurn]
  );

  const stopTurn = useCallback(
    async (chatId: string) => {
      if (stopRepoTurns(chatId)) return;
      const project = lineRef.current.projects.find((p) => hasChat({ available: true, projects: [p] }, chatId))?.project;
      if (!project) return;
      const error = await stopChatElsewhere(project, chatId);
      notify(error || 'Stopped, with the smaller chats it opened.');
      void refreshLineData({ light: true });
    },
    [notify, refreshLineData]
  );

  const handleDispatchWorkStep = useCallback(
    (params: DispatchWorkStep): string => {
      const now = new Date().toISOString();
      const convId = makeId('conv');
      const projectId = workspace.activeProjectId;
      const created: WorkspaceConversation = {
        id: convId,
        projectId,
        title: `[${params.repoId}] ${params.title}`,
        archived: false,
        createdAt: now,
        updatedAt: now,
        messages: [],
      };
      setWorkspace((prev) => ({
        ...prev,
        conversations: [created, ...prev.conversations],
      }));
      if (lineIsSample) {
        notify(ONLY_A_SAMPLE);
        return convId;
      }
      const { repoId, ...request } = params;
      void runStepTurn(convId, { ...request, project: repoId });
      return convId;
    },
    [lineIsSample, notify, runStepTurn, setWorkspace, workspace.activeProjectId]
  );

  const handleAnswerWorkStep = useCallback(
    (
      node: WorkNode,
      reply: string,
      lane?: {
        agent?: string;
        mode?: string;
        effort?: string;
        model?: string;
      }
    ): string => {
      const trimmed = reply.trim();
      const existingConv = node.conversationId
        ? workspace.conversations.find((c) => c.id === node.conversationId)
        : undefined;
      const targetConvId = existingConv?.id ?? handleEnsureConversationForWorkNode(node);
      if (!trimmed) return targetConvId;
      if (lineIsSample) {
        notify(ONLY_A_SAMPLE);
        return targetConvId;
      }
      void runStepTurn(targetConvId, {
        project: node.repoId,
        chatId: node.id,
        title: node.title,
        prompt: trimmed,
        beside: node.parentIds,
        ...(lane?.agent ? { agent: lane.agent as Parameters<typeof runStepTurn>[1]['agent'] } : {}),
        ...(lane?.mode ? { mode: lane.mode as Parameters<typeof runStepTurn>[1]['mode'] } : {}),
        ...(lane?.effort ? { effort: lane.effort as Parameters<typeof runStepTurn>[1]['effort'] } : {}),
        ...(lane?.model ? { model: lane.model } : {}),
      });
      return targetConvId;
    },
    [handleEnsureConversationForWorkNode, lineIsSample, notify, runStepTurn, workspace.conversations]
  );

  const handleChangeWorkGraphOverlay = useCallback(
    (nextOverlay: WorkGraphOverlay) => {
      setWorkspace((prev) =>
        prev.workGraphOverlay === nextOverlay
          ? prev
          : { ...prev, workGraphOverlay: { ...nextOverlay, updatedAt: new Date().toISOString() } }
      );
    },
    [setWorkspace]
  );

  const handleMutateArchiveState = useCallback(
    async (mutation: ArchiveStateMutation): Promise<{ transcript?: string } | undefined> => {
      // Optimistically update local archive state
      setArchiveState((prev) => applyArchiveMutationToState(prev, mutation));
      // Mirror into local overlay when backend archive API isn't live so offline/sample persists
      if (!archiveState.available) {
        setWorkspace((prev) => {
          const baseOverlay = prev.workGraphOverlay ?? createEmptyWorkGraphOverlay();
          const nextOverlay = applyArchiveMutationToOverlay(baseOverlay, mutation);
          return {
            ...prev,
            workGraphOverlay: { ...nextOverlay, updatedAt: new Date().toISOString() },
          };
        });
        return;
      }
      try {
        const res = await apiFetch('/api/rat/archive/state', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(mutation),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            ok?: boolean;
            items?: ArchiveStateData['items'];
            binnedIds?: string[];
            transcript?: string;
          };
          if (data.ok && data.items && Array.isArray(data.binnedIds)) {
            setArchiveState({
              available: true,
              items: data.items,
              binnedIds: data.binnedIds,
            });
          }
          return typeof data.transcript === 'string' ? { transcript: data.transcript } : {};
        }
      } catch {
        // Optimistic state stays applied; next refresh reconciles.
      }
      return undefined;
    },
    [archiveState.available, setWorkspace]
  );

  const handleRefreshUsageSync = useCallback(() => {
    void refreshUsage({ sync: true });
  }, [refreshUsage]);

  const handleRefreshLine = useCallback(
    (opts?: { light?: boolean }) => {
      void refreshLineData(opts);
    },
    [refreshLineData]
  );

  const handleOpenSettings = useCallback(() => {
    setSettingsOpen(true);
  }, []);

  const handleCloseSettings = useCallback(() => {
    setSettingsOpen(false);
  }, []);

  const handleToggleStubModeClick = useCallback(() => {
    void handleToggleStubMode();
  }, [handleToggleStubMode]);

  const handleImportWorkspaceFile = useCallback(
    (file: File) => {
      void persistence.importWorkspaceFromFile(file);
    },
    [persistence]
  );

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-[var(--bg)] text-[var(--ink)]">
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {backendOutdated && reachable && (
          <div role="status" className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-2 text-xs text-[var(--warning)]">
            <span>Desk and the running backend are different builds. Restart the RAT server after active chats finish.</span>
            <button type="button" className="rounded border border-[var(--border)] px-2 py-1 hover:bg-[var(--bg-hover)]" onClick={() => window.location.reload()}>Reload</button>
          </div>
        )}
        {!reachable && (
          <div
            role="status"
            data-testid="unreachable-line"
            className="shrink-0 border-b border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-1.5 text-[12.5px] text-[var(--warning)]"
          >
            Reconnecting to RAT… Sending is paused.
          </div>
        )}

        {/* Remote API token prompt when 401 is returned */}
        {authRequired && (
          <div
            role="status"
            data-testid="api-token-banner"
            className="shrink-0 border-b border-[var(--warning)]/40 bg-[var(--bg-subtle)] px-4 py-2.5 text-[12.5px] text-[var(--ink-secondary)]"
          >
            <form
              onSubmit={handleSaveApiToken}
              className="mx-auto flex max-w-[760px] flex-wrap items-center justify-between gap-2"
            >
              <span className="font-medium text-[var(--ink)]">
                Enter your RAT_API_TOKEN to connect this browser.
              </span>
              <div className="flex flex-1 items-center justify-end gap-2 sm:flex-initial">
                <input
                  type="password"
                  value={tokenDraft}
                  onChange={(e) => setTokenDraft(e.target.value)}
                  placeholder="Paste API token…"
                  aria-label="API token"
                  autoComplete="off"
                  data-testid="api-token-input"
                  className="h-8 min-w-0 flex-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[16px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)] sm:w-52 sm:flex-initial sm:text-[12.5px]"
                />
                <button
                  type="submit"
                  disabled={tokenDraft.trim().length === 0}
                  data-testid="api-token-submit"
                  className="h-8 shrink-0 rounded-[6px] bg-[var(--btn-primary)] px-3 text-[12.5px] font-medium text-[var(--btn-primary-ink)] enabled:hover:opacity-90 disabled:bg-[var(--bg-subtle)] disabled:text-[var(--muted)] cursor-pointer disabled:cursor-default"
                >
                  Connect
                </button>
              </div>
            </form>
          </div>
        )}

        {/* RAT core offline notice: one line with raw error behind Details */}
        {offlineReason && reachable && !authRequired && (
          <div
            role="status"
            data-testid="core-offline-banner"
            className="shrink-0 border-b border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-2 text-[12.5px] text-[var(--ink-secondary)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{lineIsSample ? 'Could not load projects.' : 'Could not refresh projects. Showing the last saved view.'}</span>
              <button type="button" disabled={lineLoading} onClick={() => handleRefreshLine()}
                className="text-[12.5px] font-medium text-[var(--accent)] hover:underline cursor-pointer">
                {lineLoading ? 'Retrying…' : 'Try again'}
              </button>
              {offlineReason && (
                <button
                  type="button"
                  onClick={() => setOfflineDetailsOpen((prev) => !prev)}
                  aria-expanded={offlineDetailsOpen}
                  data-testid="core-offline-details-toggle"
                  className="text-[12.5px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                >
                  {offlineDetailsOpen ? 'Hide details' : 'Details'}
                </button>
              )}
            </div>
            {offlineDetailsOpen && offlineReason && (
              <pre
                data-testid="core-offline-error"
                className="mt-2 overflow-x-auto rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2 font-mono text-[12.5px] text-[var(--ink-secondary)]"
              >
                {offlineReason}
              </pre>
            )}
          </div>
        )}

        {settingsOpen && (
          <main className="min-h-0 flex-1 overflow-hidden">
            <Suspense fallback={null}>
              <SettingsView
                onBack={handleCloseSettings}
                stubMode={stubMode}
                superviseMode={touch}
                keepAwakeEnabled={keepAwakeEnabled}
                wakeLockSupported={wakeLock.supported}
                onToggleKeepAwake={handleToggleKeepAwake}
                onToggleStubMode={handleToggleStubModeClick}
                onExportWorkspace={persistence.exportWorkspace}
                onImportWorkspace={handleImportWorkspaceFile}
              />
            </Suspense>
          </main>
        )}
        {lineIsSample && !showExamples ? (
          settingsOpen ? null : (
          <main
            role="status"
            data-testid="work-graph-first-load"
            className="flex min-w-0 flex-1 items-center justify-center bg-[var(--bg)] text-[14px] text-[var(--muted)]"
          >
            {authRequired || offlineReason || !reachable ? (
              <div className="max-w-sm space-y-3 px-6 text-center">
                <h1 className="font-editorial text-xl text-[var(--ink)]">
                  {authRequired ? 'Connect to RAT Desk' : 'Waiting for your projects'}
                </h1>
                <p>{authRequired ? 'Use the token above to open your projects.' :
                  'Check that RAT Desk is running on your computer. This view will reconnect automatically.'}</p>
                {!reachable && !authRequired && (
                  <button type="button" disabled={lineLoading} onClick={() => handleRefreshLine()}
                    className="mr-4 cursor-pointer text-[var(--accent)] hover:underline">
                    {lineLoading ? 'Retrying…' : 'Try again'}
                  </button>
                )}
                <button type="button" onClick={() => setShowExamples(true)}
                  className="cursor-pointer rounded-[7px] border border-[var(--border)] px-3 py-2 text-[var(--ink)] hover:bg-[var(--bg-hover)]">
                  Explore sample projects
                </button>
              </div>
            ) : 'Loading your repos…'}
          </main>
          )
        ) : (
          <div className={settingsOpen ? 'hidden' : 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'}>
          <WorkGraphWorkspace
            lineData={lineData}
            boardPayloads={boardPayloads}
            archiveState={archiveState}
            archiveEntries={archiveEntries}
            archiveLoadMore={loadMoreLabel(archivePaging, archiveEntries.length)}
            archiveLoadingMore={archiveLoadingMore}
            onLoadMoreArchive={loadMoreArchive}
            onMutateArchiveState={handleMutateArchiveState}
            conversations={graphConversations}
            projects={workspace.projects}
            usage={usage}
            undelivered={undelivered}
            turnNotes={turnNotes}
            onStopTurn={stopTurn}
            onRefreshUsage={handleRefreshUsageSync}
            savedOverlay={workspace.workGraphOverlay}
            onChangeOverlay={handleChangeWorkGraphOverlay}
            liveAvailable={!lineIsSample}
            stubMode={stubMode}
            reachable={reachable && !authRequired && !offlineReason}
            loading={lineLoading}
            onRefresh={handleRefreshLine}
            onDispatchWorkStep={handleDispatchWorkStep}
            onAnswerWorkStep={handleAnswerWorkStep}
            onSendNodeChat={handleAnswerWorkStep}
            onOpenSettings={handleOpenSettings}
          />
          </div>
        )}
      </div>

      {toast && (
        <div
          role="status"
          data-testid="toast-message"
          className="rat-safe-toast fixed z-70 rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-[12.5px] text-[var(--ink)] shadow-md"
        >
          {toast}
        </div>
      )}
    </div>
  );
}

export function App() {
  return (
    <ErrorBoundary scopeLabel="RAT">
      <RatApp />
    </ErrorBoundary>
  );
}

export default App;
