import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Bookmark, FileText, Trash2, X } from 'lucide-react';
import {
  CLI_MODES,
  filterCliCommands,
  type CliEffort,
  type CliLane,
  type CliMode,
} from '../engine/workGraphCli';
import type { DockButton } from '../engine/nextAction';
import type { DockAttachmentItem } from '../engine/composer';
import type { WorkNode } from '../engine/workGraph';
import type { WaitingQueueItem } from '../engine/workGraphTriage';
import { AnswerChoices } from './AnswerChoices';
import {
  ComposerMentionPopover,
  InboxTemplateStrip,
  extractActiveMentionQuery,
  type MentionCandidate,
} from './ComposerMentionPopover';
import { ModelPicker, type PickedSetup } from './ModelPicker';
import { SetupLine } from './SetupLine';
import { SlashCommandMenu } from './SlashCommandMenu';
import { ATTACH_ACCEPT } from '../engine/attachCheck';


const DRAFT_STORAGE_PREFIX = 'rat_dock_draft:';
const DRAFT_SAVE_DEBOUNCE_MS = 250;
const PROMPT_HISTORY_KEY = 'rat_prompt_history_v1';
const MAX_PROMPT_HISTORY = 25;
const PROMPT_SNIPPETS_KEY = 'rat_prompt_snippets_v1';

interface PromptSnippet {
  id: string;
  label: string;
  text: string;
  builtin?: boolean;
}

const DEFAULT_SNIPPETS: readonly PromptSnippet[] = [
  {
    id: 'builtin-review',
    label: 'Review diff for bugs',
    text: 'Review the latest diff carefully for bugs, edge cases, and regressions. List only actionable issues.',
    builtin: true,
  },
  {
    id: 'builtin-tests',
    label: 'Write focused unit tests',
    text: 'Write focused unit tests covering the happy path and key edge cases for these changes.',
    builtin: true,
  },
  {
    id: 'builtin-root-cause',
    label: 'Explain root cause',
    text: 'Explain the exact root cause briefly and propose the smallest safe fix.',
    builtin: true,
  },
  {
    id: 'builtin-refactor',
    label: 'Refactor cleanly',
    text: 'Refactor this code to be simpler and easier to maintain without changing external behavior.',
    builtin: true,
  },
];

function readSavedSnippets(): PromptSnippet[] {
  try {
    const raw = window.localStorage.getItem(PROMPT_SNIPPETS_KEY);
    if (!raw) return [...DEFAULT_SNIPPETS];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_SNIPPETS];
    const custom = parsed.filter(
      (item): item is PromptSnippet =>
        Boolean(item && typeof item.id === 'string' && typeof item.label === 'string' && typeof item.text === 'string')
    );
    return custom.length > 0 ? custom : [...DEFAULT_SNIPPETS];
  } catch {
    return [...DEFAULT_SNIPPETS];
  }
}

function writeSavedSnippets(list: readonly PromptSnippet[]): void {
  try {
    window.localStorage.setItem(PROMPT_SNIPPETS_KEY, JSON.stringify(list));
  } catch {
    // ignore storage quota/privacy errors
  }
}

function readStoredDraft(key: string): string {
  try {
    return window.localStorage.getItem(`${DRAFT_STORAGE_PREFIX}${key}`) ?? '';
  } catch {
    return '';
  }
}

function writeStoredDraft(key: string, value: string): void {
  try {
    const fullKey = `${DRAFT_STORAGE_PREFIX}${key}`;
    if (value) window.localStorage.setItem(fullKey, value);
    else window.localStorage.removeItem(fullKey);
  } catch {
    // ignore storage quota/privacy errors
  }
}

function readPromptHistory(): string[] {
  try {
    const raw = window.localStorage.getItem(PROMPT_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).slice(0, MAX_PROMPT_HISTORY);
  } catch {
    return [];
  }
}

