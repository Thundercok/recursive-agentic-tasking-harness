import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { apiFetch } from '../engine/apiToken';
import type { SmartNote } from '../types';
import { executeSlashCommandWithBridge } from '../engine/slashCommands';
import {
  deriveConversationTitle,
  makeId,
  type ConversationMessage,
  type MessageAttachment,
  type WorkspaceConversation,
  type WorkspaceProject,
  type WorkspaceSnapshot,
} from '../engine/workspaceStore';
import { requestUndoPatch, type RatCoreAgentName } from '../engine/ratCoreBridge';
import type { WorkspaceSyncState } from '../engine/workspaceSync';
import { checkSendCommandGuard } from '../engine/runsModel';
import { RAT_CORE_MODES, type RatCoreSessionMode, type UseRatCoreReturn } from './useRatCore';
import {
  DEFAULT_EXTERNAL_TOOLS,
  matchExternalToolSlashCommand,
  type ExternalToolId,
} from '../tools/registry';
import {
  buildChatStreamPayload,
  buildCoreRunExecutionTrace,
  buildCoreRunPrompt,
  cliVerification,
  computeRouteHint,
  consumeChatSseStream,
  describeStreamFailure,
  emptyReplyError,
  loadComposerDraft,
  saveComposerDraft,
  markReplyStopped,
  prepareTextAttachment,
  ATTACH_TEXT_LIMIT,
  readFileAsDataUrl,
  readIndexedDocuments,
  rewriteComposerPrefix,
  unsupportedImageReason,
} from './turnExecutionHelpers';

export { computeRouteHint };

const ALLOWED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

export type ActivityTab = 'health' | 'history';

export type RightDrawerState =
  | { kind: 'none' }
  | { kind: 'activity'; tab: ActivityTab }
  | { kind: 'inspector' }
  | { kind: 'tool'; toolId: ExternalToolId; initialQuery?: string }
  | { kind: 'manage-tools' }
  | { kind: 'debug-terminal' };

export interface UseTurnExecutionOptions {
  workspace: WorkspaceSnapshot;
  setWorkspace: Dispatch<SetStateAction<WorkspaceSnapshot>>;
  activeProject: WorkspaceProject | undefined;
  /** Draft scope key derived from the single selectedRunId source of truth (null/undefined on empty screen). */
  draftScopeId: string | undefined;
  notes: SmartNote[];
  enabledToolIds: ExternalToolId[];
  syncState: WorkspaceSyncState;
  ratCore: UseRatCoreReturn;
  raceMode: boolean;
  raceLanes: RatCoreAgentName[];
  serverModel: string;
  bypassDietNextTurn?: boolean;
  onResetBypassDiet?: () => void;
  setExpanded: (next: boolean | ((v: boolean) => boolean)) => void;
  setDrawer: Dispatch<SetStateAction<RightDrawerState>>;
  handleCreateNote: (title: string, content: string, tags?: string[]) => void;
  notify: (msg: string) => void;
}

export interface SendMessageOptions {
  /** Explicit target conversation id (never read from a stale closure). */
  targetConversationId: string;
  /** Optional explicit history snapshot (e.g. [] for a newly created chat before React commits). */
  conversationMessages?: ConversationMessage[];
  /** Override text to send (if omitted, reads current composerText). */
  overrideInput?: string;
  /** Whether to clear the composer draft once accepted (defaults to true when sending from input). */
  clearDraftOnAccept?: boolean;
  mode?: RatCoreSessionMode;
  attachments?: MessageAttachment[];
}

