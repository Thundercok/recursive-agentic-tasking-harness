import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { SmartNote, WorkspaceDocument } from '../types';
import { executeSlashCommandWithBridge } from '../engine/slashCommands';
import {
  deriveConversationTitle,
  makeId,
  type ConversationMessage,
  type ExecutionTrace,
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

const ALLOWED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

export type ActivityTab = 'health' | 'history' | 'evolve';

export type RightDrawerState =
  | { kind: 'none' }
  | { kind: 'activity'; tab: ActivityTab }
  | { kind: 'inspector' }
  | { kind: 'tool'; toolId: ExternalToolId; initialQuery?: string }
  | { kind: 'manage-tools' };

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function readIndexedDocuments(): WorkspaceDocument[] {
  try {
    const raw = window.localStorage.getItem('rat_desk_custom_docs_v1');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as WorkspaceDocument[]) : [];
  } catch {
    return [];
  }
}

export function computeRouteHint(
  input: string,
  sessionMode: RatCoreSessionMode,
  raceMode: boolean,
  raceLaneCount: number,
  enabledToolIds: ExternalToolId[]
): string | null {
  const trimmed = input.trim();
  if (!trimmed) return raceMode ? `rat_core · parallel race (${raceLaneCount} lanes)` : null;
  if (/^\/(build|plan|architect|ask)\b/i.test(trimmed)) {
    const m = trimmed.slice(1).split(/\s+/)[0].toLowerCase();
    return `rat_core · mode ${m}`;
  }
  if (/^\/trim\b/i.test(trimmed)) return 'rat_core · /trim (0 quota)';
  if (/^\/handoff\b/i.test(trimmed)) return 'rat_core · /handoff (0 quota)';
  if (/^\/vitals\b/i.test(trimmed)) return 'drawer · health & quotas';
  if (/^\/evolve\b/i.test(trimmed)) return 'drawer · evolve';
  if (/^\/history\b/i.test(trimmed)) return 'drawer · run history';
  if (/^\/race\b/i.test(trimmed) || raceMode) {
    return `rat_core · parallel race (${raceLaneCount} lanes)`;
  }
  if (/^\/rat\b/i.test(trimmed)) return 'local CLI bridge';

  const toolMatch = matchExternalToolSlashCommand(
    trimmed,
    DEFAULT_EXTERNAL_TOOLS,
    enabledToolIds
  );
  if (toolMatch) {
    const tool = DEFAULT_EXTERNAL_TOOLS.find((t) => t.id === toolMatch.toolId);
    return `external tool · ${tool?.shortLabel ?? toolMatch.toolId}`;
  }

  return `rat_core · ${sessionMode}`;
}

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
    setExpanded,
    setDrawer,
    handleCreateNote,
    notify,
  } = opts;

  const [composerText, setComposerText] = useState('');
  const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
  const [isBusy, setIsBusy] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);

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
          const text = await file.text();
          setAttachments((prev) => [
            ...prev,
            {
              id: makeId('att'),
              kind: 'document',
              name: file.name,
              mimeType: file.type || 'text/plain',
              sizeBytes: file.size,
              textExcerpt: text.slice(0, 12000),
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
      const res = await requestUndoPatch(patch, false);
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
      const res = await requestUndoPatch(patch, true);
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
      : `Context handoff could not run: ${res.reason ?? 'rat_core unavailable'}.`;
    appendMessageToConversation(convId, {
      id: makeId('msg'),
      role: 'assistant',
      content,
      createdAt: new Date().toISOString(),
      execution: {
        stage: res.ok ? 'completed' : 'failed',
        routeKind: 'agent',
        agent: res.used_ollama ? 'ollama' : 'rat_core',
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
      : `Could not trim session: ${res.reason ?? 'rat_core unavailable'}.`;
    appendMessageToConversation(convId, {
      id: makeId('msg'),
      role: 'assistant',
      content,
      createdAt: new Date().toISOString(),
      execution: {
        stage: res.ok ? 'completed' : 'failed',
        routeKind: 'agent',
        agent: 'rat_core',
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
    async (overrideInput?: string) => {
      const rawInput = (overrideInput ?? composerText).trim();
      const pendingAttachments = overrideInput ? [] : attachments;
      if (!rawInput && pendingAttachments.length === 0) return;
      if (!activeConversation || isBusy) return;

      setExpanded(true);

      const convId = activeConversation.id;
      if (!overrideInput) {
        setComposerText('');
        setAttachments([]);
      }

      // 1. Inline mode switches (/build, /plan, /architect, /ask [optional prompt])
      const modeMatch = rawInput.match(/^\/(build|plan|architect|ask)(?:\s+([\s\S]+))?$/i);
      if (modeMatch) {
        const nextMode = modeMatch[1].toLowerCase() as RatCoreSessionMode;
        const remainder = (modeMatch[2] ?? '').trim();
        if (RAT_CORE_MODES.includes(nextMode)) {
          ratCore.setSessionMode(nextMode);
          if (!remainder) {
            notify(`Switched mode to ${nextMode}.`);
            return;
          }
          void handleSendMessage(remainder);
          return;
        }
      }

      // 2. Quick core drawer & recovery commands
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

      // 3. Enabled External Tool slash commands (/docs, /notes, /note <text>, /translate <text>)
      const toolMatch = matchExternalToolSlashCommand(
        rawInput,
        DEFAULT_EXTERNAL_TOOLS,
        enabledToolIds
      );
      if (toolMatch) {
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

      // 4. Append user message to active thread
      const userMsg: ConversationMessage = {
        id: makeId('msg'),
        role: 'user',
        content: rawInput || 'Attached files',
        createdAt: new Date().toISOString(),
        attachments: pendingAttachments.length > 0 ? pendingAttachments : undefined,
      };
      appendMessageToConversation(convId, userMsg, rawInput || pendingAttachments[0]?.name);

      // 5. /rat local CLI bridge commands (with live indexed docs + workspace context)
      if (/^\/rat\b/i.test(rawInput)) {
        setIsBusy(true);
        try {
          const indexedDocs = readIndexedDocuments();
          const cliResult = await executeSlashCommandWithBridge(
            rawInput,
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
                  command: rawInput,
                  exitCode,
                  latencyMs: cliResult.latencyMs,
                  transport: cliResult.source,
                },
              ],
              verification: {
                status: exitCode === 0 ? 'verified' : 'unverified',
                label: exitCode === 0 ? 'exit 0' : `exit ${exitCode}`,
              },
              steps: [
                {
                  id: 'cli',
                  label: rawInput,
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

      // 6. Parallel multi-agent --race OR rat_core execution
      const isSlashRace = /^\/race\b/i.test(rawInput);
      const effectivePrompt = isSlashRace ? rawInput.replace(/^\/race\s*/i, '').trim() : rawInput;
      const shouldRunRace = isSlashRace || raceMode;
      const hasImages = pendingAttachments.some((a) => a.kind === 'image');

      if (shouldRunRace || (!hasImages && ratCore.pinnedLane !== 'auto')) {
        if (!effectivePrompt) {
          notify('Add a prompt after /race.');
          return;
        }
        setIsBusy(true);
        setIsStreaming(true);
        const controller = new AbortController();
        abortControllerRef.current = controller;

        try {
          const runRes = await ratCore.runCoreTask({
            prompt: effectivePrompt,
            agent: shouldRunRace ? undefined : ratCore.pinnedLane,
            raceAgents: shouldRunRace ? raceLanes : undefined,
            mode: ratCore.sessionMode,
            model: ratCore.selectedModel !== 'default' ? ratCore.selectedModel : undefined,
            effort: ratCore.effort,
            signal: controller.signal,
          });

          const winner = runRes.winner;
          const answer =
            winner?.response ||
            runRes.case_report?.answer ||
            runRes.reason ||
            'No output returned from rat_core.';

          const verdictStatus =
            (winner?.verdict as 'verified' | 'low' | 'rejected' | 'unverified') ??
            (runRes.ok ? 'low' : 'unverified');
          const trace: ExecutionTrace = {
            stage: runRes.ok ? 'completed' : 'failed',
            routeKind: 'agent',
            agent: winner?.agent || ratCore.pinnedLane,
            routeReason: shouldRunRace
              ? `Parallel worktree race (${raceLanes.join(' vs ')})`
              : `rat_core · ${ratCore.sessionMode} mode`,
            escalated: false,
            processStatus: runRes.ok ? 'ok' : 'error',
            exitCode: winner?.exit_code ?? (runRes.ok ? 0 : 1),
            tokens: winner?.tokens ?? runRes.case_report?.cost?.tokens,
            seconds: winner?.seconds ?? runRes.case_report?.cost?.seconds,
            taskId: winner?.task_id,
            diff: winner?.diff,
            verification: {
              status: verdictStatus,
              label: verdictStatus,
              unsupportedClaims: winner?.unsupported_claims,
            },
            steps: [
              {
                id: 'core-run',
                label: shouldRunRace
                  ? 'Multi-agent worktree race'
                  : `Execute in ${ratCore.sessionMode} mode`,
                status: runRes.ok ? 'done' : 'missed',
              },
            ],
          };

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

      // 7. Standard streaming chat turn via server-side Gemini / local proxy (/api/chat/stream)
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
          routeReason: `${ratCore.sessionMode} mode · streaming`,
          escalated: false,
          processStatus: 'running',
          verification: { status: 'unverified', label: 'streaming' },
          steps: [{ id: 'stream', label: 'Streaming response', status: 'running' }],
        },
      });

      const docAttachmentContext = pendingAttachments
        .filter((a) => a.kind === 'document' && a.textExcerpt)
        .map((a) => `File: ${a.name}\n${a.textExcerpt}`)
        .join('\n\n---\n\n');

      const historyMessages = [
        ...(activeConversation.messages ?? []).slice(-10).map((m) => ({
          role: m.role,
          content: m.content,
        })),
        {
          role: 'user',
          content: docAttachmentContext
            ? `${rawInput}\n\n[Attached context]\n${docAttachmentContext}`
            : rawInput,
        },
      ];

      const imagePayload = pendingAttachments
        .filter((a) => a.kind === 'image' && a.base64Data)
        .map((a) => ({ mimeType: a.mimeType, data: a.base64Data }));

      try {
        const resp = await fetch('/api/chat/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: historyMessages,
            images: imagePayload,
            mode: ratCore.sessionMode,
            projectName: activeProject?.name,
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

        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let accumulated = '';
        let finalModel = serverModel;
        let finalTokens: number | null = null;

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';

          for (const frame of frames) {
            if (!frame.trim()) continue;
            let eventName = '';
            const dataLines: string[] = [];
            for (const line of frame.split('\n')) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
            }
            if (dataLines.length === 0) continue;
            try {
              const payload = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
              const kind =
                typeof payload.type === 'string' && payload.type
                  ? payload.type
                  : eventName || 'message';

              if (typeof payload.model === 'string' && payload.model) {
                finalModel = payload.model;
              }

              if (kind === 'delta') {
                const chunk =
                  typeof payload.text === 'string'
                    ? payload.text
                    : typeof payload.delta === 'string'
                      ? payload.delta
                      : '';
                if (chunk) {
                  accumulated += chunk;
                  updateMessageInConversation(convId, assistantId, (m) => ({
                    ...m,
                    content: accumulated,
                  }));
                }
              } else if (kind === 'done') {
                if (typeof payload.tokens === 'number' && Number.isFinite(payload.tokens)) {
                  finalTokens = payload.tokens;
                }
              } else if (kind === 'error') {
                const errMsg =
                  typeof payload.message === 'string'
                    ? payload.message
                    : typeof payload.error === 'string'
                      ? payload.error
                      : 'Stream error.';
                updateMessageInConversation(convId, assistantId, (m) => ({
                  ...m,
                  content: accumulated || errMsg,
                  error: errMsg,
                  streaming: false,
                  execution: m.execution ? { ...m.execution, stage: 'failed' } : undefined,
                }));
              }
            } catch {
              // ignore malformed SSE frame
            }
          }
        }

        const seconds = Number(((Date.now() - startedAt) / 1000).toFixed(2));
        updateMessageInConversation(convId, assistantId, (m) => ({
          ...m,
          content: accumulated || m.content || '(no output)',
          streaming: false,
          execution: {
            stage: m.error ? 'failed' : 'completed',
            routeKind: 'chat',
            agent: finalModel,
            routeReason: `${ratCore.sessionMode} mode`,
            escalated: false,
            processStatus: m.error ? 'error' : 'ok',
            seconds,
            tokens: finalTokens,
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
        }));
        void ratCore.refreshPrepaidQuota();
      } catch (err) {
        const aborted = err instanceof DOMException && err.name === 'AbortError';
        const errMsg = aborted
          ? 'Generation stopped.'
          : err instanceof Error
            ? err.message
            : 'Stream connection failed.';
        updateMessageInConversation(convId, assistantId, (m) => ({
          ...m,
          content: m.content || errMsg,
          error: aborted ? undefined : errMsg,
          streaming: false,
          execution: m.execution
            ? { ...m.execution, stage: aborted ? 'completed' : 'failed' }
            : undefined,
        }));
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
      composerText,
      enabledToolIds,
      handleCreateNote,
      handleRunHandoff,
      handleRunTrim,
      isBusy,
      notes,
      notify,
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
