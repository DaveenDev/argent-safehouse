import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../ops-room/vendor/three.module.min.js';
import { IDENTITIES, PALETTE, ALLOWED_COLORS, SKIN, HAIR, RESIDENT_LOOKS, identityFor, staffIdentity } from '../ops-room/operatives.js';
import { FLOOR, MIN_FIGURE_CONTRAST, luminance, contrast } from '../ops-room/scene-style.js';
import { RESIDENTS } from '../ops-room/life.js';
import { FigureKit, figureTriangleCount } from '../ops-room/figure3d.js';
import { keyOfType, keyOfEntity } from '../ops-room/team.js';

const TYPES = {
  handler: 'Handler', cartographer: 'Cartographer', forger: 'Forger', chameleon: 'Chameleon',
  tracker: 'Tracker', sweeper: 'Sweeper', counterintel: 'Counterintel',
};
const entityOf = (key) => (key === 'handler' ? { id: 'h1', kind: 'handler', type: 'handler', name: 'Handler' } : { id: `${key}1`, kind: 'op', type: key, name: TYPES[key] });

test('seven identities map to the right codenames', () => {
  assert.equal(Object.keys(IDENTITIES).length, 7);
  for (const [key, codename] of Object.entries(TYPES)) assert.equal(identityFor(entityOf(key)).codename, codename);
  assert.equal(identityFor({ kind: 'op', type: 'subagent:Forger' }).codename, 'Forger');   // namespaced type ids
});

test('unknown types and residents get the fallback', () => {
  const unk = identityFor({ id: 'x', kind: 'op', type: 'general-purpose', name: 'General' });
  assert.equal(unk.key, 'staff');
  assert.equal(identityFor(undefined).key, 'staff');
  const r = identityFor({ id: 'r1', kind: 'resident', type: 'staff:tracker', name: 'Ada' });
  assert.equal(r.key, 'resident');
  assert.equal(r.codename, 'Ada');
  assert.ok(SKIN.includes(r.skin) && HAIR.includes(r.hair));
  assert.deepEqual(identityFor({ id: 'r1', kind: 'resident' }).silhouette, identityFor({ id: 'r1', kind: 'resident' }).silhouette);
  const skins = new Set(Array.from({ length: 12 }, (_, i) => identityFor({ id: `r${i}`, kind: 'resident' }).skin));
  assert.ok(skins.size > 1, 'residents vary');
});

test('palettes use only the allowed Argent colours; props stay at 1-2', () => {
  const all = [...Object.values(IDENTITIES), identityFor({ kind: 'resident', id: 'r2' }), staffIdentity('x')];
  for (const idn of all) {
    for (const [slot, c] of Object.entries(idn.palette)) assert.ok(ALLOWED_COLORS.includes(c), `${idn.key}.${slot} ${c}`);
  }
  for (const idn of Object.values(IDENTITIES)) {
    assert.ok(idn.props.length >= 1 && idn.props.length + idn.accessories.length <= 3, idn.key);
  }
  assert.ok(IDENTITIES.handler.silhouette.height > IDENTITIES.sweeper.silhouette.height);
  assert.ok(IDENTITIES.handler.palette.accent === '#b08d57');
  assert.ok(ALLOWED_COLORS.includes('#d2b373'), 'second Argent gold shade');
  assert.equal(ALLOWED_COLORS.length, Object.keys(PALETTE).length);
  const looks = new Set(Object.values(IDENTITIES).map((i) => `${i.silhouette.jacketLen}/${i.silhouette.shoulder}`));
  assert.equal(looks.size, 7, 'each role has its own jacket length and shoulder width');
});

test('figures of one identity share geometry; dispose keeps the kit usable', () => {
  const kit = new FigureKit(THREE);
  const a = kit.create(entityOf('forger')), b = kit.create(entityOf('forger'));
  const geoms = (f) => { const s = new Set(); f.root.traverse((o) => o.isMesh && s.add(o.geometry)); return s; };
  const ga = geoms(a), gb = geoms(b);
  for (const g of ga) assert.ok(gb.has(g), 'shared geometry');
  const mats = new Set(); a.root.traverse((o) => o.isMesh && mats.add(o.material));
  const cached = new Set(kit.mats.values());
  for (const m of mats) assert.ok(cached.has(m), 'material from the shared cache');
  let disposed = 0;
  for (const g of kit.geos.values()) g.addEventListener('dispose', () => disposed++);
  a.dispose();
  assert.equal(disposed, 0, 'figure.dispose frees nothing shared');
  assert.equal(a.root.parent, null);
  const c = kit.create(entityOf('tracker'));
  assert.ok(figureTriangleCount(c.root) > 0);
  kit.dispose();
  assert.ok(disposed > 0 && kit.geos.size === 0 && kit.mats.size === 0);
});

