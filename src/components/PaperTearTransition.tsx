import { useEffect } from 'react';

interface PaperTearTransitionProps {
  active: boolean;
  onComplete: () => void;
}

/**
 * Tactile "paper tear" / physical notebook-opening transition overlay played
 * briefly when expanding from the Companion Card into the Full-Height Workbench.
 * Strictly pointer-events-none so the underlying workbench is interactive immediately.
 */
export function PaperTearTransition({ active, onComplete }: PaperTearTransitionProps) {
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(onComplete, 600);
    return () => window.clearTimeout(timer);
  }, [active, onComplete]);

  if (!active) return null;

  // Hand-deckled torn paper edge profile along a 0..1000 vertical seam
  const tornEdgeRight =
    'M0,0 L46,0 L34,26 L44,54 L28,88 L42,118 L31,152 L45,186 L29,224 L43,258 L32,296 L46,332 L27,368 L41,406 L30,444 L45,482 L28,518 L43,558 L32,596 L46,634 L29,672 L42,710 L31,748 L45,786 L28,824 L43,862 L31,900 L44,938 L30,972 L42,1000 L0,1000 Z';

  const tornEdgeLeft =
    'M60,0 L16,0 L28,26 L18,54 L34,88 L20,118 L31,152 L17,186 L33,224 L19,258 L30,296 L16,332 L35,368 L21,406 L32,444 L17,482 L34,518 L19,558 L30,596 L16,634 L33,672 L20,710 L31,748 L17,786 L34,824 L19,862 L31,900 L18,938 L32,972 L20,1000 L60,1000 Z';

  const fiberFlecks = [
    { top: '14%', delay: '25ms', dx: '-28px', dy: '-12px', rot: '-24deg', size: 5 },
    { top: '26%', delay: '50ms', dx: '32px', dy: '-8px', rot: '26deg', size: 6 },
    { top: '41%', delay: '38ms', dx: '-36px', dy: '10px', rot: '-34deg', size: 7 },
    { top: '55%', delay: '65ms', dx: '34px', dy: '14px', rot: '22deg', size: 5 },
    { top: '69%', delay: '48ms', dx: '-26px', dy: '16px', rot: '-20deg', size: 6 },
    { top: '80%', delay: '78ms', dx: '24px', dy: '18px', rot: '18deg', size: 4 },
    { top: '89%', delay: '60ms', dx: '-20px', dy: '12px', rot: '-16deg', size: 5 },
  ];

  return (
    <div
      data-testid="paper-tear-overlay"
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-40 overflow-hidden select-none"
    >
      {/* Left torn notebook leaf parting smoothly to the left */}
      <div className="agent-p-tear-sheet-left absolute inset-y-0 left-0 w-1/2">
        <div
          className="h-full w-full"
          style={{
            backgroundColor: 'var(--bg-sidebar)',
            backgroundImage: 'radial-gradient(var(--dot-tooth) 1px, transparent 1px)',
            backgroundSize: '20px 20px',
            boxShadow: 'inset -1px 0 0 var(--border)',
          }}
        />
        {/* Deckled paper tear lip protruding across center seam */}
        <svg
          viewBox="0 0 60 1000"
          preserveAspectRatio="none"
          className="absolute inset-y-0 left-full h-full w-8 -ml-[1px] drop-shadow-[6px_0_10px_rgba(47,39,30,0.16)]"
        >
          <path d={tornEdgeRight} fill="var(--sticker-rim)" opacity="0.92" />
          <path
            d={tornEdgeRight}
            fill="var(--bg-sidebar)"
            transform="translate(-4, 0)"
          />
          <path
            d={tornEdgeRight}
            fill="none"
            stroke="var(--border-ink)"
            strokeWidth="1.2"
            opacity="0.55"
          />
        </svg>
      </div>

      {/* Right torn notebook leaf parting smoothly to the right */}
      <div className="agent-p-tear-sheet-right absolute inset-y-0 right-0 w-1/2">
        <div
          className="h-full w-full"
          style={{
            backgroundColor: 'var(--bg-surface)',
            backgroundImage: 'radial-gradient(var(--dot-tooth) 1px, transparent 1px)',
            backgroundSize: '20px 20px',
            boxShadow: 'inset 1px 0 0 var(--border)',
          }}
        />
        {/* Matching deckled paper tear lip on the right leaf */}
        <svg
          viewBox="0 0 60 1000"
          preserveAspectRatio="none"
          className="absolute inset-y-0 right-full h-full w-8 -mr-[1px] drop-shadow-[-6px_0_10px_rgba(47,39,30,0.16)]"
        >
          <path d={tornEdgeLeft} fill="var(--sticker-rim)" opacity="0.92" />
          <path
            d={tornEdgeLeft}
            fill="var(--bg-surface)"
            transform="translate(4, 0)"
          />
          <path
            d={tornEdgeLeft}
            fill="none"
            stroke="var(--border-ink)"
            strokeWidth="1.2"
            opacity="0.55"
          />
        </svg>
      </div>

      {/* Soft warm linen glow parting down the center seam */}
      <div className="agent-p-tear-seam-glow absolute inset-y-0 left-1/2 w-10" />

      {/* Brief vertical perforation crease snapping open */}
      <div className="agent-p-tear-seam-line absolute inset-y-0 left-1/2 w-[2px] border-l-2 border-dashed border-[var(--border-strong)]" />

      {/* Subtle torn cotton-paper flecks drifting from the seam */}
      {fiberFlecks.map((f, idx) => (
        <span
          key={idx}
          className="agent-p-tear-fleck absolute left-1/2 rounded-[2px] border border-[var(--border-ink)] bg-[var(--sticker-rim)]"
          style={{
            top: f.top,
            width: `${f.size}px`,
            height: `${Math.max(3, f.size - 2)}px`,
            animationDelay: f.delay,
            ['--fleck-dx' as string]: f.dx,
            ['--fleck-dy' as string]: f.dy,
            ['--fleck-rot' as string]: f.rot,
          }}
        />
      ))}
    </div>
  );
}
