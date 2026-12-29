export interface TerritoryBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The land under one area: its tiles in three tones, and the line around them. */
export interface Territory {
  id: string;
  tones: [string, string, string];
  border: string;
  tileCount: number;
}

const R = 30; // a tile's radius
const W = Math.sqrt(3) * R;
const ROW = 1.5 * R;
const SURE = R; // a tile this near still reaches the box, so no part of an area lies in the sea
const SHORE = 26; // and at most this much further, where the coast is uneven

const CORNERS = Array.from({ length: 6 }, (_, i) => {
  const a = (Math.PI / 180) * (60 * i - 90);
  return [Math.cos(a), Math.sin(a)] as const;
});
// The neighbour across the edge between corner i and corner i + 1, for even and odd rows
const NEIGHBOURS = [
  [[0, -1], [1, 0], [0, 1], [-1, 1], [-1, 0], [-1, -1]],
  [[1, -1], [1, 0], [1, 1], [0, 1], [-1, 0], [0, -1]],
] as const;

const n1 = (v: number) => Math.round(v * 10) / 10;

/**
 * Lays land under the areas of the graph on one shared grid of six-sided tiles, so neighbours meet at a border the way
 * countries do on a map. The same boxes always give the same coast.
 */
export function layTerritories(boxes: readonly TerritoryBox[]): Territory[] {
  const owner = new Map<string, { box: number; d: number; q: number; r: number }>();
  boxes.forEach((b, box) => {
    const reach = SURE + SHORE + R;
    const r0 = Math.floor((b.y - reach) / ROW);
    const r1 = Math.ceil((b.y + b.height + reach) / ROW);
    const q0 = Math.floor((b.x - reach) / W) - 1;
    const q1 = Math.ceil((b.x + b.width + reach) / W);
    for (let r = r0; r <= r1; r++) {
      for (let q = q0; q <= q1; q++) {
        const [cx, cy] = centre(q, r);
        const dx = Math.max(b.x - cx, 0, cx - b.x - b.width);
        const dy = Math.max(b.y - cy, 0, cy - b.y - b.height);
        const d = Math.hypot(dx, dy);
        if (d > SURE + SHORE * hash2(q, r)) continue;
        const key = `${q},${r}`;
        const held = owner.get(key);
        if (!held || d < held.d) owner.set(key, { box, d, q, r });
      }
    }
  });

  const out: Territory[] = boxes.map((b) => ({ id: b.id, tones: ['', '', ''], border: '', tileCount: 0 }));
  for (const { box, q, r } of owner.values()) {
    const [cx, cy] = centre(q, r);
    const at = CORNERS.map(([x, y]) => `${n1(cx + x * R)} ${n1(cy + y * R)}`);
    const land = out[box];
    land.tileCount += 1;
    land.tones[Math.floor(hash2(r + 7, q - 3) * 3)] += `M${at.join('L')}Z`;
    NEIGHBOURS[r & 1].forEach(([dq, dr], i) => {
      if (owner.get(`${q + dq},${r + dr}`)?.box !== box) land.border += `M${at[i]}L${at[(i + 1) % 6]}`;
    });
  }
  return out;
}

function centre(q: number, r: number): [number, number] {
  return [(q + (r & 1) / 2) * W, r * ROW];
}

/** The same number from 0 up to 1 for the same two whole numbers, with no pattern to the eye. */
function hash2(a: number, b: number): number {
  let h = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
