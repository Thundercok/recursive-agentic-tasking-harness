import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Eye, Search, X, ChevronRight } from 'lucide-react';
import { apiFetch } from '../engine/apiToken';
import { ROOT, buildHexTree, isOpen, linksWithin, pathTo, type HexNode, type HexTree, type InsideFile } from '../engine/hexMap';
import { getSampleFileInsides } from '../engine/sampleRepoGraph';
import { repoGraphs } from '../engine/repoGraphSource';
import { useProjectRepoGraph, useRepoGraphState } from '../engine/useProjectRepoGraph';
import type { WorkNode } from '../engine/workGraph';
import { HexScene, type HexHeatmapMode, type HexHoverInfo, type Room } from './hexScene';

interface HexMapProps {
  project: string;
  /** Changes when a turn ended or the list was read again: the files may have changed. */
  version: unknown;
  chats: ReadonlyArray<{ node: WorkNode; pastKey?: string }>;
  /** Chat id -> the part it was sent from, until its files say where it belongs. */
  sentFrom: Readonly<Record<string, string>>;
  pickedChatId: string | null;
  /** Optional file path to zoom straight into (e.g. clicked from a chat's Artifacts & Files list or file moon). */
  pickedFilePath?: string | null;
  /** Optional territory part id to zoom straight into (e.g. clicked from ChatOrbitView's corner mini-map). */
  pickedPartId?: string | null;
  /** Incrementing this counter returns HexMap to the root territory overview. */
  resetTick?: number;
  /** True while one is on the way here from the chats: what was picked is gone to after that. */
  hold?: boolean;
  /** When false, falls back directly to deterministic stub RepoGraph data without erroring. */
  liveAvailable?: boolean;
  room: Room;
  onFocus: (node: HexNode) => void;
  onPick: (node: HexNode) => void;
  /** Clicking a status-colored live chat pin on a territory jumps straight to that chat. */
  onOpenChat?: (chatId: string, pastKey?: string) => void;
  /** Opens a file directly in the slide-over Artifact Viewer. */
  onPreviewFile?: (filePath: string) => void;
  /** Opens what a part or a file says about itself. */
  onReadNode?: (node: HexNode) => void;
  /** A click on the staff over a file that several chats change. */
  onResolveConflict?: (filePath: string, chatIds: string[]) => void;
  /** Whether there is a map to show: a folder without files has none. */
  onReady: (ready: boolean) => void;
}

/** Kept between visits, so that file symbols open at once. */
const insides = new Map<string, Record<string, readonly InsideFile[]>>();

