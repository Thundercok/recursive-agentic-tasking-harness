import { useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '../engine/apiToken';
import { ROOT, buildHexTree, cut, layLevel, pathTo, type HexNode, type HexTree, type InsideFile, type RepoGraphPayload } from '../engine/hexMap';
import type { WorkNode } from '../engine/workGraph';
import { HexScene, warmth, type Room } from './hexScene';

interface HexMapProps {
  project: string;
  /** Changes when a turn ended or the list was read again: the files may have changed. */
  version: unknown;
  chats: ReadonlyArray<{ node: WorkNode; pastKey?: string }>;
  /** Chat id -> the part it was sent from, until its files say where it belongs. */
  sentFrom: Readonly<Record<string, string>>;
  pickedChatId: string | null;
  room: Room;
  onFocus: (node: HexNode) => void;
  onPick: (node: HexNode) => void;
  /** Whether there is a map to show: a folder without files has none. */
  onReady: (ready: boolean) => void;
}

/** Kept between visits, so that a project opens at once. */
const graphs = new Map<string, RepoGraphPayload>();
const insides = new Map<string, Record<string, readonly InsideFile[]>>();
const asked = new Set<string>();

export function HexMap({ project, version, chats, sentFrom, pickedChatId, room, onFocus, onPick, onReady }: HexMapProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const sceneRef = useRef<HexScene | null>(null);
  const [graph, setGraph] = useState<RepoGraphPayload | null>(() => graphs.get(project) ?? null);
  const [files, setFiles] = useState<Record<string, readonly InsideFile[]>>(() => insides.get(project) ?? {});
  const [focus, setFocus] = useState(ROOT);
  const calls = useRef({ onFocus, onPick, onReady });
  calls.current = { onFocus, onPick, onReady };

  useEffect(() => {
    let gone = false;
    const url = `/api/rat/repo-graph?project=${encodeURIComponent(project)}`;
    const read = async (): Promise<RepoGraphPayload | null> => {
      const res = await apiFetch(url);
      return res.ok ? ((await res.json()) as RepoGraphPayload) : null;
    };
    void (async () => {
      try {
        const got = await read();
        if (gone) return;
        const usable = Boolean(got?.available && got.parts?.some((p) => p.files.length > 0));
        if (!usable) {
          if (!graphs.has(project)) calls.current.onReady(false);
          return;
        }
        graphs.set(project, got!);
        setGraph(got);
        calls.current.onReady(true);
        if (got!.explained || asked.has(project)) return;
        asked.add(project); // once for each project: the answer is kept beside the chats
        const said = await apiFetch('/api/rat/repo-graph/explain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ project, language: navigator.language || 'en' }),
        });
        const again = said.ok ? await read() : null;
        if (again?.available) {
          graphs.set(project, again);
          if (!gone) setGraph(again);
        }
      } catch {
        if (!gone && !graphs.has(project)) calls.current.onReady(false);
      }
    })();
    return () => {
      gone = true;
    };
  }, [project, version]);

  const tree = useMemo<HexTree>(
    () => (graph ? buildHexTree(graph, files, chats, sentFrom, Date.now() / 1000) : new Map()),
    [chats, files, graph, sentFrom]
  );

  useEffect(() => {
    const scene = new HexScene(
      svgRef.current!,
      {
        onFocus: (n) => {
          setFocus(n.id);
          calls.current.onFocus(n);
        },
        onPick: (n) => calls.current.onPick(n),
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
    if (tree.size > 0) sceneRef.current?.update(tree);
  }, [tree]);
  useEffect(() => {
    if (pickedChatId) sceneRef.current?.reveal(`chat:${pickedChatId}`);
  }, [pickedChatId]);

  // What is inside a file is read when somebody goes into it
  const path = useMemo(() => pathTo(tree, focus), [focus, tree]);
  const deep = path.length > 1;
  useEffect(() => sceneRef.current?.setRoom({ ...room, top: room.top + (deep ? 44 : 0) }), [deep, room]);
  const file = path.find((n) => n.kind === 'file')?.id.slice('file:'.length);
  useEffect(() => {
    if (!file || files[file]) return;
    let gone = false;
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
  }, [file, files, project]);

  return (
    <div className="hex-map absolute inset-0 z-10 bg-[var(--bg)]" data-testid="hex-map">
      <svg ref={svgRef} className="absolute inset-0 h-full w-full touch-none" role="img" aria-label={`Map of ${project}`}>
        <defs>
          <radialGradient id="hex-glow">
            <stop offset="0" stopColor="color-mix(in srgb, var(--accent), #FFC08F 40%)" stopOpacity=".30" />
            <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
          </radialGradient>
        </defs>
      </svg>
      <HexTrail tree={tree} path={path} left={room.left} onGo={(id) => void sceneRef.current?.go(id)} />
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
              <text x={W / 2} y={H + 15}>
                {cut(n.label, 16)}
              </text>
            </g>
          </g>
        ))}
      </svg>
    </nav>
  );
}

const dot = (x: number, y: number, r: number): string =>
  `M${Array.from({ length: 6 }, (_, i) => `${(x + r * Math.cos(-Math.PI / 2 + (i * Math.PI) / 3)).toFixed(1)} ${(y + r * Math.sin(-Math.PI / 2 + (i * Math.PI) / 3)).toFixed(1)}`).join('L')}Z`;
