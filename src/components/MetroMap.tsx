import { useEffect, useMemo, useRef, useState } from 'react';
import {
  METRO_LABEL_LINE_HEIGHT,
  computeMetroLayout,
  computeScrollLeftForStation,
  countStuckPeers,
  formatTaskLegs,
  resolveInitialSelectedTaskId,
  type Leg,
  type Line,
  type MetroMapProps,
  type Task,
} from '../engine/metroLayout';

export type { Leg, Line, MetroMapProps, Task };

export function MetroMap({ lines, tasks, current, onOpenTask }: MetroMapProps) {
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    resolveInitialSelectedTaskId(tasks, current)
  );
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastScrolledTargetRef = useRef<string | null>(null);

  const layout = useMemo(() => computeMetroLayout(lines, tasks), [lines, tasks]);

  // Keep selectedId valid if props change (e.g. current updates or tasks list changes)
  useEffect(() => {
    if (current && tasks.some((t) => t.id === current)) {
      setSelectedId(current);
      lastScrolledTargetRef.current = null;
      return;
    }
    setSelectedId((prev) => {
      if (prev && tasks.some((t) => t.id === prev)) return prev;
      return resolveInitialSelectedTaskId(tasks, current);
    });
  }, [current, tasks]);

  // Scroll the initial/current station into view on open or when `current` changes
  useEffect(() => {
    const scrollTargetId =
      current && layout.stationsById[current] ? current : selectedId;
    if (!scrollTargetId) return;
    if (lastScrolledTargetRef.current === scrollTargetId) return;
    const station = layout.stationsById[scrollTargetId];
    const container = scrollRef.current;
    if (!station || !container) return;

    lastScrolledTargetRef.current = scrollTargetId;
    container.scrollLeft = computeScrollLeftForStation(
      station.x,
      container.clientWidth,
      layout.trackWidth
    );
  }, [current, layout, selectedId]);

  if (tasks.length === 0) {
    return (
      <div
        data-testid="metro-map-empty"
        className="w-full max-w-[760px] px-4 py-6 text-[15px] text-[var(--muted)]"
      >
        No tasks yet.
      </div>
    );
  }

  const selectedTask =
    (selectedId ? tasks.find((t) => t.id === selectedId) : null) ??
    tasks.find((t) => t.id === resolveInitialSelectedTaskId(tasks, current)) ??
    null;

  const stuckPeerCount = selectedTask ? countStuckPeers(tasks, selectedTask) : 0;
  const legsText = selectedTask ? formatTaskLegs(selectedTask.legs) : '';

  return (
    <div
      data-testid="metro-map"
      className="w-full max-w-[760px] overflow-x-hidden bg-[var(--bg)] text-[var(--ink)]"
    >
      {/* Two-column map: sticky left line labels + sideways-scrollable station track */}
      <div className="flex w-full overflow-hidden">
        <div
          aria-hidden="true"
          className="shrink-0 bg-[var(--bg)]"
        >
          <svg
            width={layout.labelWidth}
            height={layout.height}
            viewBox={`0 0 ${layout.labelWidth} ${layout.height}`}
            className="block"
          >
            {layout.lines.map((row) => (
              <text
                key={row.line.id}
                x={8}
                y={row.y + 5}
                fontSize={16}
                fontWeight={600}
                fill="var(--ink)"
              >
                {row.line.name}
              </text>
            ))}
          </svg>
        </div>

        <div
          ref={scrollRef}
          data-testid="metro-map-scroll"
          className="min-w-0 flex-1 overflow-x-auto"
        >
          <svg
            role="group"
            aria-label="Metro map of tasks"
            data-testid="metro-map-svg"
            width={layout.trackWidth}
            height={layout.height}
            viewBox={`0 0 ${layout.trackWidth} ${layout.height}`}
            className="block"
          >
            {layout.lines.map((row) => (
              <g key={row.line.id} data-testid={`metro-line-${row.line.id}`}>
                {row.railEndX !== null && (
                  <line
                    x1={row.railStartX}
                    y1={row.y}
                    x2={row.railEndX}
                    y2={row.y}
                    stroke={row.line.color}
                    strokeWidth={7}
                    strokeLinecap="round"
                  />
                )}

                {row.stations.map((station) => {
                  const { task, x, y, radius, hitRadius, labelLines, subLabel } = station;
                  const isSelected = selectedTask?.id === task.id;
                  const isStuck = task.status === 'stuck';

                  const selectStation = () => {
                    setSelectedId(task.id);
                  };

                  return (
                    <g
                      key={task.id}
                      role="button"
                      tabIndex={0}
                      aria-pressed={isSelected}
                      aria-label={`${task.name}, ${task.status}, ${task.turns} turns`}
                      data-testid={`metro-station-${task.id}`}
                      onClick={selectStation}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          selectStation();
                        }
                      }}
                      className="cursor-pointer outline-none [&:focus-visible_.metro-hit]:stroke-[var(--accent)] [&:focus-visible_.metro-hit]:stroke-2"
                    >
                      <circle
                        cx={x}
                        cy={y}
                        r={hitRadius}
                        fill="transparent"
                        className="metro-hit"
                      />
                      <circle
                        cx={x}
                        cy={y}
                        r={radius}
                        fill={isSelected ? row.line.color : 'var(--bg)'}
                        stroke={isStuck ? 'var(--danger)' : row.line.color}
                        strokeWidth={4}
                      />

                      {labelLines.map((part, lineIdx) => (
                        <text
                          key={lineIdx}
                          x={x}
                          y={
                            y -
                            radius -
                            8 -
                            (labelLines.length - 1 - lineIdx) * METRO_LABEL_LINE_HEIGHT
                          }
                          textAnchor="middle"
                          fontSize={14}
                          fontWeight={isSelected ? 600 : 400}
                          fill="var(--ink)"
                        >
                          {part}
                        </text>
                      ))}

                      <text
                        x={x}
                        y={y + radius + 18}
                        textAnchor="middle"
                        fontSize={13}
                        fill={isStuck ? 'var(--danger)' : 'var(--muted)'}
                      >
                        {subLabel}
                      </text>
                    </g>
                  );
                })}
              </g>
            ))}
          </svg>
        </div>
      </div>

      {/* Selected task summary */}
      {selectedTask && (
        <div
          aria-live="polite"
          data-testid="metro-map-detail"
          className="min-h-[150px] space-y-1.5 border-t border-[var(--border)] px-3 py-3 text-[15px] leading-[1.5]"
        >
          <p className="text-[18px] font-semibold text-[var(--ink)]">
            {selectedTask.name}
          </p>

          <p className="text-[15px] text-[var(--ink)]">{selectedTask.settled}</p>

          {selectedTask.next && (
            <p className="text-[15px] text-[var(--ink)]">
              Next: {selectedTask.next}
            </p>
          )}

          {selectedTask.stuck_on && (
            <p className="text-[14px] text-[var(--danger)]">
              {stuckPeerCount > 0
                ? `Stuck on ${selectedTask.stuck_on}, with ${stuckPeerCount} other ${
                    stuckPeerCount === 1 ? 'task' : 'tasks'
                  }`
                : `Stuck on ${selectedTask.stuck_on}`}
            </p>
          )}

          {legsText && (
            <p className="text-[14px] text-[var(--muted)]">{legsText}</p>
          )}

          <div className="pt-1.5">
            <button
              type="button"
              data-testid="metro-open-chat-btn"
              onClick={() => onOpenTask(selectedTask.id)}
              className="rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-[14px] font-medium text-[var(--ink)] cursor-pointer hover:border-[var(--muted)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              Open chat
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default MetroMap;
