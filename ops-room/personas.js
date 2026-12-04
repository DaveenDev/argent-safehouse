// The agents' personas: a person's name, a codename and a drawn portrait per role. One source for every place the Ops Room
// names an agent. Role IDs (handler, forger, ...) stay the keys everywhere in code; only what the boss reads changes.
// Pure data plus one DOM builder (portrait). The portraits are original flat SVG busts drawn here from shapes: no images,
// no external files, no innerHTML. Each one carries its role's emblem (a badge, bottom right) so it reads at a glance.
import { AGENT_INFO } from './team.js';

/** key -> { name, codename, female }. The role word comes from AGENT_INFO. */
export const PERSONAS = Object.freeze({
  handler: Object.freeze({ name: 'King', codename: 'Sovereign', female: false }),
  forger: Object.freeze({ name: 'Loid', codename: 'Cipher', female: false }),
  chameleon: Object.freeze({ name: 'Nightshade', codename: 'Mirage', female: true }),
  'case-officer': Object.freeze({ name: 'James B', codename: 'Regent', female: false }),
  sweeper: Object.freeze({ name: 'Ethan', codename: 'Ghost', female: false }),
  counterintel: Object.freeze({ name: 'Kaori', codename: 'Origami', female: true }),
  cartographer: Object.freeze({ name: 'Victor K', codename: 'Atlas', female: false }),
  projectionist: Object.freeze({ name: 'Vance J', codename: 'Prism', female: false }),
  tracker: Object.freeze({ name: 'Adrian Locke', codename: 'Sentinel', female: false }),
});

const has = (key) => typeof key === 'string' && Object.hasOwn(PERSONAS, key);
const titleCase = (key) => String(key ?? '').split('-').filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

/** The role word of a key: "Counterintel", "Case Officer"; a title-cased key for anything else. */
export const roleOf = (key) => (typeof key === 'string' && Object.hasOwn(AGENT_INFO, key) ? AGENT_INFO[key].name : titleCase(key));

/** { key, name, codename, role, female } or null for an agent with no persona. */
export function personaOf(key) {
  if (!has(key)) return null;
  const p = PERSONAS[key];
  return { key, name: p.name, codename: p.codename, role: roleOf(key), female: p.female };
}

/** The name the boss reads: the persona's name, else `fallback` (the agent's current label), else the role word. */
export const personaName = (key, fallback) => (has(key) ? PERSONAS[key].name : (fallback ?? roleOf(key)));

/** The small line under a name: "Origami · Counterintel"; the role word alone without a persona. */
export const personaLine = (key) => (has(key) ? `${PERSONAS[key].codename} · ${roleOf(key)}` : roleOf(key));

/** "Kaori (Counterintel)": a name that keeps the role, for one-line places (labels, tooltips); the label alone without a persona. */
export const nameWithRole = (key, fallback) => (has(key) ? `${PERSONAS[key].name} (${roleOf(key)})` : (fallback ?? roleOf(key)));

/** The role key a shown label means when the whole label is one role word ("Forger", "Case Officer"); '' otherwise. */
export const keyOfLabel = (label) => String(label ?? '').trim().toLowerCase().replace(/\s+/g, '-');

/** A label already on screen ("Forger", "Handler") as its persona name; any other label (a person, "You") stays as it is. */
export const labelName = (label) => personaName(keyOfLabel(label), label);

// ---- portraits ------------------------------------------------------------------------------------------------------------
// 64x64 art. The spy palette: charcoal, navy, slate, silver, restrained gold. Each role keeps its floor colour (render.js
// OP_COLORS) as the thin frame and badge ring, so a portrait matches its figure in the office.

export const INK = Object.freeze({
  bg: '#18202b', glow: '#2a3442', motif: '#3a4656', charcoal: '#1f242b', navy: '#24314a', slate: '#3b4554',
  silver: '#c3c9d0', gold: '#c9a24a', badge: '#11161d', eye: '#1a1d22', lip: '#a8706f',
});
const ACCENT = Object.freeze({
  handler: '#c9a24a', forger: '#d9822b', chameleon: '#c2569b', 'case-officer': '#8a9bb0', sweeper: '#4f9a4a',
  counterintel: '#7d5ba6', cartographer: '#2f8f8a', projectionist: '#4f9cc6', tracker: '#a8553a',
});

