// The agent of the Tactical Operations Room, full body (head to shoes), drawn on a 32x52 canvas (the office view keeps its 16x24 sprites).
// Pixel art with a 1 px outline, per-role suit colour, skin and hair from the office palette. Drawn upright: the head
// stays at a fixed row, so a vertical plane shows it the same from any camera height.
// `face` is 'd' (to the camera), 'l' / 'r' (profile) or 'u' (back of the head); see faceToward() in tactical-state.js.
import { colorFor, shade, hash, SKIN, HAIR } from './render.js';
import { SPRITE } from './tactical-state.js';
import { reducedMotion } from './motion.js';

export const SEATED_W = SPRITE.w, SEATED_H = SPRITE.h;
const CX = SPRITE.w / 2;                 // 16
const HEAD_TOP = SPRITE.headRow;         // top row of the hair
const OUT = '#14171c';                   // outline

/** Colours chosen for one agent: suit by role (existing palette), skin and hair by id. Pure, so tests can check it. */
export function seatedLook(e) {
  const h = hash(e.id + e.session);
  const suit = colorFor(e.type);
  return { suit, dark: shade(suit, -0.3), light: shade(suit, 0.25), skin: SKIN[h % SKIN.length], hair: HAIR[(h >>> 3) % HAIR.length], h };
}

/**
 * Draw the bust into `g` (cleared by the caller). e: { id, session, type, kind, state }. t: seconds (typing / reading motion).
 * Returns the row of the top of the head.
 */
