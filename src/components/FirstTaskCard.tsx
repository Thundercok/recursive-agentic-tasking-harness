import { FIRST_TASKS, type FirstTask } from '../engine/firstTask';

interface FirstTaskCardProps {
  project: string;
  onPick: (task: FirstTask) => void;
  /** Chats about this project from other apps or from before. */
  earlierChats: number;
  onShowEarlier: () => void;
}

/** What a project shows before its first task, where there used to be an empty canvas. */
export function FirstTaskCard({ project, onPick, earlierChats, onShowEarlier }: FirstTaskCardProps) {
  return (
    <div className="pointer-events-none absolute inset-x-0 top-14 bottom-[176px] z-10 flex items-center justify-center overflow-y-auto px-4">
      <section
        data-testid="first-task"
        aria-label={`First task in ${project}`}
        onPointerDown={(e) => e.stopPropagation()}
        className="pointer-events-auto m-auto w-full max-w-[460px] cursor-default"
      >
        <h2 className="font-editorial text-[24px] leading-tight tracking-[-0.01em] text-[var(--ink)]">
          What should be done in {project}?
        </h2>
        <p className="mt-2 text-[13.5px] leading-relaxed text-[var(--ink-secondary)]">
          Write it below in your own words, or start with one of these.
        </p>
        <div className="mt-5 space-y-2">
          {FIRST_TASKS.map((task) => (
            <button
              key={task.id}
              type="button"
              data-testid={`first-task-${task.id}`}
              onClick={() => onPick(task)}
              className="flex w-full items-baseline justify-between gap-3 rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-left hover:border-[var(--ink-secondary)] cursor-pointer"
            >
              <span className="text-[14px] font-medium text-[var(--ink)]">{task.label}</span>
              <span className="shrink-0 text-[12px] text-[var(--muted)]">{task.note}</span>
            </button>
          ))}
        </div>
        {earlierChats > 0 && (
          <button
            type="button"
            data-testid="first-task-earlier"
            onClick={onShowEarlier}
            className="mt-4 text-[12.5px] text-[var(--muted)] hover:text-[var(--ink)] hover:underline cursor-pointer"
          >
            {earlierChats === 1 ? 'See 1 earlier chat' : `See ${earlierChats} earlier chats`}
          </button>
        )}
      </section>
    </div>
  );
}
