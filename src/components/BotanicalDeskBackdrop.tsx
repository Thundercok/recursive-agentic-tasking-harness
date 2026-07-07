import React from 'react';

interface BotanicalDeskBackdropProps {
  theme: 'light' | 'dark';
}

interface DaisyProps {
  className?: string;
  size?: number;
  centerFill: string;
  petalFill: string;
  strokeColor: string;
  haloColor: string;
  rotation?: number;
}

function HandDrawnDaisy({
  className = '',
  size = 34,
  centerFill,
  petalFill,
  strokeColor,
  haloColor,
  rotation = 0,
}: DaisyProps) {
  const petals = [0, 45, 90, 135, 180, 225, 270, 315];
  return (
    <svg
      width={size}
      height={size}
      viewBox="-24 -24 48 48"
      fill="none"
      aria-hidden="true"
      className={className}
      style={{ transform: `rotate(${rotation}deg)` }}
    >
      {/* Subtle cream die-cut sticker halo */}
      <g stroke={haloColor} strokeWidth="5.5" strokeLinejoin="round" strokeLinecap="round">
        {petals.map((deg) => (
          <ellipse
            key={`h-${deg}`}
            cx="0"
            cy="-11"
            rx="4.1"
            ry="6.4"
            fill={haloColor}
            transform={`rotate(${deg})`}
          />
        ))}
      </g>
      {/* Crisp hand-drawn petals */}
      <g stroke={strokeColor} strokeWidth="1.35" strokeLinejoin="round">
        {petals.map((deg) => (
          <ellipse
            key={`p-${deg}`}
            cx="0"
            cy="-11"
            rx="3.7"
            ry="5.8"
            fill={petalFill}
            transform={`rotate(${deg})`}
          />
        ))}
        <circle cx="0" cy="0" r="4.6" fill={centerFill} />
      </g>
    </svg>
  );
}

/**
 * Whisper-quiet warm botanical meadow wallpaper behind the floating Chuột companion.
 * Keeps the center completely calm and open while framing the outer edges with sparse
 * hand-drawn daisies and a single minimalist rolling hill contour along the bottom.
 */