export function drawSeated(g, e, face, t = 0) {
  const { suit, dark, light, skin, hair, h } = seatedLook(e);
  const handler = e.kind === 'handler';
  const typing = e.state === 'typing', reading = e.state === 'reading';
  const mirror = face === 'r';
  const f = mirror ? 'l' : face;
  g.save();
  if (mirror) { g.translate(SPRITE.w, 0); g.scale(-1, 1); }
  const R = (x, y, w, hh, c) => { g.fillStyle = c; g.fillRect(x, y, w, hh); };
  const boxed = (x, y, w, hh, c) => { R(x - 1, y - 1, w + 2, hh + 2, OUT); R(x, y, w, hh, c); };
  const skinD = shade(skin, -0.18);

  // legs and shoes first, so the torso outline covers their top edge. Rows 43..49, the floor is row SPRITE.feet (50).
  const profile = f === 'l';
  const hip = 44, trousers = shade(suit, -0.12), shoe = '#d6d0c2';   // light shoes: dark ones vanish against the dark floor
  if (profile) {                                          // side view: one leg shape, toe pointing forward (left)
    boxed(CX - 5, 43, 9, 4, trousers);
    boxed(CX - 9, 47, 12, 2, shoe);
  } else {                                                // front and back: two legs, two shoes
    boxed(CX - 6, 43, 5, 4, trousers); boxed(CX + 1, 43, 5, 4, trousers);
    boxed(CX - 7, 47, 6, 2, shoe); boxed(CX + 1, 47, 6, 2, shoe);
  }
  // torso (rows 29..44) with shoulders, then the sleeves
  const tw = profile ? 16 : 22;                           // shoulders are narrower in profile
  const tx = CX - tw / 2 + (profile ? 1 : 0);
  boxed(tx, 30, tw, hip - 30, suit);
  R(tx, 30, tw, 1, light);                                // shoulder highlight
  R(tx + tw - 2, 31, 2, hip - 31, dark);                  // side shade
  R(tx + 1, 29, tw - 2, 1, OUT);                          // rounded shoulders
  // neck
  R(CX - 3 + (profile ? 1 : 0), 26, 6, 4, skinD);
  // shirt and tie on the front
  if (f === 'd') {
    R(CX - 3, 30, 6, 5, '#f4f2ee'); R(CX - 3, 30, 1, 1, OUT); R(CX + 2, 30, 1, 1, OUT);
    R(CX - 1, 31, 2, 1, skinD);
    if (handler) { R(CX - 1, 32, 2, 8, '#c0392b'); R(CX - 1, 31, 2, 1, '#8e2a20'); }
    else { R(CX - 3, 30, 1, 8, dark); R(CX + 2, 30, 1, 8, dark); }   // lapels
  } else if (f === 'l') {
    R(CX - 2, 30, 3, 4, '#f4f2ee');
    if (handler) R(CX - 3, 33, 2, 6, '#c0392b');
  }
  // arms and hands on the table
  const tap = typing && !reducedMotion();   // fast tapping is a flicker: still under reduced motion
  const bob = tap ? (Math.sin(t * 24 + h) > 0 ? -1 : 0) : 0;
  const bob2 = tap ? (Math.sin(t * 24 + h + 1.5) > 0 ? -1 : 0) : 0;
  if (f === 'd') {
    boxed(tx - 3, 33, 4, 9, suit); boxed(tx + tw - 1, 33, 4, 9, suit);
    R(tx - 3, 41 + bob, 4, 3, skin); R(tx + tw - 1, 41 + bob2, 4, 3, skin);
  } else if (f === 'l') {
    boxed(CX - 7, 34, 5, 8, suit); R(CX - 7, 41 + bob, 5, 3, skin);          // the near arm, forward
  }
  if (reading) { R(CX - 6, 38, 12, 6, '#f4f2ee'); R(CX - 6, 38, 12, 1, '#cfd3d8'); R(CX - 4, 40, 8, 1, '#aab0b8'); R(CX - 4, 42, 6, 1, '#aab0b8'); }
  if (e.state === 'break' && f !== 'u') {                  // on the front side: the right hand in front view, the near (left) side in profile
    const cx = f === 'd' ? CX + 9 : CX - 14;
    R(cx, 38, 5, 5, '#f4f2ee'); R(cx, 38, 5, 1, '#6b4024'); R(f === 'd' ? cx + 5 : cx - 1, 39, 1, 3, '#f4f2ee');
  }

  // head: rows HEAD_TOP+2 .. +15, 16 wide in front, 12 in profile
  const hy = HEAD_TOP + 2 + (reading ? Math.round(Math.sin(t * 2 + h) * 0.6) : 0);
  const hw = profile ? 12 : 16, hx = CX - hw / 2 + (profile ? 1 : 0);
  boxed(hx, hy, hw, 14, skin);
  R(hx, hy + 12, hw, 2, skinD);                           // jaw shade
  if (f === 'u') {
    R(hx - 1, HEAD_TOP, hw + 2, 15, OUT); R(hx, HEAD_TOP + 1, hw, 14, hair);
    R(hx + 2, HEAD_TOP + 2, hw - 4, 2, shade(hair, 0.2));
    R(hx, hy + 11, hw, 3, shade(hair, -0.2));
  } else {
    // hair: cap, with side tufts
    R(hx - 1, HEAD_TOP, hw + 2, 5, OUT); R(hx, HEAD_TOP + 1, hw, 5, hair);
    R(hx + 2, HEAD_TOP + 1, hw - 4, 1, shade(hair, 0.22));
    if (f === 'd') {
      R(hx, hy + 3, 2, 4, hair); R(hx + hw - 2, hy + 3, 2, 4, hair);
      R(hx - 2, hy + 6, 2, 4, skinD); R(hx + hw, hy + 6, 2, 4, skinD);             // ears
      // brows, eyes, nose, mouth
      R(hx + 3, hy + 4, 4, 1, shade(hair, -0.3)); R(hx + hw - 7, hy + 4, 4, 1, shade(hair, -0.3));
      if (handler) {
        R(hx + 2, hy + 5, hw - 4, 3, '#0d0f12'); R(hx + 3, hy + 5, 3, 1, '#5b6f86'); R(hx + hw - 6, hy + 5, 3, 1, '#5b6f86');
      } else {
        R(hx + 3, hy + 5, 4, 3, '#f4f2ee'); R(hx + hw - 7, hy + 5, 4, 3, '#f4f2ee');
        R(hx + 4, hy + 5, 2, 3, '#1d1f23'); R(hx + hw - 6, hy + 5, 2, 3, '#1d1f23');
        R(hx + 4, hy + 5, 1, 1, '#ffffff'); R(hx + hw - 6, hy + 5, 1, 1, '#ffffff');
      }
      R(CX - 1, hy + 8, 2, 2, skinD);
      R(CX - 3, hy + 11, 6, 1, shade(skin, -0.4));
    } else {
      // profile (looking left): back hair on the right, one eye, a nose at the front
      R(hx + hw - 5, hy + 1, 5, 9, hair); R(hx + hw - 6, hy + 8, 3, 3, hair);
      R(hx - 2, hy + 7, 2, 3, skin);                                              // nose
      R(hx + 2, hy + 4, 3, 1, shade(hair, -0.3));
      if (handler) { R(hx - 1, hy + 5, 7, 3, '#0d0f12'); R(hx, hy + 5, 2, 1, '#5b6f86'); }
      else { R(hx + 2, hy + 5, 3, 3, '#f4f2ee'); R(hx + 2, hy + 5, 2, 3, '#1d1f23'); R(hx + 2, hy + 5, 1, 1, '#ffffff'); }
      R(hx + 1, hy + 11, 3, 1, shade(skin, -0.4));
      R(hx + hw - 7, hy + 6, 2, 3, skinD);                                        // ear
    }
  }
  g.restore();
  return HEAD_TOP;
}
