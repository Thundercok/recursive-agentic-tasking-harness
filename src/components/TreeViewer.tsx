import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readJsonBody } from '../engine/httpJson';
import {
  LIVE,
  STATE_MARK,
  STATE_WORD,
  TREE_WORD,
  depth,
  eventLine,
  eventsFor,
  fmtSecs,
  fmtTokens,
  headerParts,
  mergeEvents,
  orderedNodes,
  shortModel,
  spendLabel,
  type TreeData,
  type TreeEvent,
  type TreeNode,
  type TreeSummary,
  treeSpend,
} from '../engine/treeView';

// A viewer of /tree runs: the saved tree and its ordered event log, polled while the tree runs.
// Left: the tree's rows. Right: the selected row's detail and its events. One column on a phone.

const STATE_COLOR: Record<string, string> = {
  done: 'text-[var(--accent-deep)]',
  failed: 'text-[#b4232c]',
  skipped: 'text-[#8a6100]',
  needs_you: 'text-[#8a6100]',
  running: 'text-[var(--accent)]',
  waiting: 'text-[var(--muted)]',
};

function go(id: string) {
  window.location.hash = id ? `#/trees/${id}` : '#/trees';
}

function TreeList({ trees, error }: { trees: TreeSummary[] | null; error: string }) {
  if (error) return <p className="p-4 text-[13px] text-[var(--muted)]">{error}</p>;
  if (trees === null) return <p className="p-4 text-[13px] text-[var(--muted)]">Loading…</p>;
  if (!trees.length) {
    return (
      <p className="p-4 text-[13px] text-[var(--muted)]">
        No trees yet. Run <code>/tree &lt;task&gt;</code> in the rat shell.
      </p>
    );
  }
  return (
    <ul data-testid="tree-list" className="divide-y divide-[var(--hairline)]">
      {trees.map((t) => (
        <li key={t.id}>
          <button
            type="button"
            onClick={() => go(t.id)}
            className="flex w-full min-w-0 items-baseline gap-3 px-4 py-3 text-left hover:bg-[var(--accent-subtle)] focus-visible:bg-[var(--accent-subtle)] focus-visible:outline-none"
          >
            <span className="w-[9.5rem] shrink-0 font-mono text-[12px] text-[var(--muted)]">
              {TREE_WORD[t.status] ?? t.status}
            </span>
            <span className="min-w-0 flex-1 truncate text-[14px]">{t.goal || '(no goal)'}</span>
            <span className="shrink-0 font-mono text-[12px] text-[var(--muted)]">
              {t.leaves ? `${t.done}/${t.leaves} · ` : ''}
              {treeSpend(t)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function NodeRow({ tree, node, selected, onSelect }: { tree: TreeData; node: TreeNode; selected: boolean; onSelect: () => void }) {
  const goal = node.id === 'root' ? `direct attempt: ${tree.goal.split('\n')[0]}` : node.goal.split('\n')[0];
  const pad = Math.max(0, depth(node) - 1);
  return (
    <li>
      <button
        type="button"
        aria-current={selected ? 'true' : undefined}
        onClick={onSelect}
        className={`grid w-full grid-cols-[1.25rem_5.5rem_minmax(0,1fr)_auto] items-baseline gap-x-2 px-3 py-2 text-left font-mono text-[12.5px] focus-visible:outline-none ${
          selected ? 'bg-[var(--accent-subtle)]' : 'hover:bg-[var(--accent-subtle)]'
        }`}
      >
        <span aria-hidden="true" className={STATE_COLOR[node.status] ?? ''}>
          {STATE_MARK[node.status] ?? '·'}
        </span>
        <span className={STATE_COLOR[node.status] ?? ''}>{STATE_WORD[node.status] ?? node.status}</span>
        <span className="min-w-0 truncate" style={{ paddingLeft: `${pad * 1.25}rem` }}>
          <span className="text-[var(--muted)]">{node.id} </span>
          <span className="font-sans text-[13.5px] text-[var(--ink)]">{goal}</span>
        </span>
        <span className="text-right text-[var(--muted)]">
          <span className="hidden sm:inline">{shortModel(node.model)} </span>
          {node.calls ? fmtSecs(node.seconds) : ''} {spendLabel(node)}
        </span>
      </button>
    </li>
  );
}

function NodeDetail({ tree, node, events }: { tree: TreeData; node: TreeNode; events: TreeEvent[] }) {
  const check = node.id === 'root' ? tree.root_check : node.check;
  const rows: Array<[string, string]> = [];
  if (node.result) rows.push(['result', node.result]);
  if (node.changed_files?.length || node.diff_stat) {
    rows.push(['changed', `${(node.changed_files || []).join(', ')}${node.diff_stat ? `  (${node.diff_stat})` : ''}`]);
  }
  rows.push(['check', check || '(none: the result is unverified)']);
  if (node.depends_on?.length) rows.push(['after', node.depends_on.join(', ')]);
  if (node.calls) {
    rows.push([
      'calls',
      [
        `${node.calls} · attempts ${node.attempts ?? 0} · replans ${node.replans ?? 0}`,
        node.lane,
        node.tokens ? `${fmtTokens(node.tokens)} tokens` : '',
        node.cost_usd ? `$${node.cost_usd.toFixed(4)}` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    ]);
  }
  const mine = eventsFor(events, node.id);
  return (
    <section aria-label={`step ${node.id}`} data-testid="tree-node-detail" className="flex min-h-0 flex-col gap-4 p-4">
      <header>
        <p className={`font-mono text-[12px] ${STATE_COLOR[node.status] ?? ''}`}>
          {STATE_MARK[node.status] ?? '·'} {STATE_WORD[node.status] ?? node.status} · {node.id}
        </p>
        <h2 className="mt-1 text-[15px] font-semibold leading-snug text-[var(--ink)]">
          {node.id === 'root' ? tree.goal.split('\n')[0] : node.goal}
        </h2>
      </header>
      <dl className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-[var(--muted)]">{k}</dt>
            <dd className="break-words font-mono text-[12.5px]">{v}</dd>
          </div>
        ))}
      </dl>
      {node.error_lines?.length ? (
        <pre className="whitespace-pre-wrap break-words rounded-md bg-[var(--bg-code)] p-3 font-mono text-[12px] leading-relaxed text-[#f3d6d6]">
          {node.error_lines.slice(-8).join('\n')}
        </pre>
      ) : null}
      <div className="min-h-0">
        <h3 className="mb-1.5 text-[12px] font-semibold uppercase tracking-wide text-[var(--muted)]">
          {node.id === 'root' ? 'Event log' : 'Events'}
        </h3>
        <ol data-testid="tree-events" className="space-y-0.5 font-mono text-[12px]">
          {mine.length ? (
            mine.map((e) => (
              <li key={e.seq} className="flex gap-2">
                <span className="w-8 shrink-0 text-right text-[var(--muted)]">{e.seq}</span>
                <span className="min-w-0 break-words">{eventLine(e)}</span>
              </li>
            ))
          ) : (
            <li className="text-[var(--muted)]">no events yet</li>
          )}
        </ol>
      </div>
    </section>
  );
}

export function TreeViewer({ treeId, onClose }: { treeId: string; onClose: () => void }) {
  const [trees, setTrees] = useState<TreeSummary[] | null>(null);
  const [listError, setListError] = useState('');
  const [tree, setTree] = useState<TreeData | null>(null);
  const [events, setEvents] = useState<TreeEvent[]>([]);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('root');
  const lastSeq = useRef(0);
  const detailRef = useRef<HTMLDivElement>(null);

  const loadList = useCallback(async () => {
    try {
      const resp = await fetch('/api/rat-core/trees');
      const body = await readJsonBody<{ available?: boolean; reason?: string; trees?: TreeSummary[] }>(resp);
      if (!resp.ok || !body) throw new Error(`HTTP ${resp.status}`);
      setTrees(body.trees ?? []);
      setListError(body.available === false ? body.reason || 'The rat core is not available.' : '');
    } catch (exc) {
      setListError(`Could not load trees: ${exc instanceof Error ? exc.message : String(exc)}`);
    }
  }, []);

  useEffect(() => {
    if (treeId) return;
    void loadList();
    const timer = window.setInterval(() => void loadList(), 5000);
    return () => window.clearInterval(timer);
  }, [treeId, loadList]);

  useEffect(() => {
    if (!treeId) return;
    let stop = false;
    let timer = 0;
    lastSeq.current = 0;
    setTree(null);
    setEvents([]);
    setError('');
    setSelected('root');
    const poll = async () => {
      try {
        const resp = await fetch(`/api/rat-core/trees/${treeId}?after=${lastSeq.current}`);
        const body = await readJsonBody<{ ok: boolean; error?: string; tree?: TreeData; events?: TreeEvent[] }>(resp);
        if (stop) return;
        if (!body?.ok || !body.tree) {
          setError(body?.error || `Could not load tree ${treeId} (HTTP ${resp.status}).`);
          return;
        }
        const fresh = body.events ?? [];
        if (fresh.length) lastSeq.current = Math.max(lastSeq.current, ...fresh.map((e) => e.seq));
        setTree(body.tree);
        setEvents((have) => mergeEvents(have, fresh));
        setError('');
        if (LIVE.has(body.tree.status)) timer = window.setTimeout(() => void poll(), 1000);
      } catch (exc) {
        if (!stop) {
          setError(`Could not load tree ${treeId}: ${exc instanceof Error ? exc.message : String(exc)}`);
          timer = window.setTimeout(() => void poll(), 3000);
        }
      }
    };
    void poll();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [treeId]);

  const rows = useMemo(() => (tree ? orderedNodes(tree) : []), [tree]);
  const node = rows.find((n) => n.id === selected) ?? rows[0];
  const choose = (id: string) => {
    setSelected(id);
    if (window.matchMedia?.('(max-width: 767px)').matches) {
      window.setTimeout(() => detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30);
    }
  };

  return (
    <div data-testid="tree-viewer" className="flex h-dvh w-full flex-col overflow-hidden bg-[var(--bg-surface)] text-[var(--ink)]">
      <header className="flex shrink-0 items-center gap-3 border-b border-[var(--hairline)] px-4 py-2.5">
        <button
          type="button"
          onClick={treeId ? () => go('') : onClose}
          className="rounded-md px-2 py-1 text-[13px] text-[var(--accent-deep)] hover:bg-[var(--accent-subtle)]"
        >
          ← {treeId ? 'Trees' : 'Desk'}
        </button>
        <h1 className="min-w-0 flex-1 break-words font-mono text-[12.5px] text-[var(--ink-secondary)]">
          {tree ? headerParts(tree).join(' · ') : treeId ? `tree ${treeId}` : 'Trees'}
        </h1>
        {tree && LIVE.has(tree.status) ? (
          <span className="shrink-0 font-mono text-[11px] text-[var(--muted)]">live</span>
        ) : null}
      </header>

      {!treeId ? (
        <main className="min-h-0 flex-1 overflow-y-auto">
          <TreeList trees={trees} error={listError} />
        </main>
      ) : error && !tree ? (
        <p className="p-4 text-[13px] text-[var(--muted)]">{error}</p>
      ) : !tree || !node ? (
        <p className="p-4 text-[13px] text-[var(--muted)]">Loading…</p>
      ) : (
        <main className="min-h-0 flex-1 overflow-y-auto md:grid md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] md:overflow-hidden">
          <div className="md:min-h-0 md:overflow-y-auto md:border-r md:border-[var(--hairline)]">
            {tree.plan_why && tree.nodes.length ? (
              <p className="px-4 pt-3 text-[12.5px] text-[var(--muted)]">plan: {tree.plan_why}</p>
            ) : null}
            <ul data-testid="tree-rows" className="py-1.5">
              {rows.map((n) => (
                <NodeRow key={n.id} tree={tree} node={n} selected={n.id === node.id} onSelect={() => choose(n.id)} />
              ))}
            </ul>
            {!LIVE.has(tree.status) && tree.reason ? (
              <p className="px-4 pb-3 text-[12.5px] text-[var(--ink-secondary)]">{tree.reason}</p>
            ) : null}
            {error ? <p className="px-4 pb-3 text-[12px] text-[#b4232c]">{error}</p> : null}
          </div>
          <div ref={detailRef} className="border-t border-[var(--hairline)] md:min-h-0 md:overflow-y-auto md:border-t-0">
            <NodeDetail tree={tree} node={node} events={events} />
          </div>
        </main>
      )}
    </div>
  );
}
