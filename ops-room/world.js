// World: the Ops Room floor plan as a walkable grid, plus seats, spots and BFS pathfinding.
// Pure module (no DOM) so it can be tested in Node.

export const POD_SEAT_ORDER = [
  // [row, desk]: row 0 = north side (faces down), 1 = south side (faces up)
  [0, 0], [0, 1], [1, 0], [1, 1], [0, 2], [1, 2], [0, 3], [1, 3],
];

export class World {
  constructor(map) {
    this.map = map;
    this.w = map.width;
    this.h = map.height;
    this.tile = map.tile;
    this.grid = new Uint8Array(this.w * this.h); // 1 = blocked
    this.kind = new Array(this.w * this.h).fill(null); // wall type per tile, for drawing

    for (const r of map.walls) this.#fill(r, (i) => { this.grid[i] = 1; this.kind[i] = r.type; });
    for (const d of map.doors) { const i = this.idx(d.x, d.y); this.grid[i] = 0; this.kind[i] = 'door'; }
    for (const f of map.furniture) {
      if (f.walkable) continue;
      this.#fill({ x: f.x, y: f.y, w: f.w ?? 1, h: f.h ?? 1 }, (i) => { this.grid[i] = 1; });
    }

    // Desk pods: two rows of four 2-tile desks, back to back.
    this.pods = map.pods.map((p, n) => {
      this.#fill({ x: p.x, y: p.y, w: 8, h: 2 }, (i) => { this.grid[i] = 1; });
      const seats = POD_SEAT_ORDER.map(([row, desk], order) => ({
        id: `pod${n}-${row}-${desk}`, pod: n, order, row, desk,
        x: p.x + desk * 2, y: row === 0 ? p.y - 1 : p.y + 2, dx: 0.5,
        face: row === 0 ? 'd' : 'u', kind: 'desk',
      }));
      return { n, x: p.x, y: p.y, seats };
    });
    this.deskSeats = this.pods.flatMap((p) => p.seats);

    this.spots = {};
    for (const [kind, list] of Object.entries(map.spots)) {
      this.spots[kind] = list.map((s, i) => ({ id: `${kind}${i}`, kind, dx: 0, ...s }));
    }
    this.zones = map.zones;
  }

  #fill(r, fn) {
    for (let y = r.y; y < r.y + r.h; y++)
      for (let x = r.x; x < r.x + r.w; x++)
        if (this.inBounds(x, y)) fn(this.idx(x, y));
  }

  /** The Tactical Ops Room conference table (map furniture 'conf_table') as a tile rectangle, or null. */
  tableRect() {
    const f = this.map.furniture.find((t) => t.type === 'conf_table');
    return f ? { x: f.x, y: f.y, w: f.w ?? 1, h: f.h ?? 1 } : null;
  }

  /** True when the floor point (tile units, may be fractional) lies on the conference table. */
  onTable(tx, ty) {
    const r = this.tableRect();
    if (!r) return false;
    const rx = r.w / 2, ry = r.h / 2;   // the table is round (an ellipse when the rectangle is not square)
    return ((tx - r.x - rx) / rx) ** 2 + ((ty - r.y - ry) / ry) ** 2 <= 1;
  }

  idx(x, y) { return y * this.w + x; }
  inBounds(x, y) { return x >= 0 && y >= 0 && x < this.w && y < this.h; }
  walkable(x, y) { return this.inBounds(x, y) && this.grid[this.idx(x, y)] === 0; }

  /** BFS on the 4-connected grid. Returns tiles after `from` up to and including `to`, or null. */
  path(from, to) {
    const fx = Math.round(from.x), fy = Math.round(from.y);
    if (fx === to.x && fy === to.y) return [];
    if (!this.walkable(to.x, to.y)) return null;
    const start = this.walkable(fx, fy) ? { x: fx, y: fy } : this.nearestWalkable(fx, fy);
    if (!start) return null;
    const prev = new Int32Array(this.w * this.h).fill(-1);
    const s = this.idx(start.x, start.y), goal = this.idx(to.x, to.y);
    prev[s] = s;
    const q = [s];
    const D = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (let qi = 0; qi < q.length; qi++) {
      const c = q[qi];
      if (c === goal) break;
      const cx = c % this.w, cy = (c / this.w) | 0;
      for (const [dx, dy] of D) {
        const nx = cx + dx, ny = cy + dy;
        if (!this.walkable(nx, ny)) continue;
        const n = this.idx(nx, ny);
        if (prev[n] !== -1) continue;
        prev[n] = c;
        q.push(n);
      }
    }
    if (prev[goal] === -1) return null;
    const out = [];
    for (let c = goal; c !== s; c = prev[c]) out.push({ x: c % this.w, y: (c / this.w) | 0 });
    out.reverse();
    if (start.x !== fx || start.y !== fy) out.unshift(start);
    return out;
  }

  nearestWalkable(x, y) {
    for (let r = 1; r < 6; r++)
      for (let dy = -r; dy <= r; dy++)
        for (let dx = -r; dx <= r; dx++)
          if (this.walkable(x + dx, y + dy)) return { x: x + dx, y: y + dy };
    return null;
  }
}
