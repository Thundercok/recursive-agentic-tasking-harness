import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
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
  coreRunPromptProblem,
  checkSlashCommand,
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

const CORE_COMMANDS = [
  '/build', '/plan', '/architect', '/ask', '/raw', '/race', '/trim', '/handoff', '/vitals', '/history', '/evolve',
  '/rat', '/p',
];

const ALLOWED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

export type ActivityTab = 'health' | 'history' | 'evolve';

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
  activeConversation: WorkspaceConversation | undefined;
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

export function useTurnExecution(opts: UseTurnExecutionOptions) {
  const {
    workspace,
    setWorkspace,
    activeProject,
    activeConversation,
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

  const draftConvId = activeConversation?.id;
  const draftStorage = () => (typeof window !== 'undefined' ? window.localStorage : null);
  const [composerText, setComposerText] = useState(() => loadComposerDraft(draftStorage(), draftConvId));
  // The draft belongs to one thread: keep it across reloads and give each thread its own.
  const draftOwnerRef = useRef(draftConvId);
  useEffect(() => {
    // Runs before the load below, so on a switch the old thread's text is not saved under the new id.
    if (draftOwnerRef.current !== draftConvId) return;
    saveComposerDraft(draftStorage(), draftConvId, composerText);
  }, [composerText, draftConvId]);
  useEffect(() => {
    if (draftOwnerRef.current === draftConvId) return;
    draftOwnerRef.current = draftConvId;
    setComposerText(loadComposerDraft(draftStorage(), draftConvId));
  }, [draftConvId]);
  const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
  const [isBusy, setIsBusy] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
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
            notify(`${file.name} is long: only the first ${ATTACH_TEXT_LIMIT.toLocaleString('en-US')} characters are attached.`);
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
    async (messageId: string, patch: string) => {
      if (!activeConversation) return;
      const convId = activeConversation.id;
      updateMessageInConversation(convId, messageId, (m) => ({
        ...m,
        undoState: { status: 'checking', message: 'Dry-running git apply --reverse…' },
      }));
      const taskId = activeConversation.messages.find((m) => m.id === messageId)?.execution?.taskId;
      const res = await requestUndoPatch(patch, false, taskId);
      updateMessageInConversation(convId, messageId, (m) => ({
        ...m,
        undoState: {
          status: res.ok ? 'confirm' : 'conflict',
          message: res.message || 'Dry-run complete.',
        },
      }));
    },
    [activeConversation, updateMessageInConversation]
  );

  const handleApplyUndoPatch = useCallback(
    async (messageId: string, patch: string) => {
      if (!activeConversation) return;
      const convId = activeConversation.id;
      updateMessageInConversation(convId, messageId, (m) => ({
        ...m,
        undoState: { status: 'checking', message: 'Reverting patch…' },
      }));
      const taskId = activeConversation.messages.find((m) => m.id === messageId)?.execution?.taskId;
      const res = await requestUndoPatch(patch, true, taskId);
      updateMessageInConversation(convId, messageId, (m) => ({
        ...m,
        undoState: {
          status: res.ok ? 'reverted' : 'conflict',
          message: res.message || 'Patch revert finished.',
        },
      }));
      if (res.ok) notify('Patch reverted cleanly.');
    },
    [activeConversation, notify, updateMessageInConversation]
  );

  const handleRunHandoff = useCallback(async () => {
    if (!activeConversation) return;
    setExpanded(true);
    const convId = activeConversation.id;
    const res = await ratCore.runHandoff();
    const content = res.ok
      ? `### Context handoff complete\n\n- Tokens: **${res.tokens_before.toLocaleString()} → ${res.tokens_after.toLocaleString()}**\n- Engine: \`${res.used_ollama ? 'local Ollama (0 cloud quota)' : 'deterministic ledger'}\`\n\n${res.summary || ''}`
      : `Context handoff could not run: ${res.reason ?? 'rat unavailable'}.`;
    appendMessageToConversation(convId, {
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
  }, [activeConversation, appendMessageToConversation, ratCore, setExpanded]);

  const handleRunTrim = useCallback(async () => {
    if (!activeConversation) return;
    setExpanded(true);
    const convId = activeConversation.id;
    const res = await ratCore.runTrim();
    const content = res.ok
      ? res.saved > 0
        ? `### Session trimmed (0 quota)\n\nDropped **${res.saved.toLocaleString()}** hidden sludge tokens (${res.tokens_before.toLocaleString()} → ${res.tokens_after.toLocaleString()}).`
        : `Session already clean — no removable tool sludge found (${res.tokens_after.toLocaleString()} tokens).`
      : `Could not trim session: ${res.reason ?? 'rat unavailable'}.`;
    appendMessageToConversation(convId, {
      id: makeId('msg'),
      role: 'assistant',
      content,
      createdAt: new Date().toISOString(),
      execution: {
        stage: res.ok ? 'completed' : 'failed',
        routeKind: 'agent',
        agent: 'rat',
        routeReason: '/trim in-place token diet',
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
            label: 'Trim tool sludge in-place',
            status: res.ok ? 'done' : 'missed',
          },
        ],
      },
    });
  }, [activeConversation, appendMessageToConversation, ratCore, setExpanded]);

  const handleStopStreaming = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsStreaming(false);
    setIsBusy(false);
  }, []);

  const handleSendMessage = useCallback(
    async (
      overrideInput?: string,
      overrides?: { mode?: RatCoreSessionMode; attachments?: MessageAttachment[] }
    ): Promise<void> => {
      const rawInput = rewriteComposerPrefix((overrideInput ?? composerText).trim());
      const pendingAttachments = overrides?.attachments ?? (overrideInput ? [] : attachments);
      // `/plan <prompt>` switches mode and runs the prompt in the same call, before the new mode reaches state.
      const turnMode = overrides?.mode ?? ratCore.sessionMode;
      if (!rawInput && pendingAttachments.length === 0) return;
      if (!activeConversation || isBusy) return;

      // A mistyped or disabled command keeps the draft instead of being sent to the agent as a prompt.
      const toolCommands = DEFAULT_EXTERNAL_TOOLS.flatMap((t) => t.slashCommands.map((c) => c.cmd.trim()));
      const enabledCommands = DEFAULT_EXTERNAL_TOOLS.filter((t) => enabledToolIds.includes(t.id)).flatMap((t) =>
        t.slashCommands.map((c) => c.cmd.trim())
      );
      const slashCheck = checkSlashCommand(
        rawInput,
        [...CORE_COMMANDS, ...enabledCommands],
        toolCommands.filter((c) => !enabledCommands.includes(c)),
        typoWarnedRef.current
      );
      if (slashCheck?.kind === 'typo') {
        typoWarnedRef.current = rawInput;
        notify(
          `Unknown command ${rawInput.split(/\s/)[0]}. Did you mean ${slashCheck.suggestion}? Press Enter again to send it as a message.`
        );
        return;
      }
      typoWarnedRef.current = null;
      if (slashCheck?.kind === 'disabled') {
        notify(`${slashCheck.command} belongs to a tool that is turned off. Enable it in Manage tools.`);
        return;
      }
      if (/^\/race\s*$/i.test(rawInput)) {
        notify('Add a prompt after /race.');
        return;
      }

      // Files with no prompt for a pinned lane or a race: say so while the draft and the files are still there.
      const coreProblem = coreRunPromptProblem({
        rawInput,
        attachments: pendingAttachments,
        raceMode,
        pinnedLane: ratCore.pinnedLane,
      });
      if (coreProblem) {
        notify(coreProblem);
        return;
      }

      setExpanded(true);

      const convId = activeConversation.id;
      if (!overrideInput) {
        setComposerText('');
        setAttachments([]);
      }
      // Commands that do not send a prompt hand the staged files back to the composer.
      const keepStagedFiles = () => {
        if (pendingAttachments.length > 0) {
          setAttachments((prev) => [...pendingAttachments, ...prev.filter((a) => !pendingAttachments.includes(a))]);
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
            return;
          }
          void handleSendMessage(remainder, { mode: nextMode, attachments: pendingAttachments });
          return;
        }
      }

      // 2. Quick core drawer & recovery commands
      if (/^\/(?:handoff|trim|vitals|history|evolve)\b/i.test(rawInput)) keepStagedFiles();
      if (/^\/handoff\b/i.test(rawInput)) {
        void handleRunHandoff();
        return;
      }
      if (/^\/trim\b/i.test(rawInput)) {
        void handleRunTrim();
        return;
      }
      if (/^\/vitals\b/i.test(rawInput)) {
        setDrawer({ kind: 'activity', tab: 'health' });
        void ratCore.refreshStatusAndVitals();
        return;
      }
      if (/^\/history\b/i.test(rawInput)) {
        setDrawer({ kind: 'activity', tab: 'history' });
        void ratCore.refreshHistory();
        return;
      }
      if (/^\/evolve\b/i.test(rawInput)) {
        setDrawer({ kind: 'activity', tab: 'evolve' });
        void ratCore.refreshEvolve();
        return;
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
          return;
        }
        setDrawer({
          kind: 'tool',
          toolId: toolMatch.toolId,
          initialQuery: toolMatch.arg || undefined,
        });
        return;
      }

      // 3b. Single-turn /raw <prompt> bypass
      const rawPrefixMatch = rawInput.match(/^\/raw(?:\s+([\s\S]+))?$/i);
      let effectiveInput = rawInput;
      let isSlashRaw = false;
      if (rawPrefixMatch) {
        const remainder = (rawPrefixMatch[1] ?? '').trim();
        if (!remainder && pendingAttachments.length === 0) {
          notify('Add a prompt after /raw or click Raw in the composer to bypass token diet.');
          return;
        }
        effectiveInput = remainder;
        isSlashRaw = true;
      }
      const effBypassDiet = Boolean(bypassDietNextTurn) || isSlashRaw;
      if (bypassDietNextTurn) {
        onResetBypassDiet?.();
      }

      // 4. Append user message to active thread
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
        try {
          const indexedDocs = readIndexedDocuments();
          const cliResult = await executeSlashCommandWithBridge(
            effectiveInput,
            indexedDocs,
            notes,
            globalThis.fetch,
            {
              projectCount: workspace.projects.length,
              threadCount: workspace.conversations.filter((c) => !c.archived).length,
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
        }
        return;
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
          return;
        }
        if (shouldRunRace && hasImages) notify('Race lanes get text only: the attached images were not sent.');
        setIsBusy(true);
        setIsStreaming(true);
        const controller = new AbortController();
        abortControllerRef.current = controller;

        try {
          const runRes = await ratCore.runCoreTask({
            // The attached files go with the prompt, as they do on a chat turn.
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
            // Stop is not a failure: mark the run stopped instead of a red "exit 1" error card.
            appendMessageToConversation(
              convId,
              markReplyStopped({
                id: makeId('msg'),
                role: 'assistant',
                content: 'Run stopped.',
                createdAt: new Date().toISOString(),
                execution: { ...trace, exitCode: undefined, steps: trace.steps.map((st) => ({ ...st, status: 'running' as const })) },
              })
            );
            return;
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
        }
        return;
      }

      // 7. Standard streaming chat turn via /api/chat/stream
      const assistantId = makeId('msg');
      const startedAt = Date.now();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setIsBusy(true);
      setIsStreaming(true);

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
        previousMessages: activeConversation.messages ?? [],
        rawInput: effectiveInput,
        attachments: pendingAttachments,
      });

      try {
        const resp = await fetch('/api/chat/stream', {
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
            execution: m.execution ? { ...m.execution, stage: 'failed' } : undefined,
          }));
          return;
        }

        const streamResult = await consumeChatSseStream(resp.body, serverModel, {
          onDelta: (accumulated) => {
            updateMessageInConversation(convId, assistantId, (m) => ({
              ...m,
              content: accumulated,
            }));
          },
          onDiet: (dietPayload) => {
            if (dietPayload.ledger) {
              ratCore.ingestDietSnapshot(dietPayload.ledger);
            } else {
              void ratCore.refreshDietStatus();
            }
          },
          onError: (errMsg, accumulated) => {
            updateMessageInConversation(convId, assistantId, (m) => ({
              ...m,
              content: accumulated || errMsg,
              error: errMsg,
              streaming: false,
              execution: m.execution ? { ...m.execution, stage: 'failed' } : undefined,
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
        void ratCore.refreshPrepaidQuota();
        void ratCore.refreshDietStatus();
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
                execution: m.execution ? { ...m.execution, stage: 'failed', processStatus: 'error' } : undefined,
              }
        );
      } finally {
        abortControllerRef.current = null;
        setIsStreaming(false);
        setIsBusy(false);
      }
    },
    [
      activeConversation,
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
      workspace.conversations,
      workspace.projects.length,
    ]
  );

  return {
    composerText,
    setComposerText,
    attachments,
    setAttachments,
    isBusy,
    isStreaming,
    handleAttachFiles,
    handleCheckUndoPatch,
    handleApplyUndoPatch,
    handleRunHandoff,
    handleRunTrim,
    handleStopStreaming,
    handleSendMessage,
  };
}
