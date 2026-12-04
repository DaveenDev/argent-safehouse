// Tactical Operations Room: its own small 3D scene. The Handler and the session's live operatives sit on an arc
// around a table and talk to the intel display above it: a tactical globe (graticule, land dots, radar sweep, one ping per
// operative, a speech waveform), or with ?orb=classic the original cyan holographic orb (wireframe sphere, rings, particles).
// Original design, all procedural: no models, no textures from files, no post-processing.
// All decisions (seats, speaker, titles) come from tactical-state.js; this file only draws them.
// Two looks behind one seam (enter's `detail`): 'standard' (2D and 3D views) seats pixel sprites, exactly as always; 'hd'
// (HD-3D) seats the low-poly operative figures of figure3d.js in a spy-palette room, decided by tactical-figures.js (pure).
// Budget: about 15 draw calls for the room (no chairs) + 1 per seated agent (about 21 with the Handler and 3 operatives);
// the globe display is 7 calls (graticule, land, radar, pings, glow, waveform, particles) against 5 for the classic orb.
// three.js is loaded lazily through render3d.js's loader and everything is disposed on exit.
import { loadThree, loadFigureModules } from './render3d.js';
import { drawBubble, drawNameTag, bubbleText, FONT, hash } from './render.js';
import { drawSeated } from './seated-sprite.js';
import { seniorTitle, duplicateAliases, seatPose, spriteSpot, billboardYaw, faceToward, SPRITE, SPRITE_HEAD_Y, SPRITE_HIT_HALF, agentRect, inRect, assignSeats, pickSpeaker, resolveFocus, emptyTableText, MAX_SEATS, SEAT_R, SEAT_Y, ORB_Y, PITCH0, CAM_AIM, CAM_DIST_MIN } from './tactical-state.js';
import { ChatLog, ReplyGate, clampText, wrapLines, layoutStacks } from './tactical-chat.js';
import { tickFor } from './tactical-inbox.js';
import { reducedMotion } from './motion.js';
import { ReportDirector, pendingIssues, idleReports, ownerCard, explainSentences } from './tactical-reports.js';
import { graticuleGeometry, landGeometry, radarGeometry, pingGeometry, placePings, pingLook, lineMaterial, pointMaterial, rgbOf } from './globe.js';

const TABLE_R = 3.4, TABLE_Y = 0.8;
const ORB_R = 0.62;
const PITCH_MIN = 0.5, PITCH_MAX = 1.15, YAW_MAX = 1.1;   // orbit limits (radians)
const TITLE_TOP = 120;   // top of the title frame on the 340 px high wall texture
const UI_SEL ='button, a, input, textarea, select, aside, form, dialog, .tac-hud, .tac-pop, .tac-detail, .tac-copy, .kanban';

/** Merge small indexed geometries (position/normal/uv) into one, so they draw in a single call. */
function mergeGeos(T, geos) {
  const g = new T.BufferGeometry();
  const a = { position: [], normal: [], uv: [] }, idx = [];
  let off = 0;
  for (const geo of geos) {
    for (const k of Object.keys(a)) for (const v of geo.attributes[k].array) a[k].push(v);
    for (const i of geo.index.array) idx.push(i + off);
    off += geo.attributes.position.count;
    geo.dispose();
  }
  g.setAttribute('position', new T.Float32BufferAttribute(a.position, 3));
  g.setAttribute('normal', new T.Float32BufferAttribute(a.normal, 3));
  g.setAttribute('uv', new T.Float32BufferAttribute(a.uv, 2));
  g.setIndex(idx);
  return g;
}
const WAVE_N = 96, PARTICLES = 140, GLOBE_PARTICLES = 40;
const GLOBE_R = 0.8, RADAR_R = 1.15, GLOBE_TILT = 0.41;   // all inside ORB_FOOT (1.35), also at the 1.12 speaking pulse
const CYAN = '#38e8ff', DEEP = '#06121c';
// Room colours of the sprite look (the 2D and 3D views): exactly the original. HD-3D takes tactical-figures.js HD_LOOK instead.
const STD_LOOK = Object.freeze({
  deep: DEEP, gridBg: DEEP, gridEdge: '#0f4156', gridLine: '#0a2a3a',
  wallBg: '#071823', wallRgb: '56,232,255', titleFill: '#061018', title: CYAN, titleFrame: CYAN, wallStrip: '#0d3140',
  tableBody: '#34414f', puck: '#16303f',
  top: '#6a4a35', grain: 'rgba(30,14,6,0.22)', sheenHi: 'rgba(255,230,200,0.2)',
});
// Centrepiece palette (orb, beam, emitter, table edge strip). rgb and friends are the same hue as main, in rgba() form.
// classic = the original cyan; globe = design.md --amber (#ffc857). The wall, floor and chairs keep their own colours.
const ORB_PAL = {
  classic: { main: CYAN, rgb: '56,232,255', light: '160,250,255', white: '190,252,255', beamHi: '120,245,255', ringHi: '200,255,255' },
  globe: { main: '#ffc857', rgb: '255,200,87', light: '255,236,180', white: '255,244,214', beamHi: '255,214,120', ringHi: '255,240,200' },
};


