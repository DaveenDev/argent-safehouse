// Ops Room renderer: Canvas 2D, procedural pixel art (no external assets).
// The world is drawn at 1 px = 1 art pixel (16 px tiles) into an offscreen canvas,
// then scaled up with smoothing off. Text (labels, bubbles) is drawn at screen resolution.
import { BUBBLE_MS, STATE_LABEL } from './state.js';
import { reducedMotion, pulse as pulseOf, flicker } from './motion.js';
import { needs2dFrame, figureAnimating } from './office-demand.js';
import { keyOfEntity } from './team.js';
import { personaName, nameWithRole } from './personas.js';

const T = 16;
export const CHATTER_MS = 6000;   // how long a work-chat line (work-chat.js) stays up

const C = {
  carpet: '#7c8085', carpetDark: '#686c72', wood: '#c9a273', woodLine: '#b28a5c', rug: '#d9d1c2', rugEdge: '#c4b9a5',
  marble: '#e3dcd1', marbleLine: '#d2c8ba', wallCap: '#3d4248', wallFace: '#ebe8e2', wallFaceShade: '#d4d0c8',
  glass: 'rgba(196,224,236,0.55)', glassEdge: '#5f7682', frame: '#3d4248',
  deskTop: '#f6f6f4', deskEdge: '#d6d6d2', partition: '#97a983', partitionDark: '#7b8d68', monitor: '#23272d',
  chair: '#4a4e55', chairOlive: '#6c7a4a', chairOliveDark: '#55613a', tableWood: '#caa679', tableEdge: '#a8845a',
  planter: '#b8894f', planterDark: '#94693a', leaf1: '#4e7a37', leaf2: '#6b9b46', leaf3: '#3b5f2c', leaf4: '#86b35a',
  sofa: '#6f7c50', sofaDark: '#5a6640', beige: '#d9d1c4', beigeDark: '#c3b9aa', steel: '#b7bcc1', steelDark: '#8e949a',
  pot: '#efece6', potShade: '#d1ccc2', cabinet: '#c9a06c', cabinetLine: '#a77f4f', white: '#f4f2ee',
  // pickleball court (spy palette): navy surface, silver lines, charcoal net with a restrained gold band
  court: '#33435f', courtApron: '#1b2230', courtKitchen: '#2c3a54', courtLine: '#b9c0ca', courtNet: '#23262b', courtBand: '#b08d57',
};

const OP_COLORS = {
  handler: '#2b2f36', cartographer: '#2f8f8a', forger: '#d9822b', sweeper: '#4f9a4a', counterintel: '#7d5ba6',
  archivist: '#b08d57', courier: '#3f6fb5', chameleon: '#c2569b', tracker: '#a8553a',
  'general-purpose': '#8a8f98', explore: '#4f9cc6', plan: '#c2a03a',
};
const PALETTE = ['#c0504d', '#4f81bd', '#9bbb59', '#8064a2', '#4bacc6', '#f79646', '#2c8c7a', '#b5546e'];
export const SKIN = ['#f1c9a5', '#e0ac7e', '#c68a5b', '#8d5a3b', '#f6d7bd', '#d39a6a'];
export const HAIR = ['#2a1d15', '#5a3a22', '#1b1b1b', '#8a5a2b', '#c9a24a', '#6b6b6b', '#3b2416'];

