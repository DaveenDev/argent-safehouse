// Stylized operatives, Phase 1: the identity table (pure data and functions, no three.js, no DOM).
// Seven identities keyed by the existing agent type ids plus the Handler, a generic staff fallback and the ambient
// residents of life.js. figure3d.js turns an identity into a posable low-poly figure. Codenames come from the
// existing agent definitions (agents/*.md); this file never changes them.
import { keyOfEntity } from './team.js';   // team.js is DOM-free: one key rule for the roster, Tactical and the figures

/**
 * The only clothing and accent colours a figure may use: restrained, no bright colours. Gold is the Argent accent.
 * Legibility rule (scene-style.js has the floor tones): a jacket is either dark (relative luminance <= 0.04: black,
 * charcoal, navy, ink) or light (>= 0.33: steelBlue, ash, fog, silver), never the mid values of the floor. Every identity
 * also carries a clearly lighter shirt, tie, scarf or accent so it reads at a glance.
 */
export const PALETTE = Object.freeze({
  charcoal: '#2b2f36', black: '#15171b', navy: '#1f2a3d', slate: '#4b5563', silver: '#b4bac4', gold: '#b08d57', goldLight: '#d2b373',
  ink: '#27364b', graphite: '#3a424e', slateLight: '#7a8696', steelBlue: '#9ab2cf', ash: '#a2abb7', fog: '#d5dae1', silverLight: '#e3e7ec', goldPale: '#e6d5ab',
});
export const ALLOWED_COLORS = Object.freeze(Object.values(PALETTE));

/** Skin and hair tones (same lists as render.js, copied so this file stays free of DOM code). */
export const SKIN = ['#f1c9a5', '#e0ac7e', '#c68a5b', '#8d5a3b', '#f6d7bd', '#d39a6a'];
export const HAIR = ['#2a1d15', '#5a3a22', '#1b1b1b', '#8a5a2b', '#c9a24a', '#6b6b6b', '#3b2416'];

export const HAIR_STYLES = ['crop', 'short', 'long', 'bun', 'bald'];
export const HAT_STYLES = ['fedora', 'cap', 'beanie'];
export const PROPS = ['folder', 'tablet', 'laptop', 'case', 'binoculars', 'device', 'phone'];
export const ACCESSORIES = ['tie', 'earpiece', 'glasses', 'scarf', 'belt', 'pack', 'badge'];

export function hash(s) { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }

const P = PALETTE;
// silhouette: height (tile units, 1 tile = 1 unit), shoulder (full width), build (girth multiplier), jacketLen (how far
// the jacket hangs below the waist), hair and hat variants. palette: jacket, trousers, shirt, shoes, accent.
function id(codename, role, sil, palette, props, accessories, look) {
  return Object.freeze({
    key: codename.toLowerCase(), codename, role,
    silhouette: Object.freeze({ hat: null, ...sil }),
    palette: Object.freeze(palette), props: Object.freeze(props), accessories: Object.freeze(accessories),
    skin: SKIN[look.skin], hair: HAIR[look.hair],
  });
}

export const IDENTITIES = Object.freeze({
  handler: id('Handler', 'Senior officer: formal suit, earpiece, briefing folder, gold tie and pin',
    { height: 1.7, shoulder: 0.54, build: 1.05, jacketLen: 0.22, hair: 'short' },
    { jacket: P.navy, trousers: P.navy, shirt: P.silverLight, shoes: P.graphite, accent: P.gold, band: P.silver },
    ['folder'], ['tie', 'earpiece'], { skin: 4, hair: 5 }),
  cartographer: id('Cartographer', 'Researcher and analyst: light analyst coat, map tablet',
    { height: 1.56, shoulder: 0.4, build: 0.88, jacketLen: 0.3, hair: 'bun' },
    { jacket: P.steelBlue, trousers: P.charcoal, shirt: P.silverLight, shoes: P.graphite, accent: P.goldPale, band: P.slateLight },
    ['tablet'], ['glasses', 'badge'], { skin: 1, hair: 1 }),
  forger: id('Forger', 'Technical specialist: boxy utility jacket, backpack, laptop',
    { height: 1.62, shoulder: 0.6, build: 1.2, jacketLen: 0.04, hair: 'crop' },
    { jacket: P.ash, trousers: P.charcoal, shirt: P.charcoal, shoes: P.graphite, accent: P.silverLight, band: P.navy },
    ['laptop'], ['belt', 'pack'], { skin: 2, hair: 2 }),
  chameleon: id('Chameleon', 'Disguise specialist: long layered coat, wide hat, gold scarf',
    { height: 1.6, shoulder: 0.44, build: 0.95, jacketLen: 0.42, hair: 'long', hat: 'fedora' },
    { jacket: P.fog, trousers: P.black, shirt: P.navy, shoes: P.graphite, accent: P.goldLight, band: P.black },
    ['case'], ['scarf'], { skin: 3, hair: 6 }),
  tracker: id('Tracker', 'Field tracker: tactical jacket, cap, chest binoculars',
    { height: 1.66, shoulder: 0.52, build: 1.08, jacketLen: 0.14, hair: 'short', hat: 'cap' },
    { jacket: P.ink, trousers: P.black, shirt: P.silver, shoes: P.graphite, accent: P.steelBlue, band: P.silver },
    ['binoculars'], ['badge'], { skin: 5, hair: 3 }),
  sweeper: id('Sweeper', 'Sweep and QA: dark utility clothing, beanie, comms earpiece, sweep wand',
    { height: 1.6, shoulder: 0.46, build: 0.98, jacketLen: 0.1, hair: 'crop', hat: 'beanie' },
    { jacket: P.charcoal, trousers: P.black, shirt: P.slateLight, shoes: P.graphite, accent: P.silver, band: P.silver },
    ['device'], ['earpiece', 'badge'], { skin: 0, hair: 0 }),
  counterintel: id('Counterintel', 'Security review: long black coat, glasses, intel device',
    { height: 1.63, shoulder: 0.46, build: 0.95, jacketLen: 0.34, hair: 'short' },
    { jacket: P.black, trousers: P.black, shirt: P.silverLight, shoes: P.graphite, accent: P.ash, band: P.charcoal },
    ['phone'], ['glasses', 'badge'], { skin: 1, hair: 5 }),
});

