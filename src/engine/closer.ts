/**
 * From the chats to the files and back is one way: closer to the sun. Its rim pushes the chats out of the picture, the
 * ground gets flat, and the Files map, which lies on it, ends exactly where it is read. Nothing flies or changes places.
 */
export interface Place {
  x: number;
  y: number;
}

export interface Approach {
  sun: { cx: number; cy: number; r: number };
  /** The whole picture, and the middle of the Files map in it. */
  width: number;
  height: number;
  map: Place;
}

export interface Look {
  /** The sun as it is seen now. */
  cx: number;
  cy: number;
  r: number;
  /** How far the chats are pushed to the left. */
  push: number;
  /** From a place on the Files map to where it is now. */
  at: (p: Place) => Place;
}

const mix = (a: number, b: number, e: number) => a + (b - a) * e;
const FAR = 0.34; // how small the map is on the sun when one starts

/** `e`: 0 at the chats, 1 at the files. */
export function look({ sun, width, height, map }: Approach, e: number): Look {
  const edge = mix(sun.cx - sun.r, -0.05 * width, e);
  const r = 1 / mix(1 / sun.r, 1 / (1.7 * Math.max(width, height)), e);
  const [cx, cy] = [edge + r, mix(sun.cy, height * 0.46, e)];
  const seen = (sun.cx - sun.r + Math.min(width, sun.cx + sun.r)) / 2; // the middle of the part of the sun that is in the picture
  const [mx, my, size] = [mix(seen, map.x, e), mix(sun.cy, map.y, e), mix(FAR, 1, e)];
  const bend = (1 - e) / (sun.r * 1.12);
  if (bend < 1e-7) return { cx, cy, r, push: edge - (sun.cx - sun.r), at: (p) => ({ x: mx + (p.x - map.x) * size, y: my + (p.y - map.y) * size }) };
  const along = (d: number) => Math.asin(Math.max(-1, Math.min(1, d * bend))) / bend;
  const [ox, oy] = [along(mx - cx), along(my - cy)];
  return {
    cx,
    cy,
    r,
    push: edge - (sun.cx - sun.r),
    at: (p) => {
      const [u, v] = [ox + (p.x - map.x) * size, oy + (p.y - map.y) * size];
      const far = Math.hypot(u, v);
      const k = far > 1e-6 ? Math.sin(Math.min(far * bend, Math.PI / 2)) / bend / far : 1;
      return { x: cx + u * k, y: cy + v * k };
    },
  };
}
