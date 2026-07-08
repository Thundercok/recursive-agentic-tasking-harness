import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { Mood } from '../types';

interface FloatingBlossomSpec {
  left?: string;
  right?: string;
  top: string;
  size: number;
  petalColor: string;
  centerColor: string;
  spinClass: string;
}

const FLOATING_BLOSSOMS: FloatingBlossomSpec[] = [
  { left: '9.5%', top: '17%', size: 46, petalColor: 'var(--glow3)', centerColor: 'var(--honey)', spinClass: 'blossom-spin-a' },
  { left: '6.2%', top: '44%', size: 40, petalColor: 'var(--glow2)', centerColor: 'var(--paper)', spinClass: 'blossom-spin-b' },
  { left: '10.6%', top: '71%', size: 36, petalColor: 'var(--glow1)', centerColor: 'var(--blush)', spinClass: 'blossom-spin-c' },
  { right: '10.2%', top: '20%', size: 44, petalColor: 'var(--glow1)', centerColor: 'var(--blush)', spinClass: 'blossom-spin-b' },
  { right: '6.4%', top: '48%', size: 38, petalColor: 'var(--glow3)', centerColor: 'var(--honey)', spinClass: 'blossom-spin-a' },
  { right: '11.2%', top: '74%', size: 42, petalColor: 'var(--glow2)', centerColor: 'var(--honey)', spinClass: 'blossom-spin-c' },
];

const POLLEN_MOTES = [
  { left: '10%', top: '76%', size: 7, dur: '10.5s', delay: '-1.2s', dx: '26px' },
  { left: '18%', top: '34%', size: 6, dur: '13.2s', delay: '-6.4s', dx: '-18px' },
  { left: '26%', top: '82%', size: 8, dur: '12.1s', delay: '-3.8s', dx: '30px' },
  { left: '42%', top: '20%', size: 6, dur: '14.4s', delay: '-8.2s', dx: '-16px' },
  { left: '62%', top: '80%', size: 7, dur: '12.8s', delay: '-4.9s', dx: '24px' },
  { left: '74%', top: '26%', size: 6, dur: '13.6s', delay: '-7.3s', dx: '-20px' },
  { left: '84%', top: '70%', size: 8, dur: '11.2s', delay: '-0.8s', dx: '-26px' },
  { left: '91%', top: '46%', size: 6, dur: '13.9s', delay: '-3.1s', dx: '-16px' },
];

const LANTERN_STARS = [
  { left: '14%', top: '12%', size: 8, dur: '4.4s', delay: '-0.8s' },
  { left: '27%', top: '19%', size: 6, dur: '5.2s', delay: '-2.1s' },
  { left: '41%', top: '9%', size: 7, dur: '4.8s', delay: '-3.4s' },
  { left: '58%', top: '14%', size: 9, dur: '5.6s', delay: '-1.3s' },
  { left: '73%', top: '11%', size: 6, dur: '4.2s', delay: '-2.7s' },
  { left: '86%', top: '22%', size: 8, dur: '5.1s', delay: '-0.4s' },
  { left: '21%', top: '36%', size: 5, dur: '6.1s', delay: '-4.2s' },
  { left: '82%', top: '38%', size: 6, dur: '4.9s', delay: '-1.9s' },
];

const GLIDING_PETALS = [
  { left: '13%', top: '-4%', dur: '19s', delay: '-4s', fill: 'var(--glow3)' },
  { left: '76%', top: '-5%', dur: '22s', delay: '-11s', fill: 'var(--glow1)' },
  { left: '87%', top: '-4%', dur: '25s', delay: '-17s', fill: 'var(--contour-sage)' },
];

