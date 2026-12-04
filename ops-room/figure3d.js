// Stylized operatives: procedural low-poly human figures from three.js primitives (no model files).
// FigureKit(THREE).create(entity) -> { root, joints, identity, height, hipY, dispose() }. Origin at the feet, +Z forward,
// about 1.6 tile units tall. Pose a figure by setting joint rotations: hips, spine, neck, head, shoulderL/R, elbowL/R,
// wristL/R, hipL/R, kneeL/R, ankleL/R (limbs hang down their local -Y, so rotation.x swings them forward and back).
//
// Draw calls: every part of a figure is first collected per joint, then baked into ONE vertex-coloured geometry per joint
// (16 meshes per figure instead of about 50). The baked geometry is cached per identity, and every figure shares one
// vertex-colour material, so colours never live on a per-figure material. create(entity, { merge: false }) keeps the
// separate parts (used to measure the saving).
//
// Ownership and disposal order (shared resources belong to the kit, never to a figure):
//   1. figure.dispose() for every figure: only detaches its root from the scene. It frees nothing.
//   2. kit.dispose() exactly once, after the last figure is detached: frees every cached geometry and material.
//   3. kit.create() after kit.dispose() throws. Never dispose a kit material or geometry from a scene traversal: they
//      are flagged userData.shared so a generic traversal can skip them.
// Never change a figure's material (the colours are shared by all figures): use the ring, a per-figure overlay or a
// transform for selection and hover.
import { identityFor, IDENTITIES, PALETTE, SKIN } from './operatives.js';

/** Triangles of every mesh under root. */
export function figureTriangleCount(root) {
  let n = 0;
  root.traverse((o) => {
    const g = o.geometry;
    if (o.isMesh && g) n += (g.index ? g.index.count : g.attributes.position.count) / 3;
  });
  return n;
}

export class FigureKit {
  constructor(THREE) {
    this.T = THREE;
    this.geos = new Map();   // shape name -> unit geometry (shared by every figure)
    this.mats = new Map();   // colour -> flat-shaded material (shared by every figure), plus the vertex-colour material
    this.baked = new Map();  // identity|joint -> merged vertex-coloured geometry (shared by figures of one identity)
    this.geometriesBuilt = 0;
    this.disposed = false;
    this.parts = null;       // while a merged figure is being built: joint group -> parts to bake
    const T = THREE;
    this.shapes = {
      sphereHi: () => new T.SphereGeometry(1, 20, 14),
      sphere: () => new T.SphereGeometry(1, 12, 8),
      sphereLo: () => new T.SphereGeometry(1, 8, 6),
      hairCap: () => new T.SphereGeometry(1, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.56),
      torso: () => new T.CylinderGeometry(1, 0.78, 1, 16, 3),      // wide shoulders, narrow waist
      skirt: () => new T.CylinderGeometry(0.9, 1.06, 1, 16, 1),    // jacket skirt, flares to the hem
      tube: () => new T.CylinderGeometry(1, 1, 1, 14, 1),
      box: () => new T.BoxGeometry(1, 1, 1),
      ring: () => new T.TorusGeometry(1, 0.1, 6, 14),
      blade: () => { const g = new T.CylinderGeometry(0.42, 1, 1, 4, 1); g.rotateY(Math.PI / 4); return g; },   // tie blade
    };
  }

  geo(name) {
    let g = this.geos.get(name);
    if (!g) { g = this.shapes[name](); g.userData.shared = true; this.geos.set(name, g); this.geometriesBuilt++; }
    return g;
  }

  mat(color) {
    let m = this.mats.get(color);
    if (!m) { m = new this.T.MeshLambertMaterial({ color, flatShading: true }); m.userData.shared = true; this.mats.set(color, m); }
    return m;
  }

  /** The one material of every merged figure: white, the colour comes from the vertices. */
  vertexMat() {
    let m = this.mats.get('vertex');
    if (!m) { m = new this.T.MeshLambertMaterial({ vertexColors: true, flatShading: true }); m.userData.shared = true; this.mats.set('vertex', m); }
    return m;
  }

