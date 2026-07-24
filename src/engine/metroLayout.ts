export type Leg = {
  agent: string;
  effort: string;
};

export type Task = {
  id: string;
  line: string;
  name: string;
  date: string;
  turns: number;
  status: 'open' | 'done' | 'stuck';
  stuck_on?: string;
  settled: string;
  next: string;
  legs: Leg[];
};

export type Line = {
  id: string;
  name: string;
  color: string;
};

export type MetroMapProps = {
  lines: Line[];
  tasks: Task[];
  current: string | null;
  onOpenTask: (id: string) => void;
};

export interface PositionedStation {
  task: Task;
  lineId: string;
  lineColor: string;
  index: number;
  x: number;
  y: number;
  radius: number;
  hitRadius: number;
  labelLines: string[];
  subLabel: string;
}

export interface PositionedLine {
  line: Line;
  rowIndex: number;
  y: number;
  railStartX: number;
  railEndX: number | null;
  stations: PositionedStation[];
}

export interface MetroLayout {
  lines: PositionedLine[];
  stationsById: Record<string, PositionedStation>;
  labelWidth: number;
  trackWidth: number;
  height: number;
}

export const METRO_STEP_X = 136;
export const METRO_TRACK_START_X = 76;
export const METRO_TRACK_END_PAD = 76;
export const METRO_ROW_START_Y = 74;
export const METRO_ROW_GAP_Y = 122;
export const METRO_BOTTOM_PAD = 56;
export const METRO_RAIL_START_X = 12;
export const METRO_LABEL_LINE_HEIGHT = 17;
export const METRO_MAX_LINE_CHARS = 14;
export const METRO_MIN_LABEL_COL_WIDTH = 76;
export const METRO_MAX_LABEL_COL_WIDTH = 124;

export function stationRadius(turns: number): number {
  const safeTurns = Number.isFinite(turns) && turns > 0 ? turns : 0;
  return Math.min(22, Math.round(7 + Math.sqrt(safeTurns)));
}

