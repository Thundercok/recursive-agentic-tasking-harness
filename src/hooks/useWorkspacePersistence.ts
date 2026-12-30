import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../engine/apiToken';
import type { SmartNote } from '../types';
import {
  loadEnabledToolIds,
  saveEnabledToolIds,
  toggleToolEnabled,
  type ExternalToolId,
} from '../tools/registry';
import {
  loadWorkspaceSnapshot,
  makeId,
  saveWorkspaceSnapshot,
  type WorkspaceSnapshot,
} from '../engine/workspaceStore';
import {
  buildWorkspaceBundle,
  extractSnapshotFromBundle,
  parseImportedWorkspace,
  reconcileWorkspaceBundles,
  serializeWorkspaceForExport,
  type WorkspaceSyncState,
} from '../engine/workspaceSync';
import { createDebouncedTask } from '../engine/debouncedTask';
import { localDateStamp } from '../engine/noteSorting';

const STORAGE_NOTES_KEY = 'rat_desk_notes_v1';

function loadStoredNotes(): SmartNote[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_NOTES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as SmartNote[]) : [];
  } catch {
    return [];
  }
}

function saveStoredNotes(notes: SmartNote[]): void {
  try {
    window.localStorage.setItem(STORAGE_NOTES_KEY, JSON.stringify(notes));
  } catch {
    // Ignore browser quota failures
  }
}

