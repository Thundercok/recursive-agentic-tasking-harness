function MeadowFlower({
  cx,
  cy,
  scale = 1,
  petalColor,
  centerColor,
}: {
  cx: number;
  cy: number;
  scale?: number;
  petalColor: string;
  centerColor: string;
}) {
  return (
    <g transform={`translate(${cx} ${cy}) scale(${scale})`}>
      {/* Thick cream die-cut sticker halo behind flower */}
      <circle r="15.5" fill="var(--sticker-rim)" opacity="0.92" />
      {[0, 60, 120, 180, 240, 300].map((deg) => (
        <ellipse
          key={deg}
          cx="0"
          cy="-7.5"
          rx="3.8"
          ry="5.2"
          transform={`rotate(${deg})`}
          fill={petalColor}
          stroke="var(--line)"
          strokeWidth="1.25"
        />
      ))}
      <circle r="4.3" fill={centerColor} stroke="var(--line)" strokeWidth="1.25" />
    </g>
  );
}

export function MoodBackdrop() {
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

      {/* Peasant-shirt linen swirl + organic dashed contour shapes */}
      <div className="linen-sky" aria-hidden="true">
        <div className="linen-swirl" />
        <div className="linen-blob linen-blob-1" />
        <div className="linen-blob linen-blob-2" />
        <div className="linen-blob linen-blob-3" />

        {/* Subtle botanical vines & die-cut meadow blossoms framing the open edges (desktop) */}
        <svg
          className="hidden h-full w-full lg:block"
          viewBox="0 0 1440 900"
          preserveAspectRatio="xMidYMid slice"
          fill="none"
        >
          {/* Left slender botanical vine */}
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
            opacity="0.72"
          />
          <path
            d="M156 470 C 184 452, 198 432, 184 422 C 166 430, 158 448, 156 470 Z"
            fill="var(--contour-sage)"
            stroke="var(--line)"
            strokeWidth="1.2"
            opacity="0.72"
          />
          <path
            d="M140 278 C 110 264, 102 246, 114 236 C 132 242, 139 258, 140 278 Z"
            fill="var(--contour-sage)"
            stroke="var(--line)"
            strokeWidth="1.2"
            opacity="0.72"
          />
          <MeadowFlower cx={176} cy={176} scale={1.45} petalColor="var(--glow3)" centerColor="var(--honey)" />
          <MeadowFlower cx={116} cy={412} scale={1.25} petalColor="var(--glow2)" centerColor="var(--paper)" />
          <MeadowFlower cx={182} cy={668} scale={1.15} petalColor="var(--glow1)" centerColor="var(--blush)" />

          {/* Right slender botanical vine */}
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
            opacity="0.72"
          />
          <path
            d="M1294 342 C 1264 328, 1254 310, 1266 300 C 1284 306, 1292 324, 1294 342 Z"
            fill="var(--contour-sage)"
            stroke="var(--line)"
            strokeWidth="1.2"
            opacity="0.72"
          />
          <MeadowFlower cx={1256} cy={210} scale={1.38} petalColor="var(--glow1)" centerColor="var(--blush)" />
          <MeadowFlower cx={1326} cy={456} scale={1.22} petalColor="var(--glow3)" centerColor="var(--honey)" />
          <MeadowFlower cx={1248} cy={704} scale={1.3} petalColor="var(--glow2)" centerColor="var(--honey)" />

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
      </div>

      {/* Cotton-linen woven grain */}
      <div className="linen-grain" aria-hidden="true" />
    </>
  );
}