export function hash(s) { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
export function skinFor(e) { return SKIN[hash(e.id + e.session) % SKIN.length]; }
export function colorFor(type) {
  const k = String(type).split(':').pop().toLowerCase();
  return OP_COLORS[k] ?? PALETTE[hash(k) % PALETTE.length];
}

function rng(seed) { let s = seed >>> 0 || 1; return () => ((s = Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9 >>> 0) / 4294967296); }

export class Renderer {
  constructor(world, canvas) {
    this.world = world;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.W = world.w * T; this.H = world.h * T;
    this.layer = document.createElement('canvas');
    this.layer.width = this.W; this.layer.height = this.H;
    this.lctx = this.layer.getContext('2d');
    this.bg = document.createElement('canvas');
    this.bg.width = this.W; this.bg.height = this.H;
    this.bgHour = -1;
    this.view = { scale: 1, ox: 0, oy: 0 };
    this.hover = null; this.selected = null;
    this.life = null;   // ambient residents (life.js), set by main.js
    // demand-driven drawing (office-demand.js): frame() draws only when something changed or moves, else about once a second
    this.dirty = true; this.lastDraw = -Infinity; this.wasBusy = false; this.seenFocus = '';
  }

  /** Ask for a redraw on the next frame() (state change, view back on screen, resize). */
  invalidate() { this.dirty = true; }

  /** Does anything in the office move by the clock right now? Walking or moving figures, bubbles, a Range round, a court match. */
  #busy(ops, now) {
    for (const e of ops.ents.values()) if (figureAnimating(e, bubbleOf(e, now))) return true;
    for (const e of this.life?.list ?? []) if (figureAnimating(e, bubbleOf(e, now))) return true;
    return !!(this.range?.active?.() || this.court?.state?.());
  }

  // ───────────────────────── background (static) ─────────────────────────

  buildBackground(hour) {
    this.bgHour = hour;
    const g = this.bg.getContext('2d');
    const w = this.world, m = w.map;
    g.clearRect(0, 0, this.W, this.H);
    g.fillStyle = '#2a2d31'; g.fillRect(0, 0, this.W, this.H);

    for (const f of m.floors) this.#floor(g, f);

    // furniture under walls so glass edges sit on top
    this.#chairs(g);
    for (const p of w.pods) this.#pod(g, p);
    for (const f of m.furniture) this.#furniture(g, f);

    for (let y = 0; y < w.h; y++) for (let x = 0; x < w.w; x++) {
      const k = w.kind[w.idx(x, y)];
      if (k) this.#wallTile(g, x, y, k, hour);
    }
    for (const d of m.decor) this.#decor(g, d);
  }

  #floor(g, f) {
    const x = f.x * T, y = f.y * T, w = f.w * T, h = f.h * T;
    const r = rng(hash(f.type + f.x + f.y));
    if (f.type === 'carpet' || f.type === 'carpet_dark') {
      const b = f.type === 'carpet' ? C.carpet : C.carpetDark;
      g.fillStyle = b; g.fillRect(x, y, w, h);
      const n = (w * h) / 9;
      for (let i = 0; i < n; i++) {
        const v = r();
        g.fillStyle = v < 0.5 ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.08)';
        g.fillRect(x + ((r() * w) | 0), y + ((r() * h) | 0), 1, 1);
      }
    } else if (f.type === 'wood') {
      g.fillStyle = C.wood; g.fillRect(x, y, w, h);
      for (let yy = 0; yy < h; yy += 4) {
        g.fillStyle = C.woodLine; g.fillRect(x, y + yy, w, 1);
        const off = ((yy / 4) % 3) * 11;
        for (let xx = off; xx < w; xx += 32) g.fillRect(x + xx, y + yy, 1, 4);
        g.fillStyle = 'rgba(255,255,255,0.06)'; g.fillRect(x, y + yy + 1, w, 1);
      }
    } else if (f.type === 'rug') {
      g.fillStyle = C.rugEdge; g.fillRect(x, y, w, h);
      g.fillStyle = C.rug; g.fillRect(x + 2, y + 2, w - 4, h - 4);
      for (let i = 0; i < (w * h) / 14; i++) { g.fillStyle = 'rgba(0,0,0,0.04)'; g.fillRect(x + 2 + ((r() * (w - 4)) | 0), y + 2 + ((r() * (h - 4)) | 0), 1, 1); }
    } else if (f.type === 'marble') {
      g.fillStyle = C.marble; g.fillRect(x, y, w, h);
      g.fillStyle = C.marbleLine;
      for (let yy = 0; yy < h; yy += 32) g.fillRect(x, y + yy, w, 1);
      for (let xx = 0; xx < w; xx += 32) g.fillRect(x + xx, y, 1, h);
      g.fillStyle = 'rgba(160,150,135,0.18)';
      for (let i = 0; i < w / 6; i++) { const vx = x + r() * w, vy = y + r() * h; for (let j = 0; j < 6; j++) g.fillRect((vx + j) | 0, (vy + j * 0.5) | 0, 1, 1); }
    }
  }

  #wallTile(g, tx, ty, kind, hour) {
    const w = this.world, x = tx * T, y = ty * T;
    const isWall = (xx, yy) => { const k = w.inBounds(xx, yy) ? w.kind[w.idx(xx, yy)] : 'wall'; return k && k !== 'door'; };
    if (kind === 'wall') {
      g.fillStyle = C.wallCap; g.fillRect(x, y, T, T);
      if (!isWall(tx, ty + 1)) {
        g.fillStyle = C.wallFace; g.fillRect(x, y + 6, T, 10);
        g.fillStyle = C.wallFaceShade; g.fillRect(x, y + 14, T, 2);
      }
      g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(x, y, T, 1);
    } else if (kind === 'window') {
      const sky = skyColors(hour);
      const vertical = isWall(tx, ty - 1) && isWall(tx, ty + 1) && !(isWall(tx - 1, ty) && isWall(tx + 1, ty));
      const grd = vertical ? g.createLinearGradient(x, 0, x + T, 0) : g.createLinearGradient(0, y, 0, y + T);
      grd.addColorStop(0, sky[0]); grd.addColorStop(1, sky[1]);
      g.fillStyle = grd; g.fillRect(x, y, T, T);
      // skyline + trees beyond the glass
      const r = rng(hash(`${tx},${ty}`));
      if (!vertical) {
        g.fillStyle = sky[2];
        for (let i = 0; i < 3; i++) { const bh = 3 + ((r() * 8) | 0), bw = 2 + ((r() * 4) | 0); g.fillRect(x + ((r() * (T - bw)) | 0), y + T - 5 - bh, bw, bh); }
        g.fillStyle = '#4c6b45'; for (let i = 0; i < 6; i++) g.fillRect(x + ((r() * T) | 0), y + T - 6 + ((r() * 3) | 0), 3, 3);
      } else {
        g.fillStyle = '#4c6b45'; for (let i = 0; i < 5; i++) g.fillRect(x + 1 + ((r() * 5) | 0), y + ((r() * T) | 0), 3, 3);
      }
      g.fillStyle = 'rgba(255,255,255,0.18)'; g.fillRect(vertical ? x + 9 : x, vertical ? y : y + 3, vertical ? 1 : T, vertical ? T : 1);
      g.fillStyle = C.frame;
      if (vertical) { g.fillRect(x + T - 3, y, 3, T); if (ty % 3 === 0) g.fillRect(x, y, T, 2); }
      else { g.fillRect(x, y + T - 3, T, 3); if (tx % 3 === 0) g.fillRect(x, y, 2, T); }
    } else if (kind === 'glass' || kind === 'door') {
      const horiz = isGlassish(w, tx - 1, ty) || isGlassish(w, tx + 1, ty);
      if (kind === 'door') {
        g.fillStyle = '#b8875a';
        if (horiz) g.fillRect(x, y + 6, 3, 4); else g.fillRect(x + 6, y, 4, 3);
        g.fillStyle = '#2b2f36'; if (horiz) g.fillRect(x + 1, y + 7, 1, 2); else g.fillRect(x + 7, y + 1, 2, 1);
        return;
      }
      g.fillStyle = 'rgba(0,0,0,0.12)';
      if (horiz) g.fillRect(x, y + 10, T, 2); else g.fillRect(x + 10, y, 2, T);
      g.fillStyle = C.glass;
      if (horiz) g.fillRect(x, y + 5, T, 5); else g.fillRect(x + 5, y, 5, T);
      g.fillStyle = C.glassEdge;
      if (horiz) { g.fillRect(x, y + 5, T, 1); g.fillRect(x, y + 9, T, 1); if (tx % 3 === 0) g.fillRect(x, y + 5, 1, 5); }
      else { g.fillRect(x + 5, y, 1, T); g.fillRect(x + 9, y, 1, T); if (ty % 3 === 0) g.fillRect(x + 5, y, 5, 1); }
      g.fillStyle = 'rgba(255,255,255,0.5)';
      if (horiz) g.fillRect(x + 2, y + 6, 3, 1); else g.fillRect(x + 6, y + 2, 1, 3);
    }
  }

  #decor(g, d) {
    const x = d.x * T, y = d.y * T, w = (d.w ?? 1) * T;
    if (d.type === 'tv') {
      g.fillStyle = '#1b1e22'; g.fillRect(x + 4, y + 7, w - 8, 8);
      g.fillStyle = '#2f3d4a'; g.fillRect(x + 5, y + 8, w - 10, 6);
      g.fillStyle = 'rgba(140,190,230,0.35)'; g.fillRect(x + 6, y + 8, 10, 2);
    } else if (d.type === 'elevator') {
      g.fillStyle = '#b8875a'; g.fillRect(x + 1, y + 4, w - 2, 12);
      g.fillStyle = C.steel; g.fillRect(x + 3, y + 6, w - 6, 10);
      g.fillStyle = C.steelDark; g.fillRect(x + w / 2 - 1, y + 6, 1, 10);
      g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(x + 4, y + 7, 2, 8);
      g.fillStyle = '#ffcf6b'; g.fillRect(x + w / 2 - 1, y + 4, 2, 1);
    } else if (d.type === 'slats') {
      g.fillStyle = '#7a5532'; g.fillRect(x, y + 4, w, 12);
      g.fillStyle = '#c9965e';
      for (let i = 0; i < w; i += 3) g.fillRect(x + i, y + 4, 2, 12);
    }
  }

  #chairs(g) {
    const draw = (s, style) => {
      const cx = Math.round((s.x + 0.5 + (s.dx ?? 0)) * T), cy = s.y * T + 9;
      if (style === 'stool') {
        g.fillStyle = '#2f3237'; g.fillRect(cx - 3, cy - 3, 6, 6);
        g.fillStyle = '#4a4e55'; g.fillRect(cx - 2, cy - 2, 4, 4);
        return;
      }
      const main = style === 'olive' ? C.chairOlive : C.chair, dark = style === 'olive' ? C.chairOliveDark : '#35383d';
      g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(cx - 5, cy + 4, 10, 2);
      g.fillStyle = main; g.fillRect(cx - 5, cy - 4, 10, 8);
      g.fillStyle = dark;
      if (s.face === 'd') g.fillRect(cx - 5, cy - 6, 10, 3);
      else if (s.face === 'u') g.fillRect(cx - 5, cy + 3, 10, 3);
      else if (s.face === 'r') g.fillRect(cx - 7, cy - 4, 3, 8);
      else g.fillRect(cx + 4, cy - 4, 3, 8);
    };
    for (const s of this.world.deskSeats) draw(s, 'office');
    for (const s of this.world.spots.briefing) draw(s, 'olive');
    for (const s of this.world.spots.lab.slice(0, 6)) draw(s, 'olive');
    for (const s of this.world.spots.touchdown) draw(s, 'olive');
    for (const s of this.world.spots.canteen) draw(s, 'stool');
  }

  #pod(g, p) {
    const x = p.x * T, y = p.y * T, w = 8 * T, h = 2 * T;
    g.fillStyle = 'rgba(0,0,0,0.22)'; g.fillRect(x + 2, y + 3, w, h);
    for (let d = 0; d < 4; d++) for (let row = 0; row < 2; row++) {
      const dx = x + d * 2 * T, dy = y + row * T;
      g.fillStyle = C.deskEdge; g.fillRect(dx, dy, 2 * T, T);
      g.fillStyle = C.deskTop; g.fillRect(dx + 1, dy + 1, 2 * T - 2, T - 2);
      // pedestal drawers
      g.fillStyle = '#e4e4e0'; g.fillRect(dx + 2 * T - 8, row === 0 ? dy + 1 : dy + T - 6, 6, 5);
      // monitor + keyboard
      const my = row === 0 ? dy + 9 : dy + 3, ky = row === 0 ? dy + 3 : dy + 11;
      g.fillStyle = '#9a9ea4'; g.fillRect(dx + T - 1, row === 0 ? my + 4 : my - 2, 2, 2);
      g.fillStyle = C.monitor; g.fillRect(dx + T - 6, my, 12, 4);
      g.fillStyle = '#3a4048'; g.fillRect(dx + T - 5, my + 1, 10, 2);
      g.fillStyle = '#c9cbcf'; g.fillRect(dx + T - 5, ky, 10, 2);
      g.fillStyle = '#d9dbde'; g.fillRect(dx + T + 7, ky, 2, 2);
    }
    // green privacy partition down the middle
    g.fillStyle = C.partitionDark; g.fillRect(x, y + T - 2, w, 4);
    g.fillStyle = C.partition; g.fillRect(x, y + T - 2, w, 2);
    g.fillStyle = '#5c616a'; for (let d = 0; d <= 4; d++) g.fillRect(x + d * 2 * T - (d === 4 ? 1 : 0), y + T - 3, 1, 6);
  }

  #furniture(g, f) {
    const x = f.x * T, y = f.y * T, w = (f.w ?? 1) * T, h = (f.h ?? 1) * T;
    const shadow = () => { g.fillStyle = 'rgba(0,0,0,0.2)'; g.fillRect(x + 2, y + 3, w, h); };
    const r = rng(hash(f.type + f.x * 31 + f.y));
    switch (f.type) {
      case 'range_target': {   // round straw target on a wooden post, facing the throwers
        g.fillStyle = 'rgba(0,0,0,0.2)'; g.fillRect(x + 5, y + 14, 8, 2);
        g.fillStyle = '#6f4d2c'; g.fillRect(x + 7, y + 11, 3, 5);
        g.fillStyle = '#8a6a2a'; disc(g, x + 8, y + 6, 6);
        g.fillStyle = '#cfa850'; disc(g, x + 8, y + 6, 5);
        g.fillStyle = '#f0e2ae'; disc(g, x + 8, y + 6, 3.6);
        g.fillStyle = '#c2392f'; disc(g, x + 8, y + 6, 1.8);
        break;
      }
      case 'backboard': {      // straw backboard that catches misses
        g.fillStyle = 'rgba(0,0,0,0.2)'; g.fillRect(x + 2, y + 3, w, h - 2);
        g.fillStyle = '#b8964a'; g.fillRect(x, y + 1, w - 2, h - 2);
        g.fillStyle = '#6d5530'; g.fillRect(x, y + 1, 1, h - 2); g.fillRect(x, y + 1, w - 2, 1); g.fillRect(x, y + h - 2, w - 2, 1);
        for (let i = 0; i < h * 3; i++) { g.fillStyle = r() > 0.5 ? '#cdae62' : '#9d7f3c'; g.fillRect(x + 2 + ((r() * (w - 6)) | 0), y + 3 + ((r() * (h - 6)) | 0), 3, 1); }
        break;
      }
      case 'range_board': {    // scoreboard sign; its text is drawn live by the Range
        shadow();
        g.fillStyle = '#7a5532'; g.fillRect(x + 8, y + 24, 3, 8); g.fillRect(x + w - 11, y + 24, 3, 8);
        g.fillStyle = '#7a5532'; g.fillRect(x + 2, y + 2, w - 4, 22);
        g.fillStyle = '#23302a'; g.fillRect(x + 4, y + 4, w - 8, 18);
        break;
      }
      case 'conf_table': {
        const cx = x + w / 2, cy = y + h / 2, rad = Math.min(w, h) / 2 - 3;   // round, like the lab table
        g.fillStyle = 'rgba(0,0,0,0.2)'; disc(g, cx + 1, cy + 2, rad);
        g.fillStyle = C.tableEdge; disc(g, cx, cy + 1, rad);
        g.fillStyle = C.tableWood; disc(g, cx, cy, rad);
        for (let i = 0; i < 4; i++) { const a = i * Math.PI / 2 + 0.6; g.fillStyle = C.white; g.fillRect(Math.round(cx + Math.cos(a) * rad * 0.6 - 3), Math.round(cy + Math.sin(a) * rad * 0.6 - 2), 7, 5); }
        g.fillStyle = '#4b5058'; g.fillRect(cx - 3, cy - 2, 6, 4);
        break;
      }
      case 'round_table': case 'coffee_table': {
        const cx = x + w / 2, cy = y + h / 2, rad = Math.min(w, h) / 2 - (f.type === 'coffee_table' ? 5 : 3);
        g.fillStyle = 'rgba(0,0,0,0.2)'; disc(g, cx + 1, cy + 2, rad);
        g.fillStyle = C.tableEdge; disc(g, cx, cy + 1, rad);
        g.fillStyle = C.tableWood; disc(g, cx, cy, rad);
        g.fillStyle = 'rgba(255,255,255,0.15)'; g.fillRect(cx - rad + 3, cy - 2, 3, 1);
        if (f.type === 'round_table') { g.fillStyle = C.white; g.fillRect(cx - 4, cy - 3, 5, 4); g.fillStyle = '#7a4a2a'; g.fillRect(cx + 3, cy + 1, 3, 3); }
        break;
      }
      case 'pingpong': {   // top view: green table, white centre line, net across the middle, legs at the ends
        shadow();
        g.fillStyle = '#23262b'; g.fillRect(x + 2, y + 3, w - 4, h - 5);
        g.fillStyle = '#2f7d5b'; g.fillRect(x + 3, y + 4, w - 6, h - 8);
        g.fillStyle = '#e9f0ec'; g.fillRect(x + 3, y + 4, w - 6, 1); g.fillRect(x + 3, y + h - 5, w - 6, 1); g.fillRect(x + 4, y + h / 2 - 1, w - 8, 1);
        g.fillStyle = '#dfe3e6'; g.fillRect(x + w / 2 - 1, y + 3, 2, h - 6);
        g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(x + w / 2 + 1, y + 3, 1, h - 6);
        break;
      }
      case 'pickleball': {   // top view, spy palette: navy court, silver lines, kitchen zones either side of the net, charcoal net with a gold band
        const cx = x + w / 2, kitchen = 1.75 * T;
        g.fillStyle = C.courtApron; g.fillRect(x - 1, y - 1, w + 2, h + 2);
        g.fillStyle = C.court; g.fillRect(x, y, w, h);
        g.fillStyle = C.courtKitchen; g.fillRect(cx - kitchen, y + 1, kitchen * 2, h - 2);
        g.fillStyle = C.courtLine;
        g.fillRect(x + 1, y + 1, w - 2, 1); g.fillRect(x + 1, y + h - 2, w - 2, 1);                 // sidelines
        g.fillRect(x + 1, y + 1, 1, h - 2); g.fillRect(x + w - 2, y + 1, 1, h - 2);                 // baselines
        g.fillRect(cx - kitchen, y + 1, 1, h - 2); g.fillRect(cx + kitchen - 1, y + 1, 1, h - 2);   // kitchen lines
        g.fillRect(x + 2, y + h / 2, cx - kitchen - x - 2, 1);                                      // centre service lines
        g.fillRect(cx + kitchen, y + h / 2, x + w - 2 - (cx + kitchen), 1);
        g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(cx + 1, y, 2, h);                               // the net's shadow
        g.fillStyle = C.courtNet; g.fillRect(cx - 1, y - 1, 2, h + 2);
        g.fillStyle = C.courtBand; g.fillRect(cx - 1, y - 1, 1, h + 2);                              // gold band along the top of the net
        g.fillStyle = C.courtLine; g.fillRect(cx - 2, y - 3, 3, 3); g.fillRect(cx - 2, y + h, 3, 3);   // posts
        break;
      }
      case 'rack': {
        shadow(); g.fillStyle = '#23262b'; g.fillRect(x, y + 1, w, h - 2);
        g.fillStyle = '#353a41'; for (let i = 0; i < w; i += 8) g.fillRect(x + i + 1, y + 3, 6, h - 6);
        break;
      }
      case 'bench': {
        shadow(); g.fillStyle = C.deskEdge; g.fillRect(x, y, w, h);
        g.fillStyle = C.deskTop; g.fillRect(x + 1, y + 1, w - 2, h - 2);
        for (let i = 0; i < h; i += T) { g.fillStyle = C.monitor; g.fillRect(x + 2, y + i + 3, 4, 10); g.fillStyle = '#334a3c'; g.fillRect(x + 3, y + i + 4, 2, 8); }
        break;
      }
      case 'fridge': {
        shadow(); g.fillStyle = C.steelDark; g.fillRect(x, y, w, h);
        g.fillStyle = C.steel; g.fillRect(x + 1, y + 1, w - 2, h - 3);
        g.fillStyle = C.steelDark; g.fillRect(x + w / 2, y + 1, 1, h - 3);
        g.fillStyle = '#e9ecef'; g.fillRect(x + 3, y + 10, 1, 8); g.fillRect(x + w - 4, y + 10, 1, 8);
        break;
      }
      case 'counter': {
        g.fillStyle = '#a07a4c'; g.fillRect(x, y + 10, w, 6);
        g.fillStyle = C.white; g.fillRect(x, y, w, 11);
        g.fillStyle = '#dcd8d0'; g.fillRect(x, y + 10, w, 1);
        // sink + tap
        g.fillStyle = '#b9bec4'; g.fillRect(x + 4 * T + 3, y + 2, 10, 6); g.fillStyle = '#8e949a'; g.fillRect(x + 4 * T + 7, y + 1, 2, 3);
        // coffee machine
        g.fillStyle = '#2b2e33'; g.fillRect(x + 8 * T + 2, y + 1, 9, 8); g.fillStyle = '#c94a3a'; g.fillRect(x + 8 * T + 4, y + 3, 2, 1);
        g.fillStyle = '#ffffff'; g.fillRect(x + 8 * T + 6, y + 6, 3, 2);
        break;
      }
      case 'island': {
        shadow(); g.fillStyle = '#e1ddd5'; g.fillRect(x, y, w, h);
        g.fillStyle = '#fbfaf8'; g.fillRect(x + 1, y + 1, w - 2, h - 4);
        g.fillStyle = '#ffffff'; disc(g, x + w / 2, y + h / 2 - 2, 5);
        g.fillStyle = '#7fb24a'; for (const [ax, ay] of [[-2, -3], [1, -2], [-1, 0], [2, 1]]) g.fillRect(x + w / 2 + ax, y + h / 2 - 2 + ay, 2, 2);
        break;
      }
      case 'sofa': {
        shadow(); g.fillStyle = C.sofaDark; roundRect(g, x, y - 4, w, h + 4, 3);
        g.fillStyle = C.sofa; g.fillRect(x + 3, y + 1, w - 6, h - 3);
        g.fillStyle = C.sofaDark; for (let i = 1; i < 3; i++) g.fillRect(x + (w / 3) * i, y + 1, 1, h - 3);
        g.fillStyle = '#dcd6c8'; g.fillRect(x + 5, y - 2, 6, 5); g.fillRect(x + w - 11, y - 2, 6, 5);
        break;
      }
      case 'armchair': {
        g.fillStyle = 'rgba(0,0,0,0.2)'; g.fillRect(x + 2, y + 3, 14, 14);
        g.fillStyle = C.beigeDark; roundRect(g, x + 1, y + 1, 14, 14, 4);
        g.fillStyle = C.beige; roundRect(g, x + 3, y + 3, 10, 10, 3);
        break;
      }
      case 'plant': this.#plant(g, x, y, r); break;
      case 'planter': {
        shadow(); g.fillStyle = C.planterDark; g.fillRect(x + 2, y, w - 4, h);
        g.fillStyle = C.planter; g.fillRect(x + 3, y, w - 6, h - 2);
        g.fillStyle = '#3e2c1b'; g.fillRect(x + 4, y + 2, w - 8, h - 5);
        for (let i = 0; i < (h / 3); i++) leaf(g, x + 3 + r() * (w - 8), y + 1 + r() * (h - 6), r);
        break;
      }
      case 'cabinet': case 'credenza': {
        shadow(); g.fillStyle = C.cabinetLine; g.fillRect(x, y, w, h);
        g.fillStyle = f.type === 'cabinet' ? C.white : C.cabinet; g.fillRect(x + 1, y + 1, w - 2, h - 2);
        g.fillStyle = f.type === 'cabinet' ? '#cfcac0' : C.cabinetLine;
        const vertical = h > w;
        for (let i = 8; i < (vertical ? h : w); i += 8) vertical ? g.fillRect(x + 1, y + i, w - 2, 1) : g.fillRect(x + i, y + 1, 1, h - 2);
        if (f.type === 'cabinet') { g.fillStyle = '#c9a240'; for (let i = 4; i < h; i += 16) g.fillRect(x + 3, y + i, 2, 2); }
        else if (vertical) for (let i = 0; i < h; i += 3 * T) this.#plant(g, x, y + i + 2, r, true);
        break;
      }
      case 'shredder': {
        shadow(); g.fillStyle = '#2b2e33'; g.fillRect(x + 2, y + 2, 12, 12);
        g.fillStyle = '#474c54'; g.fillRect(x + 3, y + 3, 10, 4);
        g.fillStyle = '#111316'; g.fillRect(x + 4, y + 5, 8, 1);
        g.fillStyle = '#5fd17a'; g.fillRect(x + 11, y + 9, 1, 1);
        break;
      }
      case 'reception': {
        shadow(); g.fillStyle = '#a77d4b'; g.fillRect(x, y + 3, w, h - 3);
        g.fillStyle = '#c9a06e'; for (let i = 0; i < w; i += 3) g.fillRect(x + i, y + 6, 2, h - 7);
        g.fillStyle = C.white; g.fillRect(x - 2, y, w + 4, 5);
        g.fillStyle = C.monitor; g.fillRect(x + 10, y - 3, 10, 4);
        g.fillStyle = '#c8a240'; g.fillRect(x + w - 12, y + 1, 4, 2); // bell
        break;
      }
      default: break;
    }
  }

  #plant(g, x, y, r, small = false) {
    const s = small ? 0.7 : 1;
    g.fillStyle = 'rgba(0,0,0,0.2)'; disc(g, x + 9, y + 12, 5 * s);
    g.fillStyle = C.potShade; g.fillRect(x + 4, y + 8, 8, 7 * s);
    g.fillStyle = C.pot; g.fillRect(x + 5, y + 8, 6, 6 * s);
    for (let i = 0; i < (small ? 5 : 9); i++) leaf(g, x + 2 + r() * 10 * s, y - 2 + r() * 10 * s, r);
  }

  // ───────────────────────── per frame ─────────────────────────

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const rect = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.max(1, Math.round(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.round(rect.height * dpr));
    this.dirty = true;   // a resized canvas is blank
    this.dpr = dpr;
    const sx = this.canvas.width / this.W, sy = this.canvas.height / this.H;
    let scale = Math.min(sx, sy);
    if (scale >= 2) scale = Math.floor(scale * 2) / 2; // crisper pixels on big screens
    this.view = { scale, ox: Math.round((this.canvas.width - this.W * scale) / 2), oy: Math.round((this.canvas.height - this.H * scale) / 2) };
  }

  /** Draws the office when it needs it and returns true; returns false when the picture is still current (demand.js). */
  frame(ops, now, t) {
    const focus = `${this.hover}|${this.selected}`;
    const busy = this.#busy(ops, now);
    // a figure that just stopped moving still needs one last frame at its final spot
    const dirty = this.dirty || focus !== this.seenFocus || (this.wasBusy && !busy);
    this.wasBusy = busy;
    if (!needs2dFrame({ dirty, busy, sinceLastMs: now - this.lastDraw })) return false;
    this.dirty = false; this.seenFocus = focus; this.lastDraw = now;
    this.#draw(ops, now, t);
    return true;
  }

  #draw(ops, now, t) {
    const hour = new Date(now).getHours();
    if (hour !== this.bgHour) this.buildBackground(hour);
    const g = this.lctx;
    g.imageSmoothingEnabled = false;
    g.drawImage(this.bg, 0, 0);
    this.#dynamic(g, ops, now, t);

    const ents = [...ops.ents.values()];
    if (this.life?.list.length) ents.push(...this.life.list);   // ambient residents (life.js) stand among the real agents
    ents.sort((a, b) => a.y - b.y || a.x - b.x);
    for (const e of ents) this.#character(g, e, ops, t);
    this.life?.drawWorld(g, t, T);
    this.court?.drawWorld(g, t, T);
    this.range?.drawWorld(g, now, t);

    const night = hour >= 20 || hour < 6;
    if (night) { g.fillStyle = 'rgba(20,30,70,0.16)'; g.fillRect(0, 0, this.W, this.H); }

    const c = this.ctx, v = this.view;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = getComputedStyle(this.canvas).getPropertyValue('--stage') || '#14171b';
    c.fillRect(0, 0, this.canvas.width, this.canvas.height);
    c.imageSmoothingEnabled = false;
    c.drawImage(this.layer, v.ox, v.oy, this.W * v.scale, this.H * v.scale);

    const plates = this.#plates(c, ops);
    this.range?.drawScreen(c, v, t);
    for (const e of ents) this.#tags(c, e, ops, now, t, plates);
    this.#paintPlates(c, plates);   // last: a name tag or a sprite never covers a room or project label
  }

  #dynamic(g, ops, now, t) {
    // monitors at occupied desks
    for (const e of ops.ents.values()) {
      const s = e.seat;
      if (!s || s.kind !== 'desk' || e.leaving) continue;
      const atDesk = !e.walking && e.goal === s;
      const dx = s.x * T + T, mx = dx - 5;
      const my = s.row === 0 ? (s.y + 1) * T + 10 : (s.y - 1) * T + 4;
      if (e.away) { g.fillStyle = 'rgba(10,12,20,0.35)'; g.fillRect(s.x * T, s.row === 0 ? s.y * T : (s.y - 1) * T, 2 * T, 2 * T); continue; }
      if (!atDesk) continue;
      const col = { terminal: '#57e389', typing: '#6cc6ff', reading: '#ffd27a', briefed: '#ffffff', working: '#a7b8ff' }[e.state];
      if (!col) continue;
      const flick = e.state === 'typing' ? (flicker(t, 20, hash(e.id), reducedMotion()) ? 1 : 0.8) : 1;   // steady when motion is reduced
      g.globalAlpha = 0.25 * flick; g.fillStyle = col; g.fillRect(mx - 2, my - 2, 14, 6);
      g.globalAlpha = 0.95 * flick; g.fillRect(mx, my, 10, 2);
      g.globalAlpha = 1;
      if (e.state === 'terminal') { g.fillStyle = '#1b3d28'; g.fillRect(mx + 1, my, 3, 1); }
    }
    // Clearance Desk beacon
    const waiting = [...ops.ents.values()].some((e) => e.state === 'clearance' && !e.leaving);
    const rec = this.world.map.furniture.find((f) => f.type === 'reception');
    if (rec) {
      const bx = (rec.x + rec.w) * T - 4, by = rec.y * T - 2;
      if (waiting) {
        const p = pulseOf(t, 6, reducedMotion());
        g.fillStyle = `rgba(255,70,60,${0.18 + 0.25 * p})`; disc(g, bx, by + 2, 10 + p * 3);
        g.fillStyle = `rgba(255,90,80,${0.6 + 0.4 * p})`; g.fillRect(bx - 2, by - 1, 4, 4);
      } else { g.fillStyle = '#3d6b45'; g.fillRect(bx - 1, by, 3, 3); }
    }
    // Shredder in use
    const shredding = [...ops.ents.values()].some((e) => e.state === 'shredding' && !e.walking);
    const sh = this.world.map.furniture.find((f) => f.type === 'shredder');
    if (sh && shredding) {
      for (let i = 0; i < 4; i++) {
        const k = reducedMotion() ? 0.5 : (t * 1.5 + i / 4) % 1;
        g.fillStyle = '#f4f2ee'; g.fillRect(sh.x * T + 5 + i * 2, sh.y * T - 6 + k * 10, 1, 3);
      }
    }
    // lab rack LEDs
    const rack = this.world.map.furniture.find((f) => f.type === 'rack');
    if (rack) for (let i = 0; i < 6; i++) {
      const on = reducedMotion() ? i % 2 === 0 : Math.sin(t * (2 + i) + i * 7) > 0.2;
      g.fillStyle = on ? (i % 3 ? '#5fd17a' : '#ffb84d') : '#2a3b2f';
      g.fillRect(rack.x * T + 3 + (i % 4) * 8, rack.y * T + 5 + ((i / 4) | 0) * 5, 1, 1);
    }
  }

  #character(g, e, ops, t) {
    const px = Math.round((e.x + 0.5 + e.dx) * T);
    const sitting = ops.sitting(e);
    let feet = Math.round((e.y + 1) * T - 3);
    if (sitting) feet -= 2;

    // selection ring
    if (this.selected === e.id || this.hover === e.id) {
      g.strokeStyle = this.selected === e.id ? '#ffc857' : 'rgba(255,255,255,0.8)'; g.lineWidth = 1;
      g.beginPath(); g.ellipse(px, feet + 1, 7, 3, 0, 0, Math.PI * 2); g.stroke();
    }
    g.fillStyle = 'rgba(0,0,0,0.28)'; g.beginPath(); g.ellipse(px, feet + 1, 5, 2, 0, 0, Math.PI * 2); g.fill();

    const top = drawAgent(g, e, px, feet, t, sitting);
    e._hit = { x: px - 6, y: top - 2, w: 12, h: feet - top + 4 };
  }

  /** Where every room label and project plate goes this frame (screen px), so the tags can keep clear of them and they are painted last. */
  #plates(c, ops) {
    const v = this.view, s = v.scale;
    const fs = Math.max(9, Math.round(s * 5.2));
    c.font = `600 ${fs}px "JetBrains Mono", ui-monospace, Consolas, monospace`;
    c.textBaseline = 'middle';
    const out = [];
    const waiting = [...ops.ents.values()].some((e) => e.state === 'clearance');
    for (const z of this.world.zones) {
      if (z.id === 'floor') continue;
      const x = v.ox + (z.x + 0.2) * T * s, y = v.oy + (z.y + 0.25) * T * s + fs * 0.7;
      const tw = c.measureText(z.name).width;
      out.push({ zone: true, text: z.name, fs, tx: x + fs / 2, ty: y, x, y: y - fs * 0.75, w: tw + fs, h: fs * 1.5, r: fs * 0.4, ink: z.id === 'clearance' && waiting ? '#ff8a7a' : '#e9e2d0' });
    }
    // pod plates: project of the handler(s) in each pod
    for (const p of this.world.pods) {
      const projects = new Set();
      for (const st of p.seats) {
        const e = ops.ents.get(ops.taken.get(st.id));
        if (e?.kind === 'handler') projects.add(ops.sessions.get(e.session)?.project ?? '?');
      }
      if (!projects.size) continue;
      const label = [...projects].join(' · ').slice(0, 30);
      const x = v.ox + (p.x + 4) * T * s, y = v.oy + (p.y + 1) * T * s;
      const tw = c.measureText(label).width;
      out.push({ zone: false, text: label, fs, tx: x, ty: y, x: x - tw / 2 - fs * 0.5, y: y - fs * 0.7, w: tw + fs, h: fs * 1.4, r: fs * 0.35 });
    }
    return out;
  }

  #paintPlates(c, plates) {
    for (const q of plates) {
      c.font = `600 ${q.fs}px "JetBrains Mono", ui-monospace, Consolas, monospace`;
      c.textBaseline = 'middle';
      c.fillStyle = q.zone ? 'rgba(18,21,26,0.86)' : 'rgba(255,200,87,0.92)';   // the zone plate is nearly solid so the name reads on any floor
      pill(c, q.x, q.y, q.w, q.h, q.r);
      c.fillStyle = q.zone ? q.ink : '#1a1c20';
      c.textAlign = q.zone ? 'left' : 'center'; c.fillText(q.text, q.tx, q.ty); c.textAlign = 'left';
    }
  }

  #tags(c, e, ops, now, t, plates = []) {
    const v = this.view, s = v.scale;
    const px = v.ox + (e.x + 0.5 + e.dx) * T * s;
    let headY = v.oy + ((e.y + 1) * T - 22) * s;
    const fs = Math.max(9, Math.round(s * 4.6));
    c.font = `600 ${fs}px "JetBrains Mono", ui-monospace, Consolas, monospace`;
    c.textAlign = 'center'; c.textBaseline = 'middle';

    const b = bubbleOf(e, now);
    if (b && e.state === 'clearance') {                          // the alert never sits on a room name: lift it above the label it would cover
      const bw = c.measureText(bubbleText(b, true)).width + 12, bh = fs * 1.6;
      for (let i = 0; i < 2; i++) for (const q of plates) {
        const top = headY - bh - 4;
        if (px + bw / 2 > q.x && px - bw / 2 < q.x + q.w && headY + 5 > q.y && top < q.y + q.h) headY = q.y - 3;
      }
    }
    const focus = this.hover === e.id || this.selected === e.id;
    if (focus || !b) {
      drawNameTag(c, px, v.oy + ((e.y + 1) * T + 1) * s + fs * 0.6, displayName(e, ops, { hover: focus }), fs, e.kind === 'handler');
    }
    if (b) drawBubble(c, px, headY, bubbleText(b, e.state === 'clearance'), fs, e.state === 'clearance', t);
    c.textAlign = 'left';
  }

  /** Screen (CSS px) -> entity id under the pointer. */
  hitTest(ops, cssX, cssY) {
    const v = this.view, d = this.dpr || 1;
    const wx = (cssX * d - v.ox) / v.scale, wy = (cssY * d - v.oy) / v.scale;
    let best = null;
    const test = (e) => {
      const r = e._hit;
      if (r && wx >= r.x && wx <= r.x + r.w && wy >= r.y && wy <= r.y + r.h) if (!best || e.y > best.y) best = e;
    };
    for (const e of ops.ents.values()) test(e);
    if (this.life) for (const e of this.life.list) test(e);
    return best;
  }

  /** Screen (CSS px) -> true when the pointer is over the Tactical Ops Room conference table. */
  hitTable(cssX, cssY) {
    const v = this.view, d = this.dpr || 1;
    if (!v?.scale) return false;
    return this.world.onTable(((cssX * d - v.ox) / v.scale) / T, ((cssY * d - v.oy) / v.scale) / T);
  }

  /** Entity -> CSS px position of its head (for tooltips). */
  screenOf(e) {
    const v = this.view, d = this.dpr || 1;
    return { x: (v.ox + (e.x + 0.5 + e.dx) * T * v.scale) / d, y: (v.oy + (e.y + 1) * T * v.scale) / d };
  }
}