function pushPromptHistory(prev: string[], raw: string): string[] {
  const text = raw.trim();
  if (!text) return prev;
  const next = [text, ...prev.filter((item) => item !== text)].slice(0, MAX_PROMPT_HISTORY);
  try {
    window.localStorage.setItem(PROMPT_HISTORY_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota/privacy errors
  }
  return next;
}

export interface ExternalDraftUpdate {
  token: number;
  text: string;
  append?: boolean;
}

export interface WorkspacePromptDockHandle {
  focus: () => void;
  setDraft: (text: string) => void;
  getDraft: () => string;
  insertText: (snippet: string) => void;
}

export interface WorkspacePromptDockProps {
  /** Key scoping isolated local drafts (e.g. active repo id or inspected chat id). */
  draftKey: string;
  /** Optional external draft injection (e.g., slash action or clicking attach file in rail). */
  externalDraft?: ExternalDraftUpdate | null;
  /** Restores prompt text when a turn fails to deliver. */
  undelivered?: { key: string; text: string; token: number } | null;
  onConsumeUndelivered?: () => void;

  /** Layout positioning */
  sidebarCollapsed: boolean;
  wideReading?: boolean;
  dockRef?: React.RefObject<HTMLDivElement | null>;
  positionedStyle?: CSSProperties;
  isReplyingInDeepChat: boolean;

  /** Active context */
  activeRepoId: string;
  activeRepoName: string;
  projectTargets?: { id: string; name: string }[];
  onChooseProject?: (id: string) => void;
  hereName: string;
  homeChat: boolean;
  toHomeChat: boolean;
  hasVisibleRepoNodes: boolean;
  inspectedNode: WorkNode | null;
  answeredNode: WorkNode | null;
  selectedNodes: readonly WorkNode[];
  selectedDomainLabel: string | null;
  mapPartLabel: string | null;
  singleSelectedNeedsYou: WorkNode | null;
  showFirstTask: boolean;
  hasNextAction: boolean;
  confirmingPush: { command: string; upstream: string } | null;
  onCancelConfirmingPush?: () => void;

  /** Triage queue for AnswerChoices */
  triagePosition: number;
  triageTotal: number;
  triagePrev: WaitingQueueItem | null;
  triageNext: WaitingQueueItem | null;
  onJumpToTriageItem: (item: WaitingQueueItem) => void;
  onResolveNeedsYou: (node: WorkNode, answer: string) => void;

  /** Context header actions */
  onOpenAnsweredChat: (node: WorkNode) => void;
  onReviewAnsweredDiff: (node: WorkNode) => void;
  onCloseInspectedOrSelection: () => void;
  onClearDomain: () => void;
  onOpenMerge: (firstId: string, secondId: string) => void;
  onClearSelection: () => void;
  onSplitNode: (node: WorkNode) => void;
  onOpenNodeChat: (node: WorkNode) => void;
  onInspectNode: (node: WorkNode) => void;
  onToggleHomeOrNewChat: () => void;

  /** Attachments */
  attachments: readonly DockAttachmentItem[];
  uploadingImage: boolean;
  onAttachFiles: (files: File[]) => void | Promise<void>;
  onRemoveAttachment: (index: number) => void;

  /** Optional dry notice line above input */
  dryNotice?: ReactNode;

  /** Mention candidates */
  mentionCandidatesPool: readonly MentionCandidate[];

  /** Send / Stop / Pin / Slash */
  reachable: boolean;
  stoppable: boolean;
  onStopTurn: () => void;
  onSubmitDraft: (draft: string) => void;
  onRunSlashCommand: (rawCmd: string) => void | Promise<void>;
  onPinNote: (draft: string) => void;
  onPressDockButtonWhenEmpty: (keyboard: boolean) => void;
  getDockButtonState: (draft: string) => DockButton;

  /** Setup / Model picker */
  selectedAgent: CliLane;
  selectedModel: string;
  selectedMode: CliMode;
  selectedEffort: CliEffort;
  onChangeMode: (mode: CliMode) => void;
  onChangeSetup: (next: PickedSetup) => void;
  onOpenLoadout: () => void;
  modelPickerOpen: boolean;
  onToggleModelPicker: () => void;
  onCloseModelPicker: () => void;

  onConsumeExternalDraft: () => void;
  onDraftChanged?: (isEmpty: boolean) => void;
}

const WorkspacePromptDockInner = forwardRef<WorkspacePromptDockHandle, WorkspacePromptDockProps>(
  function WorkspacePromptDockInner(
    {
      draftKey,
      externalDraft,
      undelivered,
      onConsumeUndelivered,
      wideReading = false,
      dockRef,
      positionedStyle,
      isReplyingInDeepChat,
      activeRepoId,
      activeRepoName,
      projectTargets,
      onChooseProject,
      hereName,
      homeChat,
      toHomeChat,
      hasVisibleRepoNodes,
      inspectedNode,
      answeredNode,
      selectedNodes,
      selectedDomainLabel,
      mapPartLabel,
      singleSelectedNeedsYou,
      showFirstTask,
      hasNextAction,
      confirmingPush,
      onCancelConfirmingPush,
      triagePosition,
      triageTotal,
      triagePrev,
      triageNext,
      onJumpToTriageItem,
      onResolveNeedsYou,
      onOpenAnsweredChat,
      onReviewAnsweredDiff,
      onCloseInspectedOrSelection,
      onClearDomain,
      onOpenMerge,
      onClearSelection,
      onSplitNode,
      onOpenNodeChat,
      onInspectNode,
      onToggleHomeOrNewChat,
      attachments,
      uploadingImage,
      onAttachFiles,
      onRemoveAttachment,
      dryNotice,
      mentionCandidatesPool,
      reachable,
      stoppable,
      onStopTurn,
      onSubmitDraft,
      onRunSlashCommand,
      onPinNote,
      onPressDockButtonWhenEmpty,
      getDockButtonState,
      selectedAgent,
      selectedModel,
      selectedMode,
      selectedEffort,
      onChangeMode,
      onChangeSetup,
      onOpenLoadout,
      modelPickerOpen,
      onToggleModelPicker,
      onCloseModelPicker,
      onDraftChanged,
      onConsumeExternalDraft,
    },
    ref
  ) {
    // Isolated local draft state backed by localStorage (debounced 250ms).
    const draftsByKeyRef = useRef<Map<string, string>>(new Map());
    const lastDraftKeyRef = useRef<string>(draftKey);
    const persistTimerRef = useRef<number | null>(null);
    const lastExternalTokenRef = useRef<number>(-1);
    const lastUndeliveredTokenRef = useRef<number>(-1);
    const lastAutoFocusChatIdRef = useRef<string | null>(null);

    const [localDraft, setLocalDraftState] = useState<string>(() => {
      const fromMem = draftsByKeyRef.current.get(draftKey);
      if (fromMem !== undefined) return fromMem;
      const fromDisk = readStoredDraft(draftKey);
      if (fromDisk) draftsByKeyRef.current.set(draftKey, fromDisk);
      return fromDisk;
    });
    const [slashIndex, setSlashIndex] = useState(0);
    const [mentionIndex, setMentionIndex] = useState(0);
    const [dismissedMenuForDraft, setDismissedMenuForDraft] = useState<string | null>(null);
    const [snippetsOpen, setSnippetsOpen] = useState(false);
    const [inboxTemplatesOpen, setInboxTemplatesOpen] = useState(false);
    const [snippets, setSnippets] = useState<PromptSnippet[]>(() => readSavedSnippets());
    const [snippetLabel, setSnippetLabel] = useState('');

    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const snippetsBoxRef = useRef<HTMLDivElement | null>(null);
    const promptHistoryRef = useRef<string[] | null>(null);
    const historyCursorRef = useRef<number>(-1);
    const historyDraftBackupRef = useRef<string>('');

    useEffect(() => {
      if (!snippetsOpen) return;
      const onPointerDown = (e: PointerEvent) => {
        const target = e.target as Node | null;
        if (snippetsBoxRef.current && target && !snippetsBoxRef.current.contains(target)) {
          setSnippetsOpen(false);
        }
      };
      const onKeyDown = (e: globalThis.KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          setSnippetsOpen(false);
        }
      };
      window.addEventListener('pointerdown', onPointerDown, true);
      window.addEventListener('keydown', onKeyDown, true);
      return () => {
        window.removeEventListener('pointerdown', onPointerDown, true);
        window.removeEventListener('keydown', onKeyDown, true);
      };
    }, [snippetsOpen]);

    const getHistory = useCallback((): string[] => {
      if (promptHistoryRef.current === null) {
        promptHistoryRef.current = readPromptHistory();
      }
      return promptHistoryRef.current;
    }, []);

    const recordHistory = useCallback(
      (raw: string) => {
        promptHistoryRef.current = pushPromptHistory(getHistory(), raw);
        historyCursorRef.current = -1;
        historyDraftBackupRef.current = '';
      },
      [getHistory]
    );

    const schedulePersistDraft = useCallback((key: string, value: string) => {
      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current);
        persistTimerRef.current = null;
      }
      if (!value) {
        writeStoredDraft(key, '');
        return;
      }
      persistTimerRef.current = window.setTimeout(() => {
        persistTimerRef.current = null;
        writeStoredDraft(key, value);
      }, DRAFT_SAVE_DEBOUNCE_MS);
    }, []);

    const flushDraft = useCallback(() => {
      if (persistTimerRef.current === null) return;
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
      const key = lastDraftKeyRef.current;
      writeStoredDraft(key, draftsByKeyRef.current.get(key) ?? '');
    }, []);

    useEffect(() => {
      window.addEventListener('pagehide', flushDraft);
      return () => {
        window.removeEventListener('pagehide', flushDraft);
        flushDraft();
      };
    }, [flushDraft]);

    const setDraft = useCallback(
      (next: string) => {
        const key = lastDraftKeyRef.current;
        draftsByKeyRef.current.set(key, next);
        setLocalDraftState(next);
        schedulePersistDraft(key, next);
        onDraftChanged?.(next.trim().length === 0);
      },
      [onDraftChanged, schedulePersistDraft]
    );

    // Switch before paint so a new destination never displays the previous prompt.
    useLayoutEffect(() => {
      if (lastDraftKeyRef.current === draftKey) return;
      flushDraft();
      historyCursorRef.current = -1;
      historyDraftBackupRef.current = '';
      lastDraftKeyRef.current = draftKey;
      const savedMem = draftsByKeyRef.current.get(draftKey);
      const saved = savedMem !== undefined ? savedMem : readStoredDraft(draftKey);
      if (savedMem === undefined && saved) draftsByKeyRef.current.set(draftKey, saved);
      setLocalDraftState(saved);
      setSlashIndex(0);
      setMentionIndex(0);
      setDismissedMenuForDraft(null);
      onDraftChanged?.(saved.trim().length === 0);
    }, [draftKey, flushDraft, onDraftChanged]);

    // Auto-expand textarea smoothly across all browsers (including Safari) & modes.
    useLayoutEffect(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.style.height = 'auto';
      const cap = inspectedNode ? 132 : 180;
      el.style.height = `${Math.min(el.scrollHeight, cap)}px`;
    }, [inspectedNode, localDraft]);

    // Smart auto-focus when opening a chat on desktop (never steals focus on touch devices).
    useEffect(() => {
      const nextId = inspectedNode?.id ?? null;
      if (!nextId) {
        lastAutoFocusChatIdRef.current = null;
        return;
      }
      if (lastAutoFocusChatIdRef.current === nextId) return;
      lastAutoFocusChatIdRef.current = nextId;
      const isTouch = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
      const isDesktop = typeof window !== 'undefined' && window.innerWidth >= 768;
      if (isTouch || !isDesktop) return;
      const raf = window.requestAnimationFrame(() => {
        textareaRef.current?.focus({ preventScroll: true });
      });
      return () => window.cancelAnimationFrame(raf);
    }, [inspectedNode?.id]);

    // Apply external draft updates (templates, attach path, slash prefill).
    useEffect(() => {
      if (!externalDraft || externalDraft.token === lastExternalTokenRef.current) return;
      lastExternalTokenRef.current = externalDraft.token;
      onConsumeExternalDraft();
      const next = externalDraft.append
        ? `${draftsByKeyRef.current.get(lastDraftKeyRef.current) ?? ''}${externalDraft.text}`
        : externalDraft.text;
      setDraft(next);
      textareaRef.current?.focus();
    }, [externalDraft, onConsumeExternalDraft, setDraft]);

    // Restore undelivered text cleanly into the corresponding draft bucket.
    useEffect(() => {
      if (!undelivered || undelivered.token === lastUndeliveredTokenRef.current) return;
      lastUndeliveredTokenRef.current = undelivered.token;
      // A late failure must not replace a follow-up the user is already writing.
      const current = draftsByKeyRef.current.get(undelivered.key) ?? readStoredDraft(undelivered.key);
      if (current && current !== undelivered.text) {
        recordHistory(undelivered.text);
        onConsumeUndelivered?.();
        return;
      }
      draftsByKeyRef.current.set(undelivered.key, undelivered.text);
      writeStoredDraft(undelivered.key, undelivered.text);
      if (lastDraftKeyRef.current === undelivered.key) {
        setLocalDraftState(undelivered.text);
        onDraftChanged?.(undelivered.text.trim().length === 0);
      }
      onConsumeUndelivered?.();
    }, [onConsumeUndelivered, onDraftChanged, recordHistory, undelivered]);

    useImperativeHandle(
      ref,
      () => ({
        focus: () => textareaRef.current?.focus(),
        setDraft: (text: string) => setDraft(text),
        getDraft: () => draftsByKeyRef.current.get(lastDraftKeyRef.current) ?? '',
        insertText: (snippet: string) => {
          const cur = draftsByKeyRef.current.get(lastDraftKeyRef.current) ?? '';
          const sep = cur && !cur.endsWith(' ') && !cur.endsWith('\n') ? ' ' : '';
          setDraft(`${cur}${sep}${snippet}`);
          textareaRef.current?.focus();
        },
      }),
      [setDraft]
    );

    const slashSuggestions = useMemo(
      () => (localDraft.startsWith('/') ? filterCliCommands(localDraft, 10) : []),
      [localDraft]
    );

    const activeMention = useMemo(() => extractActiveMentionQuery(localDraft), [localDraft]);

    const mentionCandidates = useMemo(() => {
      if (!activeMention) return [];
      const q = activeMention.query.trim().toLowerCase();
      if (!q) return mentionCandidatesPool.slice(0, 8);
      return mentionCandidatesPool
        .filter(
          (c) =>
            c.label.toLowerCase().includes(q) ||
            c.value.toLowerCase().includes(q) ||
            (c.subtitle?.toLowerCase().includes(q) ?? false)
        )
        .slice(0, 8);
    }, [activeMention, mentionCandidatesPool]);

    const menuDismissed = dismissedMenuForDraft === localDraft;
    const slashMenuVisible = reachable && !/\s/.test(localDraft) && !attachments.length && !uploadingImage && localDraft.startsWith('/') && slashSuggestions.length > 0 && !menuDismissed;
    const mentionMenuVisible = Boolean(activeMention) && !menuDismissed;
    const mentionHasMatches = mentionCandidates.length > 0;

    const handleSelectMention = useCallback(
      (candidate: MentionCandidate) => {
        if (!activeMention) return;
        const prefix = localDraft.slice(0, activeMention.startIndex);
        const inserted = `@${candidate.value} `;
        setDraft(`${prefix}${inserted}`);
        setMentionIndex(0);
        setDismissedMenuForDraft(null);
        textareaRef.current?.focus();
      },
      [activeMention, localDraft, setDraft]
    );

    const pastedLineCount = useMemo(() => {
      if (!localDraft.includes('\n')) return 0;
      return localDraft.replace(/\r\n/g, '\n').split('\n').length;
    }, [localDraft]);

    const dockButton = getDockButtonState(localDraft);

    useEffect(() => {
      if (confirmingPush && (localDraft.trim() || attachments.length)) onCancelConfirmingPush?.();
    }, [attachments.length, confirmingPush, localDraft, onCancelConfirmingPush]);

    const triggerSubmit = useCallback((keyboard: boolean) => {
      if (dockButton.disabled) return;
      if (dockButton.click !== 'send') {
        onPressDockButtonWhenEmpty(keyboard);
        return;
      }
      if (localDraft.trim()) recordHistory(localDraft);
      onSubmitDraft(localDraft);
      setDraft('');
    }, [dockButton, localDraft, onPressDockButtonWhenEmpty, onSubmitDraft, recordHistory, setDraft]);

    const handleKeyDown = useCallback(
      (e: KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if (e.key === 'Enter' && e.repeat) {
          e.preventDefault();
          return;
        }
        // Layered Escape: dismiss top-most popup without closing DeepChatSheet underneath.
        if (e.key === 'Escape') {
          if (modelPickerOpen) {
            e.preventDefault();
            e.stopPropagation();
            onCloseModelPicker();
            return;
          }
          if (slashMenuVisible || mentionMenuVisible) {
            e.preventDefault();
            e.stopPropagation();
            setDismissedMenuForDraft(localDraft);
            return;
          }
          if (confirmingPush) {
            e.preventDefault();
            e.stopPropagation();
            onCancelConfirmingPush?.();
            return;
          }
        }

        // @mention navigation
        if (mentionMenuVisible && mentionHasMatches) {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setMentionIndex((i) => (i + 1) % mentionCandidates.length);
            return;
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            setMentionIndex((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
            return;
          }
          if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
            e.preventDefault();
            const pick = mentionCandidates[Math.min(mentionIndex, mentionCandidates.length - 1)];
            if (pick) handleSelectMention(pick);
            return;
          }
        }

        // Slash command navigation
        if (slashMenuVisible) {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setSlashIndex((i) => (i + 1) % slashSuggestions.length);
            return;
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            setSlashIndex((i) => (i - 1 + slashSuggestions.length) % slashSuggestions.length);
            return;
          }
          if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey)) {
            const cmd = slashSuggestions[Math.min(slashIndex, slashSuggestions.length - 1)];
            const typed = localDraft.slice(1).toLowerCase();
            if (e.key === 'Enter' && cmd && (typed === cmd.name || cmd.aliases?.includes(typed))) {
              e.preventDefault();
              triggerSubmit(true);
              return;
            }
            e.preventDefault();
            if (cmd) {
              setDraft(`/${cmd.name} `);
              setDismissedMenuForDraft(null);
            }
            return;
          }
        }

        // Terminal-style sent prompt history (ArrowUp / ArrowDown)
        if (
          !modelPickerOpen &&
          !e.shiftKey &&
          !e.altKey &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.nativeEvent.isComposing
        ) {
          if (e.key === 'ArrowUp') {
            const history = getHistory();
            if (history.length > 0) {
              const browsing = historyCursorRef.current >= 0;
              if (browsing || localDraft.length === 0) {
                const nextIdx = Math.min(history.length - 1, historyCursorRef.current + 1);
                if (!browsing) historyDraftBackupRef.current = localDraft;
                if (nextIdx !== historyCursorRef.current) {
                  e.preventDefault();
                  historyCursorRef.current = nextIdx;
                  const val = history[nextIdx];
                  setDraft(val);
                  window.requestAnimationFrame(() => {
                    const ta = textareaRef.current;
                    if (ta) ta.setSelectionRange(val.length, val.length);
                  });
                  return;
                }
              }
            }
          } else if (e.key === 'ArrowDown' && historyCursorRef.current >= 0) {
            e.preventDefault();
            const history = getHistory();
            const nextIdx = historyCursorRef.current - 1;
            historyCursorRef.current = nextIdx;
            const val = nextIdx >= 0 ? history[nextIdx] : historyDraftBackupRef.current;
            setDraft(val);
            window.requestAnimationFrame(() => {
              const ta = textareaRef.current;
              if (ta) ta.setSelectionRange(val.length, val.length);
            });
            return;
          }
        }

        // Alt+Enter pins note without invoking model
        if (e.key === 'Enter' && e.altKey && !singleSelectedNeedsYou && !isReplyingInDeepChat) {
          if (localDraft.trim()) {
            e.preventDefault();
            const draft = localDraft;
            recordHistory(draft);
            setDraft('');
            onPinNote(draft);
          }
          return;
        }

        const isSubmitEnter =
          e.key === 'Enter' &&
          !e.nativeEvent.isComposing &&
          (!e.shiftKey || e.metaKey || e.ctrlKey);
        if (isSubmitEnter) {
          e.preventDefault();
          triggerSubmit(true);
        }
      },
      [
        confirmingPush,
        getHistory,
        handleSelectMention,
        isReplyingInDeepChat,
        localDraft,
        mentionCandidates,
        mentionIndex,
        mentionHasMatches,
        mentionMenuVisible,
        modelPickerOpen,
        onCancelConfirmingPush,
        onCloseModelPicker,
        onPinNote,
        recordHistory,
        setDraft,
        singleSelectedNeedsYou,
        slashIndex,
        slashMenuVisible,
        slashSuggestions,
        triggerSubmit,
      ]
    );

    const textareaAriaLabel = inspectedNode
      ? `Reply to ${inspectedNode.title}`
      : singleSelectedNeedsYou
        ? `Reply to ${singleSelectedNeedsYou.title}`
        : selectedNodes.length > 1
          ? 'Prompt to merge selected branches'
          : selectedNodes.length === 1
            ? `Branch next step from ${selectedNodes[0].title}`
            : toHomeChat
              ? `Message to ${activeRepoName}`
              : `New chat in ${activeRepoName}`;

    const placeholder = inspectedNode
      ? stoppable ? 'Add a follow-up (runs after this turn)…' : 'Reply…'
      : confirmingPush
        ? `${confirmingPush.command} → ${confirmingPush.upstream} · Enter runs it, Esc cancels`
        : singleSelectedNeedsYou
          ? singleSelectedNeedsYou.quickActions?.length
            ? 'Or type your own answer…'
            : 'Type your answer…'
          : hasNextAction || showFirstTask
            ? 'Describe a task…'
            : selectedNodes.length > 1
              ? 'Combine selected branches or type /merge, /group…'
              : selectedNodes.length === 1
                ? 'Next step, paste notes, or type / for CLI commands…'
                : 'Describe a task, paste notes, or type / for RAT CLI…';


    // Keep one composer footprint across task, chat reply, and answer modes.
    const dockMaxWidthClass = wideReading ? 'max-w-[920px]' : 'max-w-[680px]';

    return (
      <div
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={positionedStyle}
        className={`pointer-events-none absolute bottom-4 z-40 flex justify-center ${
          isReplyingInDeepChat && positionedStyle ? 'px-0' : `inset-x-0 px-3 sm:px-5 `
        }`}
      >
        <div
          ref={dockRef}
          data-testid="floating-prompt-dock"
          className={`pointer-events-auto w-full ${dockMaxWidthClass} transition-[max-width] duration-200`}
        >
          {slashMenuVisible && (
            <SlashCommandMenu
              commands={slashSuggestions}
              activeIndex={Math.min(slashIndex, slashSuggestions.length - 1)}
              onHover={setSlashIndex}
              onSelect={(cmd) => {
                const needsArg = cmd.usage.includes('<') || cmd.usage.includes('[');
                setDismissedMenuForDraft(null);
                if (needsArg) {
                  setDraft(`/${cmd.name} `);
                  textareaRef.current?.focus();
                } else {
                  setDraft('');
                  void onRunSlashCommand(`/${cmd.name}`);
                }
              }}
            />
          )}

          <div className="rounded-[14px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 shadow-[0_12px_36px_rgba(0,0,0,0.18)]">
            {/* One composer; the context chip names what this input will do. */}
            {answeredNode?.status === 'needs_you' ? (
              <AnswerChoices
                node={answeredNode}
                position={triagePosition}
                total={triageTotal}
                prevItem={triagePrev}
                nextItem={triageNext}
                onJumpToItem={onJumpToTriageItem}
                disabled={!reachable || uploadingImage}
                compactActions={Boolean(inspectedNode)}
                onAnswer={onResolveNeedsYou}
              >
                {!inspectedNode && (
                  <button
                    type="button"
                    data-testid="dock-open-chat-btn"
                    onClick={() => onOpenAnsweredChat(answeredNode)}
                    className="whitespace-nowrap text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    Read the answer
                  </button>
                )}
                {!inspectedNode && answeredNode.files.length > 0 && (
                  <button
                    type="button"
                    data-testid="dock-review-diff-btn"
                    onClick={() => onReviewAnsweredDiff(answeredNode)}
                    className="whitespace-nowrap text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    Review diff
                  </button>
                )}
                <button
                  type="button"
                  aria-label={inspectedNode ? 'Close chat' : 'Clear selection'}
                  onClick={onCloseInspectedOrSelection}
                  className="-my-1 grid h-7 w-7 place-items-center rounded text-[16px] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
                >
                  ×
                </button>
              </AnswerChoices>
            ) : inspectedNode ? (
              <div className="mb-2 flex min-w-0 items-center gap-2 border-b border-[var(--border)]/70 pb-2 text-[12px]">
                <span className="shrink-0 rounded-full bg-[var(--bg-hover)] px-2 py-0.5 font-medium text-[var(--ink-secondary)]">Reply</span>
                <span className="min-w-0 flex-1 truncate text-[var(--muted)]">{inspectedNode.title}</span>
                <button type="button" aria-label="Close chat" onClick={onCloseInspectedOrSelection} className="grid h-7 w-7 shrink-0 place-items-center rounded text-[16px] text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer">×</button>
              </div>
            ) : (
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)]/70 pb-2 text-[12.5px]">
                {mapPartLabel && selectedNodes.length === 0 ? (
                  <span className="flex min-w-0 items-center gap-2 truncate text-[var(--muted)]">
                    <span className="shrink-0 rounded-full bg-[var(--bg-hover)] px-2 py-0.5 font-medium text-[var(--ink-secondary)]">Task</span>
                    <span className="min-w-0 truncate font-medium text-[var(--ink)]">{mapPartLabel}</span>
                  </span>
                ) : selectedDomainLabel ? (
                  <>
                    <span className="flex min-w-0 items-center gap-2 truncate text-[var(--muted)]">
                      <span className="shrink-0 rounded-full bg-[var(--bg-hover)] px-2 py-0.5 font-medium text-[var(--ink-secondary)]">Task</span>
                      <span className="min-w-0 truncate font-medium text-[var(--ink)]">{selectedDomainLabel}</span>
                    </span>
                    <button
                      type="button"
                      aria-label="Clear area"
                      onClick={onClearDomain}
                      className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      ×
                    </button>
                  </>
                ) : selectedNodes.length >= 2 ? (
                  <>
                    <span className="flex min-w-0 items-center gap-2 truncate text-[var(--muted)]">
                      <span className="shrink-0 rounded-full bg-[var(--bg-hover)] px-2 py-0.5 font-medium text-[var(--ink-secondary)]">Task</span>
                      <span className="min-w-0 truncate font-medium text-[var(--ink)]">
                        {selectedNodes.length} branches · {selectedNodes.map((n) => n.title).join(' + ')}
                      </span>
                    </span>
                    <div className="flex shrink-0 items-center gap-2">
                      {selectedNodes.length === 2 && (
                        <button
                          type="button"
                          data-testid="dock-open-merge-btn"
                          onClick={() => onOpenMerge(selectedNodes[0].id, selectedNodes[1].id)}
                          className="rounded-[5px] bg-[var(--accent)] px-2 py-0.5 text-[12.5px] font-medium text-[var(--btn-primary-ink)] hover:opacity-92 cursor-pointer whitespace-nowrap"
                        >
                          Review &amp; Merge 2→1
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label="Clear selected branches"
                        onClick={onClearSelection}
                        className="shrink-0 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                      >
                        ×
                      </button>
                    </div>
                  </>
                ) : selectedNodes.length === 1 ? (
                  <>
                    <span className="flex min-w-0 items-center gap-2 truncate text-[var(--muted)]">
                      <span className="shrink-0 rounded-full bg-[var(--bg-hover)] px-2 py-0.5 font-medium text-[var(--ink-secondary)]">Task</span>
                      <span className="min-w-0 truncate font-medium text-[var(--ink)]">From {selectedNodes[0].title}</span>
                    </span>
                    <div className="flex shrink-0 items-center gap-2.5">
                      <button
                        type="button"
                        data-testid="dock-split-btn"
                        onClick={() => onSplitNode(selectedNodes[0])}
                        className="text-[12.5px] text-[var(--muted)] hover:text-[var(--ink)] hover:underline whitespace-nowrap cursor-pointer"
                      >
                        Split
                      </button>
                      <button
                        type="button"
                        data-testid="dock-chat-btn"
                        onClick={() => onOpenNodeChat(selectedNodes[0])}
                        className="text-[12.5px] font-medium text-[var(--accent)] hover:underline whitespace-nowrap cursor-pointer"
                      >
                        Open chat
                      </button>
                      <button
                        type="button"
                        data-testid="dock-inspect-btn"
                        onClick={() => onInspectNode(selectedNodes[0])}
                        className="text-[12.5px] text-[var(--muted)] hover:text-[var(--ink)] hover:underline whitespace-nowrap cursor-pointer"
                      >
                        Inspect
                      </button>
                      <button
                        type="button"
                        aria-label="Clear selected parent"
                        onClick={onClearSelection}
                        className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                      >
                        ×
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <span className="flex min-w-0 items-center gap-2 truncate text-[var(--muted)]">
                      <span className="shrink-0 rounded-full bg-[var(--bg-hover)] px-2 py-0.5 font-medium text-[var(--ink-secondary)]">{toHomeChat ? 'Chat' : 'Task'}</span>
                      <span className="min-w-0 truncate font-medium text-[var(--ink)]">{hereName}</span>
                      {hasVisibleRepoNodes && activeRepoId !== 'Github' && (
                        <span className="ml-2 hidden sm:inline text-[11px]">
                          · Click a chat to go on from it
                        </span>
                      )}
                    </span>
                    <div className="flex shrink-0 items-center gap-2.5">
                      {activeRepoId === '_inbox' && !localDraft.trim() && (
                        <button
                          type="button"
                          aria-expanded={inboxTemplatesOpen}
                          data-testid="dock-inbox-templates-toggle"
                          onClick={() => setInboxTemplatesOpen((v) => !v)}
                          className="shrink-0 whitespace-nowrap text-[12px] text-[var(--muted)] hover:text-[var(--ink)] hover:underline cursor-pointer"
                        >
                          {inboxTemplatesOpen ? 'Hide templates' : 'Templates'}
                        </button>
                      )}
                      {homeChat && (
                        <button
                          type="button"
                          data-testid="dock-new-chat-btn"
                          onClick={onToggleHomeOrNewChat}
                          className="shrink-0 whitespace-nowrap text-[12.5px] text-[var(--muted)] hover:text-[var(--ink)] hover:underline cursor-pointer"
                        >
                          {toHomeChat ? 'New chat' : `To ${hereName} instead`}
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

            {attachments.length > 0 && (
              <div data-testid="dock-image-strip" className="flex max-h-28 flex-wrap items-center gap-2 overflow-y-auto pb-1">
                {attachments.map((img, idx) => (
                  <div
                    key={`${img.path}-${idx}`}
                    className="group relative flex items-center gap-1.5 rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] p-1 pr-2 text-[11px] text-[var(--ink-secondary)]"
                  >
                    {img.preview ? (
                      <img src={img.preview} alt={img.name} className="h-8 w-8 rounded-[4px] object-cover" />
                    ) : (
                      <span className="flex h-8 w-8 items-center justify-center rounded-[4px] bg-[var(--bg)] text-[var(--accent)]">
                        <FileText className="h-4 w-4" />
                      </span>
                    )}
                    <span className="max-w-[160px] truncate">{img.name}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${img.name}`}
                      onClick={() => onRemoveAttachment(idx)}
                      className="ml-0.5 rounded px-1 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}

            {dryNotice}

            {activeRepoId === '_inbox' && inboxTemplatesOpen && !localDraft.trim() ? (
              <InboxTemplateStrip
                onApplyTemplate={(tpl) => {
                  setDraft(tpl);
                  setInboxTemplatesOpen(false);
                  textareaRef.current?.focus();
                }}
              />
            ) : null}

            {/* Single Prompt Textarea + @Mention Autocomplete + Attach + Send */}
            <div className="relative flex items-end gap-2">
              {mentionMenuVisible && activeMention ? (
                <ComposerMentionPopover
                  query={activeMention.query}
                  candidates={mentionCandidates}
                  selectedIndex={Math.min(mentionIndex, mentionCandidates.length - 1)}
                  onSelect={handleSelectMention}
                />
              ) : null}

              <input
                ref={fileInputRef}
                type="file"
                accept={ATTACH_ACCEPT}
                multiple
                className="hidden"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  if (files.length > 0) void onAttachFiles(files);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                data-testid="dock-image-btn"
                disabled={uploadingImage || !reachable}
                onClick={() => fileInputRef.current?.click()}
                title="Attach file or image (Cmd+V)"
                aria-label="Attach file or image"
                className="mb-0.5 flex h-[32px] w-[32px] shrink-0 items-center justify-center rounded-[7px] border border-[var(--border)] text-[14px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] disabled:text-[var(--muted)] cursor-pointer"
              >
                {uploadingImage ? '…' : '+'}
              </button>

              <textarea
                ref={textareaRef}
                rows={1}
                aria-label={textareaAriaLabel}
                data-testid="dock-prompt-input"
                value={localDraft}
                onChange={(e) => {
                  setSlashIndex(0);
                  setMentionIndex(0);
                  historyCursorRef.current = -1;
                  setDismissedMenuForDraft(null);
                  setDraft(e.target.value);
                }}
                onKeyDown={handleKeyDown}
                onPaste={(e) => {
                  if (!reachable) return;
                  const files: File[] = [];
                  for (const item of Array.from(e.clipboardData?.items ?? [])) {
                    if (item.type.startsWith('image/')) {
                      const f = item.getAsFile();
                      if (f) files.push(f);
                    }
                  }
                  if (files.length > 0) {
                    e.preventDefault();
                    void onAttachFiles(files);
                  }
                }}
                placeholder={placeholder}
                className="rat-thin-scroll min-h-[38px] min-w-0 flex-1 resize-none overflow-y-auto bg-transparent py-1.5 text-[14px] leading-snug text-[var(--ink)] placeholder:text-[var(--muted)] outline-none"
              />

              {pastedLineCount >= 3 && (
                <span className="shrink-0 pb-2 font-mono text-[11px] tabular-nums text-[var(--muted)]">
                  {pastedLineCount}L
                </span>
              )}

              {stoppable && dockButton.click !== 'send' ? (
                <button
                  type="button"
                  data-testid="dock-stop-btn"
                  title="Stops the agent. What it already changed in the files stays."
                  onClick={onStopTurn}
                  className="shrink-0 rounded-[7px] border border-[var(--border)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--ink)] hover:border-[var(--danger)] hover:text-[var(--danger)] cursor-pointer"
                >
                  Stop
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="dock-send-btn"
                  disabled={dockButton.disabled}
                  title={dockButton.title ?? dockButton.label}
                  onClick={() => triggerSubmit(false)}
                  className="max-w-[45%] shrink-0 truncate sm:max-w-[240px] rounded-[7px] bg-[var(--btn-primary)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--btn-primary-ink)] enabled:hover:opacity-90 disabled:bg-[var(--bg-subtle)] disabled:text-[var(--muted)] whitespace-nowrap cursor-pointer"
                >
                  {dockButton.label}
                </button>
              )}
            </div>

            {projectTargets && <div className="mb-1 flex items-center gap-2 text-xs text-[var(--muted)]"><label htmlFor="dock-project-target">Run in</label><select id="dock-project-target" value="Github" onChange={(e) => onChooseProject?.(e.target.value)} className="min-w-0 max-w-full rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[var(--ink)]"><option value="Github">Projects (across repositories)</option>{projectTargets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>}
            <div className="flex items-center justify-between gap-2">
              <div className="relative min-w-0">
                <SetupLine
                  setup={{
                    agent: selectedAgent,
                    model: selectedModel,
                    mode: selectedMode,
                    effort: selectedEffort,
                  }}
                  onNextMode={() =>
                    onChangeMode(CLI_MODES[(CLI_MODES.indexOf(selectedMode) + 1) % CLI_MODES.length])
                  }
                  onChange={onToggleModelPicker}
                  onPickModel={onToggleModelPicker}
                />
                {modelPickerOpen && (
                  <ModelPicker
                    agent={selectedAgent}
                    model={selectedModel}
                    effort={selectedEffort}
                    onClose={onCloseModelPicker}
                    onOpenDrawer={onOpenLoadout}
                    onPick={(next, done) => {
                      onChangeSetup(next);
                      if (!done) return;
                      onCloseModelPicker();
                      textareaRef.current?.focus();
                    }}
                  />
                )}
              </div>

              <div className="mt-2 flex shrink-0 items-center gap-2.5">
                <div ref={snippetsBoxRef} className="relative">
                  <button
                    type="button"
                    data-testid="dock-snippets-btn"
                    aria-label="Prompt snippets"
                    aria-expanded={snippetsOpen}
                    title="Saved prompt snippets"
                    onClick={() => setSnippetsOpen((v) => !v)}
                    className={`inline-flex items-center gap-1 rounded-[6px] border px-2 py-0.5 text-[11.5px] whitespace-nowrap transition-colors cursor-pointer ${
                      snippetsOpen
                        ? 'border-[var(--accent)]/60 bg-[var(--bg-hover)] text-[var(--ink)]'
                        : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)]'
                    }`}
                  >
                    <Bookmark className="h-3 w-3" />
                    <span>Snippets</span>
                  </button>
                  {snippetsOpen && (
                    <div
                      role="dialog"
                      aria-label="Saved prompt snippets"
                      data-testid="dock-snippets-popover"
                      className="absolute right-0 bottom-full z-50 mb-2 w-[min(310px,calc(100vw-48px))] overflow-hidden rounded-[10px] border border-[var(--border)] bg-[var(--bg)] shadow-2xl"
                    >
                      <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-1.5">
                        <span className="font-mono text-[11px] font-medium text-[var(--ink)]">
                          Prompt snippets
                        </span>
                        <button
                          type="button"
                          aria-label="Close snippets"
                          onClick={() => setSnippetsOpen(false)}
                          className="rounded p-0.5 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="rat-thin-scroll max-h-[220px] overflow-y-auto p-1.5 space-y-1">
                        {snippets.map((sn) => (
                          <div
                            key={sn.id}
                            className="group flex items-start gap-1 rounded-[7px] px-2 py-1.5 hover:bg-[var(--bg-subtle)]"
                          >
                            <button
                              type="button"
                              data-testid={`snippet-insert-${sn.id}`}
                              onClick={() => {
                                const cur = localDraft.trim();
                                setDraft(cur ? `${cur}\n\n${sn.text}` : sn.text);
                                setSnippetsOpen(false);
                                textareaRef.current?.focus();
                              }}
                              className="min-w-0 flex-1 text-left cursor-pointer"
                            >
                              <div className="truncate text-[12px] font-medium text-[var(--ink)]">
                                {sn.label}
                              </div>
                              <div className="line-clamp-2 text-[11px] text-[var(--muted)]">
                                {sn.text}
                              </div>
                            </button>
                            {!sn.builtin && (
                              <button
                                type="button"
                                aria-label={`Delete snippet ${sn.label}`}
                                onClick={() => {
                                  setSnippets((prev) => {
                                    const next = prev.filter((item) => item.id !== sn.id);
                                    writeSavedSnippets(next);
                                    return next;
                                  });
                                }}
                                className="mt-0.5 shrink-0 rounded p-1 text-[var(--muted)] opacity-0 hover:text-[var(--danger)] group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                      {localDraft.trim() && (
                        <div className="border-t border-[var(--border)] bg-[var(--bg-subtle)] p-2">
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              aria-label="Snippet title"
                              data-testid="dock-snippet-title-input"
                              value={snippetLabel}
                              onChange={(e) => setSnippetLabel(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key !== 'Enter') return;
                                e.preventDefault();
                                const text = localDraft.trim();
                                if (!text) return;
                                const label = snippetLabel.trim() || text.slice(0, 32);
                                const next = [
                                  { id: `custom-${Date.now()}`, label, text },
                                  ...snippets,
                                ];
                                setSnippets(next);
                                writeSavedSnippets(next);
                                setSnippetLabel('');
                              }}
                              placeholder="Name current draft…"
                              className="min-w-0 flex-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[12px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)]"
                            />
                            <button
                              type="button"
                              data-testid="dock-snippet-save-btn"
                              onClick={() => {
                                const text = localDraft.trim();
                                if (!text) return;
                                const label = snippetLabel.trim() || text.slice(0, 32);
                                const next = [
                                  { id: `custom-${Date.now()}`, label, text },
                                  ...snippets,
                                ];
                                setSnippets(next);
                                writeSavedSnippets(next);
                                setSnippetLabel('');
                              }}
                              className="shrink-0 rounded-[6px] bg-[var(--btn-primary)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--btn-primary-ink)] hover:opacity-90 cursor-pointer"
                            >
                              Save
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {!singleSelectedNeedsYou && !isReplyingInDeepChat && localDraft.trim() && (
                  <button
                    type="button"
                    data-testid="dock-pin-btn"
                    onClick={() => {
                      const draft = localDraft;
                      setDraft('');
                      onPinNote(draft);
                    }}
                    title="Save to graph as context without running a model (Alt+Enter)"
                    className="shrink-0 text-[12px] text-[var(--muted)] hover:text-[var(--ink)] whitespace-nowrap cursor-pointer"
                  >
                    Pin note
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }
);

export const WorkspacePromptDock = memo(WorkspacePromptDockInner);
