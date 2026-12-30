import type { Express, Request, Response } from 'express';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface NowPlayingState {
  playing: boolean;
  paused?: boolean;
  title?: string;
  artist?: string;
  source?: 'macos' | 'youtube';
}

export type NowPlayingControlAction = 'toggle' | 'next' | 'prev';

const ALLOWED_ACTIONS = new Set<NowPlayingControlAction>(['toggle', 'next', 'prev']);

/**
 * Pure parser for `nowplaying-cli get title artist playbackRate`.
 */
export function parseNowPlayingCliOutput(stdout: string): NowPlayingState {
  const lines = stdout
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim());
  const cleanVal = (s: string | undefined) => (!s || s === 'null' || s === '(null)' ? '' : s);
  const title = cleanVal(lines[0]);
  const artist = cleanVal(lines[1]);
  const rateRaw = cleanVal(lines[2]);
  if (!title) return { playing: false };
  const rate = rateRaw ? Number(rateRaw) : 1;
  const paused = Number.isFinite(rate) && rate === 0;
  return {
    playing: true,
    paused,
    title,
    artist: artist || undefined,
    source: 'macos',
  };
}

/**
 * Pure parser for browser YouTube / YouTube Music tab titles (Chrome / Arc / Safari).
 */
export function parseYouTubeTabTitle(rawTitle: string): NowPlayingState {
  const trimmed = rawTitle.trim();
  if (!trimmed) return { playing: false };
  if (!/youtube/i.test(trimmed)) return { playing: false };
  // Strip leading notification count like "(2) " and trailing " - YouTube" / " - YouTube Music"
  let cleaned = trimmed
    .replace(/^\(\d+\)\s+/, '')
    .replace(/\s*[-–—|]\s*YouTube(?:\s+Music)?\s*$/i, '')
    .trim();
  if (!cleaned || /^youtube(?:\s+music)?$/i.test(cleaned)) {
    return { playing: false };
  }
  // Split "Artist - Track" if present
  const dashMatch = cleaned.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dashMatch && dashMatch[1].length <= 60 && dashMatch[2].length <= 120) {
    return {
      playing: true,
      paused: false,
      artist: dashMatch[1].trim(),
      title: dashMatch[2].trim(),
      source: 'youtube',
    };
  }
  return {
    playing: true,
    paused: false,
    title: cleaned,
    artist: 'YouTube',
    source: 'youtube',
  };
}

const YOUTUBE_APPLESCRIPT = `
set outTitle to ""
tell application "System Events"
  set procNames to name of every process
end tell
if procNames contains "Google Chrome" then
  try
    tell application "Google Chrome"
      repeat with w in windows
        repeat with t in tabs of w
          if (URL of t contains "youtube.com/watch" or URL of t contains "music.youtube.com") then
            set outTitle to title of t
            return outTitle
          end if
        end repeat
      end repeat
    end tell
  end try
end if
if procNames contains "Arc" then
  try
    tell application "Arc"
      repeat with w in windows
        repeat with t in tabs of w
          if (URL of t contains "youtube.com/watch" or URL of t contains "music.youtube.com") then
            set outTitle to title of t
            return outTitle
          end if
        end repeat
      end repeat
    end tell
  end try
end if
if procNames contains "Safari" then
  try
    tell application "Safari"
      repeat with w in windows
        repeat with t in tabs of w
          if (URL of t contains "youtube.com/watch" or URL of t contains "music.youtube.com") then
            set outTitle to name of t
            return outTitle
          end if
        end repeat
      end repeat
    end tell
  end try
end if
return outTitle
`.trim();

async function readMacNowPlaying(): Promise<NowPlayingState> {
  if (process.platform !== 'darwin') {
    return { playing: false };
  }

  // 1. Prefer nowplaying-cli when installed (instant, zero-permission media center reader)
  try {
    const { stdout } = await execFileAsync('nowplaying-cli', ['get', 'title', 'artist', 'playbackRate'], {
      timeout: 1_500,
      maxBuffer: 64 * 1024,
    });
    const parsed = parseNowPlayingCliOutput(stdout);
    if (parsed.playing) return parsed;
  } catch {
    // nowplaying-cli not installed or unavailable — silently fall through
  }

  // 2. Graceful fallback: lightweight AppleScript checking Chrome/Arc/Safari YouTube tabs
  try {
    const { stdout } = await execFileAsync('osascript', ['-e', YOUTUBE_APPLESCRIPT], {
      timeout: 1_500,
      maxBuffer: 64 * 1024,
    });
    return parseYouTubeTabTitle(stdout);
  } catch {
    return { playing: false };
  }
}

async function controlMacNowPlaying(action: NowPlayingControlAction): Promise<boolean> {
  if (process.platform !== 'darwin') return false;
  const cliCmd = action === 'toggle' ? 'togglePlayPause' : action === 'next' ? 'next' : 'previous';
  try {
    await execFileAsync('nowplaying-cli', [cliCmd], { timeout: 1_500, maxBuffer: 16 * 1024 });
    return true;
  } catch {
    // Graceful silent fallback when nowplaying-cli is not installed
    return false;
  }
}

export function registerNowPlayingRoutes(app: Express): void {
  app.get('/api/rat/now-playing', async (_req: Request, res: Response) => {
    try {
      const state = await readMacNowPlaying();
      res.json(state);
    } catch {
      res.json({ playing: false });
    }
  });

  app.post('/api/rat/now-playing/control', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { action?: unknown };
    const action = typeof body.action === 'string' ? (body.action.trim() as NowPlayingControlAction) : null;
    if (!action || !ALLOWED_ACTIONS.has(action)) {
      res.status(400).json({ ok: false, error: 'Invalid action. Expected toggle, next, or prev.' });
      return;
    }
    try {
      const ok = await controlMacNowPlaying(action);
      const state = await readMacNowPlaying();
      res.json({ ok, ...state });
    } catch {
      res.json({ ok: false, playing: false });
    }
  });
}