export class Tactical {
  /** `hud`: { root, title, select } DOM elements for the title line and the session switcher. */
  constructor(ops, stageEl, hud) {
    this.ops = ops; this.stageEl = stageEl; this.hud = hud;
    this.active = false;
    this.focus = null;               // session id on show
    this.lastDelegating = null;      // set by main.js: the Handler that delegated most recently
    this.following = false;          // true: the room shows the selected project's session and never re-picks one by itself (followProject)
    this.waitingFor = '';            // the followed project's name while its Handler has no session yet: the table says "waiting for <project>"
    this.onPin = null;               // called when the user picks a session by hand
    this.onUnpin = null;             // called when the shown session is gone and the room moved on by itself
    this.chat = new ChatLog();       // what everyone said (also feeds the transcript panel)
    this.replies = new ReplyGate();  // the Handler's answer to a boss message: armed on accept, spent by the next Stop (see onHandlerStop)
    this.kanban = null;              // main.js: missions and the deploy rules (who sits at the table)
    this.inbox = null;               // main.js: InboxTracker
    this.onPick = null;              // tactical-ui.js: a click on an agent or a chat card
    this.ui = null;                  // tactical-ui.js: transcript panel and composer
    this.issueSource = null;         // main.js: () => the issues of the Issues tray (IssueBook items); null: no issues known
    this.reports = new ReportDirector();   // who speaks: pending issue reports, the idle round, explanations (tactical-reports.js)
    this.reports.onStart = (s) => {       // a pending or explained report starts: the Transcript gets it complete, a screen reader hears one polite toast (never the typed lines)
      if (s.session) this.chat.addReport(s.session, { id: s.speakerId, name: s.name, title: s.title, kind: s.kind, text: s.text, at: s.at });
      const what = s.kind === 'explain' ? 'is explaining it' : 'has an open issue to report';
      this.ui?.say?.(`${s.name}${s.n != null ? `, issue #${s.n}` : ''}: ${what}. The full text is in the Transcript.`, 4200);
    };
    this.rep = null;                 // the director's view of this frame, drawn by #drawOverlay
    this.#onSelect = () => { this.setSession(hud.select.value); this.onPin?.(); };
  }

  #onSelect;

  /** True when the room shows figures (HD-3D); false for the pixel sprites. */
  get hd() { return this.detail === 'hd'; }

  /**
   * Build the scene. Throws if three.js or WebGL is unavailable: the caller shows the notice and stays in the office.
   * `detail` is the one seam between the two looks: 'standard' (the 2D and 3D views) seats pixel sprites, 'hd' (HD-3D) seats the
   * low-poly operative figures in the spy palette. If the figure code cannot load, the room falls back to sprites. `three` lets
   * a test hand in a stand-in module.
   */
  async enter(sessionId, { detail = 'standard', three = null } = {}) {
    const T = three ?? await loadThree();
    this.T = T;
    this.detail = 'standard'; this.M = null; this.F = null; this.kit = null;
    if (detail === 'hd') {
      try {
        [this.M, this.F] = await Promise.all([loadFigureModules(), import('./tactical-figures.js')]);
        this.detail = 'hd';
      } catch (err) {
        console.warn('Tactical Operations Room: figures unavailable, using sprites:', err);
        this.M = this.F = null;
      }
    }
    this.look = this.hd ? this.F.HD_LOOK : STD_LOOK;
    this.canvas = document.createElement('canvas');
    this.overlay = document.createElement('canvas');
    this.canvas.className = 'tac-canvas';
    this.overlay.className = 'tac-canvas tac-overlay';
    this.canvas.setAttribute('role', 'img'); this.canvas.setAttribute('aria-label', 'Tactical Operations Room');   // main.js keeps the text current
    this.overlay.setAttribute('aria-hidden', 'true');
    this.stageEl.append(this.canvas, this.overlay);
    try {
      this.#build();
    } catch (err) {
      this.#teardown();
      throw err;
    }
    this.octx = this.overlay.getContext('2d');
    this.focus = sessionId ?? null;
    this.seatMap = new Map();
    this.seatSig = null;
    this.inset = 0;
    this.agents = new Map();
    this.level = 0; this.phase = 0; this.lastT = null; this.sig = '';
    this.tableMembers = []; this.overflow = 0;
    this.cam = { yaw: 0, pitch: PITCH0 }; this.camGoal = { ...this.cam }; this.dist = 13;
    this.cardHits = []; this.agentHits = [];
    this.reports.reset(); this.rep = null;
    this.#bind();
    this.hud.select.addEventListener('change', this.#onSelect);
    this.hud.root.hidden = false;
    this.active = true;
    this.ui?.setActive(true);
    this.css = null;
    this.resize();
  }

  exit() {
    if (!this.active && !this.canvas) return;
    this.active = false;
    this.hud.select.removeEventListener('change', this.#onSelect);
    this.#unbind();
    this.hud.root.hidden = true;
    this.ui?.setActive(false);
    this.#teardown();
  }

  /** Another session picked by hand (the switcher, an external session): the room stops following a project. */
  setSession(id) { if (id !== this.focus) { this.focus = id; this.following = false; this.waitingFor = ''; this.#resetSeats(); } }

  /**
   * Follow the selected project: show its Handler's session (the Handler and its operatives only). A project whose Handler has no
   * session yet (`session` undefined) leaves the table empty, labelled "waiting for <project>". Never picks another session on its own.
   */
  followProject(session, project = '') {
    this.following = true;
    const next = session || null;
    this.waitingFor = next ? '' : String(project ?? '');
    if (next !== this.focus) { this.focus = next; this.#resetSeats(); }
  }

  /** Back to the room choosing its own session (no project selected). */
  unfollow() { this.following = false; this.waitingFor = ''; }

  // ───────────────────────── scene ─────────────────────────

  #build() {
    const T = this.T;
    this.owned = [];                                   // everything with a dispose()
    const own = (o) => { this.owned.push(o); return o; };
    const canvasTex = (w, h, draw, opts = {}) => {
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      draw(cv.getContext('2d'), w, h);
      const tex = own(new T.CanvasTexture(cv));
      tex.colorSpace = T.SRGBColorSpace;
      if (opts.repeat) { tex.wrapS = tex.wrapT = T.RepeatWrapping; tex.repeat.set(opts.repeat, opts.repeat); }
      return tex;
    };
    // ?orb=classic restores the original cyan orb; the default is the tactical globe in amber
    const classic = new URLSearchParams(globalThis.location?.search ?? '').get('orb') === 'classic';
    this.orbMode = classic ? 'classic' : 'globe';
    const pal = ORB_PAL[this.orbMode];
    const additive = (extra = {}) => own(new T.MeshBasicMaterial({
      color: pal.main, transparent: true, blending: T.AdditiveBlending, depthWrite: false, fog: false, ...extra,
    }));

    const r = new T.WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: 'low-power' });
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    const L = this.look;
    r.setClearColor(L.deep, 1);
    this.renderer = r;
    this.scene = new T.Scene();
    this.scene.fog = new T.Fog(L.deep, 14, 40);
    if (this.hd) this.#buildFigureRig();
    this.camera = new T.PerspectiveCamera(38, 1.6, 0.1, 90);
    this.aim = new T.Vector3(CAM_AIM.x, CAM_AIM.y, CAM_AIM.z);

    // floor: dark tech grid that fades into the fog
    const gridTex = canvasTex(256, 256, (g, w, h) => {
      g.fillStyle = L.gridBg; g.fillRect(0, 0, w, h);
      g.strokeStyle = L.gridEdge; g.lineWidth = 2; g.strokeRect(1, 1, w - 2, h - 2);
      g.strokeStyle = L.gridLine; g.lineWidth = 1;
      for (let i = 64; i < w; i += 64) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, h); g.moveTo(0, i); g.lineTo(w, i); g.stroke(); }
    }, { repeat: 22 });
    gridTex.anisotropy = Math.min(4, r.capabilities.getMaxAnisotropy());
    this.floor = this.#mesh(new T.PlaneGeometry(90, 90).rotateX(-Math.PI / 2), own(new T.MeshBasicMaterial({ map: gridTex })), own);

    // back wall: a glowing control-room panel (drawn once, seeded, no animation)
    const wallTex = canvasTex(1536, 340, (g, w, h) => {
      g.fillStyle = L.wallBg; g.fillRect(0, 0, w, h);
      let s = 7; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
      for (let i = 0; i < 46; i++) {
        const x = rnd() * w, y = 20 + rnd() * (h - 60), bw = 50 + rnd() * 150, bh = 14 + rnd() * 46;
        g.strokeStyle = `rgba(${L.wallRgb},${0.12 + rnd() * 0.25})`; g.strokeRect(x, y, bw, bh);
        if (rnd() < 0.5) { g.fillStyle = `rgba(${L.wallRgb},${0.05 + rnd() * 0.12})`; g.fillRect(x + 3, y + 3, (bw - 6) * rnd(), bh - 6); }
      }
      g.fillStyle = L.titleFill; g.fillRect(w / 2 - 330, TITLE_TOP, 660, 80);   // low on the wall: the HUD row at the top of the stage never covers it
      g.strokeStyle = L.titleFrame; g.lineWidth = 2; g.strokeRect(w / 2 - 330, TITLE_TOP, 660, 80);
      g.fillStyle = L.title; g.textAlign = 'center'; g.textBaseline = 'middle';
      let px = 40;                                              // shrink until the title fits inside its frame
      for (; px > 14; px -= 2) {
        g.font = `700 ${px}px ${FONT}`;
        if ('letterSpacing' in g) g.letterSpacing = `${Math.round(px / 8)}px`;
        if (g.measureText('TACTICAL OPERATIONS ROOM').width < 600) break;
      }
      g.fillText('TACTICAL OPERATIONS ROOM', w / 2, TITLE_TOP + 40);
      g.fillStyle = L.wallStrip; g.fillRect(0, h - 8, w, 8);
    });
    this.wall = this.#mesh(new T.PlaneGeometry(40, 9), own(new T.MeshBasicMaterial({ map: wallTex, fog: false })), own);
    this.wall.position.set(0, 4.5, -7.5);

    // conference table: a solid wooden top on a metal slab edge and a pedestal that stands on the floor, a soft contact
    // shadow, and chairs round it. Glow is an accent only: one thin cyan strip along the top edge and a small projector
    // puck in the middle that the orb hovers above.
    const prof = [[0, 0], [1.25, 0], [1.25, 0.07], [0.62, 0.2], [0.46, 0.38], [0.46, 0.46], [1.6, TABLE_Y - 0.3], [TABLE_R - 0.12, TABLE_Y - 0.3], [TABLE_R, TABLE_Y - 0.24], [TABLE_R, TABLE_Y], [0, TABLE_Y]]
      .map(([x, y]) => new T.Vector2(x, y));
    this.#mesh(new T.LatheGeometry(prof, 64), own(new T.MeshBasicMaterial({ color: L.tableBody, side: T.DoubleSide })), own);
    const shadowTex = canvasTex(128, 128, (g, w) => {
      const c = w / 2, gr = g.createRadialGradient(c, c, c * 0.45, c, c, c);
      gr.addColorStop(0, 'rgba(0,0,0,0.75)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr; g.fillRect(0, 0, w, w);
    });
    const shadow = this.#mesh(new T.CircleGeometry(TABLE_R * 1.25, 48).rotateX(-Math.PI / 2), own(new T.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false })), own);
    shadow.position.y = 0.01;
    const topTex = canvasTex(256, 256, (g, w) => {
      g.fillStyle = L.top; g.fillRect(0, 0, w, w);                  // sprites: dark wood; HD-3D: graphite. Clearly lighter than the floor
      g.strokeStyle = L.grain; g.lineWidth = 1;
      for (let i = 0; i < 46; i++) {                                // fine grain, all one way
        const y = (i / 46) * w + (hash(`g${i}`) % 7);
        g.beginPath(); g.moveTo(0, y); g.bezierCurveTo(w * 0.3, y + 4, w * 0.6, y - 4, w, y + 2); g.stroke();
      }
      const sheen = g.createRadialGradient(w * 0.4, w * 0.35, w * 0.05, w / 2, w / 2, w * 0.7);
      sheen.addColorStop(0, L.sheenHi); sheen.addColorStop(1, 'rgba(0,0,0,0.18)');
      g.fillStyle = sheen; g.fillRect(0, 0, w, w);
    });
    this.#mesh(new T.CircleGeometry(TABLE_R, 64).rotateX(-Math.PI / 2), own(new T.MeshBasicMaterial({ map: topTex })), own)
      .position.y = TABLE_Y + 0.004;
    this.edge = this.#mesh(new T.TorusGeometry(TABLE_R - 0.04, 0.03, 6, 96).rotateX(Math.PI / 2).translate(0, TABLE_Y + 0.012, 0), additive({ opacity: 0.9 }), own);
    // the projector puck the orb hovers above
    this.#mesh(new T.CylinderGeometry(0.5, 0.58, 0.1, 32).translate(0, TABLE_Y + 0.05, 0), own(new T.MeshBasicMaterial({ color: L.puck })), own);
    const emitTex = canvasTex(128, 128, (g, w) => {
      const c = w / 2;
      const gr = g.createRadialGradient(c, c, 0, c, c, c);
      gr.addColorStop(0, `rgba(${pal.white},0.95)`); gr.addColorStop(0.5, `rgba(${pal.rgb},0.5)`); gr.addColorStop(1, `rgba(${pal.rgb},0)`);
      g.fillStyle = gr; g.fillRect(0, 0, w, w);
      g.strokeStyle = `rgba(${pal.ringHi},0.9)`; g.lineWidth = 3; g.beginPath(); g.arc(c, c, c * 0.62, 0, Math.PI * 2); g.stroke();
      g.lineWidth = 1.5; g.beginPath(); g.arc(c, c, c * 0.38, 0, Math.PI * 2); g.stroke();
    });
    this.emitter = this.#mesh(new T.CircleGeometry(0.62, 48).rotateX(-Math.PI / 2), additive({ map: emitTex, opacity: 0.8 }), own);
    this.emitter.position.y = TABLE_Y + 0.115;
    const beamH = ORB_Y - 0.5 - TABLE_Y - 0.1;
    const beamTex = canvasTex(4, 64, (g, w, h) => {
      const gr = g.createLinearGradient(0, 0, 0, h);              // top of the canvas is the top of the cone
      gr.addColorStop(0, `rgba(${pal.rgb},0.05)`); gr.addColorStop(1, `rgba(${pal.beamHi},0.75)`);
      g.fillStyle = gr; g.fillRect(0, 0, w, h);
    });
    this.beam = this.#mesh(new T.CylinderGeometry(0.3, 0.45, beamH, 32, 1, true), additive({ map: beamTex, opacity: 0.5, side: T.DoubleSide }), own);
    this.beam.position.y = TABLE_Y + 0.1 + beamH / 2;

    // no chairs: the boss asked for them to go, they cut across the seated sprites (decisions.md 2026-11-18)

    // the orb (classic) or the tactical globe: same group, same speaking pulse, same waveform
    this.orb = new T.Group();
    this.orb.position.y = ORB_Y;
    this.scene.add(this.orb);
    const glowTex = canvasTex(128, 128, (g, w) => {
      const gr = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
      gr.addColorStop(0, `rgba(${pal.light},1)`); gr.addColorStop(0.25, `rgba(${pal.rgb},0.55)`); gr.addColorStop(1, `rgba(${pal.rgb},0)`);
      g.fillStyle = gr; g.fillRect(0, 0, w, w);
    });
    this.glow = new T.Sprite(own(new T.SpriteMaterial({ map: glowTex, color: '#ffffff', transparent: true, blending: T.AdditiveBlending, depthWrite: false, fog: false })));
    this.glowK = classic ? 1 : 0.5;                       // the globe's lines read better over a quieter glow
    const wavePos = new Float32Array(WAVE_N * 3);
    const waveGeo = own(new T.BufferGeometry());
    waveGeo.setAttribute('position', new T.BufferAttribute(wavePos, 3));
    this.wave = new T.LineLoop(waveGeo, own(new T.LineBasicMaterial({ color: pal.main, transparent: true, blending: T.AdditiveBlending, depthWrite: false, fog: false })));
    this.wave.frustumCulled = false;
    this.wave.position.y = -0.2;
    // particles drifting around the orb (fewer round the globe so they do not clutter it)
    const pn = classic ? PARTICLES : GLOBE_PARTICLES;
    this.pd = Array.from({ length: pn }, (_, i) => ({
      r: 1.0 + ((hash(`p${i}`) % 1000) / 1000) * 1.5, th: ((hash(`t${i}`) % 6283) / 1000),
      w: (0.15 + ((hash(`w${i}`) % 100) / 100) * 0.45) * (i % 2 ? 1 : -1), y: (((hash(`y${i}`) % 1000) / 1000) - 0.5) * 2.0, ph: (hash(`f${i}`) % 628) / 100,
    }));
    this.pPos = new Float32Array(pn * 3);
    const pGeo = own(new T.BufferGeometry());
    pGeo.setAttribute('position', new T.BufferAttribute(this.pPos, 3));
    this.points = new T.Points(pGeo, own(new T.PointsMaterial({ color: pal.main, size: 0.055, transparent: true, opacity: 0.85, blending: T.AdditiveBlending, depthWrite: false, fog: false })));
    this.points.frustumCulled = false;
    if (classic) {
      this.globe = null;
      this.wire = new T.Mesh(own(new T.IcosahedronGeometry(ORB_R, 2)), additive({ wireframe: true, opacity: 0.8 }));
      this.ring1 = new T.Mesh(own(mergeGeos(T, [
        new T.TorusGeometry(0.98, 0.014, 6, 96).rotateX(Math.PI / 2.4),
        new T.TorusGeometry(1.18, 0.009, 6, 96).rotateX(Math.PI / 2 + 0.5).rotateY(0.4),
      ])), additive({ opacity: 0.8 }));
      this.orb.add(this.wire, this.glow, this.ring1, this.wave, this.points);
    } else {
      this.#buildGlobe(canvasTex, own, pal);
      this.orb.add(this.glow, this.globe.root, this.globe.radar, this.wave, this.points);
    }
    this.#particles(0, 0);
    this.#wave(0, 0, 0);
  }

  /** The tactical globe: graticule + land dots + pings turn together on a tilted axis; the radar sweep turns on its own. */
  #buildGlobe(canvasTex, own, pal) {
    const T = this.T, rgb = rgbOf(pal.main);
    const dotTex = canvasTex(64, 64, (g, w) => {           // soft round dot, alpha only
      const gr = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
      gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.35, 'rgba(255,255,255,0.7)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(0, 0, w, w);
    });
    const lineMat = own(lineMaterial(T, { opacity: 0.7, back: 0.18 }));
    const landMat = own(pointMaterial(T, dotTex, { opacity: 0.9, back: 0.15 }));
    const pingMat = own(pointMaterial(T, dotTex, { opacity: 1, back: 0.25 }));
    const radarMat = own(lineMaterial(T, { opacity: 0.85, back: 1 }));
    const lines = new T.LineSegments(own(graticuleGeometry(T, GLOBE_R, rgb)), lineMat);
    const land = new T.Points(own(landGeometry(T, GLOBE_R * 1.002, rgb)), landMat);
    const pingGeo = own(pingGeometry(T, MAX_SEATS));
    const pings = new T.Points(pingGeo, pingMat);
    const radar = new T.Mesh(own(radarGeometry(T, RADAR_R, rgb)), radarMat);
    for (const o of [lines, land, pings, radar]) o.frustumCulled = false;
    const root = new T.Group(), spin = new T.Group();      // root: the axial tilt; spin: the slow rotation
    root.rotation.z = GLOBE_TILT;
    spin.add(lines, land, pings); root.add(spin);
    radar.rotation.y = 1.2;
    this.globe = { root, spin, radar, pingGeo, pingMat, landMat, rgb, ids: '' };
  }

  #mesh(geo, mat, own) { const m = new this.T.Mesh(own(geo), mat); this.scene.add(m); return m; }

  /**
   * HD-3D only: the figure kit (shared figure geometry and materials, freed once in #teardown) and the lights the figures need.
   * The room itself stays unlit basic materials, so the lights only shade the figures. Fill and rim follow the camera.
   */
  #buildFigureRig() {
    const T = this.T, L = this.F.HD_LIGHT;
    this.kit = new this.M.FigureKit(T);
    this.hemi = new T.HemisphereLight(L.sky, L.ground, L.hemiI);
    this.fill = new T.DirectionalLight(L.fill, L.fillI);
    this.rim = new T.DirectionalLight(L.rim, L.rimI);
    this.scene.add(this.hemi, this.fill, this.rim);
  }