// ───────────────────────── helpers ─────────────────────────

/** Draw one pixel agent with feet at (px, feet). Shared by the 2D and 3D views. Returns the head top y. */
export function drawAgent(g, e, px, feet, t, sitting) {
  const h = hash(e.id + e.session);
  const resident = e.kind === 'resident';   // ambient off-duty staff (life.js): lighter casual suit, may fade in and out
  const suit = resident ? shade(colorFor(e.type), 0.3) : colorFor(e.type);
  const fade = resident && e.alpha < 1;
  if (fade) g.globalAlpha = Math.max(0, e.alpha);
  const skin = SKIN[h % SKIN.length], hair = HAIR[(h >>> 3) % HAIR.length];
  const walkPhase = e.walking ? Math.floor(t * 10 + (h % 10)) % 2 : 0;
  const bob = e.walking ? walkPhase : 0;
  const typing = !e.walking && sitting && e.state === 'typing';
  const reading = !e.walking && sitting && e.state === 'reading';
  const top = feet - 18 - bob + (sitting ? 3 : 0);
  // legs
  if (!sitting) {
    g.fillStyle = '#25282d';
    g.fillRect(px - 4, feet - 5 - (walkPhase ? 1 : 0), 3, 5);
    g.fillRect(px + 1, feet - 5 - (walkPhase ? 0 : 1), 3, 5);
    g.fillStyle = '#121417'; g.fillRect(px - 4, feet - 1, 3, 1); g.fillRect(px + 1, feet - 1, 3, 1);
  }
  // torso
  const ty = top + 7;
  g.fillStyle = shade(suit, -0.25); g.fillRect(px - 5, ty, 10, 7);
  g.fillStyle = suit; g.fillRect(px - 4, ty, 8, 7);
  if (e.face === 'd') {
    g.fillStyle = '#f4f2ee'; g.fillRect(px - 1, ty, 2, 3);
    if (e.kind === 'handler') { g.fillStyle = '#c0392b'; g.fillRect(px - 1, ty + 1, 2, 4); }
  }
  // hands
  const typeHands = typing && !reducedMotion();   // hand tapping is a fast flicker: still under reduced motion
  const handY = ty + 5 + (typeHands ? (Math.sin(t * 24 + h) > 0 ? -1 : 0) : 0);
  g.fillStyle = skin;
  if (e.face !== 'u') { g.fillRect(px - 5, handY, 2, 2); g.fillRect(px + 3, typeHands ? ty + 5 + (Math.sin(t * 24 + h + 1.5) > 0 ? -1 : 0) : handY, 2, 2); }
  if (reading) { g.fillStyle = '#f4f2ee'; g.fillRect(px - 3, ty + 4, 6, 3); }
  // head
  const hy = top + (reading && !reducedMotion() ? Math.round(Math.sin(t * 2 + h) * 0.6) : 0);
  g.fillStyle = skin; g.fillRect(px - 4, hy, 8, 7);
  g.fillStyle = hair;
  if (e.face === 'u') { g.fillRect(px - 4, hy, 8, 6); }
  else {
    g.fillRect(px - 4, hy, 8, 2);
    if (e.face === 'l') g.fillRect(px + 2, hy, 2, 5);
    else if (e.face === 'r') g.fillRect(px - 4, hy, 2, 5);
    else { g.fillRect(px - 4, hy, 1, 4); g.fillRect(px + 3, hy, 1, 4); }
    const ey = hy + 3;
    if (e.kind === 'handler') {
      g.fillStyle = '#0d0f12';
      if (e.face === 'd') g.fillRect(px - 3, ey, 6, 2); else g.fillRect(e.face === 'l' ? px - 4 : px + 1, ey, 3, 2);
    } else {
      g.fillStyle = '#1d1f23';
      if (e.face === 'd') { g.fillRect(px - 2, ey, 1, 1); g.fillRect(px + 1, ey, 1, 1); }
      else g.fillRect(e.face === 'l' ? px - 3 : px + 2, ey, 1, 1);
    }
  }
  // coffee cup on a break (or in a resident's hand)
  if ((e.state === 'break' || e.cup) && !e.walking) {
    g.fillStyle = '#f4f2ee'; g.fillRect(px + 4, ty + 3, 3, 3); g.fillStyle = '#6b4024'; g.fillRect(px + 4, ty + 3, 3, 1);
  }
  // ping-pong paddle: swings in front of the player (still under reduced motion)
  if (e.state === 'play' && !e.walking) {
    const swing = flicker(t, 7, h, reducedMotion());
    const court = String(e.goal?.kind ?? '').startsWith('pickle');   // pickleball keeps the spy palette: a silver paddle; ping-pong keeps its red one
    g.fillStyle = court ? '#aab2bd' : '#c0392b'; g.fillRect(px + (e.face === 'l' ? -8 : 5), ty + (swing ? 1 : 3), 3, 3);
  }
  if (fade) g.globalAlpha = 1;
  return top;
}

