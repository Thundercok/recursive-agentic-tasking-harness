export type ChuotMood = 'idle' | 'working' | 'happy' | 'curious' | 'oops';

interface ChuotMarkProps {
  className?: string;
  mood?: ChuotMood;
  peeking?: boolean;
}

/**
 * Hand-drawn Chuột rat mascot — warm, expressive, and companionable.
 * Keeps crisp warm ink lines with soft blush inner ears and mood expressions.
 */
export function ChuotMark({
  className = 'h-9 w-9',
  mood = 'idle',
  peeking = false,
}: ChuotMarkProps) {
  return (
    <svg
      viewBox="0 0 64 56"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      {/* Left Ear */}
      <g className="chuot-ear-l">
        <circle
          cx="17.5"
          cy="17.5"
          r="10.5"
          fill="var(--sticker)"
          stroke="var(--line)"
          strokeWidth="2.4"
        />
        <circle
          cx="18"
          cy="18.2"
          r="5.6"
          fill="var(--blush)"
          fillOpacity="0.5"
        />
      </g>

      {/* Right Ear */}
      <g className="chuot-ear-r">
        <circle
          cx="46.5"
          cy="17.5"
          r="10.5"
          fill="var(--sticker)"
          stroke="var(--line)"
          strokeWidth="2.4"
        />
        <circle
          cx="46"
          cy="18.2"
          r="5.6"
          fill="var(--blush)"
          fillOpacity="0.5"
        />
      </g>

      {/* Soft Head */}
      <path
        d="M13.5 33.5C13.5 22.8 21.5 16.5 32 16.5C42.5 16.5 50.5 22.8 50.5 33.5C50.5 42.5 42.8 47.5 32 47.5C21.2 47.5 13.5 42.5 13.5 33.5Z"
        fill="var(--sticker)"
        stroke="var(--line)"
        strokeWidth="2.4"
        strokeLinejoin="round"
      />

      {/* Soft rosy cheeks */}
      <ellipse cx="20.5" cy="36.5" rx="3.4" ry="2.1" fill="var(--blush)" fillOpacity="0.45" />
      <ellipse cx="43.5" cy="36.5" rx="3.4" ry="2.1" fill="var(--blush)" fillOpacity="0.45" />

      {/* Eyes by mood */}
      {mood === 'happy' ? (
        <>
          <path
            d="M22.5 32.5C23.5 30.2 26.2 30.2 27.2 32.5"
            stroke="var(--line)"
            strokeWidth="2.3"
            strokeLinecap="round"
          />
          <path
            d="M36.8 32.5C37.8 30.2 40.5 30.2 41.5 32.5"
            stroke="var(--line)"
            strokeWidth="2.3"
            strokeLinecap="round"
          />
        </>
      ) : mood === 'working' ? (
        <>
          <circle cx="24.8" cy="31.5" r="2.2" fill="var(--ink)" />
          <circle cx="39.2" cy="31.5" r="2.2" fill="var(--ink)" />
          {/* tiny thinking brow */}
          <path
            d="M22.2 27.4L27.2 28.4M41.8 27.4L36.8 28.4"
            stroke="var(--line)"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </>
      ) : mood === 'oops' ? (
        <>
          <circle cx="24.8" cy="32" r="2.5" stroke="var(--line)" strokeWidth="2" />
          <circle cx="39.2" cy="32" r="2.5" stroke="var(--line)" strokeWidth="2" />
        </>
      ) : (
        <g className="chuot-eyes-blink">
          <circle cx="24.8" cy="31.8" r="2.4" fill="var(--ink)" />
          <circle cx="25.6" cy="30.9" r="0.8" fill="var(--sticker)" />
          <circle cx="39.2" cy="31.8" r="2.4" fill="var(--ink)" />
          <circle cx="40" cy="30.9" r="0.8" fill="var(--sticker)" />
        </g>
      )}

      {/* Little sage nose & smile */}
      <ellipse cx="32" cy="35.6" rx="2.9" ry="2" fill="var(--accent)" className="chuot-nose" />
      {mood === 'oops' ? (
        <circle cx="32" cy="40.2" r="1.7" stroke="var(--line)" strokeWidth="1.7" />
      ) : (
        <path
          d="M28.6 39.2C29.8 40.8 31.2 40.6 32 39.5C32.8 40.6 34.2 40.8 35.4 39.2"
          stroke="var(--line)"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}

      {/* Whiskers */}
      <path
        d="M15.5 34.6L7.5 33.4M16 38L8.4 39.4M48.5 34.6L56.5 33.4M48 38L55.6 39.4"
        stroke="var(--line)"
        strokeWidth="1.8"
        strokeLinecap="round"
        className="chuot-whiskers"
      />

      {/* Tiny peeking paws gripping the rim */}
      {peeking && (
        <>
          <ellipse
            cx="21"
            cy="48.5"
            rx="4.6"
            ry="3.1"
            fill="var(--sticker)"
            stroke="var(--line)"
            strokeWidth="2.1"
          />
          <ellipse
            cx="43"
            cy="48.5"
            rx="4.6"
            ry="3.1"
            fill="var(--sticker)"
            stroke="var(--line)"
            strokeWidth="2.1"
          />
        </>
      )}
    </svg>
  );
}