  #aimLights() {
    const d = this.F.lightDirs(this.camera.position, this.aim);
    this.fill.position.set(d.fill[0] * 20, d.fill[1] * 20, d.fill[2] * 20);
    this.rim.position.set(d.rim[0] * 20, d.rim[1] * 20, d.rim[2] * 20);
  }

  #teardown() {
    this.scene?.traverse((o) => { if (o.isInstancedMesh) o.dispose(); });
    for (const a of this.agents?.values() ?? []) this.#freeAgent(a);
    // figures: they only detached above; the kit frees every shared figure geometry and material, exactly once
    this.kit?.dispose(); this.kit = null;
    for (const o of this.owned ?? []) o.dispose();
    this.spriteGeo?.dispose(); this.spriteGeo = null;
    this.owned = []; this.agents?.clear(); this.globe = null;
    this.hemi = this.fill = this.rim = null;
    this.renderer?.dispose();
    this.renderer?.forceContextLoss();
    this.renderer = null; this.scene = null;
    this.canvas?.remove(); this.overlay?.remove();
    this.canvas = this.overlay = this.octx = null;
  }

  stats() {
    const i = this.renderer?.info;
    return i ? { calls: i.render.calls, triangles: i.render.triangles, geometries: i.memory.geometries, textures: i.memory.textures } : {};
  }

  // ───────────────────────── sizing ─────────────────────────

  resize() {
    if (!this.active) return;
    const w = Math.max(1, this.stageEl.clientWidth), h = Math.max(1, this.stageEl.clientHeight);
    const d = Math.min(window.devicePixelRatio || 1, 1.5);
    this.css = { w, h }; this.dpr = d;
    this.renderer.setSize(w, h, false);
    if (this.globe) for (const m of [this.globe.pingMat, this.globe.landMat]) m.uniforms.uScale.value = h * d * 0.5;   // point size in pixels per world unit
    this.overlay.width = Math.round(w * d); this.overlay.height = Math.round(h * d);
    // the transcript panel (when open beside the table) takes some width: frame the table in what is left
    const inset = Math.min(this.ui?.inset?.() ?? 0, Math.round(w * 0.5));
    this.inset = inset;
    const eff = Math.max(0.2, (w - inset) / h);
    this.camera.aspect = w / h;
    // high enough that the orb never hides the Handler (the ray to its head clears the orb), and far enough that
    // the whole arc fits with headroom for the chat cards; the image sits a little low and left of the panel
    const dist = Math.max(CAM_DIST_MIN, 18.2 / eff);
    this.dist = dist;
    this.camera.setViewOffset(w, h, -inset / 2, -0.05 * h, w, h);       // transcript on the left: the view shifts right
    this.camera.updateProjectionMatrix();
    this.scene.fog.near = dist + 4; this.scene.fog.far = dist + 26;
    // keep the wall title inside the view: scale the wall with the visible width
    const visW = 2 * (dist + 7.5) * Math.tan((this.camera.fov * Math.PI) / 360) * (w / h);
    const k = Math.min(1, Math.max(0.45, visW / 40));
    this.wall.scale.setScalar(k); this.wall.position.y = 4.5 * k;
    this.#placeCamera(0, null);
  }

  /** Orbit around the table: eases toward the goal set by the right-drag. dt = null snaps. */
  #placeCamera(t, dt) {
    const k = dt == null || reducedMotion() ? 1 : 1 - Math.exp(-dt * 9);   // reduced motion: no easing
    this.cam.yaw += (this.camGoal.yaw - this.cam.yaw) * k;
    this.cam.pitch += (this.camGoal.pitch - this.cam.pitch) * k;
    const sway = reducedMotion() ? 0 : Math.sin(t * 0.12) * 0.03;
    const yaw = this.cam.yaw + sway, p = this.cam.pitch, d = this.dist;
    this.camera.position.set(this.aim.x + Math.sin(yaw) * Math.cos(p) * d, this.aim.y + Math.sin(p) * d, this.aim.z + Math.cos(yaw) * Math.cos(p) * d);
    this.camera.lookAt(this.aim);
  }

  // ───────────────────────── people ─────────────────────────

  #sessions() {
    return [...this.ops.sessions.values()].map((s) => ({ id: s.id, lastAt: s.lastAt, project: s.project, hasHandler: !!this.ops.ents.get(s.handler) }));
  }

  /** Make sure a session with a Handler is focused (called every frame and before sending). */
  ensureFocus() {
    if (this.following) return this.focus;       // a followed project keeps the table, even empty: no jump to another project
    const next = resolveFocus(this.focus, this.#sessions(), this.lastDelegating);
    if (next !== this.focus) { this.focus = next; this.#resetSeats(); this.onUnpin?.(); }
    return this.focus;
  }

  #resetSeats() { this.seatMap = new Map(); this.seatSig = null; }

  // ───────────────────────── camera orbit (hold right mouse) and picking ─────────────────────────

  resetView() { this.camGoal.yaw = 0; this.camGoal.pitch = PITCH0; }

  #bind() {
    const el = this.stageEl;
    let drag = null, moved = 0;
    this.#handlers = {
      contextmenu: (ev) => { if (!ev.target.closest('input, textarea')) ev.preventDefault(); },
      pointerdown: (ev) => {
        if (ev.button !== 2 || ev.target.closest(UI_SEL)) return;
        drag = { x: ev.clientX, y: ev.clientY, id: ev.pointerId }; moved = 0;
        try { el.setPointerCapture(ev.pointerId); } catch { /* fine */ }
        el.classList.add('orbiting'); ev.preventDefault();
      },
      pointerleave: () => { this.hover = null; },
      pointermove: (ev) => {
        if (!drag) { const b = el.getBoundingClientRect(); this.hover = ev.target.closest?.(UI_SEL) ? null : { x: ev.clientX - b.left, y: ev.clientY - b.top }; }
        if (!drag || ev.pointerId !== drag.id) return;
        const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
        drag.x = ev.clientX; drag.y = ev.clientY; moved += Math.abs(dx) + Math.abs(dy);
        const g = this.camGoal;
        g.yaw = Math.max(-YAW_MAX, Math.min(YAW_MAX, g.yaw - dx * 0.006));
        g.pitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, g.pitch + dy * 0.004));
      },
      pointerup: (ev) => { if (drag && ev.pointerId === drag.id) { drag = null; el.classList.remove('orbiting'); } },
      click: (ev) => {
        if (ev.button !== 0 || ev.target.closest(UI_SEL) || !this.active) return;
        const r = el.getBoundingClientRect();
        const x = ev.clientX - r.left, y = ev.clientY - r.top;
        const inb = (h) => x >= h.x0 && x <= h.x1 && y >= h.y0 && y <= h.y1;
        const card = [...this.cardHits].reverse().find(inb);
        if (card) return this.onPick?.({ type: 'card', id: card.id }, ev);
        const agent = this.agentHits.find(inb);
        if (agent) this.onPick?.({ type: 'agent', id: agent.id }, ev);
      },
    };
    for (const [k, f] of Object.entries(this.#handlers)) el.addEventListener(k, f);
    this.#key = (ev) => {
      if ((ev.key === '0' || ev.key === 'Home') && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.target.closest?.('input, textarea, select')) { this.resetView(); ev.preventDefault(); }
    };
    window.addEventListener('keydown', this.#key);
  }

  #unbind() {
    for (const [k, f] of Object.entries(this.#handlers ?? {})) this.stageEl.removeEventListener(k, f);
    if (this.#key) window.removeEventListener('keydown', this.#key);
    this.stageEl.classList.remove('orbiting');
    this.#handlers = null; this.#key = null;
  }

  #handlers = null;
  #key = null;

  /** Name, title and bubble of one seat, in the shape the chat and composer modules use. */
  #info(e) {
    const handler = e.kind === 'handler';
    return { id: e.id, kind: e.kind, type: e.type, bubble: e.bubble, name: handler ? 'Handler' : e.name,
      title: handler ? (this.ops.sessions.get(e.session)?.project ?? 'Handler') : seniorTitle(e.type) };
  }

  /** Who is at the table right now (Handler first), as chat/composer infos. */
  table() { return this.tableMembers.map((e) => this.#info(e)); }

  /** The boss's own message: local only, shown from the "You" marker, never posted to the Wire. */
  addYou(text) { return this.focus ? this.chat.addYou(this.focus, text, Date.now()) : null; }

  /**
   * A boss message to this session's Handler was accepted. `via` is the Wire's inbox_delivered `via` ('Stop': a Stop-block
   * delivery, the reply is the Stop that follows it; 'UserPromptSubmit': the turn starting now); no `via` is the console route:
   * armed live when the Handler is idle, else it waits for the next prompt, so a turn already running never answers it.
   */
  armReply(session, via, now = Date.now()) {
    const busy = this.ops.ents.get(this.ops.sessions.get(session)?.handler)?.state === 'working';
    this.replies.arm(session, now, via === 'Stop' ? 'block' : via ? 'live' : busy ? 'prompt' : 'live');
  }

  /** A live UserPromptSubmit of a Handler (no agent field): a message armed while it was busy is now the running turn. */
  onHandlerPrompt(ev) { if (ev?.event === 'UserPromptSubmit' && !ev.agent) this.replies.prompt(ev.session); }

  /**
   * A live Stop event of a Handler (no agent field, `report` = its masked, capped last message, `hookActive` after a Stop-block).
   * Every Handler Stop is offered to the gate; only an armed, right Stop with text enters the Transcript, once, as the Handler's
   * reply (a text-less one just spends the arm). Never drawn as a bubble or a ticker line.
   */
  onHandlerStop(ev) {
    if (ev?.event !== 'Stop' || ev.agent) return false;
    if (!this.replies.take(ev.session, ev.at, ev.hookActive === true)) return false;
    if (typeof ev.report !== 'string' || !ev.report) return false;
    const h = this.ops.ents.get(this.ops.sessions.get(ev.session)?.handler);
    this.chat.addReport(ev.session, { id: h?.id ?? 'handler', name: 'Handler', title: this.ops.sessions.get(ev.session)?.project ?? 'Handler', kind: 'reply', text: ev.report, at: ev.at });
    return true;
  }

  /** The boss did something (sent a message, used a quick action): the idle report stops and the room goes quiet for a while. */
  bossAction(reason, now = Date.now()) { this.reports.interrupt(reason, now); }

  /**
   * Explain one issue of the Issues tray right now: its owner (the Handler when the owner is not at the table) says it in the
   * reporting bubble. Built locally from the issue's own text, no model call.
   */
  explainIssue(issue, now = Date.now()) {
    const cards = this.kanban ? this.kanban.forSession(issue.session ?? this.focus) : [];
    const card = ownerCard(issue, cards);
    this.reports.explain({ key: issue.key, n: issue.n, session: issue.session ?? this.focus, ownerId: card?.id ?? null, sentences: explainSentences(issue, card) }, now);
  }                                    // the toast comes from reports.onStart, naming the speaker the director really picked

  /** What the director needs each frame: the table, the open issues and the finished missions of the shown session. */
  #reportData(members) {
    const cards = this.kanban && this.focus ? this.kanban.forSession(this.focus) : [];
    const items = this.focus ? (this.issueSource?.() ?? []) : [];
    return {
      session: this.focus,
      members: members.map((e) => ({ id: e.id, key: e.kind === 'handler' ? 'handler' : String(e.type ?? '').toLowerCase(), name: e.kind === 'handler' ? 'Handler' : e.name, title: this.#info(e).title, kind: e.kind })),
      pending: pendingIssues(items, cards, this.focus),
      idle: idleReports(cards),
    };
  }

  /** The Handler first, then the session's live operatives. */
  #members() {
    const s = this.ops.sessions.get(this.focus);
    if (!s) return [];
    const h = this.ops.ents.get(s.handler);
    if (!h || h.leaving) return [];
    const ops = this.kanban ? this.kanban.seated(this.focus) : s.ops.map((id) => this.ops.ents.get(id)).filter((e) => e && !e.leaving);
    return [h, ...ops];
  }

  #syncHud(list) {
    const sig = list.map((s) => `${s.id}|${s.project}`).join(',') + `#${this.focus}#${this.waitingFor}`;
    if (sig === this.sig) return;
    this.sig = sig;
    const sel = this.hud.select;
    sel.replaceChildren(...list.map((s) => {
      const o = document.createElement('option');
      o.value = s.id; o.textContent = `${s.project ?? 'unknown project'} · ${String(s.id).replace(/^demo:\w+:/, 'demo ').slice(-10)}`;
      return o;
    }));
    sel.value = this.focus ?? '';
    sel.hidden = list.length < 2;                     // one session: nothing to switch
    const cur = list.find((s) => s.id === this.focus);
    this.hud.title.textContent = cur ? `TACTICAL OPS ROOM · ${cur.project ?? 'unknown project'}` : this.waitingFor ? `TACTICAL OPS ROOM · ${this.waitingFor}` : 'TACTICAL OPS ROOM';
  }

  // The seam between the two looks: #addAgent, #placeAgent and #freeAgent each branch once on this.hd. Everything else (seat
  // assignment, name tags, hit rectangles, bubbles, pings) reads the same fields of an agent: pose {x, z}, slot, e, headY, footY.

  /** A new seat holder: a pixel-sprite plane (standard) or a low-poly figure from the kit (HD-3D). */
  #addAgent(e) {
    const T = this.T;
    if (this.hd) {
      const figure = this.kit.create(e);
      figure.root.scale.setScalar(this.F.FIG_SCALE);
      this.scene.add(figure.root);
      return { figure, phase: (hash(e.id) % 628) / 100, applied: null };
    }
    const cv = document.createElement('canvas'); cv.width = SPRITE.w; cv.height = SPRITE.h;
    const tex = new T.CanvasTexture(cv);
    tex.magFilter = T.NearestFilter; tex.minFilter = T.NearestFilter; tex.colorSpace = T.SRGBColorSpace; tex.generateMipmaps = false;
    // an upright plane: it only turns about the vertical axis (billboardYaw), so it never tips back through the chair
    const sprite = new T.Mesh(this.spriteGeo, new T.MeshBasicMaterial({ map: tex, alphaTest: 0.5, side: T.DoubleSide, fog: false }));
    this.scene.add(sprite);
    return { sprite, tex, ctx: cv.getContext('2d') };
  }

  /** Put one agent on its seat, turned and posed for this frame. Sets a.pose {x, z}, a.headY and a.footY for the overlay. */
  #placeAgent(a, e, slot, t) {
    if (this.hd) {
      const F = this.F, spot = F.figureSpot(slot), h = a.figure.height;
      a.pose = { x: spot.x, z: spot.z };
      a.headY = F.seatedHeadY(h); a.footY = SEAT_Y;
      a.figure.root.position.set(spot.x, F.seatedRootY(h), spot.z);
      a.figure.root.rotation.y = F.figureYaw(slot);      // looks at the table centre: a real 3D figure, no billboard
      const pose = F.tablePose(e, a.speaking, reducedMotion());   // a shared frozen pose; a static one is written once
      if (pose.animated || pose !== a.applied) { this.M.applyPose(a.figure.joints, pose, t, a.phase); a.applied = pose; }
      return;
    }
    const spot = spriteSpot(slot, SEAT_R);
    const cp = this.camera.position;
    const face = faceToward(spot.x, spot.z, cp.x, cp.z);
    a.pose = { ...seatPose(slot, SEAT_R), x: spot.x, z: spot.z, face };
    a.headY = SPRITE_HEAD_Y; a.footY = SEAT_Y;
    a.sprite.position.set(spot.x, SEAT_Y, spot.z);
    a.sprite.rotation.y = billboardYaw(spot.x, spot.z, cp.x, cp.z);
    a.ctx.clearRect(0, 0, SPRITE.w, SPRITE.h);
    drawSeated(a.ctx, e, face, t);
    a.tex.needsUpdate = true;
  }

  /** Detach and free one agent's own things. Figures only detach: their geometry and materials belong to the kit (freed once, in #teardown). */
  #freeAgent(a) {
    if (a.figure) { a.figure.dispose(); return; }
    this.scene?.remove(a.sprite); a.tex.dispose(); a.sprite.material.dispose();
  }

  #syncAgents(members, speakerId, t) {
    const T = this.T;
    if (!this.hd && !this.spriteGeo) {   // one shared quad, its origin at the seat so the feet row sits on SEAT_Y
      this.spriteGeo = new T.PlaneGeometry(SPRITE.w * SPRITE.px, SPRITE.h * SPRITE.px).translate(0, (SPRITE.feet - SPRITE.h / 2) * SPRITE.px, 0);
    }
    const live = new Set(members.map((e) => e.id));
    for (const [id, a] of this.agents) {
      if (!live.has(id)) { this.#freeAgent(a); this.agents.delete(id); }
    }
    const { seats, overflow } = assignSeats(this.seatMap, members.map((e) => ({ id: e.id, kind: e.kind })));
    this.seatMap = seats; this.overflow = overflow;
    this.seatSig = [...seats].map(([id, s]) => `${id}:${s}`).join(',');
    for (const e of members) {
      const slot = seats.get(e.id);
      if (slot == null) continue;
      let a = this.agents.get(e.id);
      if (!a) { a = this.#addAgent(e); this.agents.set(e.id, a); }
      a.slot = slot; a.e = e;
      a.speaking = e.id === speakerId;
      this.#placeAgent(a, e, slot, t);
    }
  }

  // ───────────────────────── the orb ─────────────────────────

  #particles(t, speed) {
    const P = this.pd, out = this.pPos;
    for (let i = 0; i < P.length; i++) {
      const p = P[i];
      p.th += p.w * speed;
      out[i * 3] = Math.cos(p.th) * p.r;
      out[i * 3 + 1] = p.y + Math.sin(t * 0.7 + p.ph) * 0.12;
      out[i * 3 + 2] = Math.sin(p.th) * p.r;
    }
    this.points.geometry.attributes.position.needsUpdate = true;
  }

  #wave(t, level, still) {
    const pos = this.wave.geometry.attributes.position.array;
    const amp = 0.02 + 0.22 * level, ph = still ? 0 : t * 5;
    for (let i = 0; i < WAVE_N; i++) {
      const a = (i / WAVE_N) * Math.PI * 2;
      const r = 1.45 + amp * (Math.sin(a * 5 + ph) + 0.6 * Math.sin(a * 9 - ph * 1.3) + 0.4 * Math.sin(a * 17 + ph * 2));
      pos[i * 3] = Math.cos(a) * r; pos[i * 3 + 1] = 0; pos[i * 3 + 2] = Math.sin(a) * r;
    }
    this.wave.geometry.attributes.position.needsUpdate = true;
  }

  /** Globe only: one ping per seated operative (not the Handler); soft pulse while working, steady once reported, bright for the speaker. */
  #pings(t, speakerId, still) {
    const g = this.globe;
    const list = [...this.agents.values()].filter((a) => a.e && a.e.kind !== 'handler' && a.slot != null).sort((x, y) => x.slot - y.slot).slice(0, MAX_SEATS);
    const sig = list.map((a) => a.e.id).join('|');
    if (sig !== g.ids) { g.ids = sig; placePings(g.pingGeo, list.map((a) => a.e.id), GLOBE_R * 1.015); }
    const col = g.pingGeo.attributes.aCol.array, size = g.pingGeo.attributes.aSize.array, [r, gr, b] = g.rgb;
    list.forEach((a, i) => {
      const state = a.e.id === speakerId ? 'speaking' : this.kanban?.get(a.e.id)?.status === 'reported' ? 'reported' : 'working';
      const k = pingLook(state, t, (hash(a.e.id) % 628) / 100, still);
      const h = 2 * i, c = h + 1;
      col[h * 3] = r * k.halo; col[h * 3 + 1] = gr * k.halo; col[h * 3 + 2] = b * k.halo;
      col[c * 3] = Math.min(1, r * 0.4 + k.core * 0.6); col[c * 3 + 1] = Math.min(1, gr * 0.4 + k.core * 0.6); col[c * 3 + 2] = Math.min(1, b * 0.4 + k.core * 0.6);   // core runs toward white
      size[h] = k.haloSize; size[c] = k.coreSize;
    });
    g.pingGeo.attributes.aCol.needsUpdate = true; g.pingGeo.attributes.aSize.needsUpdate = true;
  }

  #animateOrb(t, dt, speaking, speakerId) {
    const calm = reducedMotion();
    this.level += ((speaking ? 1 : 0) - this.level) * Math.min(1, dt * (calm ? 20 : 7));
    const lv = this.level;
    const pulse = calm ? 1 : Math.max(0, 0.5 + 0.5 * Math.sin(t * 9) * Math.sin(t * 3.1 + 1));
    const hum = calm ? 0 : Math.sin(t * 1.6);
    this.orb.scale.setScalar(1 + 0.025 * hum + 0.12 * lv * pulse);
    const g = this.globe;
    if (g) {
      g.pingMat.uniforms.uOpacity.value = 0.85 + 0.15 * lv;
      g.landMat.uniforms.uOpacity.value = 0.7 + 0.3 * lv;
      g.radar.material.uniforms.uOpacity.value = 0.6 + 0.3 * lv;
      g.spin.children[0].material.uniforms.uOpacity.value = 0.55 + 0.35 * lv;      // graticule
      this.#pings(t, speakerId, calm);
    } else {
      this.wire.material.opacity = 0.5 + 0.45 * lv;
      this.ring1.material.opacity = 0.5 + 0.45 * lv;
    }
    this.glow.material.opacity = (0.35 + 0.55 * lv) * this.glowK;
    this.glow.scale.setScalar(2.6 + 0.7 * lv * (calm ? 1 : 0.6 + 0.4 * pulse));
    this.emitter.material.opacity = 0.55 + 0.4 * lv;
    this.beam.material.opacity = 0.32 + 0.4 * lv;
    this.edge.material.opacity = 0.65 + 0.3 * lv;
    this.wave.material.opacity = 0.2 + 0.75 * lv;
    this.points.material.opacity = 0.55 + 0.4 * lv;
    if (calm) { this.#wave(0, lv, true); return; }   // still image: only brightness changes
    const spin = dt * (0.25 + 1.4 * lv);
    if (g) {
      g.spin.rotation.y += dt * (0.12 + 0.3 * lv);        // slow turn of the world
      g.radar.rotation.y -= dt * (0.7 + 0.5 * lv);        // one sweep about every 9 s
    } else {
      this.wire.rotation.y += spin; this.wire.rotation.x += spin * 0.3;
      this.ring1.rotation.z += spin * 1.2; this.ring1.rotation.y += spin * 0.3;
    }
    this.#wave(t, lv, false);
    this.#particles(t, dt * (1 + 2.5 * lv) * 3);
  }

  // ───────────────────────── frame ─────────────────────────

  frame(now, t) {
    if (!this.active) return;
    if (!this.css) this.resize();
    const dt = Math.min(0.1, t - (this.lastT ?? t));
    this.lastT = t;

    const sessions = this.#sessions();
    this.ensureFocus();                                      // gone, never set or Handler-less: follow the most relevant session
    this.#syncHud(sessions);

    const members = this.#members();
    this.tableMembers = members;
    // the Transcript is not fed from the Wire ticker: only spoken reports, answers and the boss's own lines (ChatLog.addReport / addYou)
    // who speaks: the boss's own line for a few seconds, else whoever the ReportDirector has on stage (no more wire-line bubbles)
    this.reports.setLayout({ cols: this.css.w < 640 ? 20 : 30, reduced: reducedMotion() });
    this.reports.sync(this.#reportData(members), now);
    this.rep = this.reports.tick(now);
    const youAt = this.focus ? (this.chat.recent(this.focus, 'you', 1, now, Infinity)[0]?.at ?? 0) : 0;
    const you = pickSpeaker([{ id: 'you', at: youAt }], now);
    const speaker = you.speaking ? you : { id: this.rep.speakerId, speaking: !this.rep.done, text: '' };
    this.#placeCamera(t, dt);                                // first: the sprites turn towards the camera's position
    if (this.hd) this.#aimLights();                          // the figures' fill and rim lights follow the camera
    this.#syncAgents(members, speaker.id, t);
    this.#animateOrb(t, dt, speaker.speaking, speaker.id);
    this.renderer.render(this.scene, this.camera);
    this.#drawOverlay(speaker, t, now);
    this.ui?.update(now);
  }

  #project(x, y, z) {
    const v = new this.T.Vector3(x, y, z).project(this.camera);
    return { x: ((v.x + 1) / 2) * this.css.w, y: ((1 - v.y) / 2) * this.css.h };
  }

  /** Holo-glass chat card (canvas: no blur available, so a gradient, a gloss line and a glow stand in for it). */
  #card(c, x, bottom, w, h, lines, lh, alpha, hot, tick = '') {
    const top = bottom - h, left = x - w / 2;
    c.save();
    c.globalAlpha = alpha;
    const g = c.createLinearGradient(0, top, 0, bottom);
    g.addColorStop(0, hot ? 'rgba(60,120,170,0.78)' : 'rgba(30,86,116,0.6)'); g.addColorStop(1, 'rgba(8,26,42,0.78)');
    if (hot || alpha >= 1) { c.shadowColor = hot ? '#a06bff' : '#38e8ff'; c.shadowBlur = hot ? 14 : 6; }
    c.fillStyle = g;
    c.beginPath(); c.roundRect(left, top, w, h, 6); c.fill();
    c.shadowBlur = 0;
    c.strokeStyle = hot ? 'rgba(170,245,255,0.95)' : 'rgba(56,232,255,0.45)'; c.lineWidth = 1; c.stroke();
    c.strokeStyle = 'rgba(255,255,255,0.2)';
    c.beginPath(); c.moveTo(left + 7, top + 1.5); c.lineTo(left + w - 7, top + 1.5); c.stroke();
    c.fillStyle = hot ? '#f2ffff' : '#c8f4ff'; c.textAlign = 'left';
    lines.forEach((ln, i) => c.fillText(ln, left + 7, top + 4 + lh * (i + 0.5)));
    if (tick) { c.textAlign = 'right'; c.fillStyle = tick === '✓✓' ? '#7dffb4' : '#9eeaff'; c.fillText(tick, left + w - 5, bottom - lh * 0.5 - 2); }
    c.restore();
  }

  /**
   * The reporting bubble (text through fillText only): `view` is ReportDirector.tick(). Its rows are fixed (rows lines high); each
   * revealed line has its own alpha (newest at the bottom, older lines dim toward the top) and the whole bubble fades out at the end.
   */
  #reportCard(c, x, bottom, w, h, view, lh, hot) {
    const top = bottom - h, left = x - w / 2;
    c.save();
    c.globalAlpha = view.alpha;
    const g = c.createLinearGradient(0, top, 0, bottom);
    g.addColorStop(0, hot ? 'rgba(60,120,170,0.78)' : 'rgba(30,86,116,0.6)'); g.addColorStop(1, 'rgba(8,26,42,0.78)');
    c.shadowColor = '#38e8ff'; c.shadowBlur = view.kind === 'idle' ? 0 : 8;
    c.fillStyle = g;
    c.beginPath(); c.roundRect(left, top, w, h, 6); c.fill();
    c.shadowBlur = 0;
    c.strokeStyle = view.kind === 'idle' ? 'rgba(56,232,255,0.35)' : 'rgba(170,245,255,0.9)'; c.lineWidth = 1; c.stroke();
    c.fillStyle = '#e4fbff'; c.textAlign = 'left';
    for (const ln of view.lines) {
      c.globalAlpha = view.alpha * ln.alpha;
      c.fillText(ln.text, left + 7, top + 4 + lh * (ln.slot + 0.5));
    }
    c.restore();
  }

  /** The last 3 messages of one author as cards, newest at the bottom. */
  #stack(msgs, cols, cw, lh) {
    const cards = msgs.map((m, i) => {
      const rank = msgs.length - 1 - i;                          // 0 = newest
      const lines = wrapLines(clampText(`${m.icon ? m.icon + ' ' : ''}${m.text}`), cols, rank === 0 ? 4 : 2);
      return { m, rank, lines, w: Math.max(...lines.map((l) => l.length), 4) * cw + 14 + (m.delivery ? 3 * cw : 0), h: lines.length * lh + 8 };
    });
    return { cards, w: Math.max(...cards.map((k) => k.w)), h: cards.reduce((n, k) => n + k.h, 0) + 3 * (cards.length - 1) };
  }

  #drawOverlay(speaker, t, now) {
    const c = this.octx, d = this.dpr, { w, h } = this.css;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.overlay.width, this.overlay.height);
    c.setTransform(d, 0, 0, d, 0, 0);
    const fs = Math.max(9, Math.min(13, Math.round(h / 52)));
    c.font = `600 ${fs}px ${FONT}`;
    c.textAlign = 'center'; c.textBaseline = 'middle';

    const orb = this.#project(0, ORB_Y - 1.0, 0);
    c.fillStyle = `rgba(${ORB_PAL[this.orbMode].rgb},${0.55 + 0.3 * this.level})`;
    c.fillText('A R G E N T  ·  A I', orb.x, orb.y);

    if (!this.tableMembers.length) {
      c.fillStyle = '#8d939c';
      c.fillText(emptyTableText(this.waitingFor), w / 2, h * 0.8);
    }

    // name tags and the base of each stack of chat cards (far seats first, so nearer tags land on top)
    const bfs = Math.max(9, fs - 1), lh = bfs * 1.28, cols = w < 640 ? 20 : 30;
    c.font = `500 ${bfs}px ${FONT}`;
    const cw = c.measureText('M').width;
    const items = [];
    this.agentHits = [];                                          // filled below; the chat-card hits are reset further down
    const list = [...this.agents.entries()].sort((a, b) => a[1].pose.z - b[1].pose.z);
    const aliases = duplicateAliases(this.tableMembers);
    for (const [id, a] of list) {
      const e = a.e;
      const head = this.#project(a.pose.x, a.headY + 0.1, a.pose.z);
      const handler = e.kind === 'handler';
      const reported = this.kanban?.get(e.id)?.status === 'reported';
      const title = (handler ? (this.ops.sessions.get(e.session)?.project ?? '') : seniorTitle(e.type)) + (reported ? ' · reported back' : '');
      // name only by default; the role/status line shows for the speaker and the agent under the pointer.
      // Neighbours alternate between two label heights so close seats never collide.
      const foot = this.#project(a.pose.x, a.footY, a.pose.z);
      const half = Math.abs(this.#project(a.pose.x + SPRITE_HIT_HALF, a.footY, a.pose.z).x - foot.x);   // the same width for sprites and figures
      const rect = agentRect(head, foot, half, fs);
      const hov = inRect(this.hover, rect);
      let y = head.y - fs * 0.6 - (a.slot % 2 ? fs * (aliases.size ? 2.8 : 1.5) : 0);
      if (title && (id === speaker.id || hov)) { c.font = `500 ${fs - 2}px ${FONT}`; drawNameTag(c, head.x, y, title, fs - 2, false); y -= fs * 1.4; }
      const alias = aliases.get(id);                              // same codename as another seat: a random name under the codename
      if (alias) { c.font = `500 ${fs - 2}px ${FONT}`; drawNameTag(c, head.x, y, alias, fs - 2, false); y -= fs * 1.4; }
      c.font = `700 ${fs}px ${FONT}`;
      drawNameTag(c, head.x, y, handler ? 'Handler' : e.name, fs, handler);
      items.push({ id, x: head.x, base: y - fs * 0.9, line: head.y });
      this.agentHits.push({ id, ...rect });
    }
    // the boss's marker at the near edge of the table
    const you = this.#project(0, TABLE_Y + 0.05, TABLE_R + 0.75);
    c.font = `700 ${fs}px ${FONT}`;
    c.fillStyle = 'rgba(40,20,80,0.7)'; c.beginPath(); c.roundRect(you.x - fs * 1.9, you.y - fs * 0.8, fs * 3.8, fs * 1.6, fs * 0.8); c.fill();
    c.strokeStyle = speaker.id === 'you' ? '#c7a8ff' : 'rgba(160,107,255,0.7)'; c.lineWidth = 1; c.stroke();
    c.fillStyle = '#e6d8ff'; c.fillText('YOU', you.x, you.y + 0.5);
    items.push({ id: 'you', x: you.x, base: you.y - fs * 1.2, line: you.y });

    c.font = `500 ${bfs}px ${FONT}`;
    c.textBaseline = 'middle';
    const stacks = [];
    const lo = this.inset ?? 0;                                  // the part of the stage not under the transcript (left)
    this.cardHits = [];
    // the cards stay below the HUD row and below the wall title (the bottom of its frame, projected)
    const k = this.wall.scale.x;
    const titleY = this.#project(0, 4.5 * k + (0.5 - (TITLE_TOP + 80) / 340) * 9 * k, -7.5).y;
    const top = Math.max(48, (this.hud.root.offsetHeight || 0) + 14, Number.isFinite(titleY) ? titleY + 6 : 0);
    for (const it of items) {
      const msgs = this.focus && it.id === 'you' ? this.chat.recent(this.focus, it.id, 3, now) : [];    // agents have no wire-line bubbles any more: only the boss's own cards
      if (!msgs.length) continue;
      const st = this.#stack(msgs, cols, cw, lh);
      st.id = it.id; st.x = Math.max(lo + st.w / 2 + 4, Math.min(w - st.w / 2 - 4, it.x)); st.base = it.base; st.line = it.line; st.at = msgs.at(-1).at;
      stacks.push(st);
    }
    const rep = this.rep, speaking = rep && !rep.done ? items.find((i) => i.id === rep.speakerId) : null;      // the reporting bubble of the one agent on stage
    if (speaking) {
      const rw = Math.max(rep.chars, 4) * cw + 14;
      stacks.push({ rep: true, id: speaking.id, x: Math.max(lo + rw / 2 + 4, Math.min(w - rw / 2 - 4, speaking.x)), base: speaking.base, line: speaking.line, at: now, w: rw, h: rep.rows * lh + 8, cards: [] });
    }
    // the latest speaker keeps its place; the others are lifted clear of whatever they would overlap
    stacks.sort((a, b) => (b.id === speaker.id) - (a.id === speaker.id) || b.at - a.at);
    const dy = layoutStacks(stacks.map((st) => ({ id: st.id, x: st.x, y: st.base, w: st.w, h: st.h })));
    for (const st of [...stacks].reverse()) {                    // priority stack is drawn last, on top
      const shift = dy.get(st.id) ?? 0;
      let y = st.base + shift;
      if (st.rep) {                                              // the reporting bubble: fixed height, lines revealed one by one
        y = Math.max(y, top + st.h);
        if (shift < -2) { c.strokeStyle = 'rgba(56,232,255,0.35)'; c.lineWidth = 1; c.beginPath(); c.moveTo(st.x, y + 2); c.lineTo(st.x, st.line); c.stroke(); }
        this.#reportCard(c, st.x, y, st.w, st.h, rep, lh, st.id === speaker.id);
        this.cardHits.push({ id: st.id, x0: st.x - st.w / 2, x1: st.x + st.w / 2, y0: y - st.h, y1: y });
        continue;
      }
      // stay inside the stage, below the HUD row: drop the oldest cards first
      let cards = st.cards;
      const total = (cs) => cs.reduce((n, k) => n + k.h, 0) + 3 * (cs.length - 1);
      while (cards.length > 1 && y - total(cards) < top) cards = cards.slice(1);
      if (shift < -2) {                                          // thin leader line back to the head
        c.strokeStyle = 'rgba(56,232,255,0.35)'; c.lineWidth = 1;
        c.beginPath(); c.moveTo(st.x, y + 2); c.lineTo(st.x, st.line); c.stroke();
      }
      for (let i = cards.length - 1; i >= 0; i--) {
        const k = cards[i];
        this.#card(c, st.x, y, st.w, k.h, k.lines, lh, [1, 0.7, 0.42][k.rank] ?? 0.4, st.id === speaker.id && k.rank === 0, tickFor(k.m.delivery));
        this.cardHits.push({ id: st.id, x0: st.x - st.w / 2, x1: st.x + st.w / 2, y0: y - k.h, y1: y });
        y -= k.h + 3;
      }
    }
    if (this.overflow) {
      c.textAlign = 'left'; c.fillStyle = '#8d939c'; c.font = `500 ${fs}px ${FONT}`;
      c.fillText(`+${this.overflow} more operative${this.overflow > 1 ? 's' : ''} standing by`, 12 + lo, h - 70);
    }
  }
}