export function useTurnExecution(opts: UseTurnExecutionOptions) {
  const {
    workspace,
    setWorkspace,
    activeProject,
    draftScopeId,
    notes,
    enabledToolIds,
    syncState,
    ratCore,
    raceMode,
    raceLanes,
    serverModel,
    bypassDietNextTurn = false,
    onResetBypassDiet,
    setExpanded,
    setDrawer,
    handleCreateNote,
    notify,
  } = opts;

  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;

  const draftStorage = () => (typeof window !== 'undefined' ? window.localStorage : null);
  const [composerText, setComposerText] = useState(() => loadComposerDraft(draftStorage(), draftScopeId));
  // Each chat / view keeps its own draft across switches and reloads.
  const draftOwnerRef = useRef(draftScopeId);
  useEffect(() => {
    if (draftOwnerRef.current !== draftScopeId) return;
    saveComposerDraft(draftStorage(), draftScopeId, composerText);
  }, [composerText, draftScopeId]);
  useEffect(() => {
    if (draftOwnerRef.current === draftScopeId) return;
    draftOwnerRef.current = draftScopeId;
    setComposerText(loadComposerDraft(draftStorage(), draftScopeId));
  }, [draftScopeId]);

  const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
  const [isBusy, setIsBusy] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [runningConversationId, setRunningConversationId] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const typoWarnedRef = useRef<string | null>(null);

  const appendMessageToConversation = useCallback(
    (conversationId: string, message: ConversationMessage, maybeDeriveTitleFrom?: string) => {
      setWorkspace((prev) => ({
        ...prev,
        conversations: prev.conversations.map((c) => {
          if (c.id !== conversationId) return c;
          const isDefaultTitle = c.title === 'New session' || c.title === 'New conversation';
          const nextTitle =
            maybeDeriveTitleFrom && (isDefaultTitle || c.messages.length === 0)
              ? deriveConversationTitle(maybeDeriveTitleFrom)
              : c.title;
          return {
            ...c,
            title: nextTitle,
            updatedAt: new Date().toISOString(),
            messages: [...c.messages, message],
          };
        }),
      }));
    },
    [setWorkspace]
  );

  const updateMessageInConversation = useCallback(
    (
      conversationId: string,
      messageId: string,
      updater: (msg: ConversationMessage) => ConversationMessage
    ) => {
      setWorkspace((prev) => ({
        ...prev,
        conversations: prev.conversations.map((c) => {
          if (c.id !== conversationId) return c;
          return {
            ...c,
            updatedAt: new Date().toISOString(),
            messages: c.messages.map((m) => (m.id === messageId ? updater(m) : m)),
          };
        }),
      }));
    },
    [setWorkspace]
  );

  const handleAttachFiles = useCallback(
    async (fileList: FileList) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;

      for (const file of files) {
        if (ALLOWED_IMAGE_MIME.has(file.type)) {
          try {
            const dataUrl = await readFileAsDataUrl(file);
            const commaIdx = dataUrl.indexOf(',');
            const base64Data = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
            setAttachments((prev) => [
              ...prev,
              {
                id: makeId('att'),
                kind: 'image',
                name: file.name,
                mimeType: file.type,
                sizeBytes: file.size,
                previewDataUrl: dataUrl,
                base64Data,
              },
            ]);
          } catch {
            notify(`Could not attach ${file.name}`);
          }
          continue;
        }

        const imageProblem = unsupportedImageReason(file);
        if (imageProblem) {
          notify(imageProblem);
          continue;
        }

        if (file.name.toLowerCase().endsWith('.pdf')) {
          if (enabledToolIds.includes('documents')) {
            setExpanded(true);
            setDrawer({ kind: 'tool', toolId: 'documents' });
            notify('Opened Documents & PDF tool to index PDF.');
          } else {
            notify('Enable the Documents & PDF external tool to index PDFs.');
          }
          continue;
        }

        try {
          const prepared = prepareTextAttachment(await file.text(), file.name);
          if (!prepared.ok) {
            notify(prepared.reason);
            continue;
          }
          if (prepared.truncated) {
            notify(
              `${file.name} is long: only the first ${ATTACH_TEXT_LIMIT.toLocaleString('en-US')} characters are attached.`
            );
          }
          setAttachments((prev) => [
            ...prev,
            {
              id: makeId('att'),
              kind: 'document',
              name: file.name,
              mimeType: file.type || 'text/plain',
              sizeBytes: file.size,
              textExcerpt: prepared.excerpt,
            },
          ]);
        } catch {
          notify(`Could not read ${file.name}`);
        }
      }
    },
    [enabledToolIds, notify, setDrawer, setExpanded]
  );

  const handleCheckUndoPatch = useCallback(
    async (conversationId: string, messageId: string, patch: string) => {
      const targetConv = workspaceRef.current.conversations.find((c) => c.id === conversationId);
      const targetMsg = targetConv?.messages.find((m) => m.id === messageId);
      const taskId = targetMsg?.execution?.taskId ?? targetMsg?.coreRun?.winner?.task_id;
      updateMessageInConversation(conversationId, messageId, (m) => ({
        ...m,
        undoState: { status: 'checking', message: 'Checking if undo can apply cleanly…' },
      }));
      const res = await requestUndoPatch(patch, false, taskId);
      updateMessageInConversation(conversationId, messageId, (m) => ({
        ...m,
        undoState: {
          status: res.ok ? 'confirm' : 'conflict',
          message: res.message || (res.ok ? 'Ready to undo.' : 'Undo cannot apply cleanly.'),
        },
      }));
    },
    [updateMessageInConversation]
  );

  const handleApplyUndoPatch = useCallback(
    async (conversationId: string, messageId: string, patch: string) => {
      const targetConv = workspaceRef.current.conversations.find((c) => c.id === conversationId);
      const targetMsg = targetConv?.messages.find((m) => m.id === messageId);
      const taskId = targetMsg?.execution?.taskId ?? targetMsg?.coreRun?.winner?.task_id;
      updateMessageInConversation(conversationId, messageId, (m) => ({
        ...m,
        undoState: { status: 'checking', message: 'Reverting change…' },
      }));
      const res = await requestUndoPatch(patch, true, taskId);
      updateMessageInConversation(conversationId, messageId, (m) => ({
        ...m,
        undoState: {
          status: res.ok ? 'reverted' : 'conflict',
          message: res.message || (res.ok ? 'Change reverted.' : 'Could not revert change.'),
        },
      }));
      if (res.ok) notify('Change reverted.');
    },
    [notify, updateMessageInConversation]
  );

  const handleCancelUndoPatch = useCallback(
    (conversationId: string, messageId: string) => {
      updateMessageInConversation(conversationId, messageId, (m) => ({
        ...m,
        undoState: undefined,
      }));
    },
    [updateMessageInConversation]
  );

  const handleRunHandoff = useCallback(
    async (targetConversationId: string) => {
      setExpanded(true);
      const res = await ratCore.runHandoff();
      const content = res.ok
        ? `### Context handoff complete\n\n- Tokens: **${res.tokens_before.toLocaleString()} → ${res.tokens_after.toLocaleString()}**\n- Engine: \`${res.used_ollama ? 'local Ollama (0 cloud quota)' : 'deterministic ledger'}\`\n\n${res.summary || ''}`
        : `Context handoff could not run: ${res.reason ?? 'rat unavailable'}.`;
      appendMessageToConversation(targetConversationId, {
        id: makeId('msg'),
        role: 'assistant',
        content,
        createdAt: new Date().toISOString(),
        execution: {
          stage: res.ok ? 'completed' : 'failed',
          routeKind: 'agent',
          agent: res.used_ollama ? 'ollama' : 'rat',
          routeReason: '/handoff context compression',
          escalated: false,
          processStatus: res.ok ? 'ok' : 'error',
          exitCode: res.ok ? 0 : 1,
          verification: {
            status: res.ok ? 'verified' : 'unverified',
            label: res.ok ? 'handoff complete' : 'handoff failed',
          },
          steps: [
            {
              id: 'handoff',
              label: 'Compress session context',
              status: res.ok ? 'done' : 'missed',
            },
          ],
        },
      });
    },
    [appendMessageToConversation, ratCore, setExpanded]
  );

  const handleRunTrim = useCallback(
    async (targetConversationId: string) => {
      setExpanded(true);
      const res = await ratCore.runTrim();
      const content = res.ok
        ? res.saved > 0
          ? `### Session trimmed (0 quota)\n\nDropped **${res.saved.toLocaleString()}** tokens (${res.tokens_before.toLocaleString()} → ${res.tokens_after.toLocaleString()}).`
          : `Session already clean (${res.tokens_after.toLocaleString()} tokens).`
        : `Could not trim session: ${res.reason ?? 'rat unavailable'}.`;
      appendMessageToConversation(targetConversationId, {
        id: makeId('msg'),
        role: 'assistant',
        content,
        createdAt: new Date().toISOString(),
        execution: {
          stage: res.ok ? 'completed' : 'failed',
          routeKind: 'agent',
          agent: 'rat',
          routeReason: '/trim session cleanup',
          escalated: false,
          processStatus: res.ok ? 'ok' : 'error',
          exitCode: res.ok ? 0 : 1,
          verification: {
            status: res.ok ? 'verified' : 'unverified',
            label: res.ok ? 'trimmed' : 'trim failed',
          },
          steps: [
            {
              id: 'trim',
              label: 'Trim session history',
              status: res.ok ? 'done' : 'missed',
            },
          ],
        },
      });
    },
    [appendMessageToConversation, ratCore, setExpanded]
  );

  const handleStopStreaming = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsStreaming(false);
    setIsBusy(false);
    setRunningConversationId(null);
  }, []);

  /**
   * Pre-validates input before creating a conversation or clearing the input.
   * Returns true if valid to proceed, false if refused (keeping input text).
   */
  const validateInputBeforeSend = useCallback(
    (overrideInput?: string, overrideAttachments?: MessageAttachment[]): boolean => {
      const rawInput = rewriteComposerPrefix((overrideInput ?? composerText).trim());
      const pendingAttachments = overrideAttachments ?? (overrideInput !== undefined ? [] : attachments);
      if (!rawInput && pendingAttachments.length === 0) return false;
      if (isBusy) return false;

      const guard = checkSendCommandGuard({
        rawInput,
        attachments: pendingAttachments,
        enabledToolIds,
        raceMode,
        pinnedLane: ratCore.pinnedLane,
        typoWarned: typoWarnedRef.current,
      });
      if (guard.kind === 'refused') {
        typoWarnedRef.current = guard.nextTypoWarned;
        notify(guard.message);
        return false;
      }
      typoWarnedRef.current = null;
      return true;
    },
    [attachments, composerText, enabledToolIds, isBusy, notify, raceMode, ratCore.pinnedLane]
  );

  const handleSendMessage = useCallback(
    async (sendOpts: SendMessageOptions): Promise<boolean> => {
      const rawInput = rewriteComposerPrefix((sendOpts.overrideInput ?? composerText).trim());
      const pendingAttachments =
        sendOpts.attachments ?? (sendOpts.overrideInput !== undefined ? [] : attachments);
      const turnMode = sendOpts.mode ?? ratCore.sessionMode;
      const shouldClearDraft = sendOpts.clearDraftOnAccept !== false;

      if (!rawInput && pendingAttachments.length === 0) return false;
      if (!sendOpts.targetConversationId || isBusy) return false;

      const guard = checkSendCommandGuard({
        rawInput,
        attachments: pendingAttachments,
        enabledToolIds,
        raceMode,
        pinnedLane: ratCore.pinnedLane,
        typoWarned: typoWarnedRef.current,
      });
      if (guard.kind === 'refused') {
        typoWarnedRef.current = guard.nextTypoWarned;
        notify(guard.message);
        return false;
      }
      typoWarnedRef.current = null;

      setExpanded(true);

      const convId = sendOpts.targetConversationId;
      if (shouldClearDraft) {
        // Clear current composer state and saved draft keys for both the previous scope and target chat.
        saveComposerDraft(draftStorage(), draftOwnerRef.current, '');
        saveComposerDraft(draftStorage(), convId, '');
        saveComposerDraft(draftStorage(), `chat:${convId}`, '');
        setComposerText('');
        setAttachments([]);
      }

      const keepStagedFiles = () => {
        if (pendingAttachments.length > 0) {
          setAttachments((prev) => [
            ...pendingAttachments,
            ...prev.filter((a) => !pendingAttachments.includes(a)),
          ]);
        }
      };

      // 1. Inline mode switches (/build, /plan, /architect, /ask [optional prompt])
      const modeMatch = rawInput.match(/^\/(build|plan|architect|ask)(?:\s+([\s\S]+))?$/i);
      if (modeMatch) {
        const nextMode = modeMatch[1].toLowerCase() as RatCoreSessionMode;
        const remainder = (modeMatch[2] ?? '').trim();
        if (RAT_CORE_MODES.includes(nextMode)) {
          ratCore.setSessionMode(nextMode);
          if (!remainder) {
            keepStagedFiles();
            notify(`Switched mode to ${nextMode}.`);
            return true;
          }
          return handleSendMessage({
            targetConversationId: convId,
            conversationMessages: sendOpts.conversationMessages,
            overrideInput: remainder,
            clearDraftOnAccept: false,
            mode: nextMode,
            attachments: pendingAttachments,
          });
        }
      }

      // 2. Quick core commands (/handoff, /trim)
      if (/^\/(?:handoff|trim)\b/i.test(rawInput)) keepStagedFiles();
      if (/^\/handoff\b/i.test(rawInput)) {
        void handleRunHandoff(convId);
        return true;
      }
      if (/^\/trim\b/i.test(rawInput)) {
        void handleRunTrim(convId);
        return true;
      }

      // 3. Enabled External Tool slash commands
      const toolMatch = matchExternalToolSlashCommand(
        rawInput,
        DEFAULT_EXTERNAL_TOOLS,
        enabledToolIds
      );
      if (toolMatch) {
        keepStagedFiles();
        if (toolMatch.toolId === 'notes' && toolMatch.command === '/note' && toolMatch.arg) {
          handleCreateNote(deriveConversationTitle(toolMatch.arg), toolMatch.arg, ['Quick note']);
          notify('Saved note to Notes tool.');
          setDrawer({ kind: 'tool', toolId: 'notes' });
          return true;
        }
        setDrawer({
          kind: 'tool',
          toolId: toolMatch.toolId,
          initialQuery: toolMatch.arg || undefined,
        });
        return true;
      }

      // 3b. Single-turn /raw <prompt> bypass
      const rawPrefixMatch = rawInput.match(/^\/raw(?:\s+([\s\S]+))?$/i);
      let effectiveInput = rawInput;
      let isSlashRaw = false;
      if (rawPrefixMatch) {
        effectiveInput = (rawPrefixMatch[1] ?? '').trim();
        isSlashRaw = true;
      }
      const effBypassDiet = Boolean(bypassDietNextTurn) || isSlashRaw;
      if (bypassDietNextTurn) {
        onResetBypassDiet?.();
      }

      // Read conversation history explicitly for convId (never from a stale closure)
      const latestConv: WorkspaceConversation | undefined =
        workspaceRef.current.conversations.find((c) => c.id === convId);
      const previousMessages = sendOpts.conversationMessages ?? latestConv?.messages ?? [];

      // 4. Append user message to target conversation
      const userMsg: ConversationMessage = {
        id: makeId('msg'),
        role: 'user',
        content: rawInput || 'Attached files',
        createdAt: new Date().toISOString(),
        attachments: pendingAttachments.length > 0 ? pendingAttachments : undefined,
      };
      appendMessageToConversation(convId, userMsg, rawInput || pendingAttachments[0]?.name);

      // 5. /rat (or /p) local CLI bridge commands
      if (/^\/(?:rat|p)\b/i.test(effectiveInput)) {
        setIsBusy(true);
        setRunningConversationId(convId);
        try {
          const indexedDocs = readIndexedDocuments();
          const latestSnap = workspaceRef.current;
          const cliResult = await executeSlashCommandWithBridge(
            effectiveInput,
            indexedDocs,
            notes,
            globalThis.fetch,
            {
              projectCount: latestSnap.projects.length,
              threadCount: latestSnap.conversations.filter((c) => !c.archived).length,
              activeRoute:
                ratCore.pinnedLane !== 'auto'
                  ? ratCore.pinnedLane
                  : ratCore.status?.route?.agent || 'auto',
              storageMode: syncState,
            }
          );
          const exitCode = cliResult.exitCode ?? 0;
          appendMessageToConversation(convId, {
            id: makeId('msg'),
            role: 'assistant',
            content: cliResult.summary || cliResult.title,
            createdAt: new Date().toISOString(),
            commandSpec: cliResult,
            execution: {
              stage: exitCode === 0 ? 'completed' : 'failed',
              routeKind: 'tools',
              agent: cliResult.source === 'python-cli' ? 'rat-cli' : 'local-cli',
              routeReason: 'Local CLI command bridge',
              escalated: false,
              processStatus: exitCode === 0 ? 'ok' : exitCode === 3 ? 'refused' : 'error',
              exitCode,
              commands: [
                {
                  command: effectiveInput,
                  exitCode,
                  latencyMs: cliResult.latencyMs,
                  transport: cliResult.source,
                },
              ],
              verification: cliVerification(cliResult),
              steps: [
                {
                  id: 'cli',
                  label: effectiveInput,
                  status: exitCode === 0 ? 'done' : 'missed',
                },
              ],
            },
          });
        } finally {
          setIsBusy(false);
          setRunningConversationId(null);
        }
        return true;
      }

      // 6. Parallel multi-agent --race OR rat execution
      const isSlashRace = /^\/race\b/i.test(effectiveInput);
      const effectivePrompt = isSlashRace
        ? effectiveInput.replace(/^\/race\s*/i, '').trim()
        : effectiveInput;
      const shouldRunRace = isSlashRace || raceMode;
      const hasImages = pendingAttachments.some((a) => a.kind === 'image');

      if (shouldRunRace || (!hasImages && ratCore.pinnedLane !== 'auto')) {
        if (!effectivePrompt) {
          notify('Add a prompt after /race.');
          return false;
        }
        if (shouldRunRace && hasImages) {
          notify('Races accept text only: the attached images were not sent.');
        }
        setIsBusy(true);
        setIsStreaming(true);
        setRunningConversationId(convId);
        const controller = new AbortController();
        abortControllerRef.current = controller;

        try {
          const runRes = await ratCore.runCoreTask({
            prompt: buildCoreRunPrompt(effectivePrompt, pendingAttachments),
            agent: shouldRunRace ? undefined : ratCore.pinnedLane,
            raceAgents: shouldRunRace ? raceLanes : undefined,
            mode: turnMode,
            model: ratCore.selectedModel !== 'default' ? ratCore.selectedModel : undefined,
            effort: ratCore.effort,
            bypassDiet: effBypassDiet,
            signal: controller.signal,
          });

          const { answer, trace } = buildCoreRunExecutionTrace({
            runRes,
            shouldRunRace,
            raceLanes,
            pinnedLane: ratCore.pinnedLane,
            sessionMode: turnMode,
          });

          if (controller.signal.aborted && !runRes.ok) {
            appendMessageToConversation(
              convId,
              markReplyStopped({
                id: makeId('msg'),
                role: 'assistant',
                content: 'Run stopped.',
                createdAt: new Date().toISOString(),
                execution: {
                  ...trace,
                  exitCode: undefined,
                  steps: trace.steps.map((st) => ({ ...st, status: 'running' as const })),
                },
              })
            );
            return true;
          }
          appendMessageToConversation(convId, {
            id: makeId('msg'),
            role: 'assistant',
            content: answer,
            createdAt: new Date().toISOString(),
            execution: trace,
            coreRun: runRes.ok ? runRes : undefined,
            error: runRes.ok ? undefined : runRes.reason,
          });
        } finally {
          abortControllerRef.current = null;
          setIsStreaming(false);
          setIsBusy(false);
          setRunningConversationId(null);
        }
        return true;
      }

      // 7. Standard streaming chat turn via /api/chat/stream
      const assistantId = makeId('msg');
      const startedAt = Date.now();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setIsBusy(true);
      setIsStreaming(true);
      setRunningConversationId(convId);

      appendMessageToConversation(convId, {
        id: assistantId,
        role: 'assistant',
        content: '',
        createdAt: new Date().toISOString(),
        streaming: true,
        execution: {
          stage: 'executing',
          routeKind: 'chat',
          agent: serverModel,
          routeReason: `${turnMode} mode · streaming`,
          escalated: false,
          processStatus: 'running',
          verification: { status: 'unverified', label: 'streaming' },
          steps: [{ id: 'stream', label: 'Streaming response', status: 'running' }],
        },
      });

      const { messages: historyMessages, images: imagePayload } = buildChatStreamPayload({
        previousMessages,
        rawInput: effectiveInput,
        attachments: pendingAttachments,
      });

      try {
        const resp = await apiFetch('/api/chat/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: historyMessages,
            images: imagePayload,
            mode: turnMode,
            projectName: activeProject?.name,
            bypassDiet: effBypassDiet,
          }),
          signal: controller.signal,
        });

        if (!resp.ok || !resp.body) {
          const errPayload = await resp.json().catch(() => null);
          const errMsg =
            (errPayload && typeof errPayload.error === 'string' && errPayload.error) ||
            `Stream request failed (${resp.status})`;
          updateMessageInConversation(convId, assistantId, (m) => ({
            ...m,
            content: errMsg,
            error: errMsg,
            streaming: false,
            execution: m.execution ? { ...m.execution, stage: 'failed', processStatus: 'error' } : undefined,
          }));
          return true;
        }

        const streamResult = await consumeChatSseStream(resp.body, serverModel, {
          onDelta: (accumulated) => {
            updateMessageInConversation(convId, assistantId, (m) => ({
              ...m,
              content: accumulated,
            }));
          },
          onError: (errMsg, accumulated) => {
            updateMessageInConversation(convId, assistantId, (m) => ({
              ...m,
              content: accumulated || errMsg,
              error: errMsg,
              streaming: false,
              execution: m.execution ? { ...m.execution, stage: 'failed', processStatus: 'error' } : undefined,
            }));
          },
        });

        const seconds = Number(((Date.now() - startedAt) / 1000).toFixed(2));
        updateMessageInConversation(convId, assistantId, (msg) => {
          const emptyError = emptyReplyError(streamResult.accumulated || msg.content, msg.error);
          const m = emptyError ? { ...msg, error: emptyError } : msg;
          return {
            ...m,
            content: streamResult.accumulated || m.content || emptyError || '',
            streaming: false,
            execution: {
              stage: m.error ? 'failed' : 'completed',
              routeKind: 'chat',
              agent: streamResult.finalModel,
              routeReason: effBypassDiet ? `${turnMode} mode · raw` : `${turnMode} mode`,
              escalated: false,
              processStatus: m.error ? 'error' : 'ok',
              seconds,
              tokens: streamResult.finalTokens,
              verification: {
                status: m.error ? 'unverified' : 'low',
                label: m.error ? 'error' : 'streamed',
              },
              steps: [
                {
                  id: 'stream',
                  label: 'Streamed reply',
                  status: m.error ? 'missed' : 'done',
                },
              ],
            },
          };
        });
      } catch (err) {
        const { aborted, message: errMsg } = describeStreamFailure(err);
        updateMessageInConversation(convId, assistantId, (m) =>
          aborted
            ? markReplyStopped(m)
            : {
                ...m,
                content: m.content || errMsg,
                error: errMsg,
                streaming: false,
                execution: m.execution
                  ? { ...m.execution, stage: 'failed', processStatus: 'error' }
                  : undefined,
              }
        );
      } finally {
        abortControllerRef.current = null;
        setIsStreaming(false);
        setIsBusy(false);
        setRunningConversationId(null);
      }
      return true;
    },
    [
      activeProject?.name,
      appendMessageToConversation,
      attachments,
      bypassDietNextTurn,
      composerText,
      enabledToolIds,
      handleCreateNote,
      handleRunHandoff,
      handleRunTrim,
      isBusy,
      notes,
      notify,
      onResetBypassDiet,
      raceLanes,
      raceMode,
      ratCore,
      serverModel,
      setDrawer,
      setExpanded,
      syncState,
      updateMessageInConversation,
    ]
  );

  return {
    composerText,
    setComposerText,
    attachments,
    setAttachments,
    isBusy,
    isStreaming,
    runningConversationId,
    validateInputBeforeSend,
    handleAttachFiles,
    handleCheckUndoPatch,
    handleApplyUndoPatch,
    handleCancelUndoPatch,
    handleRunHandoff,
    handleRunTrim,
    handleStopStreaming,
    handleSendMessage,
  };
}