export function useWorkspacePersistence(notify: (msg: string) => void) {
  const [workspace, setWorkspace] = useState<WorkspaceSnapshot>(() => loadWorkspaceSnapshot());
  const [notes, setNotes] = useState<SmartNote[]>(() => loadStoredNotes());
  const [enabledToolIds, setEnabledToolIds] = useState<ExternalToolId[]>(() => loadEnabledToolIds());
  const [syncState, setSyncState] = useState<WorkspaceSyncState>('fallback');

  const hydratedRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const skipNextRemoteSaveRef = useRef(false);

  const pushToServer = useCallback(
    async (
      nextWorkspace: WorkspaceSnapshot,
      nextNotes: SmartNote[],
      nextTools: ExternalToolId[]
    ): Promise<boolean> => {
      setSyncState('saving');
      try {
        const bundle = buildWorkspaceBundle(nextWorkspace, nextNotes, nextTools);
        const resp = await apiFetch('/api/workspace', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bundle),
        });
        if (!resp.ok) {
          setSyncState('fallback');
          return false;
        }
        setSyncState('synced');
        return true;
      } catch {
        setSyncState('fallback');
        return false;
      }
    },
    []
  );

  // Hydrate from server-backed `.rat_workspace.json` on mount, migrating existing browser data if server is empty
  useEffect(() => {
    let cancelled = false;
    const browserBundle = buildWorkspaceBundle(
      loadWorkspaceSnapshot(),
      loadStoredNotes(),
      loadEnabledToolIds()
    );

    async function hydrate() {
      try {
        const resp = await apiFetch('/api/workspace');
        if (!resp.ok) {
          if (!cancelled) {
            hydratedRef.current = true;
            setSyncState('fallback');
          }
          return;
        }
        const data = (await resp.json()) as {
          ok?: boolean;
          exists?: boolean;
          workspace?: unknown;
          freshSince?: number;
        };
        if (cancelled) return;

        const { resolved, source } = reconcileWorkspaceBundles(
          browserBundle,
          data.exists ? data.workspace : null,
          data.freshSince ?? 0
        );

        hydratedRef.current = true;

        if (source === 'server') {
          skipNextRemoteSaveRef.current = true;
          setWorkspace(extractSnapshotFromBundle(resolved));
          setNotes(resolved.notes);
          setEnabledToolIds(resolved.enabledToolIds);
          setSyncState('synced');
        } else {
          // After a fresh start the browser's copy is filtered too: what is on screen came from it before the filter
          if (source === 'merge-browser' || (data.freshSince ?? 0) > 0) {
            // State changes trigger the debounced save as well; skip it, the push below covers it.
            skipNextRemoteSaveRef.current = true;
            setWorkspace(extractSnapshotFromBundle(resolved));
            setNotes(resolved.notes);
            setEnabledToolIds(resolved.enabledToolIds);
          }
          // Persist initial, migrated or merged browser workspace to the server file
          const ok = await pushToServer(
            extractSnapshotFromBundle(resolved),
            resolved.notes,
            resolved.enabledToolIds
          );
          if (!cancelled && ok && source === 'migrate-browser') {
            notify('Migrated local threads & notes to workspace storage.');
          }
          if (!cancelled && ok && source === 'merge-browser') {
            notify('Saved threads & notes edited while the workspace file was out of reach.');
          }
        }
      } catch {
        if (!cancelled) {
          hydratedRef.current = true;
          setSyncState('fallback');
        }
      }
    }

    void hydrate();
    return () => {
      cancelled = true;
    };
  }, [notify, pushToServer]);

  // Mirror locally to browser storage for instant cold-boot & offline fallback. A streaming reply changes the
  // workspace on every token, and each write stringifies every thread, so wait for a pause (and flush on pagehide).
  const localMirrorRef = useRef<ReturnType<typeof createDebouncedTask<WorkspaceSnapshot>> | null>(null);
  if (localMirrorRef.current === null) {
    localMirrorRef.current = createDebouncedTask<WorkspaceSnapshot>((snap) => {
      saveWorkspaceSnapshot(snap);
    }, 400);
  }
  useEffect(() => {
    localMirrorRef.current?.schedule(workspace);
  }, [workspace]);
  useEffect(() => {
    const flush = () => localMirrorRef.current?.flush();
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      flush();
    };
  }, []);

  useEffect(() => {
    saveStoredNotes(notes);
  }, [notes]);

  useEffect(() => {
    saveEnabledToolIds(enabledToolIds);
  }, [enabledToolIds]);

  // Debounced sync to `.rat_workspace.json` whenever workspace, notes, or tool config change
  useEffect(() => {
    if (!hydratedRef.current) return;
    if (skipNextRemoteSaveRef.current) {
      skipNextRemoteSaveRef.current = false;
      return;
    }

    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      void pushToServer(workspace, notes, enabledToolIds);
    }, 550);

    return () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, [enabledToolIds, notes, pushToServer, workspace]);

  const handleCreateNote = useCallback((title: string, content: string, tags: string[] = []) => {
    const now = new Date().toISOString();
    const note: SmartNote = {
      id: makeId('note'),
      title: title.trim() || 'Untitled note',
      content,
      tags,
      createdAt: now,
      updatedAt: now,
    };
    setNotes((prev) => [note, ...prev]);
  }, []);

  const handleUpdateNote = useCallback((id: string, title: string, content: string) => {
    const now = new Date().toISOString();
    setNotes((prev) =>
      prev.map((n) => (n.id === id ? { ...n, title, content, updatedAt: now } : n))
    );
  }, []);

  const handleDeleteNote = useCallback((id: string) => {
    setNotes((prev) => prev.filter((n) => n.id !== id));
  }, []);

  const handleToggleTool = useCallback((toolId: ExternalToolId) => {
    setEnabledToolIds((prev) => toggleToolEnabled(prev, toolId));
  }, []);

  const exportWorkspace = useCallback(() => {
    const bundle = buildWorkspaceBundle(workspace, notes, enabledToolIds);
    const json = serializeWorkspaceForExport(bundle);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    const stamp = localDateStamp();
    anchor.href = url;
    anchor.download = `rat-desk-workspace-${stamp}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
    notify('Exported workspace JSON backup.');
  }, [enabledToolIds, notes, notify, workspace]);

  const importWorkspaceFromFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const parsed = parseImportedWorkspace(text);
        if (!parsed.ok) {
          notify(parsed.error);
          return;
        }
        const nextSnap = extractSnapshotFromBundle(parsed.bundle);
        setWorkspace(nextSnap);
        setNotes(parsed.bundle.notes);
        setEnabledToolIds(parsed.bundle.enabledToolIds);
        void pushToServer(nextSnap, parsed.bundle.notes, parsed.bundle.enabledToolIds);
        notify(
          `Imported ${nextSnap.projects.length} project(s), ${nextSnap.conversations.length} thread(s), and ${parsed.bundle.notes.length} note(s).`
        );
      } catch {
        notify('Could not read workspace backup file.');
      }
    },
    [notify, pushToServer]
  );

  return {
    workspace,
    setWorkspace,
    notes,
    handleCreateNote,
    handleUpdateNote,
    handleDeleteNote,
    enabledToolIds,
    handleToggleTool,
    syncState,
    exportWorkspace,
    importWorkspaceFromFile,
  };
}
