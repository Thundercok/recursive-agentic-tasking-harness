import type { CSSProperties } from 'react';
import type { StepPhase, StepState } from '../types';

interface IconProps {
  className?: string;
}

export function DoodleDeskIcon({ className = 'h-6 w-6' }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <circle cx="13.5" cy="13.5" r="7.5" fill="var(--mint)" stroke="var(--line)" strokeWidth="2.1" />
      <path d="M10.5 11.2c1.2-1.4 3.2-1.7 4.7-1" stroke="var(--sticker)" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M19.2 19.2 26 26" stroke="var(--line)" strokeWidth="2.8" strokeLinecap="round" />
      <path
        d="M20.5 9.5c2.2-2.6 5.2-2.7 6.3-2-.2 2.4-1.7 4.7-4.7 5.2-1.2.2-1.9-.6-1.6-3.2Z"
        fill="var(--accent)"
        stroke="var(--line)"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function DoodleTranslateIcon({ className = 'h-6 w-6' }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect x="4" y="6" width="14" height="14" rx="4" fill="var(--glow1)" stroke="var(--line)" strokeWidth="2" />
      <path d="M8.3 15.6 11 9.4l2.7 6.2M9.2 13.7h3.6" stroke="var(--line)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="14" y="12" width="14" height="14" rx="4" fill="var(--glow3)" stroke="var(--line)" strokeWidth="2" />
      <path d="M18.3 18.8h5.4M21 16.5v2.3c0 2.2-1.3 3.8-3 4.4M20.3 20.5c1 1.1 2.2 2 3.6 2.5" stroke="var(--line)" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function DoodleQuizIcon({ className = 'h-6 w-6' }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      {/* Fairy-core meadow blossom echoing purpl's bloom sticker */}
      <g stroke="var(--line)" strokeWidth="1.65" strokeLinejoin="round">
        <ellipse cx="16" cy="7.5" rx="3.3" ry="4.4" fill="var(--glow3)" />
        <ellipse cx="16" cy="24.5" rx="3.3" ry="4.4" fill="var(--glow3)" />
        <ellipse cx="7.5" cy="16" rx="4.4" ry="3.3" fill="var(--glow1)" />
        <ellipse cx="24.5" cy="16" rx="4.4" ry="3.3" fill="var(--glow1)" />
        <ellipse cx="10.2" cy="10.2" rx="3.2" ry="4.1" transform="rotate(-45 10.2 10.2)" fill="var(--glow2)" />
        <ellipse cx="21.8" cy="21.8" rx="3.2" ry="4.1" transform="rotate(-45 21.8 21.8)" fill="var(--glow2)" />
        <ellipse cx="21.8" cy="10.2" rx="3.2" ry="4.1" transform="rotate(45 21.8 10.2)" fill="var(--glow3)" />
        <ellipse cx="10.2" cy="21.8" rx="3.2" ry="4.1" transform="rotate(45 10.2 21.8)" fill="var(--glow3)" />
      </g>
      <circle cx="16" cy="16" r="4.6" fill="var(--honey)" stroke="var(--line)" strokeWidth="1.85" />
      <circle cx="14.9" cy="14.9" r="1" fill="var(--sticker)" />
    </svg>
  );
}

export function DoodleNotesIcon({ className = 'h-6 w-6' }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect x="6.5" y="4.5" width="18" height="23" rx="3.5" fill="var(--paper)" stroke="var(--line)" strokeWidth="2" />
      <path d="M10.5 4.5v23" stroke="var(--blush)" strokeWidth="1.6" strokeDasharray="2 2" />
      <path d="M13.5 11.5h7.5M13.5 16h7.5M13.5 20.5h5" stroke="var(--line)" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M19.5 4.5v6l2-1.4 2 1.4v-6" fill="var(--accent)" stroke="var(--line)" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

export function DoodleSunIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="4.5" fill="var(--honey)" stroke="currentColor" strokeWidth="1.9" />
      <path
        d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M18.5 5.5l-1.7 1.7M7.2 16.8l-1.7 1.7"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function DoodleMoonIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M18.8 14.8A7.5 7.5 0 0 1 9.2 5.2a7.5 7.5 0 1 0 9.6 9.6Z"
        fill="var(--glow1)"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      <path d="M16.5 6.2v2.4M15.3 7.4h2.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function DoodleLibraryIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M3.5 7.5a2 2 0 0 1 2-2h4.2l2 2.2h6.8a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10Z"
        fill="var(--glow1)"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      <path d="M7.5 13h9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function DoodleSparkles({ className = 'h-5 w-7' }: IconProps) {
  return (
    <svg className={`sparkle-float ${className}`} viewBox="0 0 34 22" fill="none" aria-hidden="true">
      <path
        d="M10 3l1.3 4.2L15.5 8.5l-4.2 1.3L10 14l-1.3-4.2L4.5 8.5l4.2-1.3L10 3Z"
        fill="var(--blush)"
        opacity="0.88"
      />
      <path
        d="M23.5 9l.9 2.9 2.9.9-2.9.9-.9 2.9-.9-2.9-2.9-.9 2.9-.9.9-2.9Z"
        fill="var(--honey)"
        opacity="0.92"
      />
      <circle cx="17.5" cy="17.5" r="1.4" fill="var(--accent)" opacity="0.8" />
    </svg>
  );
}

export function DoodleMouseBadge({ className = 'h-6 w-6' }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <circle cx="9.5" cy="10.5" r="4.6" fill="var(--glow3)" stroke="var(--line)" strokeWidth="1.9" />
      <circle cx="22.5" cy="10.5" r="4.6" fill="var(--glow3)" stroke="var(--line)" strokeWidth="1.9" />
      <ellipse cx="16" cy="18.2" rx="8.2" ry="7" fill="var(--paper)" stroke="var(--line)" strokeWidth="2" />
      <circle cx="13" cy="17.2" r="1.2" fill="var(--line)" />
      <circle cx="19" cy="17.2" r="1.2" fill="var(--line)" />
      <ellipse cx="16" cy="20.2" rx="1.6" ry="1.1" fill="var(--blush)" />
      <path d="M6.5 19.2h3M22.5 19.2h3M7 21.8l2.8-.6M25 21.8l-2.8-.6" stroke="var(--line)" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Expressive peeking Chuột mascot perched on the chat box edge.
 * Supports idle ear-twitch/blink, eager thinking hop, and 3-stage playful poke chain (ROADMAP 4.2).
 */
export function AnimatedChuotMascot({
  isWorking,
  pokeStage,
  className = 'h-11 w-11',
}: {
  isWorking: boolean;
  pokeStage: 0 | 1 | 2 | 3;
  className?: string;
}) {
  const motionClass =
    pokeStage === 1
      ? 'chuot-poke-1'
      : pokeStage === 2
        ? 'chuot-poke-2'
        : pokeStage === 3
          ? 'chuot-poke-3'
          : isWorking
            ? 'chuot-thinking-hop'
            : 'chuot-idle-bob';

  return (
    <svg className={`${className} ${motionClass}`} viewBox="0 0 44 40" fill="none" aria-hidden="true">
      {/* Die-cut cream sticker halo */}
      <circle cx="12.5" cy="13.5" r="8.2" fill="var(--sticker-rim)" />
      <circle cx="31.5" cy="13.5" r="8.2" fill="var(--sticker-rim)" />
      <ellipse cx="22" cy="24.5" rx="13.5" ry="11.2" fill="var(--sticker-rim)" />

      {/* Twitching ears */}
      <g className="chuot-ear-left">
        <circle cx="12.5" cy="13.5" r="6" fill="var(--paper)" stroke="var(--line)" strokeWidth="2" />
        <circle cx="13" cy="14" r="3.3" fill="var(--glow3)" />
      </g>
      <g className="chuot-ear-right">
        <circle cx="31.5" cy="13.5" r="6" fill="var(--paper)" stroke="var(--line)" strokeWidth="2" />
        <circle cx="31" cy="14" r="3.3" fill="var(--glow3)" />
      </g>

      {/* Round cream face */}
      <ellipse cx="22" cy="24.5" rx="11" ry="9.2" fill="var(--paper)" stroke="var(--line)" strokeWidth="2.1" />

      {/* Rosy cheeks */}
      <ellipse cx="15" cy="26.5" rx="2.3" ry="1.4" fill="var(--blush)" opacity="0.45" />
      <ellipse cx="29" cy="26.5" rx="2.3" ry="1.4" fill="var(--blush)" opacity="0.45" />

      {/* Blinking eyes (or startled O-eyes on poke 2 / dizzy > < on poke 3) */}
      <g className="chuot-eyes">
        {pokeStage === 3 ? (
          <>
            <path d="M16 21.8l2.6 1.5-2.6 1.5" stroke="var(--line)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M28 21.8l-2.6 1.5 2.6 1.5" stroke="var(--line)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </>
        ) : pokeStage === 2 ? (
          <>
            <circle cx="17.5" cy="23.2" r="2.2" fill="var(--sticker)" stroke="var(--line)" strokeWidth="1.7" />
            <circle cx="26.5" cy="23.2" r="2.2" fill="var(--sticker)" stroke="var(--line)" strokeWidth="1.7" />
            <circle cx="17.5" cy="23.2" r="0.9" fill="var(--line)" />
            <circle cx="26.5" cy="23.2" r="0.9" fill="var(--line)" />
          </>
        ) : (
          <>
            <circle cx="17.5" cy="23.2" r="1.6" fill="var(--line)" />
            <circle cx="26.5" cy="23.2" r="1.6" fill="var(--line)" />
            <circle cx="18" cy="22.6" r="0.55" fill="var(--sticker)" />
            <circle cx="27" cy="22.6" r="0.55" fill="var(--sticker)" />
          </>
        )}
      </g>

      {/* Cute pink nose & whiskers */}
      <ellipse cx="22" cy="26.4" rx="2.1" ry="1.4" fill="var(--blush)" stroke="var(--line)" strokeWidth="1.2" />
      <path
        d="M8.5 25.5h4.2M31.3 25.5h4.2M9.2 28.6l3.8-.9M34.8 28.6l-3.8-.9"
        stroke="var(--line)"
        strokeWidth="1.45"
        strokeLinecap="round"
      />
      {/* Tiny sage leaf sprout on top of head */}
      <path
        d="M22 15.2c.2-2.6 2.1-4.5 4.4-4.7-.1 2.4-1.7 4.4-4.4 4.7Z"
        fill="var(--accent)"
        stroke="var(--line)"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const BURST_RAYS = [
  { bx: '-26px', by: '-22px', color: 'var(--honey)', size: 10 },
  { bx: '26px', by: '-20px', color: 'var(--blush)', size: 9 },
  { bx: '-30px', by: '4px', color: 'var(--accent)', size: 8 },
  { bx: '30px', by: '6px', color: 'var(--honey)', size: 8 },
  { bx: '-12px', by: '-30px', color: 'var(--blush)', size: 7 },
  { bx: '14px', by: '-28px', color: 'var(--accent)', size: 7 },
];

export function SparkleBurst({ burstKey }: { burstKey: number }) {
  if (burstKey === 0) return null;
  return (
    <span key={burstKey} className="pointer-events-none absolute inset-0 overflow-visible" aria-hidden="true">
      {BURST_RAYS.map((ray, idx) => (
        <svg
          key={idx}
          width={ray.size}
          height={ray.size}
          viewBox="0 0 12 12"
          fill="none"
          className="sparkle-burst-dot"
          style={{ '--bx': ray.bx, '--by': ray.by } as CSSProperties}
        >
          <path
            d="M6 0.5 7.4 4.6 11.5 6 7.4 7.4 6 11.5 4.6 7.4 0.5 6 4.6 4.6 6 0.5Z"
            fill={ray.color}
          />
        </svg>
      ))}
    </span>
  );
}

export function DoodleStepIcon({ kind, phase }: { kind: keyof StepState; phase: StepPhase }) {
  const fill =
    phase === 'done'
      ? 'var(--mint)'
      : phase === 'working'
        ? 'var(--glow1)'
        : phase === 'missed'
          ? 'var(--glow3)'
          : 'transparent';

  if (kind === 'find') {
    return (
      <svg className="h-[22px] w-[22px]" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="8.5" cy="8.5" r="5" fill={fill} />
        <path d="M12.3 12.3 16.8 16.8" />
      </svg>
    );
  }
  if (kind === 'check') {
    return (
      <svg className="h-[22px] w-[22px]" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="14" height="14" rx="4" fill={fill} />
        <path className={phase === 'done' ? 'stroke-draw' : ''} d="M6.5 10.2 9 12.7 13.8 7.6" />
      </svg>
    );
  }
  return (
    <svg className="h-[22px] w-[22px]" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4.5 3.5h11v13.5l-5.5-3.4-5.5 3.4V3.5Z" fill={fill} />
    </svg>
  );
}
