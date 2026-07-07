import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';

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

const GLIDING_PETALS = [
  { left: '13%', top: '-4%', dur: '19s', delay: '-4s', fill: 'var(--glow3)' },
  { left: '76%', top: '-5%', dur: '22s', delay: '-11s', fill: 'var(--glow1)' },
  { left: '87%', top: '-4%', dur: '25s', delay: '-17s', fill: 'var(--contour-sage)' },
];

export function MoodBackdrop({ moodFlashKey = 0 }: { moodFlashKey?: number }) {
  const skyRef = useRef<HTMLDivElement>(null);

  // Smooth GPU-composited pointer parallax for the layered paper meadow
  useEffect(() => {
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
  }, []);

  return (
    <>
      {/* Hand-drawn ink wobble filter for Chuột's dialogue frame */}
      <svg width="0" height="0" className="absolute" aria-hidden="true">
        <defs>
          <filter id="rat-wobble" x="-5%" y="-5%" width="110%" height="110%">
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

      {/* Sun <-> Moon atmospheric glow transition */}
      {moodFlashKey > 0 && <div key={moodFlashKey} className="mood-veil-flash" aria-hidden="true" />}

      {/* Living peasant-shirt linen meadow + GPU-composited botanical layers */}
      <div ref={skyRef} className="linen-sky" aria-hidden="true">
        <div className="linen-swirl" />
        <div className="linen-blob linen-blob-1" />
        <div className="linen-blob linen-blob-2" />
        <div className="linen-blob linen-blob-3" />

        {/* Static rasterized botanical vines & meadow horizon (one GPU layer, zero per-frame SVG re-rasterization) */}
        <svg
          className="meadow-parallax hidden h-full w-full lg:block"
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
        <div className="meadow-parallax pointer-events-none absolute inset-0 hidden lg:block">
          {FLOATING_BLOSSOMS.map((b, idx) => (
            <svg
              key={idx}
              width={b.size}
              height={b.size}
              viewBox="-18 -18 36 36"
              fill="none"
              className={`absolute ${b.spinClass}`}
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

        {/* Drifting sunlit pollen motes (day) & glowing golden fireflies (lantern night) */}
        <div className="absolute inset-0 overflow-hidden">
          {POLLEN_MOTES.map((m, idx) => (
            <span
              key={idx}
              className="meadow-mote"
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

          {/* Gliding pressed meadow petals */}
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