export function MoodBackdrop({
  mood,
  moodFlashKey = 0,
  showWallpaper = true,
}: {
  mood: Mood;
  moodFlashKey?: number;
  showWallpaper?: boolean;
}) {
  const skyRef = useRef<HTMLDivElement>(null);
  const prevMoodRef = useRef<Mood>(mood);
  const [exitingMood, setExitingMood] = useState<Mood | null>(null);
  const [enteringMood, setEnteringMood] = useState<Mood | null>(null);
  const isLantern = mood === 'lantern';

  // Trigger a clean symmetric fade-in on the incoming mood layer whenever linen <-> lantern changes
  useEffect(() => {
    if (prevMoodRef.current === mood) return;
    const outgoing = prevMoodRef.current;
    prevMoodRef.current = mood;
    setExitingMood(outgoing);
    setEnteringMood(mood);

    const isSlowMo =
      typeof document !== 'undefined' &&
      document.documentElement.classList.contains('debug-slowmo');
    const timer = window.setTimeout(
      () => {
        setExitingMood(null);
        setEnteringMood(null);
      },
      isSlowMo ? 2500 : 960
    );
    return () => window.clearTimeout(timer);
  }, [mood]);

  // Smooth GPU-composited pointer parallax for the layered paper meadow
  useEffect(() => {
    if (!showWallpaper) return;
    let rafId = 0;
    let targetX = 0;
    let targetY = 0;

    function onPointerMove(e: PointerEvent) {
      if (document.documentElement.classList.contains('calm')) return;
      const nx = (e.clientX / window.innerWidth - 0.5) * 2;
      const ny = (e.clientY / window.innerHeight - 0.5) * 2;
      targetX = nx * 16;
      targetY = ny * 12;
      if (!rafId) {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          if (skyRef.current) {
            skyRef.current.style.setProperty('--px', `${targetX.toFixed(1)}px`);
            skyRef.current.style.setProperty('--py', `${targetY.toFixed(1)}px`);
          }
        });
      }
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [showWallpaper]);

  const wobbleFilter = (
    <svg width="0" height="0" className="absolute" aria-hidden="true">
      <defs>
        <filter id="agent-p-wobble" x="-5%" y="-5%" width="110%" height="110%">
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.017 0.021"
            numOctaves={2}
            seed={7}
            result="n"
          />
          <feDisplacementMap
            in="SourceGraphic"
            in2="n"
            scale={2.2}
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
      </defs>
    </svg>
  );

  // Native desktop shell / transparent mode: float Chuột cleanly with no full-screen floral canvas
  if (!showWallpaper) {
    return wobbleFilter;
  }

  return (
    <>
      {/* Hand-drawn ink wobble filter for Chuột's dialogue frame */}
      {wobbleFilter}

      {/* Soft dawn / dusk silk veil accompanying mood cross-fade */}
      {moodFlashKey > 0 && (
        <div
          key={moodFlashKey}
          data-target-mood={mood}
          className="mood-veil-flash"
          aria-hidden="true"
        />
      )}

      {/* Dual-layer cross-fading Linen Day <-> Lantern Night backdrop */}
      <div ref={skyRef} className="linen-sky" data-mood-layer={mood} aria-hidden="true">
        {/* Layer A: Day Linen Cream Paper Sky */}
        <div
          className="mood-layer mood-layer-day"
          data-active={!isLantern ? 'true' : 'false'}
          data-entering={enteringMood === 'linen' ? 'true' : 'false'}
          data-exiting={exitingMood === 'linen' ? 'true' : 'false'}
        >
          <div className="linen-sunbeams" />
          <div className="linen-swirl linen-swirl-day" />
          <div className="linen-blob linen-blob-1 linen-blob-day-1" />
          <div className="linen-blob linen-blob-2 linen-blob-day-2" />
          <div className="linen-blob linen-blob-3 linen-blob-day-3" />

          {/* Sunlit pollen motes */}
          <div className="absolute inset-0 overflow-hidden">
            {POLLEN_MOTES.map((m, idx) => (
              <span
                key={`day-mote-${idx}`}
                className="meadow-mote meadow-mote-day"
                style={
                  {
                    left: m.left,
                    top: m.top,
                    width: `${m.size}px`,
                    height: `${m.size}px`,
                    contain: 'layout style paint',
                    '--mote-dur': m.dur,
                    '--mote-delay': m.delay,
                    '--mote-dx': m.dx,
                  } as CSSProperties
                }
              />
            ))}
          </div>
        </div>

        {/* Layer B: Night Warm Oil-Lantern Sky */}
        <div
          className="mood-layer mood-layer-night"
          data-active={isLantern ? 'true' : 'false'}
          data-entering={enteringMood === 'lantern' ? 'true' : 'false'}
          data-exiting={exitingMood === 'lantern' ? 'true' : 'false'}
        >
          <div className="lantern-halo" />
          <div className="linen-swirl linen-swirl-night" />
          <div className="linen-blob linen-blob-1 linen-blob-night-1" />
          <div className="linen-blob linen-blob-2 linen-blob-night-2" />
          <div className="linen-blob linen-blob-3 linen-blob-night-3" />

          {/* Hand-cut twinkling night stars */}
          <div className="absolute inset-0 overflow-hidden">
            {LANTERN_STARS.map((s, idx) => (
              <svg
                key={`star-${idx}`}
                width={s.size}
                height={s.size}
                viewBox="0 0 12 12"
                fill="none"
                className="lantern-star"
                style={
                  {
                    left: s.left,
                    top: s.top,
                    contain: 'layout style paint',
                    '--star-dur': s.dur,
                    '--star-delay': s.delay,
                  } as CSSProperties
                }
              >
                <path
                  d="M6 0.8L7.2 4.8L11.2 6L7.2 7.2L6 11.2L4.8 7.2L0.8 6L4.8 4.8L6 0.8Z"
                  fill="#f4d48e"
                />
              </svg>
            ))}

            {/* Glowing golden fireflies */}
            {POLLEN_MOTES.map((m, idx) => (
              <span
                key={`night-firefly-${idx}`}
                className="meadow-mote meadow-mote-night"
                style={
                  {
                    left: m.left,
                    top: m.top,
                    width: `${m.size}px`,
                    height: `${m.size}px`,
                    contain: 'layout style paint',
                    '--mote-dur': m.dur,
                    '--mote-delay': m.delay,
                    '--mote-dx': m.dx,
                  } as CSSProperties
                }
              />
            ))}
          </div>
        </div>

        {/* Static rasterized botanical vines & meadow horizon (one GPU layer, zero per-frame SVG re-rasterization) */}
        <svg
          className="meadow-parallax botanical-vines relative z-[4] hidden h-full w-full lg:block"
          viewBox="0 0 1440 900"
          preserveAspectRatio="xMidYMid slice"
          fill="none"
        >
          {/* Left botanical stem & leaves */}
          <path
            d="M156 910 C 152 720, 174 560, 148 390 C 132 285, 144 150, 122 -10"
            stroke="var(--accent)"
            strokeWidth="2.2"
            strokeLinecap="round"
            opacity="0.58"
          />
          <path
            d="M150 610 C 122 596, 114 576, 126 566 C 142 572, 150 588, 150 610 Z"
            fill="var(--contour-sage)"
            stroke="var(--line)"
            strokeWidth="1.2"
            opacity="0.76"
          />
          <path
            d="M156 470 C 184 452, 198 432, 184 422 C 166 430, 158 448, 156 470 Z"
            fill="var(--contour-sage)"
            stroke="var(--line)"
            strokeWidth="1.2"
            opacity="0.76"
          />
          <path
            d="M140 278 C 110 264, 102 246, 114 236 C 132 242, 139 258, 140 278 Z"
            fill="var(--contour-sage)"
            stroke="var(--line)"
            strokeWidth="1.2"
            opacity="0.76"
          />

          {/* Right botanical stem & leaves */}
          <path
            d="M1288 910 C 1298 730, 1268 540, 1296 360 C 1312 240, 1292 120, 1318 -10"
            stroke="var(--accent)"
            strokeWidth="2.2"
            strokeLinecap="round"
            opacity="0.58"
          />
          <path
            d="M1286 588 C 1314 574, 1324 554, 1312 544 C 1294 552, 1286 568, 1286 588 Z"
            fill="var(--contour-sage)"
            stroke="var(--line)"
            strokeWidth="1.2"
            opacity="0.76"
          />
          <path
            d="M1294 342 C 1264 328, 1254 310, 1266 300 C 1284 306, 1292 324, 1294 342 Z"
            fill="var(--contour-sage)"
            stroke="var(--line)"
            strokeWidth="1.2"
            opacity="0.76"
          />

          {/* Soft whisper meadow horizon ribbon at very bottom */}
          <path
            d="M0 848 Q 260 818, 520 842 T 1040 836 T 1440 846 L 1440 900 L 0 900 Z"
            fill="var(--contour-sage)"
            opacity="0.34"
          />
          <path
            d="M0 850 Q 260 820, 520 844 T 1040 838 T 1440 848"
            stroke="var(--line)"
            strokeWidth="1.2"
            opacity="0.22"
          />
        </svg>

        {/* Independent tiny GPU-composited die-cut meadow blossoms (60fps smooth!) */}
        <div className="meadow-parallax pointer-events-none absolute inset-0 z-[4] hidden lg:block">
          {FLOATING_BLOSSOMS.map((b, idx) => (
            <svg
              key={idx}
              width={b.size}
              height={b.size}
              viewBox="-18 -18 36 36"
              fill="none"
              className={`botanical-blossom absolute ${b.spinClass}`}
              style={{
                left: b.left,
                right: b.right,
                top: b.top,
                contain: 'layout style paint',
                willChange: 'transform',
              }}
            >
              <circle r="15.5" fill="var(--sticker-rim)" opacity="0.92" />
              {[0, 60, 120, 180, 240, 300].map((deg) => (
                <ellipse
                  key={deg}
                  cx="0"
                  cy="-7.5"
                  rx="3.8"
                  ry="5.2"
                  transform={`rotate(${deg})`}
                  fill={b.petalColor}
                  stroke="var(--line)"
                  strokeWidth="1.25"
                />
              ))}
              <circle r="4.3" fill={b.centerColor} stroke="var(--line)" strokeWidth="1.25" />
            </svg>
          ))}
        </div>

        {/* Gliding pressed meadow petals */}
        <div className="absolute inset-0 z-[4] overflow-hidden">
          {GLIDING_PETALS.map((p, idx) => (
            <svg
              key={idx}
              className="meadow-petal hidden lg:block"
              width="20"
              height="14"
              viewBox="0 0 20 14"
              fill="none"
              style={
                {
                  left: p.left,
                  top: p.top,
                  contain: 'layout style paint',
                  '--petal-dur': p.dur,
                  '--petal-delay': p.delay,
                } as CSSProperties
              }
            >
              <path
                d="M2 8C5 1.5 14 1 18 6.5C14.5 12.5 5.5 12.5 2 8Z"
                fill={p.fill}
                stroke="var(--line)"
                strokeWidth="1.1"
                opacity="0.82"
              />
            </svg>
          ))}
        </div>
      </div>

      {/* Cotton-linen woven grain */}
      <div className="linen-grain" aria-hidden="true" />
    </>
  );
}
