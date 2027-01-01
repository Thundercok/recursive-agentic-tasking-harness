/** What `rat/turns_left.py` and `rat/health.py` measured, put into the few words the Desk shows. */

export interface UsagePool {
  pool: string;
  status: 'ok' | 'low' | 'blocked' | 'unsynced';
  /** Turns until the limit that ends first: the 5-hour window, or the week when that has less left. */
  nowTurns: number | null;
  nowPct: number | null;
  weekTurns: number | null;
  weekPct: number | null;
  fiveHourPct: number | null;
  /** Unix seconds; null when full or unknown. */
  refillAt: number | null;
  ageSeconds: number | null;
  /** Dollars spent past an empty limit. */
  paidUsd: number;
  creditsLeft: number | null;
}

export interface ChatHealth {
  level: 'ok' | 'drifting' | 'rot';
  verdict: string;
  /** Room left in the conversation; null when the agent does not report its size. */
  memoryPct: number | null;
  onTrackPct: number;
}

export type Tone = 'ok' | 'low' | 'empty' | 'unknown';

export interface UsageRow {
  name: string;
  /** The large number, for now; the small one beside it is the week. */
  now: string;
  week: string;
  note: string;
  /** The same in words, for screen readers and the tooltip. */
  label: string;
  cells: number;
  tone: Tone;
}

export const CELLS = 10;

export const POOL_NAMES: Record<string, string> = {
  claude: 'Claude',
  'agy-claude': 'Antigravity · Claude',
  'agy-gemini': 'Antigravity · Gemini',
};

/** An estimate, so 77 reads as 75. Small numbers stay exact: there each turn counts. */
export function roundTurns(turns: number): number {
  return turns >= 20 ? Math.round(turns / 5) * 5 : turns;
}

/** Something left always lights one cell. */
export function litCells(pct: number): number {
  return pct <= 0 ? 0 : Math.max(1, Math.min(CELLS, Math.round(pct / CELLS)));
}

