import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Eye } from 'lucide-react';
import { apiFetch } from '../engine/apiToken';
import { ROOT, buildHexTree, cut, layLevel, linksWithin, pathTo, type HexNode, type HexTree, type InsideFile } from '../engine/hexMap';
import { getSampleFileInsides } from '../engine/sampleRepoGraph';
import { repoGraphs } from '../engine/repoGraphSource';
import { useProjectRepoGraph, useRepoGraphState } from '../engine/useProjectRepoGraph';
import type { WorkNode } from '../engine/workGraph';
import { HexScene, warmth, type HexHeatmapMode, type HexHoverInfo, type Room } from './hexScene';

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
  /** When false, falls back directly to deterministic stub RepoGraph data without erroring. */
  liveAvailable?: boolean;
  room: Room;
  onFocus: (node: HexNode) => void;
  onPick: (node: HexNode) => void;
  /** Clicking a status-colored live chat pin on a territory jumps straight to that chat. */
  onOpenChat?: (chatId: string, pastKey?: string) => void;
  /** Opens a file directly in the slide-over Artifact Viewer. */
  onPreviewFile?: (filePath: string) => void;
  /** Opens a Field Note wiki entry for a focused territory or file without blocking normal HexMap navigation. */
  onReadNode?: (node: HexNode) => void;
  /** A click on the staff over a file that several chats change. */
  onResolveConflict?: (filePath: string, chatIds: string[]) => void;
  /** Whether there is a map to show: a folder without files has none. */
  onReady: (ready: boolean) => void;
}

/** Kept between visits, so that file symbols open at once. */
const insides = new Map<string, Record<string, readonly InsideFile[]>>();