/** Speech bubble / alert bubble above a head, in screen space. Shared by the 2D and 3D views. */
export function drawBubble(c, px, headY, text, fs, alert, t, bounds) {
  const lines = alert ? [text] : wrapBubble(text);   // an alert (Clearance) stays one short line, as before: a pulsing 4-line bubble would be loud
  let tw = 0;
  for (const l of lines) tw = Math.max(tw, c.measureText(l).width);
  const lh = fs * 1.3, bw = tw + 12, bh = lines.length === 1 ? fs * 1.6 : lines.length * lh + fs * 0.5;
  const pulse = alert && !reducedMotion() ? 1 + 0.06 * Math.sin(t * 8) : 1;
  let by = headY - bh - 4;   // grows upward from the head anchor
  let bx = px;               // the bubble body centre; the tail keeps pointing at px
  if (bounds) {              // keep the whole bubble (and its pulse) inside the stage
    const m = 4 + bw * 0.03;
    bx = Math.min(Math.max(px, bw / 2 + m), Math.max(bw / 2 + m, bounds.w - bw / 2 - m));
    by = Math.max(by, m);
    if (bounds.dry) return { x: bx - bw / 2, y: by, w: bw, h: bh + 5 };   // measure only: where it would go
  }
  c.save(); c.translate(bx, by + bh / 2); c.scale(pulse, pulse); c.translate(-bx, -(by + bh / 2));
  c.fillStyle = alert ? '#ff5a4e' : 'rgba(250,248,243,0.96)';
  pill(c, bx - bw / 2, by, bw, bh, 5);
  const tx = Math.min(Math.max(px, bx - bw / 2 + 8), bx + bw / 2 - 8);   // tail stays on the body
  c.beginPath(); c.moveTo(tx - 4, by + bh - 0.5); c.lineTo(tx + 4, by + bh - 0.5); c.lineTo(tx, by + bh + 5); c.closePath(); c.fill();
  c.fillStyle = alert ? '#fff' : '#1d2026';
  if (lines.length === 1) c.fillText(lines[0], bx, by + bh / 2 + 0.5);
  else for (let i = 0; i < lines.length; i++) c.fillText(lines[i], bx, by + fs * 0.25 + lh * (i + 0.5) + 0.5);
  c.restore();
  return { x: bx - bw / 2, y: by, w: bw, h: bh + 5 };
}

