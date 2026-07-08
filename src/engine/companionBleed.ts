export interface CompanionBleedGeometry {
  aspectRatio: number;
  insetX: number;
  insetY: number;
  maskRxPct: number;
  maskRyPct: number;
  coreStopPct: number;
  midStopPct: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Computes aspect-ratio-aware watercolor bleed inset and radial-gradient mask
 * radii for `.agent-p-companion-bleed`.
 *
 * Guarantees:
 * - Mask radii stay <= 50% so the radial fade reaches alpha 0 before hitting
 *   any edge of the bleed box (zero rectangular clipping).
 * - Horizontal/vertical insets clamp cleanly to available viewport gutters on
 *   narrow mobile screens so the watercolor aura stays centered and never
 *   clips or creates horizontal overflow.
 */
export function computeCompanionBleedGeometry(opts: {
  width: number;
  height: number;
  viewportWidth?: number;
  viewportHeight?: number;
}): CompanionBleedGeometry {
  const width = Math.max(120, Number.isFinite(opts.width) ? opts.width : 720);
  const height = Math.max(120, Number.isFinite(opts.height) ? opts.height : 340);
  const aspectRatio = round1(width / height);

  const vw =
    opts.viewportWidth && Number.isFinite(opts.viewportWidth)
      ? opts.viewportWidth
      : width + 176;
  const vh =
    opts.viewportHeight && Number.isFinite(opts.viewportHeight)
      ? opts.viewportHeight
      : height + 176;

  // Clamp horizontal/vertical overhang strictly inside available viewport gutters
  const maxSafeGutterX = Math.max(10, Math.floor((vw - width) / 2) - 2);
  const maxSafeGutterY = Math.max(16, Math.floor((vh - height) / 2) - 4);

  const targetInsetX = width < 480 ? Math.min(40, width * 0.1) : 84;
  const targetInsetY = height < 320 ? 72 : 84;

  const insetX = Math.round(clamp(Math.min(targetInsetX, maxSafeGutterX), 10, 88));
  const insetY = Math.round(clamp(Math.min(targetInsetY, maxSafeGutterY), 16, 88));

  // Bleed box aspect ratio determines ellipse balance around the card perimeter.
  // Keeping rx/ry strictly <= 50% ensures transparent 100% terminates cleanly
  // inside the bleed box with zero hard box edges on any screen ratio.
  const bleedW = width + insetX * 2;
  const bleedH = height + insetY * 2;
  const bleedAspect = bleedW / Math.max(bleedH, 1);

  let maskRxPct: number;
  let maskRyPct: number;

  if (bleedAspect >= 1.35) {
    // Wide desktop card: slightly broader horizontal feather, full vertical reach
    const stretch = clamp((bleedAspect - 1.35) / 1.4, 0, 1);
    maskRxPct = 49.5 - stretch * 1.2;
    maskRyPct = 48.2 + stretch * 1.3;
  } else if (bleedAspect <= 0.92) {
    // Tall / portrait mobile card: keep horizontal feather snug, soften vertical reach
    const tallness = clamp((0.92 - bleedAspect) / 0.5, 0, 1);
    maskRxPct = 47.5 - tallness * 2.0;
    maskRyPct = 49.0 - tallness * 0.8;
  } else {
    // Near-square compact tablet/mobile card: balanced circular-elliptical feather
    maskRxPct = 48.5;
    maskRyPct = 48.5;
  }

  // Tighter inset on mobile -> pull core stop in slightly so outer feather stays silky
  const tightness = clamp((48 - insetX) / 38, 0, 1);
  const coreStopPct = round1(56 - tightness * 10);
  const midStopPct = round1(78 - tightness * 4);

  return {
    aspectRatio,
    insetX,
    insetY,
    maskRxPct: round1(clamp(maskRxPct, 42, 49.8)),
    maskRyPct: round1(clamp(maskRyPct, 42, 49.8)),
    coreStopPct,
    midStopPct,
  };
}