test('kit.dispose disposes every cached geometry and material', () => {
  const kit = new FigureKit(THREE);
  for (const key of Object.keys(TYPES)) kit.create(entityOf(key));
  kit.create({ id: 'r1', kind: 'resident' });
  const gs = [...kit.geos.values(), ...kit.baked.values()], ms = [...kit.mats.values()];
  assert.ok(gs.length > 3 && kit.baked.size >= 8 * 16 && ms.length >= 1);
  let g = 0, m = 0;
  gs.forEach((x) => x.addEventListener('dispose', () => g++));
  ms.forEach((x) => x.addEventListener('dispose', () => m++));
  kit.dispose();
  assert.equal(g, gs.length);
  assert.equal(m, ms.length);
});

test('triangle count per figure is between 2000 and 8000', () => {
  const kit = new FigureKit(THREE);
  const rows = [];
  for (const key of Object.keys(TYPES)) {
    const n = figureTriangleCount(kit.create(entityOf(key)).root);
    rows.push(`${key}=${n}`);
    assert.ok(n >= 2000 && n <= 8000, `${key} ${n}`);
  }
  const rn = figureTriangleCount(kit.create({ id: 'r1', kind: 'resident' }).root);
  assert.ok(rn >= 2000 && rn <= 8000, `resident ${rn}`);
  console.log('triangles:', rows.join(' '), `resident=${rn}`);
  kit.dispose();
});

test('a second create() of a built identity allocates no new geometry or material', () => {
  let made = 0;
  const counting = { ...THREE };
  for (const name of Object.keys(THREE).filter((n) => /Geometry$/.test(n) && typeof THREE[n] === 'function')) {
    counting[name] = class extends THREE[name] { constructor(...a) { super(...a); made++; } };
  }
  const kit = new FigureKit(counting);
  kit.create(entityOf('handler'));
  const built = made, builtMats = kit.mats.size;
  assert.ok(built > 0);
  const f = kit.create(entityOf('handler'));
  assert.equal(made, built);
  assert.equal(kit.mats.size, builtMats);
  assert.equal(kit.geometriesBuilt, built);
  assert.ok(f.root.children.length > 0);
  kit.dispose();
});

test('figure layout: feet at the origin, about 1.6 tall, joint hierarchy present', () => {
  const kit = new FigureKit(THREE);
  const f = kit.create(entityOf('sweeper'));
  for (const j of ['hips', 'spine', 'neck', 'head', 'shoulderL', 'shoulderR', 'elbowL', 'elbowR', 'wristL', 'wristR', 'hipL', 'hipR', 'kneeL', 'kneeR', 'ankleL', 'ankleR']) assert.ok(f.joints[j], j);
  f.root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(f.root);
  assert.ok(Math.abs(box.min.y) < 0.03, `feet at 0 (${box.min.y})`);
  assert.ok(box.max.y > 1.5 && box.max.y < 1.8, `height ${box.max.y}`);
  f.root.traverse((o) => { if (o.isMesh) { assert.equal(o.castShadow, false); assert.equal(o.receiveShadow, false); } });
  kit.dispose();
});

const meshCount = (root) => { let n = 0; root.traverse((o) => { if (o.isMesh) n++; }); return n; };

test('identityFor uses the same key rule as team.js (namespace, case, name fallback, [^\\w-] cleanup)', () => {
  const cases = [
    [{ kind: 'op', type: 'subagent:Tracker' }, 'tracker'], [{ kind: 'op', type: 'pkg:ns:Sweeper' }, 'sweeper'],
    [{ kind: 'op', name: 'Chameleon' }, 'chameleon'],                  // no type: the name decides, like keyOfEntity
    [{ kind: 'op', type: '', name: 'Counterintel' }, 'counterintel'],
    [{ kind: 'op', type: 'Cartographer' }, 'cartographer'],
  ];
  for (const [e, key] of cases) {
    assert.equal(keyOfEntity(e), key);
    assert.equal(identityFor(e).key, key, JSON.stringify(e));
  }
  assert.equal(keyOfType('Code Reviewer'), 'code-reviewer');          // cleanup: not a known identity, so the staff fallback
  assert.equal(identityFor({ kind: 'op', type: 'Code Reviewer' }).key, 'staff');
  assert.equal(identityFor({ kind: 'op' }).key, 'staff');
  assert.equal(identityFor({ kind: 'handler', name: 'Handler' }).key, 'handler');
  for (const key of Object.keys(TYPES)) assert.equal(identityFor({ kind: 'op', type: `x:${key.toUpperCase()}` }).key, key);
});

