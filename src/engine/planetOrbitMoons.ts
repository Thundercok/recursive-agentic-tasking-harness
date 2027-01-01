/**
 * Orbiting moons around a chat planet: one moon per loop step, plus worker
 * moons when the chat opened child work.
 */

import type { ChatOrbTone } from './chatOrbitLayout';

export type LoopStep = 'ok' | 'bad' | 'now';

export interface OrbitMoon {
  x: number;
  y: number;
  r: number;
  kind: 'step' | 'worker';
  state: LoopStep | 'attn' | ChatOrbTone;
}

export interface MoonsGeometry {
  orbitR: number;
  workerOrbitR: number;
  moons: OrbitMoon[];
}

const TAU = Math.PI * 2;

export function normalizeLoop(
  loop: readonly LoopStep[],
  needsYou: boolean
): Array<LoopStep | 'attn'> {
  const steps: Array<LoopStep | 'attn'> = loop.length > 0 ? [...loop] : ['ok'];
  if (needsYou) steps[steps.length - 1] = 'attn';
  return steps;
}

function polar(radius: number, angleRad: number): { x: number; y: number } {
  return { x: radius * Math.cos(angleRad), y: radius * Math.sin(angleRad) };
}

export function buildOrbitMoons(
  r: number,
  loop: readonly LoopStep[],
  opts: {
    needsYou?: boolean;
    workers?: ReadonlyArray<{ tone: ChatOrbTone }>;
  } = {}
): MoonsGeometry {
  const steps = normalizeLoop(loop, !!opts.needsYou);
  const orbitR = r + 10.2;
  const workerOrbitR = r + 17.6;
  const moons: OrbitMoon[] = steps.map((state, index) => {
    const angle = -Math.PI / 2 + (index / Math.max(1, steps.length)) * TAU + 0.18;
    const pt = polar(orbitR, angle);
    return {
      x: pt.x,
      y: pt.y,
      r: state === 'now' || state === 'attn' ? 4.15 : 3.35,
      kind: 'step',
      state,
    };
  });
  const workers = opts.workers ?? [];
  workers.slice(0, 4).forEach((worker, index) => {
    const angle = Math.PI * 0.18 + (index / Math.max(1, workers.length)) * Math.PI * 0.9;
    const pt = polar(workerOrbitR, angle);
    moons.push({
      x: pt.x,
      y: pt.y,
      r: 4.3,
      kind: 'worker',
      state: worker.tone,
    });
  });
  return { orbitR, workerOrbitR, moons };
}