function make(key, codename, seed, extra = {}) {
  const h = hash(seed);
  return Object.freeze({
    key, codename, role: extra.role ?? 'Staff',
    silhouette: Object.freeze({
      height: 1.52 + (h % 9) / 50, shoulder: 0.42 + ((h >>> 4) % 5) / 50, build: 0.9 + ((h >>> 8) % 4) / 20,
      jacketLen: 0.1, hair: HAIR_STYLES[(h >>> 12) % 4], hat: null,
    }),
    palette: Object.freeze({ jacket: P.charcoal, trousers: P.black, shirt: P.silver, shoes: P.graphite, accent: P.silver, band: P.slateLight }),
    props: Object.freeze([]), accessories: Object.freeze([]),
    skin: SKIN[(h >>> 3) % SKIN.length], hair: HAIR[(h >>> 7) % HAIR.length],
  });
}

/**
 * The seven ambient residents (life.js RESIDENTS): casual-formal looks in the same dark spy palette, clearly not operatives
 * (no gold, no hats, no props, one accessory at most). Each differs in hair, jacket tone, shirt and build. A resident with
 * another name takes one of these by its id.
 */
export const RESIDENT_LOOKS = Object.freeze({
  Ada: { sil: { height: 1.56, shoulder: 0.42, build: 0.9, jacketLen: 0.2, hair: 'bun' }, jacket: P.black, shirt: P.silverLight, accent: P.steelBlue, trousers: P.charcoal, acc: ['glasses'], skin: 1, hair: 6 },
  Bo: { sil: { height: 1.7, shoulder: 0.54, build: 1.15, jacketLen: 0.06, hair: 'crop' }, jacket: P.charcoal, shirt: P.steelBlue, accent: P.slateLight, trousers: P.black, acc: ['belt'], skin: 3, hair: 2 },
  Cy: { sil: { height: 1.6, shoulder: 0.46, build: 0.95, jacketLen: 0.3, hair: 'long' }, jacket: P.ash, shirt: P.charcoal, accent: P.steelBlue, trousers: P.navy, acc: ['scarf'], skin: 2, hair: 3 },
  Di: { sil: { height: 1.52, shoulder: 0.44, build: 0.92, jacketLen: 0.16, hair: 'short' }, jacket: P.navy, shirt: P.fog, accent: P.steelBlue, trousers: P.black, acc: ['tie'], skin: 0, hair: 4 },
  Eli: { sil: { height: 1.66, shoulder: 0.5, build: 1.05, jacketLen: 0.12, hair: 'bald' }, jacket: P.ink, shirt: P.ash, accent: P.silver, trousers: P.charcoal, acc: ['glasses'], skin: 5, hair: 0 },
  Flo: { sil: { height: 1.5, shoulder: 0.4, build: 0.88, jacketLen: 0.26, hair: 'long' }, jacket: P.steelBlue, shirt: P.navy, accent: P.silverLight, trousers: P.black, acc: [], skin: 4, hair: 5 },
  Gus: { sil: { height: 1.74, shoulder: 0.52, build: 1.1, jacketLen: 0.1, hair: 'short' }, jacket: P.black, shirt: P.slateLight, accent: P.silver, trousers: P.ink, acc: ['belt'], skin: 1, hair: 1 },
});
const LOOK_NAMES = Object.keys(RESIDENT_LOOKS);

function resident(e) {
  const seed = `resident:${e.id ?? e.name ?? ''}`;
  const look = RESIDENT_LOOKS[e.name] ?? RESIDENT_LOOKS[LOOK_NAMES[hash(seed) % LOOK_NAMES.length]];
  const base = make('resident', e.name || 'Resident', seed, { role: 'Resident' });
  return Object.freeze({
    ...base,
    silhouette: Object.freeze({ hat: null, ...look.sil }),
    palette: Object.freeze({ jacket: look.jacket, trousers: look.trousers, shirt: look.shirt, shoes: P.graphite, accent: look.accent, band: P.slateLight }),
    accessories: Object.freeze([...look.acc]),
    skin: SKIN[look.skin], hair: HAIR[look.hair],
  });
}

/** Generic staff (unknown agent types). Same neutral dark clothing, varied by the type name. */
export function staffIdentity(type = 'staff', codename = 'Staff') { return make('staff', codename, `staff:${type}`); }

/**
 * Identity for an Ops entity: the Handler (kind 'handler'), the seven known types, ambient residents (kind
 * 'resident': one of the seven RESIDENT_LOOKS) and a generic staff fallback for anything else.
 */
export function identityFor(entity) {
  const e = entity ?? {};
  if (e.kind === 'resident') return resident(e);
  const t = keyOfEntity(e);   // same rule as the roster and Tactical: namespace stripped, lower case, name when there is no type
  if (e.kind === 'handler' || t === 'handler') return IDENTITIES.handler;
  if (Object.hasOwn(IDENTITIES, t)) return IDENTITIES[t];
  return staffIdentity(t || 'staff', e.name || 'Staff');
}