test('each figure merges to about 16 draw calls (one per joint); parts stay available with merge: false', () => {
  const kit = new FigureKit(THREE);
  for (const key of Object.keys(TYPES)) {
    const merged = kit.create(entityOf(key)), parts = kit.create(entityOf(key), { merge: false });
    const calls = meshCount(merged.root);   // 16 joints, plus the paddle group and, when the look has hand props, the held-prop group
    assert.ok(calls >= 17 && calls <= 18, `${key}: ${calls} draw calls`);
    assert.ok(meshCount(parts.root) >= 40, `${key} unmerged has ${meshCount(parts.root)} parts`);
    assert.equal(figureTriangleCount(merged.root), figureTriangleCount(parts.root), `${key}: merging keeps every triangle`);
    for (const f of [merged, parts]) f.root.updateMatrixWorld(true);
    for (const j of Object.keys(merged.joints).filter((n) => n !== 'root')) {   // every joint's parts end up exactly where they were
      const box = (fig) => { const b = new THREE.Box3(); fig.joints[j].children.forEach((c) => c.isMesh && b.expandByObject(c)); return b; };
      const a = box(merged), b = box(parts);
      assert.ok(a.min.distanceTo(b.min) < 1e-5 && a.max.distanceTo(b.max) < 1e-5, `${key}.${j} bounds match the unmerged parts`);
    }
  }
  const mats = new Set();
  for (const key of Object.keys(TYPES)) kit.create(entityOf(key)).root.traverse((o) => o.isMesh && mats.add(o.material));
  assert.equal(mats.size, 1, 'one shared vertex-colour material for every merged figure');
  assert.equal([...mats][0].userData.shared, true);
  assert.equal([...mats][0].vertexColors, true);
  kit.dispose();
});

test('merged vertex colours are exactly the palette, skin and hair colours (nothing outside the Argent look)', () => {
  const kit = new FigureKit(THREE);
  const lin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
  const allowed = [...ALLOWED_COLORS, ...SKIN, ...HAIR].map(lin);
  for (const e of [...Object.keys(TYPES).map(entityOf), { id: 'r1', kind: 'resident' }]) {
    const f = kit.create(e);
    f.root.traverse((o) => {
      if (!o.isMesh) return;
      const col = o.geometry.attributes.color;
      assert.ok(col && col.count === o.geometry.attributes.position.count);
      for (let i = 0; i < col.count; i += 7) {
        assert.ok(allowed.some((a) => Math.abs(a[0] - col.getX(i)) + Math.abs(a[1] - col.getY(i)) + Math.abs(a[2] - col.getZ(i)) < 1e-3), `${f.identity.key} vertex ${i}`);
      }
    });
  }
  kit.dispose();
});

test('+Z is forward: shoes point to +Z, the backpack sits at -Z', () => {
  const kit = new FigureKit(THREE);
  for (const key of Object.keys(TYPES)) {
    const f = kit.create(entityOf(key));
    f.root.updateMatrixWorld(true);
    for (const side of ['ankleL', 'ankleR']) {
      const box = new THREE.Box3().setFromObject(f.joints[side]), cz = (box.min.z + box.max.z) / 2;
      assert.ok(cz > 0.02, `${key} ${side} toes forward (centre z ${cz.toFixed(3)})`);
    }
  }
  const forger = kit.create(entityOf('forger'));
  forger.root.updateMatrixWorld(true);
  assert.ok(new THREE.Box3().setFromObject(forger.joints.spine).min.z < -0.15, 'backpack behind');
  const handler = kit.create(entityOf('handler'));
  handler.root.updateMatrixWorld(true);
  assert.ok(new THREE.Box3().setFromObject(handler.joints.spine).max.z > 0.05, 'tie and lapels in front');
  kit.dispose();
});

test('the Handler is the tallest figure, about 1.7 units', () => {
  const kit = new FigureKit(THREE);
  const top = (key) => { const f = kit.create(entityOf(key)); f.root.updateMatrixWorld(true); return new THREE.Box3().setFromObject(f.root).max.y; };
  const h = top('handler');
  assert.ok(h > 1.62 && h < 1.8, `handler ${h}`);   // the head top is a little under the nominal 1.7
  assert.equal(kit.create(entityOf('handler')).height, 1.7);
  for (const key of Object.keys(TYPES).filter((k) => k !== 'handler')) assert.ok(top(key) < h, `${key} is shorter than the Handler`);
  kit.dispose();
});