function clampLine(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Wraps a station name into at most two balanced lines that fit safely inside
 * one station column without overlapping adjacent stations.
 */
export function wrapStationLabel(
  rawName: string,
  maxLineChars: number = METRO_MAX_LINE_CHARS
): string[] {
  const name = rawName.trim().replace(/\s+/g, ' ');
  if (!name) return [''];

  if (name.length <= 9) return [name];

  if (!name.includes(' ')) {
    if (name.length <= maxLineChars) return [name];
    const splitAt = Math.min(maxLineChars, Math.ceil(name.length / 2));
    return [name.slice(0, splitAt), clampLine(name.slice(splitAt), maxLineChars)];
  }

  const words = name.split(' ');
  let best = 1;
  let bestWorst = Infinity;
  for (let i = 1; i < words.length; i += 1) {
    const first = words.slice(0, i).join(' ').length;
    const second = words.slice(i).join(' ').length;
    const worst = Math.max(first, second);
    if (worst < bestWorst) {
      bestWorst = worst;
      best = i;
    }
  }

  const line1 = words.slice(0, best).join(' ');
  const line2 = words.slice(best).join(' ');
  return [clampLine(line1, maxLineChars), clampLine(line2, maxLineChars)];
}

export function formatStationSubLabel(task: Pick<Task, 'status' | 'date'>): string {
  if (task.status === 'stuck') return 'stuck';
  if (task.status === 'open') return 'open';
  return task.date.length >= 10 ? task.date.slice(5, 10) : task.date;
}

export function formatTaskLegs(legs: Leg[]): string {
  return legs
    .map((leg) => `${leg.agent.trim()} ${leg.effort.trim()}`.trim())
    .filter(Boolean)
    .join('  →  ');
}

export function countStuckPeers(tasks: Task[], task: Pick<Task, 'id' | 'stuck_on'>): number {
  const key = task.stuck_on?.trim();
  if (!key) return 0;
  let count = 0;
  for (const other of tasks) {
    if (other.id !== task.id && other.stuck_on?.trim() === key) {
      count += 1;
    }
  }
  return count;
}

export function computeLabelColumnWidth(lines: Line[]): number {
  const maxChars = lines.reduce((acc, line) => Math.max(acc, line.name.trim().length), 0);
  const estimated = Math.round(maxChars * 9.5) + 20;
  return Math.max(METRO_MIN_LABEL_COL_WIDTH, Math.min(METRO_MAX_LABEL_COL_WIDTH, estimated));
}

export function resolveInitialSelectedTaskId(
  tasks: Task[],
  current: string | null
): string | null {
  if (tasks.length === 0) return null;
  if (current && tasks.some((t) => t.id === current)) {
    return current;
  }
  let newest = tasks[0];
  for (let i = 1; i < tasks.length; i += 1) {
    if (tasks[i].date.localeCompare(newest.date) >= 0) {
      newest = tasks[i];
    }
  }
  return newest.id;
}

/**
 * Pure deterministic layout for the metro map.
 * Each line's tasks are sorted ascending by YYYY-MM-DD (preserving input order
 * for ties), and placed at fixed horizontal intervals so appending a newer task
 * never shifts existing stations.
 */
export function computeMetroLayout(lines: Line[], tasks: Task[]): MetroLayout {
  const labelWidth = computeLabelColumnWidth(lines);
  const positionedLines: PositionedLine[] = [];
  const stationsById: Record<string, PositionedStation> = {};
  let maxStationsInRow = 0;

  lines.forEach((line, rowIndex) => {
    const y = METRO_ROW_START_Y + rowIndex * METRO_ROW_GAP_Y;
    const rowTasks = tasks
      .filter((t) => t.line === line.id)
      .sort((a, b) => a.date.localeCompare(b.date));

    if (rowTasks.length > maxStationsInRow) {
      maxStationsInRow = rowTasks.length;
    }

    const stations: PositionedStation[] = rowTasks.map((task, index) => {
      const x = METRO_TRACK_START_X + index * METRO_STEP_X;
      const radius = stationRadius(task.turns);
      const station: PositionedStation = {
        task,
        lineId: line.id,
        lineColor: line.color,
        index,
        x,
        y,
        radius,
        hitRadius: Math.max(radius + 7, 22),
        labelLines: wrapStationLabel(task.name),
        subLabel: formatStationSubLabel(task),
      };
      stationsById[task.id] = station;
      return station;
    });

    const lastStation = stations[stations.length - 1];
    positionedLines.push({
      line,
      rowIndex,
      y,
      railStartX: METRO_RAIL_START_X,
      railEndX: lastStation ? lastStation.x : null,
      stations,
    });
  });

  const trackWidth =
    maxStationsInRow > 0
      ? METRO_TRACK_START_X + (maxStationsInRow - 1) * METRO_STEP_X + METRO_TRACK_END_PAD
      : METRO_TRACK_START_X + METRO_TRACK_END_PAD;

  const height =
    lines.length > 0
      ? METRO_ROW_START_Y + (lines.length - 1) * METRO_ROW_GAP_Y + METRO_BOTTOM_PAD
      : METRO_ROW_START_Y + METRO_BOTTOM_PAD;

  return {
    lines: positionedLines,
    stationsById,
    labelWidth,
    trackWidth,
    height,
  };
}

/**
 * Computes the horizontal scroll offset needed to center a station inside the
 * scrollable track viewport, clamped to valid scroll bounds.
 */
export function computeScrollLeftForStation(
  stationX: number,
  viewportWidth: number,
  trackWidth: number
): number {
  if (viewportWidth <= 0 || trackWidth <= viewportWidth) return 0;
  const maxScroll = Math.max(0, trackWidth - viewportWidth);
  const desired = Math.round(stationX - viewportWidth / 2);
  return Math.max(0, Math.min(maxScroll, desired));
}

export interface LabelBox {
  id: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * Estimates axis-aligned bounding boxes for every station label (using a
 * conservative 8.5px per character at 14px sans-serif) for layout verification.
 */
export function estimateStationLabelBoxes(
  layout: MetroLayout,
  charWidthPx = 8.5
): LabelBox[] {
  const boxes: LabelBox[] = [];
  for (const row of layout.lines) {
    for (const s of row.stations) {
      const maxChars = s.labelLines.reduce((m, l) => Math.max(m, l.length), 0);
      const halfW = (maxChars * charWidthPx) / 2;
      const bottomBaseline = s.y - s.radius - 8;
      const topBaseline = bottomBaseline - (s.labelLines.length - 1) * METRO_LABEL_LINE_HEIGHT;
      boxes.push({
        id: s.task.id,
        left: s.x - halfW,
        right: s.x + halfW,
        top: topBaseline - 14,
        bottom: bottomBaseline + 3,
      });
    }
  }
  return boxes;
}
