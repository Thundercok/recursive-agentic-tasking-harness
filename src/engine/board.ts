/** What `GET /api/rat/board` returns. Built by `rat/board.py`: change both. */

export type BoardStatus = 'working' | 'queued' | 'needs_you' | 'failed' | 'ready' | 'new';

export interface BoardLeg {
  agent: string;
  /** The last model it used here; '' when the CLI picked it itself. */
  model: string;
}

export interface BoardSession {
  id: string;
  title: string;
  status: BoardStatus;
  /** Mode of the turn running now ('build', 'ask', 'plan', ...), else null. */
  mode: string | null;
  /** Who answered last. */
  agent: string | null;
  model: string | null;
  /** Who answered, in order: one entry per change of agent. */
  legs: BoardLeg[];
  turns: number;
  /** ISO time, '' for a chat with no turn yet. */
  updated_at: string;
  last_line: string;
  /** Messages waiting in this chat's queue. */
  queued: number;
  /** Id of the chat whose build this one waits for, else null. */
  waiting_for: string | null;
  /** Files this chat changed within `window_hours`, the latest first. */
  files: string[];
  /** The project check after this chat's latest checked edit; null when none ran. */
  check: 'passed' | 'failed' | null;
}

/** Two sessions that touched the same code. kind 'import': session a's `a_file` imports session b's `b_file`. */
export interface BoardCoupling {
  a: string;
  b: string;
  kind: 'file' | 'import';
  a_file: string;
  b_file: string;
}

export interface BoardData {
  available: boolean;
  /** Why there is no data, when `available` is false. */
  reason?: string;
  project: string;
  window_hours: number;
  /** The latest first. */
  sessions: BoardSession[];
  couplings: BoardCoupling[];
}