/** Move a rectangle (plate) up or down until it clears every obstacle and stays inside bounds. Pure. */
export function placeClear(rect, obstacles, bounds, step = 4) {
  const hit = (r) => obstacles.some((o) => r.x < o.x + o.w && r.x + r.w > o.x && r.y < o.y + o.h && r.y + r.h > o.y);
  const clampR = (r) => ({ ...r, x: Math.min(Math.max(r.x, 2), Math.max(2, bounds.w - r.w - 2)), y: Math.min(Math.max(r.y, 2), Math.max(2, bounds.h - r.h - 2)) });
  const start = clampR(rect);
  if (!hit(start)) return start;
  for (let d = step; d < bounds.h; d += step) {
    for (const dy of [-d, d]) {
      const r = clampR({ ...start, y: start.y + dy });
      if (!hit(r)) return r;
    }
  }
  return start;
}

export const BUBBLE_WRAP = 22;    // characters per bubble line
export const BUBBLE_LINES = 4;    // lines per bubble, at most

/** Wrap bubble text by words to BUBBLE_WRAP characters, at most BUBBLE_LINES lines; a longer text ends in an ellipsis. */
export function wrapBubble(text, width = BUBBLE_WRAP, max = BUBBLE_LINES) {
  const words = String(text ?? '').split(/\s+/).filter(Boolean);
  const lines = [];
  const len = (s) => Array.from(s).length;           // code points: an emoji counts once and is never cut in half
  const cp = (s, a, b) => Array.from(s).slice(a, b).join('');
  let cur = '', cut = false;
  for (let w of words) {
    while (len(w) > width) {                         // one long word: break it
      if (cur) { lines.push(cur); cur = ''; }
      lines.push(cp(w, 0, width)); w = cp(w, width);
    }
    if (!cur) cur = w;
    else if (len(cur) + 1 + len(w) <= width) cur += ` ${w}`;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  if (lines.length > max) cut = true;
  const out = lines.slice(0, max);
  if (cut) { const l = out[max - 1]; out[max - 1] = `${(len(l) >= width ? cp(l, 0, width - 1) : l).trimEnd()}…`; }
  return out.length ? out : [''];
}

/** Which bubble (if any) an entity shows right now. Shared by the 2D and 3D views. */
export function bubbleOf(e, now) {
  if (e.state === 'clearance' && e.bubble?.sticky) return e.bubble;
  if (e.away) return { icon: '💤', text: 'away' };
  const real = e.bubble && now - e.bubble.at < (e.state === 'break' ? 20_000 : BUBBLE_MS) ? e.bubble : null;
  // work chatter (work-chat.js): a decorative line that never hides an alert; a newer real bubble replaces it
  const c = e.chatter;
  if (c && now - c.at < CHATTER_MS && (!real || c.at >= real.at)) return c;
  return real;
}

export function drawNameTag(c, px, y, name, fs, handler) {
  const tw = c.measureText(name).width;
  c.fillStyle = handler ? 'rgba(20,22,26,0.82)' : 'rgba(20,22,26,0.62)';
  pill(c, px - tw / 2 - 4, y - fs * 0.65, tw + 8, fs * 1.3, fs * 0.3);
  c.fillStyle = handler ? '#ffc857' : '#f1ede4';
  c.fillText(name, px, y);
}

/** Screen rectangles of a zone label (left edge x) and of a plate (centred at x), for collision checks. */
export function zoneLabelRect(c, x, y, name, fs) { return { x, y: y - fs * 0.75, w: c.measureText(name).width + fs, h: fs * 1.5 }; }
export function plateRect(c, x, y, label, fs) { const w = c.measureText(label).width + fs; return { x: x - w / 2, y: y - fs * 0.7, w, h: fs * 1.4 }; }

/** Zone label pill at (x, y) screen px. */
export function drawZoneLabel(c, x, y, name, fs, alert) {
  const tw = c.measureText(name).width;
  c.fillStyle = 'rgba(18,21,26,0.62)';
  pill(c, x, y - fs * 0.75, tw + fs, fs * 1.5, fs * 0.4);
  c.fillStyle = alert ? '#ff8a7a' : '#e9e2d0';
  c.fillText(name, x + fs / 2, y);
}

/** Amber project plate centred at (x, y) screen px. */
export function drawPlate(c, x, y, label, fs) {
  const tw = c.measureText(label).width;
  c.fillStyle = 'rgba(255,200,87,0.92)';
  pill(c, x - tw / 2 - fs * 0.5, y - fs * 0.7, tw + fs, fs * 1.4, fs * 0.35);
  c.fillStyle = '#1a1c20'; c.textAlign = 'center'; c.fillText(label, x, y); c.textAlign = 'left';
}

/** Project label(s) for a pod, from the handlers seated in it. */
export function podLabel(p, ops) {
  const projects = new Set();
  for (const st of p.seats) {
    const e = ops.ents.get(ops.taken.get(st.id));
    if (e?.kind === 'handler') projects.add(ops.sessions.get(e.session)?.project ?? '?');
  }
  return projects.size ? [...projects].join(' · ').slice(0, 30) : null;
}

export const FONT = '"JetBrains Mono", ui-monospace, Consolas, monospace';

export function bubbleText(b, alert = false) {
  if (!b.text) return b.icon;
  const cp = Array.from(b.text), max = alert ? 26 : 90;   // chat and news bubbles: up to 90 characters over 4 lines; an alert keeps the old 26
  return `${b.icon} ${cp.length > max ? cp.slice(0, max - 1).join('') + '…' : b.text}`;
}

/**
 * The sprite label: the persona's name only ("Loid", "King"; an agent with no persona keeps its codename). While hovered or
 * selected the role joins it, then the project: "Loid (Forger) · api".
 */
export function displayName(e, ops, { hover = false } = {}) {
  const key = e.kind === 'handler' ? 'handler' : keyOfEntity(e);
  const label = e.kind === 'handler' ? 'Handler' : e.name;
  if (!hover) return personaName(key, label);
  const name = nameWithRole(key, label);
  const project = ops?.sessions?.get(e.session)?.project;
  return project ? `${name} · ${project}` : name;
}

function isGlassish(w, x, y) { if (!w.inBounds(x, y)) return false; const k = w.kind[w.idx(x, y)]; return k === 'glass' || k === 'door'; }

function skyColors(hour) {
  if (hour >= 7 && hour < 17) return ['#b9d3df', '#9fbfcd', '#8aa3b0'];
  if (hour >= 17 && hour < 20) return ['#f1c49b', '#c99aa6', '#8a7484'];
  if (hour >= 5 && hour < 7) return ['#d9c3c9', '#a9bdd0', '#8c95a8'];
  return ['#1d2a44', '#253558', '#3a4a6e'];
}

function leaf(g, x, y, r) {
  const cols = [C.leaf1, C.leaf2, C.leaf3, C.leaf4];
  g.fillStyle = cols[(r() * cols.length) | 0];
  g.fillRect(x | 0, y | 0, 3, 2);
  g.fillRect((x + 1) | 0, (y - 1) | 0, 1, 1);
}

function disc(g, cx, cy, r) { g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill(); }
function roundRect(g, x, y, w, h, r) { g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); }
function pill(c, x, y, w, h, r) { c.beginPath(); c.roundRect(x, y, w, h, r); c.fill(); }

export function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const f = (v) => Math.max(0, Math.min(255, Math.round(v + (amt < 0 ? v * amt : (255 - v) * amt))));
  return `#${[f(n >> 16), f((n >> 8) & 255), f(n & 255)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export { STATE_LABEL };