test('figure.dispose frees no geometry and no material; kit.dispose frees each exactly once; create after dispose throws', () => {
  const kit = new FigureKit(THREE);
  const a = kit.create(entityOf('sweeper')), b = kit.create({ id: 'r9', kind: 'resident' });
  const counts = new Map();
  const watch = (x) => x.addEventListener('dispose', () => counts.set(x, (counts.get(x) ?? 0) + 1));
  [...kit.geos.values(), ...kit.baked.values(), ...kit.mats.values()].forEach(watch);
  const n = kit.geos.size + kit.baked.size + kit.mats.size;
  a.dispose(); b.dispose();
  assert.equal([...counts.values()].reduce((s, v) => s + v, 0), 0, 'figures free nothing');
  assert.equal(a.root.parent, null);
  kit.dispose();
  kit.dispose();   // a second call is harmless
  assert.equal(kit.disposed, true);
  assert.equal(counts.size, n);
  assert.ok([...counts.values()].every((v) => v === 1), 'each shared resource disposed exactly once');
  assert.throws(() => kit.create(entityOf('forger')), /after dispose/);
});

const everyFloorTone = Object.values(FLOOR).flat();
const residentEntity = (name, i) => ({ id: `r${i + 1}`, kind: 'resident', type: 'staff:tracker', name });
const residents = RESIDENTS.map((r, i) => identityFor(residentEntity(r.name, i)));

test('figure contrast: every jacket is far enough from every floor tone (WCAG ratio >= MIN_FIGURE_CONTRAST), operatives and residents', () => {
  assert.equal(MIN_FIGURE_CONTRAST, 1.8, 'the documented threshold');
  assert.ok(everyFloorTone.length >= 12);
  for (const idn of [...Object.values(IDENTITIES), ...residents]) {
    const jacket = idn.palette.jacket;
    for (const floor of everyFloorTone) assert.ok(contrast(jacket, floor) >= MIN_FIGURE_CONTRAST, `${idn.key}/${idn.codename} jacket ${jacket} on floor ${floor}: ${contrast(jacket, floor).toFixed(2)}`);
    const l = luminance(jacket);
    assert.ok(l <= 0.04 || l >= 0.33, `${idn.codename} jacket is dark or light, never the mid value of the floor (${l.toFixed(3)})`);
  }
  for (const floor of everyFloorTone) { const l = luminance(floor); assert.ok(l >= 0.11 && l <= 0.17, `floor tone ${floor} stays in the mid band (${l.toFixed(3)})`); }
});

test('every operative carries a clearly lighter shirt or accent on top of its dark base', () => {
  for (const idn of Object.values(IDENTITIES)) {
    const light = Math.max(luminance(idn.palette.shirt), luminance(idn.palette.accent));
    assert.ok(light >= 0.3, `${idn.key} has a light shirt or accent (${light.toFixed(2)})`);
    for (const slot of ['shoes']) assert.ok(luminance(idn.palette[slot]) > luminance(PALETTE.black), `${idn.key} ${slot} lighter than black`);
  }
});

test('the seven identities have distinct primary (jacket) and accent colours, and distinct primary+shirt looks', () => {
  const ids = Object.values(IDENTITIES);
  assert.equal(new Set(ids.map((i) => i.palette.jacket)).size, 7, 'seven jacket colours');
  assert.equal(new Set(ids.map((i) => i.palette.accent)).size, 7, 'seven accent colours');
  assert.equal(new Set(ids.map((i) => `${i.palette.jacket}/${i.palette.shirt}/${i.palette.accent}`)).size, 7);
  assert.equal(IDENTITIES.handler.palette.accent, PALETTE.gold, 'the Handler keeps the Argent gold tie');
});

test('the seven residents look different from each other and are clearly not operatives', () => {
  assert.equal(RESIDENTS.length, 7);
  assert.equal(Object.keys(RESIDENT_LOOKS).length, 7);
  for (const r of RESIDENTS) assert.ok(RESIDENT_LOOKS[r.name], `${r.name} has a look`);
  const sig = (i) => JSON.stringify([i.palette.jacket, i.palette.shirt, i.silhouette.hair, i.hair, i.skin, i.accessories]);
  assert.equal(new Set(residents.map(sig)).size, 7, 'seven different looks');
  assert.ok(new Set(residents.map((i) => i.palette.jacket)).size >= 5, 'at least five jacket tones');
  assert.ok(new Set(residents.map((i) => i.silhouette.hair)).size >= 4, 'several hair styles');
  assert.ok(new Set(residents.map((i) => i.hair)).size >= 5, 'several hair colours');
  const opJackets = new Set(Object.values(IDENTITIES).map((i) => `${i.palette.jacket}/${i.palette.accent}`));
  for (const r of residents) {
    assert.equal(r.key, 'resident');
    assert.equal(r.silhouette.hat, null, `${r.codename} wears no hat`);
    assert.equal(r.props.length, 0, `${r.codename} carries nothing`);
    assert.ok(![PALETTE.gold, PALETTE.goldLight, PALETTE.goldPale].includes(r.palette.accent), `${r.codename} has no gold (gold marks the operatives)`);
    assert.ok(r.accessories.length <= 1);
    assert.ok(!opJackets.has(`${r.palette.jacket}/${r.palette.accent}`), `${r.codename} is not a copy of an operative`);
    for (const c of Object.values(r.palette)) assert.ok(ALLOWED_COLORS.includes(c), `${r.codename} ${c}`);
  }
  const unnamed = identityFor({ id: 'r9', kind: 'resident' });
  assert.ok(Object.values(RESIDENT_LOOKS).some((l) => l.jacket === unnamed.palette.jacket), 'an unnamed resident takes one of the seven looks');
});