export const HexMap = memo(function HexMap({
  project,
  version,
  chats,
  sentFrom,
  pickedChatId,
  pickedFilePath = null,
  pickedPartId = null,
  resetTick = 0,
  hold = false,
  liveAvailable = true,
  room,
  onFocus,
  onPick,
  onOpenChat,
  onPreviewFile,
  onReadNode,
  onResolveConflict,
  onReady,
}: HexMapProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const sceneRef = useRef<HexScene | null>(null);
  const graph = useProjectRepoGraph({
    project,
    version,
    chats,
    liveAvailable,
    explain: true,
    onReady,
  });
  const failed = useRepoGraphState(project).failed && liveAvailable;
  const [files, setFiles] = useState<Record<string, readonly InsideFile[]>>(() => insides.get(project) ?? {});
  const [focus, setFocus] = useState(ROOT);
  const [hoverInfo, setHoverInfo] = useState<HexHoverInfo | null>(null);
  const [query, setQuery] = useState('');
  const [heatmapMode, setHeatmapMode] = useState<HexHeatmapMode>('recency');
  const calls = useRef({ onFocus, onPick, onOpenChat, onReady, onResolveConflict });
  calls.current = { onFocus, onPick, onOpenChat, onReady, onResolveConflict };

  const tree = useMemo<HexTree>(
    () => (graph ? buildHexTree(graph, files, chats, sentFrom, Date.now() / 1000) : new Map()),
    [chats, files, graph, sentFrom]
  );

  // Compute real line churn per file and territory for the Churn heatmap mode
  const churnById = useMemo(() => {
    const out = new Map<string, number>();
    const partOfFile = new Map<string, string>();
    for (const p of graph?.parts ?? []) {
      const pid = p.id ? `part:${p.id}` : ROOT;
      for (const [fp] of p.files) partOfFile.set(fp, pid);
    }
    for (const { node } of chats) {
      for (const f of node.files ?? []) {
        const delta = Math.max(1, (f.added ?? 0) + (f.removed ?? 0));
        const fid = `file:${f.path}`;
        out.set(fid, (out.get(fid) ?? 0) + delta);
        const pid = partOfFile.get(f.path);
        if (pid) out.set(pid, (out.get(pid) ?? 0) + delta);
      }
    }
    return out;
  }, [chats, graph]);

  const treeRef = useRef(tree);
  treeRef.current = tree;
  useEffect(() => {
    // "+322 files" is no place to send a task to: the folder they are in is
    const place = (n: HexNode): HexNode => (n.kind === 'more' ? pathTo(treeRef.current, n.id).filter((a) => a.kind !== 'more').pop() ?? n : n);
    const scene = new HexScene(
      svgRef.current!,
      {
        onFocus: (n) => {
          setFocus(n.id);
          setHoverInfo(null);
          calls.current.onFocus(place(n));
        },
        onPick: (n) => calls.current.onPick(place(n)),
        onOpenChat: (chatId, pastKey) => {
          if (calls.current.onOpenChat) calls.current.onOpenChat(chatId, pastKey);
        },
        onShared: (filePath, chatIds) => calls.current.onResolveConflict?.(filePath, chatIds),
        onHover: (info) => setHoverInfo(info),
      },
      room
    );
    sceneRef.current = scene;
    return () => {
      sceneRef.current = null;
      wentTo.current = null;
      scene.destroy();
    };
    // One scene for each project; the room is kept up to date below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project]);

  useEffect(() => {
    if (tree.size > 0) sceneRef.current?.update(tree, graph?.links ?? []);
  }, [graph?.links, tree]);

  useEffect(() => {
    sceneRef.current?.setHeatmap(heatmapMode, churnById);
  }, [churnById, heatmapMode]);
  // What was picked elsewhere is gone to once, as soon as it is on the map. The files are read again and again, and that
  // must not take somebody who has gone on back to it.
  const goTo = pickedFilePath
    ? `file:${pickedFilePath}`
    : pickedPartId
      ? pickedPartId.startsWith('part:')
        ? pickedPartId
        : `part:${pickedPartId}`
      : pickedChatId
        ? `chat:${pickedChatId}`
        : null;
  const wentTo = useRef<string | null>(null);
  useEffect(() => {
    if (!goTo) wentTo.current = null;
    if (hold || !goTo || goTo === wentTo.current || !tree.has(goTo)) return;
    wentTo.current = goTo;
    if (goTo.startsWith('part:')) void sceneRef.current?.go(goTo);
    else sceneRef.current?.reveal(goTo);
  }, [goTo, hold, tree]);

  const resetDone = useRef(resetTick); // a new map starts at the project
  useEffect(() => {
    if (resetTick === resetDone.current) return;
    resetDone.current = resetTick;
    void sceneRef.current?.go(ROOT);
  }, [resetTick]);

  // What is inside a file is read when somebody goes into it
  const path = useMemo(() => pathTo(tree, focus), [focus, tree]);
  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return [...tree.values()].filter(n => (n.kind === 'file' || n.kind === 'part') && n.id.slice(n.id.indexOf(':') + 1).toLowerCase().includes(q)).slice(0, 15);
  }, [query, tree]);
  const legend = {
    recency: ['var(--accent)', 'Recent change', 'Older / unknown'],
    files: ['#829fce', 'More files', 'Fewer files'],
    churn: ['#E0A24E', 'More lines changed', 'No recorded changes'],
    chats: ['#D97757', 'More active chats', 'No active chats'],
  }[heatmapMode];
  // Below the map stands the row of colour buttons: nothing may lie behind it, or it cannot be clicked
  useEffect(() => sceneRef.current?.setRoom({ ...room, top: room.top + 84, bottom: room.bottom + 42 }), [room]);
  const file = path.find((n) => n.kind === 'file')?.id.slice('file:'.length);
  useEffect(() => {
    if (!file || files[file]) return;
    let gone = false;
    const applyStubInsides = () => {
      const stub = getSampleFileInsides(project, file);
      setFiles((prev) => {
        const next = { ...prev, [file]: stub };
        insides.set(project, next);
        return next;
      });
    };
    if (!liveAvailable) {
      applyStubInsides();
      return () => {
        gone = true;
      };
    }
    void apiFetch(`/api/rat/repo-graph?project=${encodeURIComponent(project)}&file=${encodeURIComponent(file)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { inside?: InsideFile[] } | null) => {
        if (gone) return;
        setFiles((prev) => {
          const next = { ...prev, [file]: data?.inside ?? [] };
          insides.set(project, next);
          return next;
        });
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [file, files, liveAvailable, project]);

  const here = path[path.length - 1];
  const totalLinks = useMemo(() => linksWithin(tree, graph?.links ?? [], focus), [focus, graph?.links, tree]);
  const seaLine = useMemo(() => {
    const parts = (graph?.parts ?? []).filter((p) => p.id);
    const files = (graph?.parts ?? []).reduce((sum, p) => sum + (p.fileCount ?? p.files.length), 0);
    const open = chats.filter(({ node }) => isOpen({ kind: 'chat', status: node.status } as HexNode));
    const active = open.filter(({ node }) => node.status === 'running' || node.status === 'needs_you' || node.status === 'queued').length;
    const who = new Map<string, number>();
    for (const { node } of open) for (const f of node.files ?? []) who.set(f.path, (who.get(f.path) ?? 0) + 1);
    const conflicts = [...who.values()].filter((n) => n >= 2).length;
    const bits = [
      `${parts.length} module${parts.length === 1 ? '' : 's'}`,
      `${files} file${files === 1 ? '' : 's'}`,
      `${totalLinks} import${totalLinks === 1 ? '' : 's'}`,
    ];
    if (active) bits.push(`${active} active task${active === 1 ? '' : 's'}`);
    if (conflicts) bits.push(`${conflicts} conflict${conflicts === 1 ? '' : 's'}`);
    return bits.join(' · ');
  }, [chats, graph, totalLinks]);

  return (
    <div className="hex-map cosmic-canvas absolute inset-0 z-10" data-testid="hex-map">
      <svg ref={svgRef} className="hex-board absolute inset-0 h-full w-full touch-none outline-none" role="group" tabIndex={0} aria-label={`Map of ${project}. Arrow keys move, Enter goes in, Escape goes out.`}>
        <defs>
          <radialGradient id="hex-glow">
            <stop offset="0" stopColor="color-mix(in srgb, var(--accent), #FFC08F 40%)" stopOpacity=".30" />
            <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
          </radialGradient>
        </defs>
      </svg>
      {(tree.size === 0 || (failed && !hoverInfo)) && (
        <div
          role="status"
          data-testid="hex-map-state"
          style={tree.size === 0 ? { bottom: room.bottom } : { left: room.left, bottom: room.bottom + 8 }}
          className={`absolute z-20 flex items-center gap-2 text-[12.5px] text-[var(--ink-secondary)] ${
            tree.size === 0 ? 'inset-x-0 top-0 justify-center' : ''
          }`}
        >
          <span>
            {!failed
              ? 'Reading this project’s files…'
              : tree.size === 0
                ? 'Could not read this project’s files.'
                : 'Could not read the files again. This is the last map.'}
          </span>
          {failed && (
            <button
              type="button"
              onClick={() => repoGraphs.refresh(project)}
              className="cursor-pointer rounded-[7px] border border-[var(--border)] px-2.5 py-1 text-[var(--ink)] hover:bg-[var(--bg-subtle)]"
            >
              Try again
            </button>
          )}
        </div>
      )}

      <div className="rat-files-toolbar absolute z-20" style={{left: room.left, right: room.right, top: room.top}}>
        <div className="flex min-w-0 items-center gap-2">
          <nav aria-label="Files location" data-testid="hex-trail" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {path.map((n, i) => <div key={n.id} className="flex shrink-0 items-center gap-1">
              {i > 0 && <ChevronRight size={12} className="text-[var(--muted)]"/>}
              <button type="button" title={n.label} aria-current={i === path.length - 1 ? 'location' : undefined} className="max-w-[180px] truncate rounded px-1.5 py-1 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] aria-[current=location]:font-semibold aria-[current=location]:text-[var(--ink)]" onClick={() => void sceneRef.current?.go(n.id)}>{i === 0 ? 'Files' : n.label}</button>
            </div>)}
          </nav>
          <div className="relative flex w-[min(240px,45%)] shrink-0 items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2">
            <Search size={14} className="shrink-0 text-[var(--muted)]"/>
            <input aria-label="Find file or folder" placeholder="Find file or folder…" value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setQuery(''); } }} className="w-full min-w-0 bg-transparent py-1.5 text-xs outline-none"/>
            {query && <button type="button" aria-label="Clear search" onClick={() => setQuery('')}><X size={13}/></button>}
            {query.trim() && <div className="absolute right-0 top-full mt-1 max-h-[44vh] w-[min(340px,75vw)] overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--bg)] p-1 shadow-xl">
              {results.length ? results.map(n => <button type="button" key={n.id} onClick={() => { void sceneRef.current?.go(n.id); setQuery(''); }} className="block w-full rounded px-2 py-2 text-left hover:bg-[var(--bg-hover)]">
                <div className="truncate text-xs text-[var(--ink)]">{n.label}</div><div className="truncate text-[11px] text-[var(--muted)]">{n.id.slice(n.id.indexOf(':') + 1)}</div>
              </button>) : <div className="p-2 text-xs text-[var(--muted)]">No matching paths</div>}
            </div>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--ink-secondary)]">
          <span>Cluster = folder · tile = item or group</span>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-9 rounded-sm" style={{background: `linear-gradient(90deg, var(--bg-subtle), ${legend[0]})`}}/>{legend[2]} → {legend[1]}</span>
          <span>→ imports</span><span className="text-[var(--warning)]">! shared edits</span><span><span style={{color:"#F5F5F2"}}>●</span> Running · <span style={{color:"#D97757"}}>●</span> Needs you · <span style={{color:"#E06C65"}}>●</span> Failed · <span style={{color:"#6FB592"}}>●</span> Done</span>
        </div>
      </div>

      {/* Live readout for hovered chat pin, static import dependencies, or full territory description */}
      {hoverInfo?.shared ? (
        <div
          data-testid="hex-shared-readout"
          style={{ left: room.left, bottom: room.bottom + 44 }}
          className="orbit-hover-card pointer-events-none absolute z-20 max-w-[380px] rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px] shadow-xl"
        >
          <div className="font-medium text-[var(--ink)] [overflow-wrap:anywhere]">
            {hoverInfo.shared.files.slice(0, 4).map((f) => f.slice(f.lastIndexOf('/') + 1)).join(', ')}
            {hoverInfo.shared.files.length > 4 ? ` +${hoverInfo.shared.files.length - 4}` : ''}
          </div>
          <div className="mt-0.5 text-[var(--ink-secondary)]">
            Changed by {hoverInfo.shared.chats.length} chats at once: {hoverInfo.shared.chats.join(' and ')}
          </div>
        </div>
      ) : hoverInfo?.isChatPin ? (
        <div
          data-testid="hex-chat-pin-readout"
          style={{ left: room.left, bottom: room.bottom + 44 }}
          className="orbit-hover-card pointer-events-none absolute z-20 max-w-[320px] rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px] shadow-xl"
        >
          <div className="flex items-center gap-2">
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: hoverInfo.chatColor ?? 'var(--ink)' }}
            />
            <span className="truncate font-medium text-[var(--ink)]">{hoverInfo.node.label}</span>
          </div>
          <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-[var(--muted)]">
            <span style={{ color: hoverInfo.chatColor }}>{hoverInfo.chatStatus || 'chat'}</span>
            <span aria-hidden="true">·</span>
            <span>Click to open the chat</span>
          </div>
        </div>
      ) : hoverInfo && (hoverInfo.outgoing.length > 0 || hoverInfo.incoming.length > 0 || (hoverInfo.indirect?.length ?? 0) > 0 || hoverInfo.node.about) ? (
        <div
          data-testid="hex-link-readout"
          style={{ left: room.left, bottom: room.bottom + 44 }}
          className="orbit-hover-card pointer-events-none absolute z-20 max-w-[340px] rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px] shadow-xl"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="truncate font-medium text-[var(--ink)]">{hoverInfo.node.label}</span>
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--muted)]">
              {hoverInfo.node.kind === 'part' && hoverInfo.node.inside > 0 ? `${hoverInfo.node.inside} items` : ''}
              {hoverInfo.node.kind === 'part' && hoverInfo.node.inside > 0 && (hoverInfo.outgoing.length > 0 || hoverInfo.incoming.length > 0) ? ' · ' : ''}
              {hoverInfo.outgoing.length > 0 ? `${hoverInfo.outgoing.length} out` : ''}
              {hoverInfo.outgoing.length > 0 && hoverInfo.incoming.length > 0 ? ' · ' : ''}
              {hoverInfo.incoming.length > 0 ? `${hoverInfo.incoming.length} in` : ''}
            </span>
          </div>
          {hoverInfo.node.about && (
            <p className="mt-0.5 text-[11px] leading-snug text-[var(--ink-secondary)]">
              {hoverInfo.node.about}
            </p>
          )}
          {hoverInfo.outgoing.length > 0 && (
            <div className="mt-1 truncate text-[11px] text-[var(--ink-secondary)]">
              <span className="font-mono text-[11px] text-[var(--accent)]">Imports → </span>
              {hoverInfo.outgoing.slice(0, 4).map((o) => o.label).join(', ')}
              {hoverInfo.outgoing.length > 4 ? ` +${hoverInfo.outgoing.length - 4}` : ''}
            </div>
          )}
          {hoverInfo.incoming.length > 0 && (
            <div className="mt-0.5 truncate text-[11px] text-[var(--ink-secondary)]">
              <span className="font-mono text-[11px] text-[var(--ok)]">Used by ← </span>
              {hoverInfo.incoming.slice(0, 4).map((i) => i.label).join(', ')}
              {hoverInfo.incoming.length > 4 ? ` +${hoverInfo.incoming.length - 4}` : ''}
            </div>
          )}
          {(hoverInfo.indirect?.length ?? 0) > 0 && (
            <div className="mt-0.5 truncate text-[11px] text-[var(--ink-secondary)]">
              <span className="font-mono text-[11px] text-[var(--warning)]">Change impact · </span>
              {hoverInfo.indirect!.slice(0, 4).join(', ')}
              {hoverInfo.indirect!.length > 4 ? ` +${hoverInfo.indirect!.length - 4}` : ''}
            </div>
          )}
        </div>
      ) : !failed && tree.size > 0 ? (
        <div
          data-testid="hex-sea-status"
          style={{ left: room.left, bottom: room.bottom + 10 }}
          className="pointer-events-none absolute z-20 font-mono text-[11px] tabular-nums text-[var(--muted)]"
        >
          {seaLine}
        </div>
      ) : null}

      {/* What the open part or file says about itself; a file can be looked at whole */}
      {here && here.kind !== 'chat' && (onReadNode || onPreviewFile) && (
        <div style={{ left: room.left, top: room.top + 58 }} className="absolute z-20 flex items-center gap-1.5">
          {onReadNode && (here.kind === 'part' || here.kind === 'file') && (
            <button
              type="button"
              data-testid="hex-read-focused-node-btn"
              onClick={() => onReadNode(here)}
              className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[12.5px] font-medium text-[var(--ink)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
            >
              <BookOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>Read about it</span>
            </button>
          )}
          {file && onPreviewFile && (
            <button
              type="button"
              data-testid="hex-preview-focused-file-btn"
              onClick={() => onPreviewFile(file)}
              className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[12.5px] font-medium text-[var(--ink)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
            >
              <Eye className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>Open file</span>
            </button>
          )}
        </div>
      )}

      {/* Heatmap view toggle (bottom-right, matching ChatOrbitView's filter control) */}
      <div
        data-testid="hex-heatmap-toggle"
        style={{ right: room.right, bottom: room.bottom + 10 }}
        className="rat-thin-scroll absolute z-20 flex max-w-[calc(100%-32px)] items-center gap-0.5 overflow-x-auto rounded-full border border-[var(--border)] bg-[var(--bg)] p-0.5 text-[11px] shadow-sm"
      >
        {(
          [
            ['recency', 'Recency'],
            ['files', 'File Count'],
            ['churn', 'Churn'],
            ['chats', 'Active Chats'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            data-testid={`hex-heatmap-${id}`}
            aria-pressed={heatmapMode === id}
            onClick={() => setHeatmapMode(id)}
            className={`rounded-full px-2.5 py-0.5 whitespace-nowrap transition-colors cursor-pointer ${
              heatmapMode === id
                ? 'bg-[var(--accent-subtle)] font-medium text-[var(--ink)]'
                : 'text-[var(--muted)] hover:text-[var(--ink)]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
});
