import { useCallback, useEffect, useState } from 'react';
import { Pause, Play, SkipForward } from 'lucide-react';
import { apiFetch } from '../engine/apiToken';

export interface NowPlayingTrack {
  playing: boolean;
  paused?: boolean;
  title?: string;
  artist?: string;
  source?: 'macos' | 'youtube';
}

export interface NowPlayingPillProps {
  /** Poll interval in milliseconds (defaults to 15 s while tab is visible). */
  pollMs?: number;
}

/**
 * Whisper-quiet optional macOS Now Playing pill for the top-right corner.
 * - Polls `/api/rat/now-playing` every 15 s, ONLY while the tab is visible.
 * - Auto-hides completely (`return null`) when nothing is playing.
 */
export function NowPlayingPill({ pollMs = 15000 }: NowPlayingPillProps) {
  const [track, setTrack] = useState<NowPlayingTrack | null>(null);
  const [busy, setBusy] = useState(false);

  const fetchNowPlaying = useCallback(async () => {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    try {
      const res = await apiFetch('/api/rat/now-playing');
      if (!res.ok) return;
      const data = (await res.json()) as NowPlayingTrack;
      if (data && data.playing && data.title) {
        setTrack(data);
      } else {
        setTrack(null);
      }
    } catch {
      // Quietly hide on offline/error — never spam console
      setTrack(null);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const poll = () => {
      if (!active || document.visibilityState !== 'visible') return;
      void fetchNowPlaying();
    };
    poll();
    const timer = window.setInterval(poll, pollMs);
    const onVis = () => {
      if (document.visibilityState === 'visible') poll();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [fetchNowPlaying, pollMs]);

  const sendControl = async (action: 'toggle' | 'next' | 'prev') => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await apiFetch('/api/rat/now-playing/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      if (res.ok) {
        const data = (await res.json()) as NowPlayingTrack;
        setTrack(data && data.playing && data.title ? data : null);
      }
    } catch {
      // Silent graceful ignore
    } finally {
      setBusy(false);
    }
  };

  if (!track || !track.playing || !track.title) return null;

  const label = track.artist ? `${track.title} · ${track.artist}` : track.title;

  return (
    <div
      data-testid="now-playing-pill"
      title={label}
      className="hidden sm:inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg)]/88 px-2 py-1 text-[11px] text-[var(--ink-secondary)] shadow-[0_1px_2px_rgba(20,20,19,0.05)] backdrop-blur-md"
    >
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
          track.paused || track.source !== 'macos' ? 'bg-[var(--muted)]' : 'bg-[var(--accent)]'
        }`}
      />
      <span className="max-w-[168px] truncate font-medium text-[var(--ink)]">
        {label}
      </span>
      {track.source === 'macos' && (
        <div className="ml-0.5 flex shrink-0 items-center gap-0.5 border-l border-[var(--border)]/80 pl-1">
          <button
            type="button"
            data-testid="now-playing-toggle"
            disabled={busy}
            onClick={() => void sendControl('toggle')}
            aria-label={track.paused ? 'Play' : 'Pause'}
            title={track.paused ? 'Play' : 'Pause'}
            className="flex h-5 w-5 items-center justify-center rounded-[5px] text-[var(--muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] disabled:opacity-45 cursor-pointer"
          >
            {track.paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
          </button>
          <button
            type="button"
            data-testid="now-playing-next"
            disabled={busy}
            onClick={() => void sendControl('next')}
            aria-label="Next track"
            title="Next track"
            className="flex h-5 w-5 items-center justify-center rounded-[5px] text-[var(--muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] disabled:opacity-45 cursor-pointer"
          >
            <SkipForward className="h-3 w-3" />
          </button>
        </div>
      )}
    </div>
  );
}