export function HexMap({
  project,
  version,
  chats,
  sentFrom,
  pickedChatId,
  pickedFilePath = null,
  pickedPartId = null,
  resetTick = 0,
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
    if (!goTo || goTo === wentTo.current || !tree.has(goTo)) return;
    wentTo.current = goTo;
    if (goTo.startsWith('part:')) void sceneRef.current?.go(goTo);
    else sceneRef.current?.reveal(goTo);
  }, [goTo, tree]);

  const resetDone = useRef(resetTick); // a new map starts at the project
  useEffect(() => {
    if (resetTick === resetDone.current) return;
    resetDone.current = resetTick;
    void sceneRef.current?.go(ROOT);
  }, [resetTick]);

  // What is inside a file is read when somebody goes into it
  const path = useMemo(() => pathTo(tree, focus), [focus, tree]);
  const deep = path.length > 1;
  // Below the map stands the row of colour buttons: nothing may lie behind it, or it cannot be clicked
  useEffect(() => sceneRef.current?.setRoom({ ...room, top: room.top + (deep ? 44 : 0), bottom: room.bottom + 40 }), [deep, room]);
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

  const totalLinks = useMemo(() => linksWithin(tree, graph?.links ?? [], focus), [focus, graph?.links, tree]);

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
          className={`absolute z-20 flex items-center gap-2 text-[13px] text-[var(--ink-secondary)] ${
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

      <HexTrail tree={tree} path={path} left={room.left} onGo={(id) => void sceneRef.current?.go(id)} />

      {/* Live readout for hovered chat pin, static import dependencies, or full territory description */}
      {hoverInfo?.shared ? (
        <div
          data-testid="hex-shared-readout"
          style={{ left: room.left, bottom: room.bottom + 14 }}
          className="orbit-hover-card pointer-events-none absolute z-20 max-w-[380px] rounded-[10px] border border-[var(--border)] bg-[var(--bg)]/92 px-3 py-2 text-[11.5px] shadow-xl backdrop-blur-md"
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
          style={{ left: room.left, bottom: room.bottom + 14 }}
          className="orbit-hover-card pointer-events-none absolute z-20 max-w-[320px] rounded-[10px] border border-[var(--border)] bg-[var(--bg)]/92 px-3 py-2 text-[11.5px] shadow-xl backdrop-blur-md"
        >
          <div className="flex items-center gap-2">
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: hoverInfo.chatColor ?? 'var(--ink)' }}
            />
            <span className="truncate font-medium text-[var(--ink)]">{hoverInfo.node.label}</span>
          </div>
          <div className="mt-0.5 flex items-center gap-2 font-mono text-[10.5px] text-[var(--muted)]">
            <span style={{ color: hoverInfo.chatColor }}>{hoverInfo.chatStatus || 'chat'}</span>
            <span aria-hidden="true">·</span>
            <span>Click to open the chat</span>
          </div>
        </div>
      ) : hoverInfo && (hoverInfo.outgoing.length > 0 || hoverInfo.incoming.length > 0 || hoverInfo.node.about) ? (
        <div
          data-testid="hex-link-readout"
          style={{ left: room.left, bottom: room.bottom + 14 }}
          className="orbit-hover-card pointer-events-none absolute z-20 max-w-[340px] rounded-[10px] border border-[var(--border)] bg-[var(--bg)]/90 px-3 py-2 text-[11.5px] shadow-xl backdrop-blur-md"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="truncate font-medium text-[var(--ink)]">{hoverInfo.node.label}</span>
            <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--muted)]">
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
              <span className="font-mono text-[10px] text-[var(--accent)]">Imports → </span>
              {hoverInfo.outgoing.slice(0, 4).map((o) => o.label).join(', ')}
              {hoverInfo.outgoing.length > 4 ? ` +${hoverInfo.outgoing.length - 4}` : ''}
            </div>
          )}
          {hoverInfo.incoming.length > 0 && (
            <div className="mt-0.5 truncate text-[11px] text-[var(--ink-secondary)]">
              <span className="font-mono text-[10px] text-[var(--ok)]">Used by ← </span>
              {hoverInfo.incoming.slice(0, 4).map((i) => i.label).join(', ')}
              {hoverInfo.incoming.length > 4 ? ` +${hoverInfo.incoming.length - 4}` : ''}
            </div>
          )}
        </div>
      ) : totalLinks > 0 && !failed ? (
        <div
          style={{ left: room.left, bottom: room.bottom + 14 }}
          className="pointer-events-none absolute z-20 flex items-center gap-2 text-[11px] text-[var(--muted)] max-lg:hidden"
        >
          <span className="font-mono tabular-nums">{totalLinks.toLocaleString('en')} import link{totalLinks === 1 ? '' : 's'}</span>
          <span aria-hidden="true">·</span>
          <span>Hover a tile or pin · Click to drill in or open chat</span>
        </div>
      ) : null}

      {/* Quiet Field Note / Preview pills when focused inside a territory or specific file */}
      {(file || (deep && path[path.length - 1]?.kind === 'part')) && (onPreviewFile || onReadNode) && (
        <div
          style={{ left: room.left, top: room.top + 118 }}
          className="absolute z-20 flex items-center gap-1.5"
        >
          {onReadNode && path[path.length - 1] && (
            <button
              type="button"
              data-testid="hex-read-focused-node-btn"
              onClick={() => onReadNode(path[path.length - 1])}
              className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg)]/90 px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink)] shadow-md backdrop-blur-md transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
            >
              <BookOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>Read {path[path.length - 1].label}</span>
            </button>
          )}
          {file && onPreviewFile && (
            <button
              type="button"
              data-testid="hex-preview-focused-file-btn"
              onClick={() => onPreviewFile(file)}
              className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg)]/90 px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink)] shadow-md backdrop-blur-md transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
            >
              <Eye className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>Preview {file.slice(file.lastIndexOf('/') + 1)}</span>
            </button>
          )}
        </div>
      )}

      {/* Heatmap view toggle (bottom-right, matching ChatOrbitView's filter control) */}
      <div
        data-testid="hex-heatmap-toggle"
        style={{ right: room.right, bottom: room.bottom + 14 }}
        className="absolute z-20 flex items-center gap-0.5 rounded-full border border-[var(--border)] bg-[var(--bg)]/84 p-0.5 text-[11px] backdrop-blur-md"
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
}

const W = 104;
const H = 68;
const GAP = 30;

/** The maps one is inside of, each opened out of a hexagon of the one before it. */
function HexTrail({ tree, path, left, onGo }: { tree: HexTree; path: readonly HexNode[]; left: number; onGo: (id: string) => void }) {
  const shown = path.slice(-5);
  const maps = useMemo(
    () =>
      shown.map((n, i) => {
        const boxes = layLevel(tree, n.id);
        const xs = boxes.flatMap((b) => [b.box.left, b.box.left + b.box.width]);
        const ys = boxes.flatMap((b) => [b.box.top, b.box.top + b.box.height]);
        const [l, t, r, b] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
        const k = Math.min((W - 14) / (r - l), (H - 14) / (b - t));
        const dots = boxes.map((o) => ({ id: o.node.id, x: W / 2 + (o.x - (l + r) / 2) * k, y: H / 2 + (o.y - (t + b) / 2) * k, on: warmth(o.node.at), hub: o.hub, chat: o.node.kind === 'chat' }));
        return { n, dots, next: dots.find((d) => d.id === shown[i + 1]?.id) ?? dots.find((d) => shown[i + 1] && pathTo(tree, d.id).some((a) => a.id === shown[i + 1].id)) };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [path, tree]
  );
  if (path.length < 2) return null;
  const at = (i: number) => i * (W + GAP);
  return (
    <nav aria-label="Where you are" data-testid="hex-trail" style={{ left }} className="absolute top-[54px] z-20">
      <svg width={at(maps.length) - GAP} height={H + 20} className="block overflow-visible">
        {maps.map(({ n, dots, next }, i) => (
          <g key={n.id} transform={`translate(${at(i)} 0)`}>
            {next && <path d={`M${next.x} ${next.y - 4}L${W + GAP} 0V${H}L${next.x} ${next.y + 4}Z`} className="hex-beam" />}
            <g
              role="button"
              tabIndex={0}
              aria-label={`Go to ${n.label}`}
              aria-current={i === maps.length - 1 ? 'location' : undefined}
              className={`hex-mini-map${i === maps.length - 1 ? ' here' : ''}`}
              onClick={() => onGo(n.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onGo(n.id);
                }
              }}
            >
              <rect width={W} height={H} rx={8} />
              {dots.map((d) => (
                <path key={d.id} d={dot(d.x, d.y, d.hub ? 4.4 : 3.2)} fill={d.chat ? 'var(--ink-secondary)' : 'var(--accent)'} fillOpacity={d.hub ? 1 : 0.25 + 0.6 * d.on} />
              ))}
              {next && <path d={dot(next.x, next.y, 6)} className="hex-here" />}
              {/* The one that is open has its name over the map */}
              {i < maps.length - 1 && (
                <text x={W / 2} y={H + 15}>
                  {cut(n.label, 16)}
                </text>
              )}
            </g>
          </g>
        ))}
      </svg>
    </nav>
  );
}

const dot = (x: number, y: number, r: number): string =>
  `M${Array.from({ length: 6 }, (_, i) => `${(x + r * Math.cos(-Math.PI / 2 + (i * Math.PI) / 3)).toFixed(1)} ${(y + r * Math.sin(-Math.PI / 2 + (i * Math.PI) / 3)).toFixed(1)}`).join('L')}Z`;