export function refillText(refillAt: number, now: Date): string {
  const at = new Date(refillAt * 1000);
  const time = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  if (at.toDateString() === now.toDateString()) return time;
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][at.getDay()]} ${time}`;
}

function ageText(seconds: number | null): string {
  if (seconds === null || seconds < 3600) return '';
  const h = Math.floor(seconds / 3600);
  return h < 24 ? `read ${h}h ago` : `read ${Math.floor(h / 24)}d ago`;
}

const join = (...parts: string[]) => parts.filter(Boolean).join(' · ');

function toRow(name: string, p: UsagePool, now: Date): UsageRow {
  const age = ageText(p.ageSeconds);
  if (p.nowPct === null) {
    return { name, now: '—', week: '', note: 'Not measured yet', label: `${name}: not measured yet`, cells: 0, tone: 'unknown' };
  }
  const back = p.refillAt === null ? '' : `Back at ${refillText(p.refillAt, now)}`;
  if (p.status === 'blocked' || p.nowPct <= 0) {
    // Past the limit each turn costs money, so the money takes the place of the turns. It shows at no other time.
    const paid = p.paidUsd > 0;
    const big = paid ? `$${p.paidUsd.toFixed(2)}` : '0';
    const credits = p.creditsLeft === null ? '' : `${p.creditsLeft.toLocaleString('en-US')} credits left`;
    const note = join(paid ? 'Your own money' : '', credits, back || 'Refill time unknown', age);
    return { name, now: big, week: '', note, label: `${name}: ${paid ? `${big} spent past the limit` : 'nothing left'}`, cells: 0, tone: 'empty' };
  }
  const inTurns = p.nowTurns !== null;
  const big = inTurns ? String(roundTurns(p.nowTurns ?? 0)) : `${Math.round(p.nowPct)}%`;
  const week = inTurns
    ? p.weekTurns === null
      ? ''
      : String(roundTurns(p.weekTurns))
    : p.weekPct === null
      ? ''
      : `${Math.round(p.weekPct)}%`;
  const winParts: string[] = [];
  if (p.fiveHourPct !== null) winParts.push(`5h ${Math.round(p.fiveHourPct)}%`);
  if (p.weekPct !== null) winParts.push(`wk ${Math.round(p.weekPct)}%`);
  return {
    name,
    now: big,
    week,
    note: join(winParts.join(' · ') || (inTurns ? 'Turns left' : 'Left'), back, age),
    label: `${name}: about ${big}${inTurns ? ' turns' : ''} left now${week ? `, ${week} this week` : ''}${winParts.length ? ` (${winParts.join(', ')})` : ''}`,
    cells: litCells(p.nowPct),
    tone: p.nowPct < 15 || (inTurns && (p.nowTurns ?? 0) <= 10) ? 'low' : 'ok',
  };
}

/** One row per usage limit so each model family shows its own fuel and refill time. */
export function usageRows(pools: readonly UsagePool[], now: Date): UsageRow[] {
  const rows: UsageRow[] = [];
  for (const id of ['claude', 'agy-gemini', 'agy-claude']) {
    const p = pools.find((x) => x.pool === id);
    if (p) rows.push(toRow(POOL_NAMES[id] ?? id, p, now));
  }
  return rows;
}

/** Same cut-offs as `rat/health.py`: context turns to a warning at 65% used and to a problem at 85%. */
export function memoryTone(pct: number): Tone {
  return pct <= 15 ? 'empty' : pct <= 35 ? 'low' : 'ok';
}

export function onTrackTone(pct: number): Tone {
  return pct < 40 ? 'empty' : pct < 75 ? 'low' : 'ok';
}

const LANE_POOL: Record<string, string> = {
  claude: 'claude',
  'agy-claude': 'agy-claude',
  'agy-gemini': 'agy-gemini',
  'agy-cheap': 'agy-gemini',
  'agy-orch': 'agy-gemini',
};

export interface OutOfTurns {
  /** `Claude is out of turns · back at 04:20` */
  text: string;
  /** Another agent that still has some, to send with instead. */
  other: { agent: 'claude' | 'agy-gemini' | 'agy-claude'; name: string } | null;
}

/** Warn before a pinned lane with little or no quota; null when it is healthy or its pool is unknown. */
export function outOfTurns(pools: readonly UsagePool[] | null, agent: string, now: Date): OutOfTurns | null {
  const isEmpty = (p: UsagePool) => p.status === 'blocked' || (p.nowPct !== null && p.nowPct <= 0);
  const mine = (pools ?? []).find((p) => p.pool === LANE_POOL[agent]);
  const blocked = mine ? isEmpty(mine) : false;
  const low = Boolean(mine && (mine.status === 'low' || (mine.nowPct !== null && mine.nowPct < 15)));
  if (!mine || (!blocked && !low)) return null;
  const knownPcts = [mine.nowPct, mine.fiveHourPct, mine.weekPct].filter((pct): pct is number => pct !== null);
  const lowestPct = knownPcts.length > 0 ? Math.min(...knownPcts) : null;
  const lowDetail = mine.nowTurns !== null && mine.nowTurns <= 10
    ? `${mine.nowTurns} turns left`
    : lowestPct === null
      ? 'limited quota'
      : `${Math.round(lowestPct)}% left in its tightest window`;
  const free = (pools ?? [])
    .filter((p) => p.pool !== mine.pool && p.nowPct !== null && !isEmpty(p))
    .sort((a, b) => (b.nowPct ?? 0) - (a.nowPct ?? 0))[0];
  const back = mine.refillAt === null ? '' : ` · back at ${refillText(mine.refillAt, now)}`;
  return {
    text: blocked
      ? `${POOL_NAMES[mine.pool]} is out of turns${back}`
      : `${POOL_NAMES[mine.pool]} is low · ${lowDetail}${back}`,
    other: free ? { agent: free.pool as 'claude' | 'agy-gemini' | 'agy-claude', name: POOL_NAMES[free.pool] } : null,
  };
}