export const BotanicalDeskBackdrop: React.FC<BotanicalDeskBackdropProps> = ({ theme }) => {
  const isDark = theme === 'dark';

  const strokeColor = isDark ? 'rgba(214, 200, 178, 0.42)' : 'rgba(59, 50, 40, 0.56)';
  const haloColor = isDark ? 'rgba(38, 33, 27, 0.85)' : 'rgba(250, 245, 234, 0.92)';
  const petalCream = isDark ? '#322b23' : '#fbf7ee';
  const petalSage = isDark ? '#2b332c' : '#edf2eb';
  const centerWarm = isDark ? '#b58749' : '#d8a662';
  const centerBlush = isDark ? '#a8746a' : '#d6a49a';
  const centerSage = isDark ? '#6c9c7d' : '#7ba086';

  const hillBackFill = isDark ? 'rgba(42, 37, 30, 0.52)' : 'rgba(219, 211, 194, 0.42)';
  const hillFrontFill = isDark ? 'rgba(35, 31, 25, 0.7)' : 'rgba(210, 202, 184, 0.46)';
  const hillStroke = isDark ? 'rgba(214, 200, 178, 0.22)' : 'rgba(59, 50, 40, 0.24)';
  const stemStroke = isDark ? 'rgba(214, 200, 178, 0.22)' : 'rgba(59, 50, 40, 0.28)';

  return (
    <div
      aria-hidden="true"
      data-testid="botanical-desk-backdrop"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden select-none"
    >
      {/* Soft sunlit meadow orbs — very faint, warm, gently breathing */}
      <div
        className="orb-breathe absolute -left-24 -top-24 h-[420px] w-[420px] rounded-full opacity-55"
        style={{
          background: isDark
            ? 'radial-gradient(circle, rgba(122,177,142,0.10) 0%, transparent 70%)'
            : 'radial-gradient(circle, rgba(252,248,236,0.78) 0%, transparent 72%)',
        }}
      />
      <div
        className="orb-breathe absolute -right-20 top-1/4 h-[380px] w-[380px] rounded-full opacity-50"
        style={{
          animationDelay: '-6s',
          background: isDark
            ? 'radial-gradient(circle, rgba(224,168,84,0.09) 0%, transparent 72%)'
            : 'radial-gradient(circle, rgba(235,223,197,0.68) 0%, transparent 72%)',
        }}
      />

      {/* Whisper-quiet drifting sunlit pollen / lantern firefly motes in outer margins */}
      {[
        { left: '11%', top: '34%', size: 4, delay: '0s', duration: '12s' },
        { left: '16%', top: '72%', size: 3.5, delay: '-4.2s', duration: '14.5s' },
        { left: '84%', top: '28%', size: 4, delay: '-2.1s', duration: '13.2s' },
        { left: '88%', top: '68%', size: 3.5, delay: '-7.5s', duration: '15s' },
        { left: '24%', top: '16%', size: 3, delay: '-9s', duration: '16s' },
        { left: '76%', top: '80%', size: 3.5, delay: '-5.5s', duration: '13.8s' },
      ].map((mote, i) => (
        <span
          key={i}
          className="meadow-mote hidden rounded-full sm:block"
          style={{
            position: 'absolute',
            left: mote.left,
            top: mote.top,
            width: `${mote.size}px`,
            height: `${mote.size}px`,
            animationDelay: mote.delay,
            animationDuration: mote.duration,
            backgroundColor: isDark ? 'rgba(235, 192, 120, 0.55)' : 'rgba(199, 148, 72, 0.42)',
            boxShadow: isDark
              ? '0 0 8px rgba(235, 192, 120, 0.45)'
              : '0 0 6px rgba(250, 245, 234, 0.9)',
          }}
        />
      ))}

      {/* Minimalist rolling meadow horizon along the bottom edge */}
      <svg
        viewBox="0 0 1440 240"
        preserveAspectRatio="none"
        className="absolute bottom-0 left-0 h-[120px] w-full sm:h-[155px]"
      >
        {/* Distant gentle hill */}
        <path
          d="M-20 175 C 260 112, 540 120, 820 156 C 1090 190, 1280 124, 1460 132 L 1460 250 L -20 250 Z"
          fill={hillBackFill}
        />
        {/* Foreground calm rolling contour line */}
        <path
          d="M-20 190 C 280 178, 520 146, 860 132 C 1130 121, 1300 102, 1460 112 L 1460 250 L -20 250 Z"
          fill={hillFrontFill}
        />
        <path
          d="M-20 190 C 280 178, 520 146, 860 132 C 1130 121, 1300 102, 1460 112"
          fill="none"
          stroke={hillStroke}
          strokeWidth="1.25"
          strokeLinecap="round"
        />
      </svg>

      {/* Subtle slender botanical stems swaying softly in the meadow breeze */}
      <svg
        viewBox="0 0 120 420"
        className="stem-breeze-left absolute bottom-0 left-0 hidden h-[52vh] w-[96px] sm:block"
        fill="none"
      >
        <path
          d="M 12 420 C 18 330, 14 240, 10 152"
          stroke={stemStroke}
          strokeWidth="1.2"
          strokeLinecap="round"
        />
        <path
          d="M 11 196 C 24 180, 38 176, 46 184 C 34 195, 22 199, 11 196 Z"
          fill={isDark ? 'rgba(122, 177, 142, 0.14)' : 'rgba(162, 186, 162, 0.28)'}
          stroke={stemStroke}
          strokeWidth="1"
        />
      </svg>

      <svg
        viewBox="0 0 120 360"
        className="stem-breeze-right absolute bottom-0 right-0 hidden h-[44vh] w-[96px] sm:block"
        fill="none"
      >
        <path
          d="M 106 360 C 98 286, 102 214, 110 138"
          stroke={stemStroke}
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      </svg>

      {/* Sparse outer-edge hand-drawn daisies gently bobbing & swaying — far clear of center widget */}
      <div
        className="daisy-sway-a absolute left-[4.5%] top-[14%] opacity-80"
        style={{ animationDelay: '-0.8s' }}
      >
        <HandDrawnDaisy
          size={36}
          centerFill={centerBlush}
          petalFill={petalCream}
          strokeColor={strokeColor}
          haloColor={haloColor}
          rotation={12}
        />
      </div>

      <div
        className="daisy-sway-b absolute -left-2.5 top-[48%] hidden opacity-75 sm:block"
        style={{ animationDelay: '-2.6s' }}
      >
        <HandDrawnDaisy
          size={32}
          centerFill={centerSage}
          petalFill={petalSage}
          strokeColor={strokeColor}
          haloColor={haloColor}
          rotation={-18}
        />
      </div>

      <div
        className="daisy-sway-a absolute bottom-[19%] left-[7.5%] hidden opacity-80 sm:block"
        style={{ animationDelay: '-4.1s', animationDuration: '8.8s' }}
      >
        <HandDrawnDaisy
          size={28}
          centerFill={centerWarm}
          petalFill={petalCream}
          strokeColor={strokeColor}
          haloColor={haloColor}
          rotation={24}
        />
      </div>

      <div
        className="daisy-sway-b absolute right-[5.5%] top-[18%] hidden opacity-70 md:block"
        style={{ animationDelay: '-1.5s', animationDuration: '10.2s' }}
      >
        <HandDrawnDaisy
          size={28}
          centerFill={centerSage}
          petalFill={petalCream}
          strokeColor={strokeColor}
          haloColor={haloColor}
          rotation={-10}
        />
      </div>

      <div
        className="daisy-sway-a absolute -right-2.5 top-[44%] hidden opacity-65 sm:block"
        style={{ animationDelay: '-3.3s', animationDuration: '9.1s' }}
      >
        <HandDrawnDaisy
          size={30}
          centerFill={centerBlush}
          petalFill={petalCream}
          strokeColor={strokeColor}
          haloColor={haloColor}
          rotation={15}
        />
      </div>

      <div
        className="daisy-sway-b absolute bottom-[20%] right-[7%] opacity-85"
        style={{ animationDelay: '-5.2s', animationDuration: '8.4s' }}
      >
        <HandDrawnDaisy
          size={30}
          centerFill={centerWarm}
          petalFill={petalCream}
          strokeColor={strokeColor}
          haloColor={haloColor}
          rotation={-14}
        />
      </div>
    </div>
  );
};
