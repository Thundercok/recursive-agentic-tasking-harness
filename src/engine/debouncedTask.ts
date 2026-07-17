export interface TimerApi {
  setTimeout: (fn: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
}

const browserTimers: TimerApi = {
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (id) => window.clearTimeout(id),
};

/** Run `fn` with the latest value once updates stop for `ms`; `flush` runs a pending call now (e.g. on pagehide). */
export function createDebouncedTask<T>(fn: (value: T) => void, ms: number, timers: TimerApi = browserTimers) {
  let timer: number | null = null;
  let pending: { value: T } | null = null;
  const run = () => {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
    const job = pending;
    pending = null;
    if (job) fn(job.value);
  };
  return {
    schedule(value: T) {
      pending = { value };
      if (timer !== null) timers.clearTimeout(timer);
      timer = timers.setTimeout(run, ms);
    },
    flush: run,
    cancel() {
      if (timer !== null) timers.clearTimeout(timer);
      timer = null;
      pending = null;
    },
  };
}