test('residents with one look share baked geometry whatever their name (cache key ignores codename and role)', () => {
  const kit = new FigureKit(THREE);
  const a = kit.create({ id: 'x1', kind: 'resident', name: 'Ada' });
  const before = kit.baked.size, geoms = kit.geometriesBuilt;
  const b = kit.create({ id: 'x2', kind: 'resident', name: 'Ada' });
  assert.equal(kit.baked.size, before);
  assert.equal(kit.geometriesBuilt, geoms);
  const ga = new Set(); a.root.traverse((o) => o.isMesh && ga.add(o.geometry));
  b.root.traverse((o) => { if (o.isMesh) assert.ok(ga.has(o.geometry), 'same baked geometry'); });
  kit.dispose();
});

test('every face has eyes with whites and pupils, brows, a nose, a mouth and ears, all sitting on the head (nothing floats or pokes out)', () => {
  const kit = new FigureKit(THREE);
  const lin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
  const near = (c, hex) => { const t = lin(hex); return Math.abs(c[0] - t[0]) + Math.abs(c[1] - t[1]) + Math.abs(c[2] - t[2]) < 1e-3; };
  for (const e of [...Object.keys(TYPES).map(entityOf), ...RESIDENTS.map((r, i) => residentEntity(r.name, i))]) {
    const f = kit.create(e), id = f.identity, headR = 0.115 * id.silhouette.height / 1.6;
    f.root.updateMatrixWorld(true);
    const mesh = f.joints.head.children.find((c) => c.isMesh), col = mesh.geometry.attributes.color, pos = mesh.geometry.attributes.position;
    const count = (hex) => { let n = 0; for (let i = 0; i < col.count; i++) if (near([col.getX(i), col.getY(i), col.getZ(i)], hex)) n++; return n; };
    assert.ok(count(PALETTE.silverLight) >= 2 * 40, `${id.codename}: two eye whites`);
    assert.ok(count(PALETTE.black) >= 2 * 40, `${id.codename}: two pupils`);
    assert.ok(count(id.skin) > 400, `${id.codename}: skin (face, nose and ears)`);
    // front of the face: the nose is the most forward part of the head sphere, but at most a little proud of it
    let maxZ = -Infinity, maxX = -Infinity;
    for (let i = 0; i < col.count; i++) {
      if (pos.getY(i) > headR * 1.3) continue;   // above the face: hats and hair
      if (near([col.getX(i), col.getY(i), col.getZ(i)], id.skin) || near([col.getX(i), col.getY(i), col.getZ(i)], PALETTE.silverLight) || near([col.getX(i), col.getY(i), col.getZ(i)], PALETTE.black)) { maxZ = Math.max(maxZ, pos.getZ(i)); maxX = Math.max(maxX, Math.abs(pos.getX(i))); }
    }
    assert.ok(maxZ <= headR * 1.1 + 1e-6, `${id.codename}: nothing pokes out of the face (front ${(maxZ / headR).toFixed(2)} r)`);
    assert.ok(maxZ >= headR * 0.95, `${id.codename}: the face has depth`);
    assert.ok(maxX <= headR * 1.15, `${id.codename}: ears sit on the sides of the head`);
  }
  kit.dispose();
});

test('every kit geometry and material is flagged shared (a scene traversal must skip them)', () => {
  const kit = new FigureKit(THREE);
  kit.create(entityOf('handler')); kit.create(entityOf('tracker'), { merge: false });
  for (const g of [...kit.geos.values(), ...kit.baked.values()]) assert.equal(g.userData.shared, true);
  for (const m of kit.mats.values()) assert.equal(m.userData.shared, true);
  kit.dispose();
});