// Shapes shared by every bust.
const HEAD = { cx: 32, cy: 30, rx: 9.5, ry: 11.5 };
const SUIT = 'M8 64C8.5 51 17 46.5 27 45.5L32 52L37 45.5C47 46.5 55.5 51 56 64Z';
const CLOSED_TOP = 'M8 64C8.5 51 17 46.5 27 45.5L37 45.5C47 46.5 55.5 51 56 64Z';
const BEARD = 'M22.8 31C23 38 27 42.5 32 42.5C37 42.5 41 38 41.2 31C39.5 35 37 36.5 32 36.5C27 36.5 24.5 35 22.8 31Z';
const line = (d, stroke, w = 1, extra = {}) => ['path', { d, fill: 'none', stroke, 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', ...extra }];
const fill = (d, color, extra = {}) => ['path', { d, fill: color, ...extra }];
const circle = (cx, cy, r, color, extra = {}) => ['circle', { cx, cy, r, fill: color, ...extra }];

/** The role emblems, inside the badge circle at (52, 52). */
const EMBLEM = {
  handler: [fill('M47 55.5V49.5L49.5 52L52 48L54.5 52L57 49.5V55.5Z', INK.gold), circle(52, 50.6, 0.7, INK.badge)],
  forger: [['rect', { x: 47.5, y: 47.5, width: 9, height: 3.2, rx: 0.6, fill: INK.silver }], ['rect', { x: 51.1, y: 50.5, width: 1.8, height: 6.5, rx: 0.5, fill: INK.gold }]],
  chameleon: [fill('M52 46.8C49 46.8 46.6 49 46.6 52C46.6 55 49 57.2 51.6 57.2C53 57.2 53.2 56 52.6 55.2C52 54.4 52.6 53.4 53.6 53.4H55.4C56.6 53.4 57.4 52.6 57.4 51.4C57.4 48.8 55 46.8 52 46.8Z', INK.silver),
    circle(49.4, 51.4, 0.9, INK.gold), circle(51.6, 49.2, 0.9, ACCENT.chameleon), circle(54.4, 49.6, 0.9, INK.slate)],
  'case-officer': [['rect', { x: 47, y: 49.2, width: 10, height: 7, rx: 0.8, fill: INK.gold }], ['rect', { x: 47, y: 47.8, width: 4.2, height: 2.2, rx: 0.6, fill: INK.gold }], line('M48.8 52.2H55.2M48.8 54H53.4', INK.badge, 0.8)],
  sweeper: [line('M47.5 56.5A8 8 0 0 1 56.5 47.5', INK.silver, 1.1), line('M47.5 56.5A4.6 4.6 0 0 1 52.5 51.5', INK.silver, 1.1), line('M47.5 56.5L54 50', ACCENT.sweeper, 1.2), circle(47.5, 56.5, 1.2, INK.silver)],
  counterintel: [fill('M46 53.8L51.6 47L53.4 52L58 50.2L55 55.6L50.6 56.6Z', INK.silver), line('M51.6 47L50.6 56.6M53.4 52L50.6 56.6', INK.badge, 0.6)],
  cartographer: [fill('M46.5 49.5L50.5 48L54 49.5L57.5 48V55L54 56.5L50.5 55L46.5 56.5Z', INK.silver), line('M50.5 48V55M54 49.5V56.5', INK.badge, 0.6), circle(52.2, 51.4, 1.3, INK.gold)],
  projectionist: [line('M52 47L57.4 56.2H46.6Z', INK.silver, 1.1), line('M44 52.5L50 52', INK.silver, 0.9), line('M54 51.5L58.6 49.5M54.4 53L58.8 53.4', INK.gold, 0.9)],
  tracker: [['circle', { cx: 50.6, cy: 50.6, r: 3.4, fill: 'none', stroke: INK.silver, 'stroke-width': 1.5 }], line('M53.1 53.1L56.8 56.8', INK.gold, 2.2)],
};

/** Background motifs, faint, behind the bust: what the role works with. */
const MOTIF = {
  handler: [line('M10 14L16 10L22 14M10 19L16 15L22 19', INK.motif, 1.2)],
  forger: [line('M11 12L7 16L11 20M53 12L57 16L53 20M30 9L27 21', INK.motif, 1.3)],
  chameleon: [line('M8 22C14 12 22 18 28 10M40 12C46 18 50 10 58 16', INK.motif, 1.2)],
  'case-officer': [['rect', { x: 46, y: 8, width: 11, height: 14, rx: 1, fill: 'none', stroke: INK.motif, 'stroke-width': 1.1 }], line('M48.5 12H54.5M48.5 15H54.5M48.5 18H52', INK.motif, 1)],
  sweeper: [line('M64 2A30 30 0 0 0 34 2M64 12A20 20 0 0 0 44 2M64 22A10 10 0 0 0 54 12', INK.motif, 1.1)],
  counterintel: [line('M6 6L20 20M20 6L6 20M44 6L58 20M58 6L51 13', INK.motif, 1)],
  cartographer: [line('M6 12H58M6 22H58M14 4V26M50 4V26', INK.motif, 0.8), line('M18 20C22 14 28 16 30 10M36 24C40 18 46 20 48 12', INK.motif, 1)],
  projectionist: [line('M2 4L24 18M2 12L24 20M2 20L24 22', INK.motif, 1)],
  tracker: [line('M8 24L14 20L20 22L26 16M38 14L44 18L50 14L56 18', INK.motif, 1, { 'stroke-dasharray': '2 2' })],
};

/** Each persona's look: skin, hair and its style, outfit and extras. Stylised and generic on purpose. */
const LOOK = {
  handler: { skin: '#e0ac7e', shade: '#c08c60', hair: '#9aa1a8', style: 'swept', outfit: 'suit', suit: INK.charcoal, shirt: '#d9dde2', tie: INK.gold, extras: ['pocket'] },
  forger: { skin: '#c68a5b', shade: '#a56e45', hair: '#2a1d15', style: 'textured', outfit: 'field', suit: INK.navy, collar: '#33415a', extras: ['stubble'] },
  chameleon: { skin: '#f1c9a5', shade: '#d6a985', hair: '#2b1d2e', style: 'long', outfit: 'high-collar', suit: '#2b2633', collar: '#3a3344', extras: ['earring-gold'] },
  'case-officer': { skin: '#f6d7bd', shade: '#dab597', hair: '#5a3a22', style: 'receding', outfit: 'suit', suit: INK.slate, shirt: '#cfd5db', tie: INK.navy, extras: ['beard', 'round-glasses'] },
  sweeper: { skin: '#8d5a3b', shade: '#714629', hair: '#1b1b1b', style: 'beanie', cap: '#3b4452', capCuff: '#2c333e', outfit: 'field', suit: '#2f3a36', collar: '#3d4a45', extras: ['earpiece'] },
  counterintel: { skin: '#e8b98f', shade: '#cc9b72', hair: '#161616', style: 'bun', outfit: 'turtleneck-coat', suit: INK.charcoal, collar: '#2a3038', coat: INK.slate, extras: ['studs'] },
  cartographer: { skin: '#d39a6a', shade: '#b47e52', hair: '#7a7d80', style: 'short', outfit: 'field', suit: '#3d4652', collar: '#4a5463', extras: ['grey-beard', 'scarf'] },
  projectionist: { skin: '#a8704a', shade: '#8a5836', hair: '#141414', style: 'flattop', outfit: 'turtleneck', suit: INK.navy, collar: '#2e3d5a', extras: ['tinted-glasses'] },
  tracker: { skin: '#f1c9a5', shade: '#d6a985', hair: '#3b2416', style: 'fedora', hat: '#2a2e35', band: INK.slate, outfit: 'trench', suit: '#6b5a45', collar: '#7d6a52', extras: ['stubble'] },
};

function hairBack(l) {
  if (l.style === 'long') return [fill('M21 28C20 17 27 14 32.5 14C39 14 44 18 43.5 28L45.5 50C41.5 52.5 37.5 51.5 36 48H28C26.5 51.5 22.5 52.5 18.5 50Z', l.hair)];
  if (l.style === 'bun') return [circle(32, 15.2, 4.6, l.hair)];
  return [];
}

function hairFront(l) {
  switch (l.style) {
    case 'swept': return [fill('M22.5 29C21.5 19 27 15.5 33 15.5C39.5 15.5 43 19.5 41.8 28C40.5 23 37 21 31 21.5C27 21.8 24 24 22.5 29Z', l.hair)];
    case 'textured': return [fill('M22.6 28C22 19 27 16 32 16C37.5 16 42 19 41.4 28C39 23 35 21.5 32 21.5C28 21.5 25 23.5 22.6 28Z', l.hair),
      circle(25, 20.5, 3, l.hair), circle(29, 17.8, 3.2, l.hair), circle(33.5, 17.2, 3.2, l.hair), circle(38, 18.6, 3, l.hair), circle(40.4, 22, 2.4, l.hair)];
    case 'long': return [fill('M22.5 31C22 19 28 15.5 33 15.6C39 15.8 42.5 20 41.8 30C40 24 36 21 30 22.5C27 25 24.5 27.5 22.5 31Z', l.hair)];
    case 'receding': return [fill('M23 27C22.5 20 26 17 32 17C38 17 41.5 20 41 27C40 24 38.5 22.5 36 22.5C33 21 30 21 28 22.5C25.5 22.5 24 24 23 27Z', l.hair)];
    case 'beanie': return [fill('M21.8 26.5C21.5 16.5 26.5 13 32 13C37.5 13 42.5 16.5 42.2 26.5Z', l.cap), ['rect', { x: 21.4, y: 23.4, width: 21.2, height: 4.6, rx: 2, fill: l.capCuff }]];
    case 'bun': return [fill('M22.5 30C21.8 19 27 15.8 32 15.8C37 15.8 42.2 19 41.5 30C40.5 24.5 38 22 34 21.5L32.6 24L31.6 21.6C27 22 24 25 22.5 30Z', l.hair),
      line('M23.2 28C22.6 33 23 37 24.2 40.5', l.hair, 1.4), line('M40.8 28C41.4 33 41 37 39.8 40.5', l.hair, 1.4)];
    case 'short': return [fill('M22.8 27C22.5 19 27 16.5 32 16.5C37 16.5 41.5 19 41.2 27C39.5 23 36 22 32 22C28 22 24.5 23 22.8 27Z', l.hair)];
    case 'flattop': return [fill('M23 26V17.5C23 16 24 15 26 15H38C40 15 41 16 41 17.5V26C39 22.5 36 21.8 32 21.8C28 21.8 25 22.5 23 26Z', l.hair)];
    case 'fedora': return [fill('M22.6 30C22.4 25 24 23 26 22.5H38C40 23 41.6 25 41.4 30C40 27 38 26 32 26C26 26 24 27 22.6 30Z', l.hair),
      fill('M24 22.4C24 15 27 11.5 32 11.5C37 11.5 40 15 40 22.4Z', l.hat), line('M29 13.5C31 15 33 15 35 13.5', INK.badge, 0.8),
      ['rect', { x: 24, y: 19.2, width: 16, height: 2.6, fill: l.band }], ['ellipse', { cx: 32, cy: 22.6, rx: 14, ry: 2.6, fill: l.hat }]];
    default: return [];
  }
}

function outfit(l) {
  switch (l.outfit) {
    case 'suit': return [fill(SUIT, l.suit), fill('M27 45.5L32 52L37 45.5L35.5 44.5H28.5Z', l.shirt), fill('M31 47.4H33L33.8 55L32 57.5L30.2 55Z', l.tie),
      line('M27 45.5L30 55M37 45.5L34 55', INK.badge, 0.8)];
    case 'field': return [fill(CLOSED_TOP, l.suit), fill('M26.5 45L25 49.5L32 51.5L39 49.5L37.5 45Z', l.collar), line('M32 51.5V64', INK.badge, 0.8)];
    case 'high-collar': return [fill(CLOSED_TOP, l.suit), fill('M26.6 43.6L24.4 49L31 50.6Z', l.collar), fill('M37.4 43.6L39.6 49L33 50.6Z', l.collar), line('M32 50V64', INK.gold, 0.7)];
    case 'turtleneck': return [fill(CLOSED_TOP, l.suit), ['rect', { x: 27, y: 40.5, width: 10, height: 6.5, rx: 2.2, fill: l.collar }]];
    case 'turtleneck-coat': return [fill(CLOSED_TOP, l.suit), ['rect', { x: 27, y: 40.5, width: 10, height: 6.5, rx: 2.2, fill: l.collar }],
      fill('M12 64C12 55 16 50 24 47L28.5 49.5L26 64Z', l.coat), fill('M52 64C52 55 48 50 40 47L35.5 49.5L38 64Z', l.coat)];
    case 'trench': return [fill(SUIT, l.suit), fill('M27 45.5L32 52L37 45.5Z', '#cfd5db'), fill('M27 45L20.5 52.5L28 53.5L32 49L36 53.5L43.5 52.5L37 45Z', l.collar)];
    default: return [fill(CLOSED_TOP, INK.slate)];
  }
}

function face(l, female) {
  const out = [];
  if (female) {
    out.push(['ellipse', { cx: 28.4, cy: 30.6, rx: 1.1, ry: 1.3, fill: INK.eye }], ['ellipse', { cx: 35.6, cy: 30.6, rx: 1.1, ry: 1.3, fill: INK.eye }]);
    out.push(line('M26.8 29.6Q28.4 28.6 30 29.4M34 29.4Q35.6 28.6 37.2 29.6', INK.eye, 0.8), line('M26.8 29.6L26 29M37.2 29.6L38 29', INK.eye, 0.7));
    out.push(line('M27 26.8Q28.5 26 30.2 26.6M33.8 26.6Q35.5 26 37 26.8', l.hair, 0.8));
    out.push(line('M32 31L31.2 34L32.4 34.2', l.shade, 0.8), line('M30.2 36.6Q32 37.6 33.8 36.6', INK.lip, 1.3));
  } else {
    out.push(['ellipse', { cx: 28.5, cy: 30.4, rx: 1.1, ry: 1.2, fill: INK.eye }], ['ellipse', { cx: 35.5, cy: 30.4, rx: 1.1, ry: 1.2, fill: INK.eye }]);
    out.push(line('M26.8 27.6L30 27.2M34 27.2L37.2 27.6', l.style === 'swept' ? '#7d848c' : l.hair, 1.1));
    out.push(line('M32 30.6L31 34L32.5 34.2', l.shade, 0.9), line('M30 36.6Q32 37.4 34 36.6', INK.eye, 0.9));
  }
  return out;
}

function extras(l) {
  const out = [];
  for (const x of l.extras ?? []) {
    if (x === 'stubble') out.push(fill(BEARD, l.hair, { opacity: 0.28 }));
    if (x === 'beard') out.push(fill(BEARD, l.hair), fill('M28.5 35.2Q32 33.4 35.5 35.2Q32 36.2 28.5 35.2Z', l.hair), line('M30.4 37.6Q32 38.2 33.6 37.6', INK.eye, 0.8));
    if (x === 'grey-beard') out.push(fill(BEARD, '#a3a7ab'), fill('M28.5 35.2Q32 33.4 35.5 35.2Q32 36.2 28.5 35.2Z', '#a3a7ab'));
    if (x === 'round-glasses') out.push(['circle', { cx: 28.6, cy: 30.2, r: 2.8, fill: 'none', stroke: INK.silver, 'stroke-width': 0.9 }],
      ['circle', { cx: 35.4, cy: 30.2, r: 2.8, fill: 'none', stroke: INK.silver, 'stroke-width': 0.9 }], line('M31.4 30.2H32.6', INK.silver, 0.9));
    if (x === 'tinted-glasses') out.push(['rect', { x: 25.4, y: 28.4, width: 5.6, height: 3.6, rx: 1, fill: '#34465e', stroke: INK.gold, 'stroke-width': 0.7 }],
      ['rect', { x: 33, y: 28.4, width: 5.6, height: 3.6, rx: 1, fill: '#34465e', stroke: INK.gold, 'stroke-width': 0.7 }], line('M31 30H33', INK.gold, 0.7));
    if (x === 'earring-gold') out.push(circle(22.6, 35.6, 1.1, INK.gold), circle(41.4, 35.6, 1.1, INK.gold));
    if (x === 'studs') out.push(circle(22.7, 33.8, 0.8, INK.silver), circle(41.3, 33.8, 0.8, INK.silver));
    if (x === 'earpiece') out.push(circle(42, 31, 1.3, INK.silver), line('M42.4 32.2C44 34 43.6 37 41.6 38.6', INK.silver, 0.9));
    if (x === 'pocket') out.push(fill('M44 52L48.5 51.2L48 53.6Z', INK.gold));
    if (x === 'scarf') out.push(fill('M26 44.5C29 47 35 47 38 44.5L37.4 48.6C34 50.6 30 50.6 26.6 48.6Z', INK.navy), fill('M33.5 48.5L36.5 48L37 56L34 56.5Z', INK.navy));
  }
  return out;
}

/** The shapes of one portrait as [tag, attrs] pairs (pure; tested). An unknown key gets a plain silhouette. */
export function portraitShapes(key) {
  const persona = has(key) ? PERSONAS[key] : null;
  const l = Object.hasOwn(LOOK, key) ? LOOK[key] : null;
  const accent = Object.hasOwn(ACCENT, key) ? ACCENT[key] : INK.slate;
  const shapes = [
    ['rect', { x: 0, y: 0, width: 64, height: 64, rx: 8, fill: INK.bg }],
    circle(32, 27, 22, INK.glow),
    ...(MOTIF[key] ?? []),
  ];
  if (!l) {
    shapes.push(fill(CLOSED_TOP, INK.slate), ['rect', { x: 28.5, y: 37, width: 7, height: 9, fill: INK.motif }], ['ellipse', { ...HEAD, fill: INK.motif }]);
  } else {
    const female = !!persona?.female;
    shapes.push(...hairBack(l), ['rect', { x: 28.5, y: 37, width: 7, height: 9.5, fill: l.shade }], ...outfit(l),
      ['ellipse', { cx: 22.6, cy: 31, rx: 1.8, ry: 3, fill: l.shade }], ['ellipse', { cx: 41.4, cy: 31, rx: 1.8, ry: 3, fill: l.shade }],
      ['ellipse', { ...HEAD, ...(female ? { rx: 9.2, ry: 11.3 } : {}), fill: l.skin }],
      ...face(l, female), ...extras(l), ...hairFront(l));
  }
  shapes.push(['rect', { x: 0.75, y: 0.75, width: 62.5, height: 62.5, rx: 7.5, fill: 'none', stroke: accent, 'stroke-width': 1.5 }]);
  if (EMBLEM[key]) shapes.push(circle(52, 52, 8.6, INK.badge, { stroke: accent, 'stroke-width': 1.2 }), ...EMBLEM[key]);
  return shapes;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** The portrait as an <svg> element, decorative (the name stands beside it). `size` in CSS pixels. */
export function portrait(key, { size = 56, cls = 'persona-portrait', doc = globalThis.document } = {}) {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', cls);
  for (const [tag, attrs] of portraitShapes(key)) {
    const n = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    svg.append(n);
  }
  return svg;
}