  /** Mesh from a unit shape: shape name, colour, size (sx, sy, sz), position (x, y, z), optional rotation. */
  #mesh(parent, shape, color, s, p = [0, 0, 0], rot) {
    if (this.parts) {   // merged build: remember the part, bake it with its joint's other parts afterwards
      let list = this.parts.get(parent);
      if (!list) this.parts.set(parent, list = []);
      list.push({ shape, color, s, p, rot });
      return null;
    }
    const m = new this.T.Mesh(this.geo(shape), this.mat(color));
    m.scale.set(...s); m.position.set(...p);
    if (rot) m.rotation.set(...rot);
    m.castShadow = false; m.receiveShadow = false;
    parent.add(m);
    return m;
  }

  #group(parent, name, x = 0, y = 0, z = 0) {
    const g = new this.T.Group();
    g.name = name; g.position.set(x, y, z);
    parent.add(g);
    return g;
  }

  /** Merge a joint's parts into one vertex-coloured geometry (positions, normals and colours baked in the joint's space). */
  #bake(parts) {
    const T = this.T;
    let nv = 0, ni = 0;
    for (const part of parts) { const g = this.geo(part.shape); nv += g.attributes.position.count; ni += g.index.count; }
    const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), col = new Float32Array(nv * 3);
    const idx = nv < 65535 ? new Uint16Array(ni) : new Uint32Array(ni);
    const m4 = new T.Matrix4(), m3 = new T.Matrix3(), q = new T.Quaternion(), e = new T.Euler();
    const p = new T.Vector3(), sc = new T.Vector3(), v = new T.Vector3(), c = new T.Color();
    let vo = 0, io = 0;
    for (const part of parts) {
      const g = this.geo(part.shape), pa = g.attributes.position, na = g.attributes.normal;
      q.setFromEuler(part.rot ? e.set(part.rot[0], part.rot[1], part.rot[2]) : e.set(0, 0, 0));
      m4.compose(p.set(part.p[0], part.p[1], part.p[2]), q, sc.set(part.s[0], part.s[1], part.s[2]));
      m3.getNormalMatrix(m4);
      c.set(part.color);   // converted to the working colour space exactly like a material colour
      for (let i = 0; i < pa.count; i++) {
        v.fromBufferAttribute(pa, i).applyMatrix4(m4); pos[(vo + i) * 3] = v.x; pos[(vo + i) * 3 + 1] = v.y; pos[(vo + i) * 3 + 2] = v.z;
        v.fromBufferAttribute(na, i).applyMatrix3(m3).normalize(); nor[(vo + i) * 3] = v.x; nor[(vo + i) * 3 + 1] = v.y; nor[(vo + i) * 3 + 2] = v.z;
        col[(vo + i) * 3] = c.r; col[(vo + i) * 3 + 1] = c.g; col[(vo + i) * 3 + 2] = c.b;
      }
      for (let i = 0; i < g.index.count; i++) idx[io + i] = vo + g.index.getX(i);
      vo += pa.count; io += g.index.count;
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new T.BufferAttribute(nor, 3));
    geo.setAttribute('color', new T.BufferAttribute(col, 3));
    geo.setIndex(new T.BufferAttribute(idx, 1));
    geo.userData.shared = true;
    this.geometriesBuilt++;
    return geo;
  }

  /**
   * Build one figure for an entity (see operatives.identityFor). Reuses cached geometry and materials.
   * Throws after kit.dispose(). Options: merge (default true) bakes each joint's parts into one draw call.
   */
  create(entity, { merge = true } = {}) {
    if (this.disposed) throw new Error('FigureKit: create() after dispose()');
    const id = identityFor(entity);
    const { silhouette: sil, palette: pal } = id;
    const k = sil.height / 1.6, b = sil.build;
    const M = (...a) => this.#mesh(...a);
    this.parts = merge ? new Map() : null;
    const root = new this.T.Group();
    root.name = `operative:${id.key}`;
    root.userData.identity = id;
    const J = { root };

    // proportions (tile units, scaled by height)
    const shoe = 0.06 * k, shin = 0.34 * k, thigh = 0.36 * k, hipY = shoe + shin + thigh + 0.02 * k;
    const torsoH = 0.46 * k, halfW = sil.shoulder / 2, torsoR = halfW * 0.82, depth = 0.1 * b * k + 0.05;
    const neckH = 0.06 * k, headR = 0.115 * k, armR = 0.04 * b * k, legR = 0.058 * b * k;
    const upperArm = 0.27 * k, foreArm = 0.25 * k;
    const jl = sil.jacketLen * k;
    const d = { torsoH, torsoR, depth, headR, k, pal, jl, armR, halfW };

    // hips and pelvis (overlaps the torso above and the thighs below)
    J.hips = this.#group(root, 'hips', 0, hipY);
    M(J.hips, 'sphere', pal.trousers, [halfW * 0.8, 0.085 * k, depth + 0.015], [0, 0.0, 0]);

    // legs: hip -> knee -> ankle, hanging down; every segment overlaps the next so the joints read as continuous
    for (const [side, sx] of [['L', 1], ['R', -1]]) {
      const hip = J['hip' + side] = this.#group(J.hips, 'hip' + side, sx * halfW * 0.34, -0.02 * k);
      M(hip, 'sphere', pal.trousers, [legR * 1.08, thigh / 2 + 0.04 * k, legR * 1.08], [0, -thigh / 2 + 0.02 * k, 0]);
      const knee = J['knee' + side] = this.#group(hip, 'knee' + side, 0, -thigh);
      M(knee, 'sphere', pal.trousers, [legR * 0.98, legR * 0.98, legR * 0.98]);
      M(knee, 'sphere', pal.trousers, [legR * 0.88, shin / 2 + 0.04 * k, legR * 0.88], [0, -shin / 2 + 0.01 * k, 0]);
      const ankle = J['ankle' + side] = this.#group(knee, 'ankle' + side, 0, -shin);
      M(ankle, 'tube', pal.trousers, [legR * 0.8, 0.025 * k, legR * 0.8], [0, -0.01 * k, 0]);                         // trouser cuff
      M(ankle, 'sphere', pal.shoes, [legR * 1.05, shoe * 0.65, 0.115 * k], [0, -shoe * 0.35, 0.05 * k]);              // shoe upper
      M(ankle, 'box', PALETTE.ash, [legR * 1.7, 0.016 * k, 0.25 * k], [0, -shoe + 0.008 * k, 0.05 * k]);            // light sole line: outlines the feet on the floor
    }

    // spine: torso tapers from the shoulders to the waist, with a shoulder yoke and a jacket skirt with a hem
    J.spine = this.#group(J.hips, 'spine', 0, 0.04 * k);
    const sh = depth * 1.1, jr = torsoR * 1.07;
    M(J.spine, 'torso', pal.shirt, [torsoR, torsoH / 2, depth], [0, torsoH / 2, 0]);
    M(J.spine, 'torso', pal.jacket, [jr, torsoH / 2, sh], [0, torsoH / 2, 0]);                                         // jacket body
    M(J.spine, 'sphere', pal.jacket, [jr * 1.04, 0.075 * k, sh * 1.02], [0, torsoH - 0.045 * k, 0]);                   // shoulder yoke
    const skirtH = jl + 0.04 * k;
    M(J.spine, 'skirt', pal.jacket, [jr * 0.88, skirtH, sh * 0.9], [0, 0.03 * k - skirtH / 2, 0]);                     // jacket skirt
    M(J.spine, 'skirt', pal.band, [jr * 0.88 * 1.06 * (1 - 0.02), 0.022 * k, sh * 0.9 * 1.06], [0, -jl + 0.011 * k, 0]);   // hem band
    M(J.spine, 'box', pal.shirt, [0.075 * k, torsoH * 0.5, 0.01], [0, torsoH * 0.62, sh + 0.006]);                     // shirt front
    const lap = pal.jacket === PALETTE.black ? PALETTE.charcoal : PALETTE.black;
    for (const sx of [1, -1]) M(J.spine, 'box', lap, [0.05 * k, 0.24 * k, 0.014], [sx * 0.052 * k, torsoH * 0.66, sh + 0.004], [0, 0, -sx * 0.3]);   // lapels

    // neck, collar, head
    J.neck = this.#group(J.spine, 'neck', 0, torsoH);
    M(J.neck, 'tube', id.skin, [0.042 * k, neckH * 1.8, 0.042 * k], [0, neckH * 0.4, 0]);
    M(J.neck, 'tube', pal.jacket, [0.062 * k, 0.03 * k, 0.066 * k], [0, 0.0, 0]);                                       // collar
    J.head = this.#group(J.neck, 'head', 0, neckH);
    M(J.head, 'sphereHi', id.skin, [headR * 0.92, headR, headR], [0, headR * 0.85, 0]);
    this.#face(J.head, id, headR);
    this.#hair(J.head, sil, id, headR, pal);

    // arms: shoulder -> elbow -> wrist, hanging down, with sleeve cuffs and mitten hands
    for (const [side, sx] of [['L', 1], ['R', -1]]) {
      const shd = J['shoulder' + side] = this.#group(J.spine, 'shoulder' + side, sx * (jr + armR * 0.3), torsoH - 0.05 * k);
      M(shd, 'sphere', pal.jacket, [armR * 1.5, armR * 1.45, armR * 1.5]);
      M(shd, 'sphere', pal.jacket, [armR * 1.08, upperArm / 2 + 0.04 * k, armR * 1.08], [0, -upperArm / 2 + 0.02 * k, 0]);
      const el = J['elbow' + side] = this.#group(shd, 'elbow' + side, 0, -upperArm);
      M(el, 'sphere', pal.jacket, [armR * 1.0, armR * 1.0, armR * 1.0]);
      M(el, 'sphere', pal.jacket, [armR * 0.9, foreArm / 2 + 0.04 * k, armR * 0.9], [0, -foreArm / 2 + 0.01 * k, 0]);
      const wr = J['wrist' + side] = this.#group(el, 'wrist' + side, 0, -foreArm);
      M(wr, 'tube', pal.jacket, [armR * 0.98, 0.022 * k, armR * 0.98], [0, 0.0, 0]);                                    // cuff
      M(wr, 'sphere', id.skin, [armR * 0.8, armR * 1.4, armR * 0.62], [0, -armR * 1.0, 0.004]);                         // mitten
      M(wr, 'sphereLo', id.skin, [armR * 0.34, armR * 0.7, armR * 0.34], [sx * -armR * 0.6, -armR * 0.7, armR * 0.4]);   // thumb
    }

    this.#accessories(J, id, d);
    this.#props(J, id, d);
    J.hips.userData.restY = hipY;   // pose.js bobs the hips around this height

    if (this.parts) {
      const ck = IDENTITIES[id.key] === id ? id.key : geometryKey(id);   // staff and residents: by look, not by name
      const vm = this.vertexMat();
      for (const [group, parts] of this.parts) {
        const key = `${ck}|${group.name}`;
        let g = this.baked.get(key);
        if (!g) { g = this.#bake(parts); this.baked.set(key, g); }
        const mesh = new this.T.Mesh(g, vm);
        mesh.castShadow = false; mesh.receiveShadow = false;
        group.add(mesh);
      }
      this.parts = null;
    }

    return { root, joints: J, identity: id, height: sil.height, hipY, dispose: () => { root.removeFromParent(); } };
  }

  /**
   * A face that reads up close (HD-3D zooms in until a head fills a quarter of the screen): eye whites with pupils, brows,
   * a nose, a mouth and ears. The head is an ellipsoid (x 0.92 r, y r, z r) centred 0.85 r above the head joint; every part
   * is sunk into it so none floats or pokes out at an angle. Colours: the skin and hair of the identity, the palette's
   * silverLight (eye whites) and black (pupils), and a darker skin tone (or charcoal on the darkest skin) for the mouth.
   */
  #face(head, id, r) {
    const M = (...a) => this.#mesh(head, ...a);
    const white = PALETTE.silverLight, mouth = id.skin === SKIN[3] ? PALETTE.charcoal : SKIN[3];
    for (const sx of [1, -1]) {
      M('sphereLo', white, [r * 0.17, r * 0.12, r * 0.08], [sx * r * 0.36, r * 0.92, r * 0.9]);                              // eye white
      M('sphereLo', PALETTE.black, [r * 0.075, r * 0.085, r * 0.05], [sx * r * 0.37, r * 0.92, r * 0.965]);                   // pupil
      M('box', id.hair, [r * 0.3, r * 0.05, r * 0.05], [sx * r * 0.36, r * 1.13, r * 0.88], [0, 0, -sx * 0.14]);              // brow
      M('sphereLo', id.skin, [r * 0.17, r * 0.22, r * 0.12], [sx * r * 0.93, r * 0.84, -r * 0.02]);                           // ear
    }
    M('sphereLo', id.skin, [r * 0.1, r * 0.13, r * 0.12], [0, r * 0.76, r * 0.96]);                                         // nose
    M('box', mouth, [r * 0.3, r * 0.04, r * 0.05], [0, r * 0.52, r * 0.93]);                                                  // mouth
  }

  #hair(head, sil, id, r, pal) {
    const hc = id.hair, M = (...a) => this.#mesh(head, ...a);
    const cy = r * 0.85;
    const backHair = () => M('sphere', hc, [r * 1.0, r * 1.0, r * 0.55], [0, cy - r * 0.5, -r * 0.55]);
    if (sil.hat === 'fedora') {
      M('tube', PALETTE.black, [r * 1.85, 0.012, r * 1.85], [0, cy + r * 0.58, 0]);
      M('tube', PALETTE.black, [r * 0.98, r * 0.55, r * 0.98], [0, cy + r * 0.85, 0]);
      M('tube', pal.accent, [r * 1.0, r * 0.12, r * 1.0], [0, cy + r * 0.68, 0]);
      if (sil.hair === 'long') backHair();
      return;
    }
    if (sil.hat === 'beanie') {
      M('hairCap', pal.band, [r * 1.08, r * 1.1, r * 1.08], [0, cy, 0]);
      M('tube', pal.band, [r * 1.04, r * 0.12, r * 1.04], [0, cy + r * 0.32, 0]);
      return;
    }
    if (sil.hat === 'cap') {
      M('hairCap', pal.jacket, [r * 1.06, r * 1.08, r * 1.06], [0, cy, 0]);
      M('box', pal.jacket, [r * 1.3, 0.012, r * 0.9], [0, cy + r * 0.38, r * 1.05]);
      M('box', PALETTE.goldLight, [0.03, 0.02, 0.01], [0, cy + r * 0.62, r * 0.98]);                                  // cap badge
      return;
    }
    switch (sil.hair) {
      case 'bald': break;
      case 'crop': M('hairCap', hc, [r * 0.98, r * 1.0, r * 1.0], [0, cy + 0.004, -0.004]); break;
      case 'long':
        M('hairCap', hc, [r * 1.05, r * 1.06, r * 1.06], [0, cy + 0.004, -0.008]);
        backHair();
        break;
      case 'bun':
        M('hairCap', hc, [r * 1.04, r * 1.05, r * 1.05], [0, cy + 0.004, -0.008]);
        M('sphere', hc, [r * 0.4, r * 0.4, r * 0.4], [0, cy + r * 0.85, -r * 0.55]);
        break;
      default: M('hairCap', hc, [r * 1.04, r * 1.05, r * 1.05], [0, cy + 0.006, -0.008]);
    }
  }

  #accessories(J, id, d) {
    const { torsoH, torsoR, depth, headR, k, pal } = d;
    const sh = depth * 1.1;
    const has = (a) => id.accessories.includes(a);
    if (has('tie')) {
      this.#mesh(J.spine, 'sphereLo', pal.accent, [0.024 * k, 0.022 * k, 0.014 * k], [0, torsoH * 0.88, sh + 0.014]);                 // knot
      this.#mesh(J.spine, 'blade', pal.accent, [0.03 * k, torsoH * 0.46, 0.012], [0, torsoH * 0.62, sh + 0.014], [0.05, 0, 0]);     // tapered blade
      this.#mesh(J.spine, 'sphereLo', PALETTE.goldLight, [0.016 * k, 0.016 * k, 0.01], [0, torsoH * 0.66, sh + 0.024]);              // tie pin
    }
    if (has('scarf')) {
      this.#mesh(J.neck, 'tube', pal.accent, [0.075 * k, 0.05 * k, 0.08 * k], [0, 0.015 * k, 0]);
      this.#mesh(J.spine, 'blade', pal.accent, [0.045 * k, torsoH * 0.55, 0.018], [0.05 * k, torsoH * 0.62, sh + 0.014], [0, 0, 0.04]);
    }
    if (has('belt')) {
      this.#mesh(J.spine, 'torso', pal.band, [torsoR * 0.83, 0.022 * k, depth * 0.95], [0, 0.015 * k, 0]);
      this.#mesh(J.spine, 'box', pal.accent, [0.05 * k, 0.034 * k, 0.014], [0, 0.015 * k, depth * 0.95 + 0.012]);                    // buckle
    }
    if (has('pack')) {
      this.#mesh(J.spine, 'box', pal.band, [torsoR * 1.5, torsoH * 0.78, 0.13 * k], [0, torsoH * 0.5, -sh - 0.05 * k]);
      this.#mesh(J.spine, 'box', pal.jacket, [torsoR * 1.3, torsoH * 0.3, 0.05 * k], [0, torsoH * 0.35, -sh - 0.13 * k]);
    }
    if (has('glasses')) {
      for (const sx of [1, -1]) this.#mesh(J.head, 'ring', pal.accent, [0.03 * k, 0.03 * k, 0.03 * k], [sx * headR * 0.38, headR * 0.92, headR * 0.98]);
      this.#mesh(J.head, 'box', pal.accent, [headR * 0.3, 0.006, 0.006], [0, headR * 0.93, headR * 1.0]);
    }
    if (has('earpiece')) {
      this.#mesh(J.head, 'sphereLo', PALETTE.goldLight, [0.016 * k, 0.016 * k, 0.016 * k], [headR * 0.95, headR * 0.85, 0.005]);
      this.#mesh(J.head, 'box', PALETTE.silver, [0.006, 0.05 * k, 0.006], [headR * 0.94, headR * 0.6, 0.01]);   // wire to the collar
    }
    if (has('badge')) {
      this.#mesh(J.spine, 'box', PALETTE.goldLight, [0.034 * k, 0.026 * k, 0.012], [torsoR * 0.5, torsoH * 0.74, sh + 0.01]);        // chest badge
    }
  }

  #props(J, id, d) {
    const { k, armR, torsoH } = d;
    const pal = id.palette;
    // hand props live in their own group so pose.js can hide them (seated at the keyboard, playing); the paddle is always built, shown only while playing
    const held = J.wristL.userData.held = this.#group(J.wristL, 'held');
    const paddle = J.wristR.userData.paddle = this.#group(J.wristR, 'paddle');
    this.#paddle(paddle, pal, d);
    for (const p of id.props) {
      const hand = held;   // held in the left hand, hanging at the side
      switch (p) {
        case 'folder':
          this.#mesh(hand, 'box', pal.accent, [0.035 * k, 0.24 * k, 0.17 * k], [0, -armR * 2.2, 0.01]);
          this.#mesh(hand, 'box', PALETTE.charcoal, [0.04 * k, 0.2 * k, 0.14 * k], [0, -armR * 2.2, 0.01]);
          break;
        case 'tablet':
          this.#mesh(hand, 'box', PALETTE.charcoal, [0.03 * k, 0.26 * k, 0.2 * k], [0.005, -armR * 2.4, 0.02]);
          this.#mesh(hand, 'box', PALETTE.silver, [0.032 * k, 0.2 * k, 0.15 * k], [0.008, -armR * 2.4, 0.02]);
          this.#mesh(hand, 'box', pal.accent, [0.034 * k, 0.02 * k, 0.15 * k], [0.008, -armR * 2.4 - 0.13 * k, 0.02]);
          break;
        case 'laptop':
          this.#mesh(hand, 'box', PALETTE.silver, [0.045 * k, 0.24 * k, 0.32 * k], [0, -armR * 2.2, 0.02]);
          this.#mesh(hand, 'box', pal.accent, [0.048 * k, 0.05 * k, 0.07 * k], [0, -armR * 2.2, 0.02]);
          break;
        case 'case':
          this.#mesh(hand, 'box', PALETTE.charcoal, [0.06 * k, 0.15 * k, 0.24 * k], [0, -0.14 * k, 0]);
          this.#mesh(hand, 'box', pal.accent, [0.062 * k, 0.025 * k, 0.05 * k], [0, -0.1 * k, 0]);
          break;
        case 'device':   // long sweep wand with a gold head
          this.#mesh(hand, 'box', PALETTE.charcoal, [0.035 * k, 0.5 * k, 0.04 * k], [0, -armR * 3 - 0.1 * k, 0.03]);
          this.#mesh(hand, 'sphereLo', pal.accent, [0.045 * k, 0.045 * k, 0.045 * k], [0, -armR * 3 - 0.36 * k, 0.03]);
          break;
        case 'phone':
          this.#mesh(hand, 'box', PALETTE.charcoal, [0.02 * k, 0.1 * k, 0.055 * k], [0, -armR * 1.6, 0.03]);
          this.#mesh(hand, 'box', PALETTE.silver, [0.022 * k, 0.07 * k, 0.04 * k], [0.002, -armR * 1.6, 0.03]);
          this.#mesh(hand, 'box', pal.accent, [0.024 * k, 0.012 * k, 0.045 * k], [0.002, -armR * 1.6 + 0.05 * k, 0.03]);
          break;
        case 'binoculars': {   // hung on the chest by a strap
          const sp = J.spine, y = torsoH * 0.42, z = depth0(d) + 0.05 * k;
          for (const sx of [1, -1]) this.#mesh(sp, 'tube', PALETTE.black, [0.034 * k, 0.09 * k, 0.034 * k], [sx * 0.04 * k, y, z], [Math.PI / 2, 0, 0]);
          this.#mesh(sp, 'box', pal.accent, [0.04 * k, 0.025 * k, 0.05 * k], [0, y, z]);
          this.#mesh(sp, 'box', pal.accent, [0.014, torsoH * 0.5, 0.014], [0, torsoH * 0.72, z - 0.03 * k]);   // strap
          break;
        }
        default: break;
      }
    }
  }

  /** A pickleball paddle in the right hand: grip by the fist, charcoal rim, accent face, the face looking forward (+Z). */
  #paddle(g, pal, d) {
    const { k, armR } = d;
    this.#mesh(g, 'box', PALETTE.charcoal, [0.034 * k, 0.13 * k, 0.034 * k], [0, -armR * 1.6, 0.02]);
    this.#mesh(g, 'box', PALETTE.charcoal, [0.026 * k, 0.29 * k, 0.23 * k], [0, -armR * 1.6 - 0.2 * k, 0.02]);   // thin across x: with the forearm forward the face stands upright
    this.#mesh(g, 'box', pal.accent, [0.034 * k, 0.25 * k, 0.19 * k], [0, -armR * 1.6 - 0.2 * k, 0.02]);
  }

  /** Free every cached geometry and material, once (a second call does nothing). Call it after every figure.dispose(). */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const g of this.geos.values()) g.dispose();
    for (const g of this.baked.values()) g.dispose();
    for (const m of this.mats.values()) m.dispose();
    this.geos.clear(); this.baked.clear(); this.mats.clear();
  }
}

/** Cache key of a figure's baked geometry: only what changes the picture (not the codename or role, so two residents with one look share it). */
function geometryKey(id) {
  return JSON.stringify([id.silhouette, id.palette, id.skin, id.hair, id.props, id.accessories]);
}

function depth0(d) { return d.depth * 1.1; }
