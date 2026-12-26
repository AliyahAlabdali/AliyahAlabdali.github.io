/* =========================================================================
   3D layer (Three.js, loaded from a pinned CDN build).

   - Homepage hero: a particle opening that settles into a network, plus one sculpted
     object per project.
   - The assistant robot: starts in the hero and travels down the page (makeGuide).
   - Case-study headers: that project's object.

   Everything is modelled here from primitives in the site palette, so there are
   no model files to download. One canvas serves every [data-stage]: it moves into
   whichever is on screen, and stops when none is. The robot has a small one of its own.

   Progressive enhancement: the head script adds html.gl when WebGL2 exists. If
   anything here fails the class is removed, and the flat SVG robot is back.
   With prefers-reduced-motion the scene renders as still frames.
   ========================================================================= */
const THREE_URL = "https://cdn.jsdelivr.net/npm/three@0.180.0/build/three.module.min.js";

const root = document.documentElement;
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
/* A stage hidden by CSS (the case-study object on phones) has no box: skip it, and
   skip the library download altogether when nothing is left to draw. */
const hosts = [...document.querySelectorAll("[data-stage]")].filter(h => h.offsetWidth > 0);

const C = {
  white: 0xffffff, ink: 0xf2f5f9, frost: 0xd5dfe9, mist: 0xa3b1c0, shell: 0xe9eef4,
  ice: 0xa9d6ff, soft: 0x8aa9cd, joint: 0x5f88bb, jointDeep: 0x37598a, slate: 0x36465a, night: 0x0c1118
};
const UNIT = 100;                 /* 1 world unit = 100 CSS px on the z = 0 plane */
const FOV = 28;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));
const BURST = .95;                /* seconds of winding in before the hero opens */
const outBack = t => 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2);

if(root.classList.contains("gl") && hosts.length){
  import(THREE_URL).then(start).catch(fallback);
}

function fallback(err){
  root.classList.remove("gl", "gl-ready");
  if(err) console.warn("3D scene unavailable, using the flat artwork.", err);
}

async function start(T){
  /* Setup runs in short steps, so on a busy machine the page keeps painting and the
     name shows on time (whenScene in main.js) instead of waiting for all of this. */
  const breathe = () => new Promise(go => setTimeout(go, 0));

  /* ---- Renderer ---- */
  const canvas = document.createElement("canvas");
  canvas.className = "stage-canvas";
  canvas.setAttribute("aria-hidden", "true");
  const renderer = new T.WebGLRenderer({canvas, alpha: true, antialias: true, powerPreference: "low-power"});
  renderer.toneMapping = T.NeutralToneMapping;
  renderer.toneMappingExposure = 1.05;
  canvas.addEventListener("webglcontextlost", () => { active = null; fallback(); });

  /* ---- Studio: softboxes in the site palette, baked into reflections ---- */
  function studio(renderer){
    const s = new T.Scene();
    const panel = (color, power, w, h, x, y, z) => {
      const m = new T.Mesh(new T.PlaneGeometry(w, h),
        new T.MeshBasicMaterial({color: new T.Color(color).multiplyScalar(power), side: T.DoubleSide}));
      m.position.set(x, y, z); m.lookAt(0, 0, 0); s.add(m);
    };
    s.background = new T.Color(0x465364);
    panel(C.white, 7, 7, 4, -3, 7, 4);
    panel(C.ice, 4, 3, 8, -8, 1, 1);
    panel(C.mist, 4, 3, 8, 8, 0, 0);
    panel(C.white, 1.6, 9, 1.2, 0, -5, 8);
    const p = new T.PMREMGenerator(renderer);
    const tex = p.fromScene(s, 0.035).texture;
    p.dispose();
    return tex;
  }
  await breathe();
  const env = studio(renderer);
  await breathe();

  /* ---- Materials ---- */
  const cache = {};
  function mat(color, kind = "satin"){
    const id = color + kind;
    if(cache[id]) return cache[id];
    const o = {
      satin: {roughness: .42, clearcoat: .45, clearcoatRoughness: .3},
      matte: {roughness: .72},
      gloss: {roughness: .16, clearcoat: 1, clearcoatRoughness: .1, envMapIntensity: .5},
      metal: {roughness: .28, metalness: .75},
      glass: {roughness: .05, transparent: true, opacity: .28, clearcoat: 1, depthWrite: false},
      glow: {roughness: .5, emissive: color, emissiveIntensity: .85}
    }[kind];
    const m = cache[id] = new T.MeshPhysicalMaterial({color, ...o});
    if(kind !== "glass" && kind !== "glow") m.userData.kind = kind;
    return m;
  }

  /* ---- Geometry helpers ---- */
  /* Rounded box: every segment but the middle strip is spent on the corners. */
  function rbox(w, h, d, r, s = 6){
    const n = s * 2 + 1, g = new T.BoxGeometry(1, 1, 1, n, n, n);
    const half = .5 / n, p = g.attributes.position, nor = g.attributes.normal;
    const inner = [w / 2 - r, h / 2 - r, d / 2 - r], v = new T.Vector3();
    for(let i = 0; i < p.count; i++){
      const q = [p.getX(i), p.getY(i), p.getZ(i)];
      v.fromArray(q.map(c => Math.sign(c) * (Math.abs(c) - half) / (.5 - half))).normalize();
      nor.setXYZ(i, v.x, v.y, v.z);
      p.setXYZ(i, Math.sign(q[0]) * inner[0] + v.x * r, Math.sign(q[1]) * inner[1] + v.y * r,
        Math.sign(q[2]) * inner[2] + v.z * r);
    }
    return g;
  }
  function mesh(geo, m, x = 0, y = 0, z = 0, parent){
    const o = new T.Mesh(geo, m);
    o.position.set(x, y, z);
    if(parent) parent.add(o);
    return o;
  }
  const cyl = (r, h, s = 32) => new T.CylinderGeometry(r, r, h, s);
  const ball = (r, s = 28) => new T.SphereGeometry(r, s, s);
  function extrude(shape, depth, bevel){
    const g = new T.ExtrudeGeometry(shape, {depth, bevelEnabled: true, bevelSize: bevel,
      bevelThickness: bevel, bevelSegments: 6, curveSegments: 20});
    g.center();
    return g;
  }

  /* Joins the parts of a group that never move against each other, so each finish is one
     draw instead of one per part. The colours go into the geometry. Parts in `loose`
     keep moving on their own, but share the same material. */
  const painted = {};
  function fuse(group, loose = []){
    const kinds = {};
    group.children.forEach(o => { const k = o.isMesh && o.material.userData.kind; if(k) (kinds[k] ||= []).push(o); });
    for(const k in kinds){
      if(!painted[k]){ painted[k] = mat(C.white, k).clone(); painted[k].vertexColors = true; }
      const join = parts => {
        const idx = [];
        let n = 0, at = 0;
        const geos = parts.map(([o, move]) => {
          const g = o.geometry.clone();
          if(move){ o.updateMatrix(); g.applyMatrix4(o.matrix); }
          n += g.attributes.position.count;
          return g;
        });
        const P = new Float32Array(n * 3), N = new Float32Array(n * 3), K = new Float32Array(n * 3);
        geos.forEach((g, i) => {
          const c = g.attributes.position.count, tint = parts[i][0].material.color;
          P.set(g.attributes.position.array, at * 3); N.set(g.attributes.normal.array, at * 3);
          for(let j = at; j < at + c; j++) tint.toArray(K, j * 3);
          if(g.index) for(const v of g.index.array) idx.push(v + at);
          else for(let j = 0; j < c; j++) idx.push(at + j);
          at += c;
        });
        const g = new T.BufferGeometry();
        g.setAttribute("position", new T.BufferAttribute(P, 3)); g.setAttribute("normal", new T.BufferAttribute(N, 3));
        g.setAttribute("color", new T.BufferAttribute(K, 3)); g.setIndex(idx);
        return g;
      };
      const still = kinds[k].filter(o => !loose.includes(o));
      const free = kinds[k].filter(o => loose.includes(o)).map(o => [o, join([[o, false]])]);
      if(still.length){
        const one = join(still.map(o => [o, true]));
        group.remove(...still); mesh(one, painted[k], 0, 0, 0, group);
      }
      free.forEach(([o, g]) => { o.geometry = g; o.material = painted[k]; });
    }
  }

  /* ---- Robot ---- */
  function robot(){
    const g = new T.Group(), head = new T.Group(), body = new T.Group();
    g.add(body, head);

    mesh(rbox(1.0, .8, .74, .32), mat(C.shell), 0, -.74, 0, body);
    mesh(rbox(.5, .3, .1, .05), mat(C.night, "gloss"), 0, -.72, .35, body);
    const heart = mesh(ball(.055), mat(C.ice, "glow"), -.13, -.72, .41, body);
    mesh(rbox(.2, .05, .04, .02), mat(C.mist), .07, -.72, .41, body);
    mesh(cyl(.2, .24), mat(C.joint), 0, -.3, 0, body);

    head.position.y = -.2;
    mesh(rbox(1.56, 1.24, 1.16, .5, 9), mat(C.shell), 0, .64, 0, head);
    mesh(rbox(1.2, .56, .3, .14, 6), mat(C.night, "gloss"), 0, .7, .5, head);
    [-1, 1].forEach(s => {
      const ear = mesh(cyl(.25, .16, 40), mat(C.joint), s * .82, .64, 0, head);
      ear.rotation.z = Math.PI / 2;
      const cap = mesh(cyl(.14, .06, 32), mat(C.mist), s * .92, .64, 0, head);
      cap.rotation.z = Math.PI / 2;
    });
    const stick = mesh(cyl(.03, .3), mat(C.joint), 0, 1.38, 0, head);
    const tip = mesh(ball(.105), new T.MeshPhysicalMaterial({color: C.shell, emissive: C.shell,
      emissiveIntensity: .7, roughness: .4}), 0, 1.58, 0, head);

    const eyes = [-1, 1].map(s => mesh(new T.CapsuleGeometry(.072, .09, 8, 20), mat(C.ice, "glow"), s * .25, .7, .65, head));
    const bars = [-1, 0, 1].map(i => mesh(rbox(.065, .15, .08, .03, 3), mat(C.mist), i * .13, .24, .52, head));

    const hands = [-1, 1].map(s => {
      const h = new T.Group();
      const palm = mesh(ball(.2), mat(C.shell), 0, 0, 0, h);
      palm.scale.set(.9, 1.1, .75);
      const cuff = mesh(new T.TorusGeometry(.13, .05, 14, 30), mat(C.joint), 0, -.19, 0, h);
      cuff.rotation.x = Math.PI / 2;
      fuse(h); g.add(h);
      return h;
    });

    /* What it carries in each section: a work bag, orbiting tools, a graduation cap. */
    const cap = new T.Group(), bag = new T.Group(), kit = new T.Group();
    mesh(new T.CylinderGeometry(.5, .56, .26, 40), mat(C.jointDeep), 0, 0, 0, cap);
    mesh(rbox(1.3, .07, 1.3, .03, 3), mat(C.jointDeep), 0, .16, 0, cap).rotation.y = Math.PI / 4;
    mesh(ball(.06), mat(C.ice), 0, .22, 0, cap);
    const cord = mesh(cyl(.018, .74), mat(C.ice), .34, .21, .1, cap); cord.rotation.set(0, -.28, Math.PI / 2);
    mesh(cyl(.018, .36), mat(C.ice), .7, .04, .2, cap);
    mesh(new T.ConeGeometry(.07, .2, 20), mat(C.ice), .7, -.2, .2, cap);
    cap.position.set(0, 1.3, 0); cap.rotation.z = -.1; head.add(cap);
    mesh(rbox(.62, .44, .2, .07), mat(C.joint), 0, 0, 0, bag);
    mesh(rbox(.63, .05, .21, .02, 3), mat(C.jointDeep), 0, .04, 0, bag);
    mesh(rbox(.1, .1, .04, .02, 3), mat(C.ice), 0, .04, .1, bag);
    mesh(new T.TorusGeometry(.12, .03, 12, 28, Math.PI), mat(C.jointDeep), 0, .22, 0, bag);
    g.add(bag);
    const bits = [C.ice, C.frost, C.joint, C.soft, C.white, C.jointDeep].map((c, i) =>
      mesh(i % 2 ? rbox(.2, .2, .2, .05, 3) : ball(.11, 20), mat(c), 0, 0, 0, kit));
    g.add(kit);
    fuse(body); fuse(head, [stick, ...bars]); fuse(cap); fuse(bag); fuse(kit, bits);
    const wear = {cap: 0, bag: 0, kit: 0};

    const jet = new T.Group();
    const flame = (r, h, c, o) => {
      const f = mesh(new T.ConeGeometry(r, h, 28, 1, true), new T.MeshBasicMaterial({color: c, transparent: true,
        opacity: o, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide}), 0, -h / 2, 0, jet);
      f.rotation.x = Math.PI;
    };
    flame(.24, .95, C.joint, .55); flame(.13, .6, C.ice, .8);
    jet.position.y = -1.1; g.add(jet);

    const look = {yaw: 0, pitch: 0};
    let wave = 0, blinkAt = 2.4;
    return {
      group: g,
      /* aim: where to look, -1..1 on each axis. excited: pointer or focus is on it. */
      update(t, dt, aim, excited, outfit, thrust = 0){
        for(const k in wear){
          wear[k] = damp(wear[k], outfit === k ? 1 : 0, outfit === k ? 6 : 10, dt);
        }
        cap.scale.setScalar(Math.max(.001, wear.cap)); cap.position.y = 1.3 + (1 - wear.cap) * .9;
        bag.scale.setScalar(Math.max(.001, wear.bag)); bag.position.set(-.9, -1.14 + Math.sin(t * 1.5 + .7) * .05, .3);
        kit.scale.setScalar(Math.max(.001, wear.kit));
        cap.visible = wear.cap > .005; bag.visible = wear.bag > .005; kit.visible = wear.kit > .005;
        bits.forEach((b, i) => {
          const a = t * .9 + i * Math.PI / 3;
          b.position.set(Math.cos(a) * 1.45, -.05 + Math.sin(a + .6) * .32, Math.sin(a) * 1.2);
          b.rotation.set(t + i, t * .8 + i, 0);
        });
        stick.scale.y = tip.scale.x = tip.scale.y = tip.scale.z = Math.max(.001, 1 - wear.cap);
        jet.visible = thrust > .02;
        jet.scale.set(.7 + thrust * .4, thrust * (1 + Math.sin(t * 47) * .14), .7 + thrust * .4);
        look.yaw = damp(look.yaw, aim.x * .62, 7, dt);
        look.pitch = damp(look.pitch, aim.y * .36, 7, dt);
        head.rotation.set(look.pitch, look.yaw, -look.yaw * .1 + Math.sin(t * 1.1) * .015);
        body.rotation.y = look.yaw * .38;
        g.position.y = Math.sin(t * 1.1) * .035;
        eyes.forEach((e, i) => { e.position.x = (i ? .25 : -.25) + look.yaw * .07; e.position.y = .7 - look.pitch * .08; });

        if(t > blinkAt + .16) blinkAt = t + 2.2 + Math.random() * 3.2;
        const lid = t > blinkAt ? Math.abs((t - blinkAt) / .08 - 1) : 1;
        eyes.forEach(e => { e.scale.y = Math.max(.12, lid); });

        const hello = t > 1.1 && t < 3.6;
        wave = damp(wave, excited || hello ? 1 : 0, 6, dt);
        hands[0].position.set(-.86 - look.yaw * .05, -.72 + Math.sin(t * 1.5 + .7) * .05, .26);
        hands[1].position.set(.86 + wave * .28 - look.yaw * .05,
          -.72 + wave * .72 + Math.sin(t * 1.5 + 1.4) * .05, .26 + wave * .12);
        hands[0].rotation.z = Math.PI - .3;
        hands[1].rotation.z = Math.PI * (1 - wave) + .3 * (1 - wave) + wave * (-.15 + Math.sin(t * 9) * .38);
        bars.forEach((b, i) => { b.scale.y = (i === 1 ? 1.35 : .85) + wave * Math.abs(Math.sin(t * 8 + i * 1.3)) * .9; });
        tip.material.emissiveIntensity = .55 + Math.sin(t * 2.6) * .25 + wave * .4;
        heart.scale.setScalar(1 + Math.max(0, Math.sin(t * 2.6)) * .25);
      }
    };
  }

  /* ---- One object per project. Each returns {group, tick(t)}, about 1.4 units tall ---- */
  const props = {
    /* Yaqidh: the CCTV camera it watches through, panning */
    yaqidh(){
      const g = new T.Group(), cam = new T.Group();
      const base = mesh(cyl(.3, .09, 40), mat(C.joint), 0, .78, -.1, g);
      base.scale.set(1, 1, 1);
      mesh(cyl(.06, .34), mat(C.joint), 0, .6, -.1, g);
      mesh(ball(.12), mat(C.jointDeep), 0, .42, -.1, g);
      g.add(cam);
      const tube = mesh(new T.CapsuleGeometry(.36, .62, 12, 40), mat(C.frost), 0, 0, -.1, cam);
      tube.rotation.x = Math.PI / 2;
      mesh(rbox(.84, .09, 1.35, .04), mat(C.soft), 0, .37, .08, cam);
      const hood = mesh(cyl(.38, .3, 48), mat(C.slate), 0, 0, .45, cam);
      hood.rotation.x = Math.PI / 2;
      const face = mesh(cyl(.33, .04, 48), mat(C.night, "gloss"), 0, 0, .6, cam);
      face.rotation.x = Math.PI / 2;
      const ring = mesh(new T.TorusGeometry(.2, .035, 16, 48), mat(C.mist, "metal"), 0, 0, .63, cam);
      const lens = mesh(ball(.17, 36), mat(C.jointDeep, "gloss"), 0, 0, .58, cam);
      lens.scale.z = .6; ring.renderOrder = 1;
      mesh(ball(.035), new T.MeshBasicMaterial({color: 0xff6f7d}), .24, .16, .62, cam);
      fuse(g); fuse(cam);
      cam.position.y = -.06; cam.rotation.x = .16;
      g.rotation.set(.05, .22, 0);
      return {group: g, tick(t){
        cam.rotation.y = Math.sin(t * .7) * .55;
      }};
    },

    /* InterMind: an interview, question and answer */
    intermind(){
      const g = new T.Group();
      const bubble = (w, h, r, side) => {
        const s = new T.Shape(), x = w / 2, y = h / 2;
        s.moveTo(-x + r, -y);
        if(side < 0){ s.lineTo(-x + r + .02, -y); s.lineTo(-x + r - .06, -y - .26); s.lineTo(-x + r + .3, -y); }
        else { s.lineTo(x - r - .3, -y); s.lineTo(x - r + .06, -y - .26); s.lineTo(x - r - .02, -y); }
        s.lineTo(x - r, -y); s.absarc(x - r, -y + r, r, -Math.PI / 2, 0);
        s.lineTo(x, y - r); s.absarc(x - r, y - r, r, 0, Math.PI / 2);
        s.lineTo(-x + r, y); s.absarc(-x + r, y - r, r, Math.PI / 2, Math.PI);
        s.lineTo(-x, -y + r); s.absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5);
        return extrude(s, .14, .07);
      };
      const a = new T.Group(), b = new T.Group();
      mesh(bubble(1.15, .74, .26, -1), mat(C.soft), 0, 0, 0, a);
      const dots = [-1, 0, 1].map(i => mesh(ball(.085), mat(C.slate), i * .27, .06, .16, a));
      mesh(bubble(.86, .5, .2, 1), mat(C.joint), 0, 0, 0, b);
      mesh(rbox(.48, .06, .06, .028, 3), mat(C.ice), 0, .14, .13, b);
      mesh(rbox(.3, .06, .06, .028, 3), mat(C.ice), -.09, .01, .13, b);
      fuse(a, dots); fuse(b);
      a.position.set(-.14, .28, .14); b.position.set(.3, -.46, -.12);
      g.add(a, b);
      g.rotation.set(.08, .42, .04);
      return {group: g, tick(t){
        dots.forEach((d, i) => { d.position.y = .06 + Math.max(0, Math.sin(t * 4 - i * .7)) * .1; });
        a.position.y = .28 + Math.sin(t * 1.3) * .03;
        b.position.y = -.46 + Math.sin(t * 1.3 + 2) * .04;
      }};
    },

    /* Daleel: finding the cited line in a document */
    daleel(){
      const g = new T.Group();
      const page = () => {
        const s = new T.Shape();
        s.moveTo(-.45, -.62); s.lineTo(.45, -.62); s.lineTo(.45, .36); s.lineTo(.19, .62); s.lineTo(-.45, .62); s.closePath();
        return extrude(s, .03, .03);
      };
      const back = mesh(page(), mat(C.joint), -.12, .06, -.16, g);
      back.rotation.z = .14;
      const front = new T.Group();
      mesh(page(), mat(C.ink), 0, 0, 0, front);
      const fold = new T.Shape();
      fold.moveTo(0, 0); fold.lineTo(.25, 0); fold.lineTo(0, .25); fold.closePath();
      mesh(extrude(fold, .02, .012), mat(C.frost), .3, .47, .055, front);
      [[.34, .44, C.slate], [.17, .62, C.mist], [0, .62, C.soft], [-.17, .62, C.mist], [-.34, .4, C.mist]].forEach(([y, w, c]) =>
        mesh(rbox(w, .06, .04, .018, 3), mat(c), -.34 + w / 2, y, .055, front));
      g.add(front);
      const glass = new T.Group();
      mesh(new T.TorusGeometry(.27, .045, 18, 56), mat(C.jointDeep), 0, 0, 0, glass);
      const pane = mesh(cyl(.26, .03, 48), mat(C.frost, "glass"), 0, 0, 0, glass);
      pane.rotation.x = Math.PI / 2;
      const grip = mesh(new T.CapsuleGeometry(.055, .32, 8, 20), mat(C.jointDeep), .33, -.33, 0, glass);
      grip.rotation.z = Math.PI / 4;
      g.add(glass);
      fuse(g); fuse(front); fuse(glass);
      g.rotation.set(-.05, -.4, -.06);
      return {group: g, tick(t){
        glass.position.set(.2 + Math.sin(t * .9) * .16, -.06 + Math.cos(t * .9) * .1, .34);
      }};
    },

    /* Nabeeh: a scam text, flagged */
    nabeeh(){
      const g = new T.Group();
      mesh(rbox(.82, 1.5, .15, .07, 5), mat(C.mist), 0, 0, 0, g);
      mesh(rbox(.72, 1.38, .05, .024, 4), mat(C.night, "gloss"), 0, 0, .07, g);
      mesh(rbox(.2, .05, .02, .009, 3), mat(C.slate), 0, .6, .1, g);
      mesh(rbox(.42, .16, .05, .024, 4), mat(C.slate), -.1, .36, .11, g);
      mesh(rbox(.36, .16, .05, .024, 4), mat(C.joint), .13, .12, .11, g);
      const alert = new T.Group();
      mesh(rbox(.98, .5, .14, .068, 6), mat(C.soft), 0, 0, 0, alert);
      const badge = mesh(cyl(.15, .05, 36), mat(C.jointDeep), -.27, 0, .08, alert);
      badge.rotation.x = Math.PI / 2;
      mesh(new T.CapsuleGeometry(.024, .09, 6, 14), mat(C.white, "matte"), -.27, .035, .12, alert);
      mesh(ball(.027, 14), mat(C.white, "matte"), -.27, -.075, .12, alert);
      mesh(rbox(.36, .06, .04, .018, 3), mat(C.jointDeep), .14, .08, .08, alert);
      mesh(rbox(.24, .06, .04, .018, 3), mat(C.joint), .08, -.06, .08, alert);
      g.add(alert);
      fuse(g); fuse(alert);
      g.rotation.set(.06, -.34, .08);
      return {group: g, tick(t){
        const k = (t * .4) % 1, pop = k < .12 ? Math.sin(k / .12 * Math.PI) : 0;
        alert.position.set(.1, -.26, .34 + pop * .1);
        alert.rotation.z = pop * .04;
      }};
    },

    /* Brain Tumor MRI Classifier: a brain passing through the scan plane */
    brain(){
      const g = new T.Group(), v = new T.Vector3();
      const surf = d => {
        const x = Math.abs(d.x), {y, z} = d;
        const warp = Math.sin(6.2 * y + 2.1 * z + 1.3) * 1.5 + Math.sin(5.1 * z - 3.3 * x + .4) * 1.6;
        const fold = Math.pow(Math.pow(Math.sin(6.4 * x + 5.4 * z - 3.8 * y + warp), 2) + .02, .24);
        const fissure = Math.exp(-Math.pow(d.x / .085, 2)) * clamp(.55 + y * .9 + Math.abs(z) * .35, 0, 1);
        const r = 1 - .115 * (1 - fold) - .24 * fissure;
        return new T.Vector3(d.x * .66 * r, (y < 0 ? y * .42 : y * .56) * r, d.z * .8 * r);
      };
      const geo = new T.SphereGeometry(1, 220, 160), p = geo.attributes.position, n = geo.attributes.normal;
      const t1 = new T.Vector3(), t2 = new T.Vector3(), up = new T.Vector3(.31, .77, .55);
      for(let i = 0; i < p.count; i++){
        v.fromBufferAttribute(p, i).normalize();
        t1.crossVectors(v, up).normalize(); t2.crossVectors(v, t1);
        const a = surf(v), e = .02;
        const b = surf(v.clone().addScaledVector(t1, e).normalize()).sub(a);
        const c = surf(v.clone().addScaledVector(t2, e).normalize()).sub(a);
        const m = b.cross(c).normalize();
        if(m.dot(v) < 0) m.negate();
        p.setXYZ(i, a.x, a.y, a.z); n.setXYZ(i, m.x, m.y, m.z);
      }
      mesh(geo, mat(C.soft), 0, .1, 0, g);
      const cb = mesh(ball(.3), mat(C.joint), 0, -.2, -.42, g);
      cb.scale.set(1.15, .7, .8);
      const stem = mesh(new T.CapsuleGeometry(.1, .24, 8, 20), mat(C.joint), 0, -.42, -.16, g);
      stem.rotation.x = .3;
      fuse(g);
      const scan = new T.Group();
      const ring = mesh(new T.TorusGeometry(.92, .016, 12, 90), mat(C.frost, "glow"), 0, 0, 0, scan);
      ring.rotation.x = Math.PI / 2;
      const plane = mesh(new T.CircleGeometry(.91, 64), new T.MeshBasicMaterial({color: C.frost,
        transparent: true, opacity: .12, side: T.DoubleSide, depthWrite: false}), 0, 0, 0, scan);
      plane.rotation.x = -Math.PI / 2;
      g.add(scan);
      g.rotation.set(.42, -.75, .06);
      return {group: g, tick(t){ scan.position.y = .1 + Math.sin(t * .9) * .5; }};
    }
  };

  /* ---- The opening: a galaxy winds in, bursts, and stays as a living network ----
     All motion is in the shader; lines share the points' attributes, so the network
     always joins the dots it seems to. */
  function particles(scene){
    const phone = innerWidth < 900, N = phone ? 900 : 2400, NODES = phone ? 90 : 230;
    const home = new Float32Array(N * 3), rnd = new Float32Array(N * 4), unit = [];
    for(let i = 0; i < N; i++){
      let x, y;
      /* Thin out the middle, where the name is. */
      do{ x = Math.random() * 2 - 1; y = Math.random() * 2 - 1; } while(Math.hypot(x * 1.7, y * 1.3) < .62 && Math.random() < .75);
      unit.push([x, y, i < NODES ? -Math.random() * 1.5 : -5 + Math.random() * 6]);
      for(let k = 0; k < 4; k++) rnd[i * 4 + k] = Math.random();
    }
    const geo = new T.BufferGeometry(), pos = new T.BufferAttribute(home, 3);
    geo.setAttribute("position", pos); geo.setAttribute("aR", new T.BufferAttribute(rnd, 4));
    const lines = new T.BufferGeometry();
    lines.setAttribute("position", pos); lines.setAttribute("aR", geo.attributes.aR);
    const u = {uT: {value: 0}, uOut: {value: 0}, uPx: {value: 1}, uM: {value: new T.Vector2()}, uMs: {value: 0},
      uCore: {value: new T.Vector3()}, uDim: {value: 1}, uLine: {value: 0}};
    const vert = `
      attribute vec4 aR; uniform float uT, uOut, uPx, uMs, uDim, uLine; uniform vec2 uM; uniform vec3 uCore;
      varying float vA; varying float vH;
      void main(){
        float w = smoothstep(0., ${BURST.toFixed(2)}, uT), an = aR.x * 6.2832 + w * w * 8.;
        float r = mix(1.6 + aR.y * 7., .05 + aR.y * .22, w * w);
        vec3 s = vec3(uCore.xy + vec2(cos(an), sin(an) * .62) * r, (aR.z - .5) * 4. * (1. - w));
        float q = clamp((uT - ${BURST.toFixed(2)}) / (1. + aR.z * 1.1), 0., 1.); q = 1. - pow(1. - q, 4.);
        vec3 h = position + vec3(sin(uT * .23 + aR.x * 40.), cos(uT * .19 + aR.y * 40.), 0.) * .22;
        h.xy *= 1. + uOut * .5; h.z += uOut * uOut * (2. + aR.z * 9.);
        vec3 p = mix(s, h, q);
        vec2 d = p.xy - uM; float near = exp(-dot(d, d) * .55) * uMs * q;
        p.xy += normalize(d + 1e-4) * near * .7;
        vec4 m = modelViewMatrix * vec4(p, 1.);
        gl_Position = projectionMatrix * m;
        gl_PointSize = uPx * (1.3 + aR.w * aR.w * 3.4 + near * 2.5) * (17. / -m.z);
        float a = mix(.75, .16 + aR.w * .5, q) * (.72 + .28 * sin(uT * 1.3 + aR.x * 60.));
        vA = mix(a, (.13 + near * .55) * q, uLine) * smoothstep(0., .25, uT) * (1. - uOut * .8) * uDim;
        vH = max(aR.y, near);
      }`;
    const material = (line, frag) => new T.ShaderMaterial({uniforms: {...u, uLine: {value: line}}, vertexShader: vert,
      fragmentShader: `varying float vA; varying float vH; void main(){ ${frag}
        gl_FragColor = vec4(mix(vec3(.38,.6,.92), vec3(.86,.94,1.), vH), a); }`,
      transparent: true, depthWrite: false, blending: T.AdditiveBlending});
    const pts = new T.Points(geo, material(0, "float d = length(gl_PointCoord - .5); float a = smoothstep(.5, .05, d) * vA;"));
    const net = new T.LineSegments(lines, material(1, "float a = vA;"));
    pts.frustumCulled = net.frustumCulled = false; pts.renderOrder = net.renderOrder = -1;
    scene.add(net, pts);

    const glow = (geom, color) => mesh(geom, new T.MeshBasicMaterial({color, transparent: true, opacity: 0,
      blending: T.AdditiveBlending, depthWrite: false}), 0, 0, 0, scene);
    const ring = glow(new T.RingGeometry(.986, 1, 160), C.ice), ring2 = glow(new T.RingGeometry(.994, 1, 160), C.white);
    const flash = mesh(new T.PlaneGeometry(1, 1), new T.MeshBasicMaterial({map: blob.map, transparent: true, opacity: 0,
      blending: T.AdditiveBlending, depthWrite: false}), 0, 0, 0, scene);
    const m = {x: 0, y: 0, s: 0};
    return {
      fit(w, h){
        unit.forEach(([x, y, z], i) => pos.setXYZ(i, x * w * .56, y * h * .54, z));
        pos.needsUpdate = true;
        const reach = phone ? 1.1 : 1.35, idx = [];
        for(let a = 0; a < NODES; a++){
          let n = 0;
          for(let b = a + 1; b < NODES && n < 3; b++){
            if(Math.hypot(pos.getX(a) - pos.getX(b), pos.getY(a) - pos.getY(b)) < reach){ idx.push(a, b); n++; }
          }
        }
        lines.setIndex(idx);
      },
      update(t, dt, core, off, away, at){
        if(at){ m.x = damp(m.x, at.x, 9, dt); m.y = damp(m.y, at.y, 9, dt); }
        m.s = damp(m.s, at ? 1 : 0, 4, dt);
        u.uT.value = t; u.uOut.value = Math.max(off, away * .6); u.uPx.value = renderer.getPixelRatio();
        u.uM.value.set(m.x, m.y); u.uMs.value = m.s; u.uCore.value.copy(core);
        net.visible = ease.level < 3;
        const k = t - BURST;
        [ring, ring2].forEach((r, i) => {
          const e = clamp((k - i * .14) / 1.3, 0, 1);
          r.visible = e > 0 && e < 1; r.position.copy(core);
          r.scale.setScalar(.4 + (1 - Math.pow(1 - e, 3)) * (i ? 7 : 10)); r.material.opacity = Math.pow(1 - e, 2) * .8;
        });
        const f = k < 0 ? Math.pow(clamp(1 + k / BURST, 0, 1), 4) : Math.pow(1 - clamp(k / .8, 0, 1), 2);
        flash.visible = f > .01; flash.position.copy(core); flash.scale.setScalar(2.5 + f * 9); flash.material.opacity = f * 2.2;
      }
    };
  }

  /* ---- Stages ---- */
  const pointer = {x: 0, y: 0, seen: false, at: 0};
  if(!reduce){
    const track = e => { pointer.x = e.clientX; pointer.y = e.clientY; pointer.seen = true; pointer.at = performance.now(); };
    addEventListener("pointermove", e => { if(e.pointerType !== "touch") track(e); }, {passive: true});
    addEventListener("pointerdown", track, {passive: true});
  }

  function newScene(light = env){
    const s = new T.Scene();
    s.environment = light;
    s.environmentIntensity = .75;
    const key = new T.DirectionalLight(0xffffff, 1.9); key.position.set(-3, 5, 6);
    const rim = new T.DirectionalLight(C.shell, 1.5); rim.position.set(4, 2, -4);
    const fill = new T.DirectionalLight(C.ice, .55); fill.position.set(1, 0, 8);
    s.add(key, rim, fill);
    return s;
  }
  /* On a ground this dark a shadow cannot show, so the object lights the floor. */
  const blob = (() => {
    const c = document.createElement("canvas"); c.width = c.height = 128;
    const x = c.getContext("2d"), r = x.createRadialGradient(64, 64, 0, 64, 64, 64);
    r.addColorStop(0, "rgba(122,172,232,.26)"); r.addColorStop(1, "rgba(122,172,232,0)");
    x.fillStyle = r; x.fillRect(0, 0, 128, 128);
    return new T.MeshBasicMaterial({map: new T.CanvasTexture(c), transparent: true, depthWrite: false});
  })();
  function withFloor(scene, y){
    const s = mesh(new T.PlaneGeometry(1, 1), blob, 0, y, -.4, scene);
    s.scale.set(1.9, .34, 1);
    return s;
  }
  const hovered = el => !!el && (el.matches(":hover") || el.matches(":focus-visible"));

  function makeStage(host){
    const scene = newScene(), camera = new T.PerspectiveCamera(FOV, 1, .1, 60);
    const st = {host, scene, camera, w: 0, h: 0, t0: null};
    st.size = () => {
      st.w = host.clientWidth; st.h = host.clientHeight;
      camera.aspect = st.w / st.h;
      camera.position.z = st.h / UNIT / 2 / Math.tan(FOV * Math.PI / 360);
      camera.updateProjectionMatrix();
      st.layout();
    };
    const aimAt = (cx, cy, rect, t) => pointer.seen
      ? {x: clamp((pointer.x - rect.left - cx) / 480, -1, 1), y: clamp((pointer.y - rect.top - cy) / 380, -1, 1)}
      : {x: Math.sin(t * .55) * .5, y: Math.sin(t * .37) * .25};

    /* Position inside the host from layout offsets, so running CSS transforms on
       the way (load-in, tilt) never skew it. */
    const boxOf = el => {
      let x = 0, y = 0, n = el;
      while(n && n !== host){ x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent; }
      return {x: x + el.offsetWidth / 2, y: y + el.offsetHeight / 2, w: el.offsetWidth, h: el.offsetHeight};
    };

    if(host.dataset.stage === "hero"){
      const btn = document.getElementById("ai-launcher"), core = new T.Vector3();
      const sky = particles(scene);
      let box;
      /* x: fraction of the half-width from the centre; y: fraction of hero height;
         s: size; depth: how far it travels on scroll. */
      const WIDE = {
        yaqidh:    {x: -.74, y: .35, s: .74, depth: .35},
        intermind: {x: -.74, y: .68, s: .66, depth: .5},
        brain:     {x: .74,  y: .28, s: .78, depth: .5},
        nabeeh:    {x: .74,  y: .52, s: .62, depth: .35},
        daleel:    {x: .74,  y: .76, s: .64, depth: .5}
      };
      const NARROW = {
        yaqidh:    {x: -.77, y: .29, s: .36, depth: .3},
        intermind: {x: -.77, y: .63, s: .34, depth: .4},
        brain:     {x: .77,  y: .265, s: .36, depth: .4},
        nabeeh:    {x: .79,  y: .47, s: .33, depth: .3},
        daleel:    {x: .78,  y: .665, s: .33, depth: .4}
      };
      /* The Arabic name runs on one wide line, so its neighbours stand further out. On phones it fills
         the width, so there they all start below it. */
      if(root.lang === "ar"){
        for(const k in WIDE) WIDE[k].x *= 1.1;
        Object.entries({yaqidh: .46, intermind: .65, brain: .43, nabeeh: .56, daleel: .69})
          .forEach(([k, y]) => { NARROW[k].y = y; });
      }
      const items = [...host.querySelectorAll("[data-prop]")].map((link, i) => {
        const p = props[link.dataset.prop](), pivot = new T.Group();
        pivot.add(p.group); scene.add(pivot);
        return {link, key: link.dataset.prop, i, p, pivot, hot: 0, clock: i * 1.7};
      });
      /* Opening a project from its object: the object comes forward, the rest makes
         room, and the page follows. Modified clicks keep their usual meaning. */
      let fly = null;
      items.forEach(it => it.link.addEventListener("click", e => {
        if(reduce || e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || active !== st) return;
        e.preventDefault();
        if(fly) return;
        fly = it;
        host.classList.add("is-leaving");
        setTimeout(() => { location.href = it.link.href; }, 460);
      }));
      addEventListener("pageshow", () => { fly = null; host.classList.remove("is-leaving"); });
      const v = new T.Vector3();
      st.layout = () => {
        box = boxOf(btn);
        core.set((box.x - st.w / 2) / UNIT, (st.h / 2 - box.y) / UNIT, 0);
        sky.fit(st.w / UNIT, st.h / UNIT);
        const narrow = st.w < 900, half = Math.min(st.w / 2, 760);
        const k = narrow ? clamp(st.w / 375, .85, 1.7) : clamp(st.w / 1440, .78, 1.1);
        items.forEach(it => {
          const l = (narrow ? NARROW : WIDE)[it.key];
          it.x = l.x * half / UNIT; it.y = (st.h / 2 - l.y * st.h) / UNIT; it.s = l.s * k; it.depth = l.depth;
          const px = Math.max(44, it.s * 165);
          it.link.style.width = it.link.style.height = px + "px";
        });
      };
      st.update = (t, dt, rect) => {
        const off = reduce ? 0 : clamp(-rect.top / st.h, 0, 1);
        st.t = t; st.off = off;
        st.away = damp(st.away || 0, fly ? 1 : 0, 9, dt);
        sky.update(t, dt, core, off, st.away, pointer.seen
          ? {x: (pointer.x - rect.left - st.w / 2) / UNIT, y: (st.h / 2 - pointer.y + rect.top) / UNIT} : null);
        const mx = pointer.seen ? clamp((pointer.x - rect.left) / st.w - .5, -.5, .5) : 0;
        const my = pointer.seen ? clamp((pointer.y - rect.top) / st.h - .5, -.5, .5) : 0;
        st.mx = damp(st.mx || 0, mx, 4, dt); st.my = damp(st.my || 0, my, 4, dt);
        items.forEach(it => {
          /* Thrown out of the burst, spinning, and caught at its own place. */
          const e = clamp((t - BURST - .04 - it.i * .07) / 1.25, 0, 1), inn = 1 - Math.pow(1 - e, 4);
          const hot = hovered(it.link);
          it.hot = damp(it.hot, hot ? 1 : 0, 5, dt);
          /* At rest an object floats; its own little scene speeds up on hover. */
          it.clock += dt * (.4 + it.hot * 1.1);
          const drift = Math.sin(t * .7 + it.i * 1.7) * .09;
          it.pivot.position.set(
            it.x - st.mx * it.depth * .3,
            it.y + drift + off * it.depth * 1.4 + st.my * it.depth * .2,
            it.hot * .25);
          it.pivot.position.lerp(core, 1 - inn);
          it.pivot.rotation.set(st.my * .4 + (1 - inn) * 3, st.mx * .7 + Math.sin(t * .4 + it.i) * .18 + (1 - inn) * 7 - it.hot * Math.sign(it.x) * .3, 0);
          it.pivot.scale.setScalar(it.s * (1 + it.hot * .14) * Math.max(.001, .2 + inn * .8) * (e > 0 ? 1 : .001));
          it.fly = damp(it.fly || 0, fly === it ? 1 : 0, 9, dt);
          if(it.fly > .001){
            it.pivot.position.lerp(v.set(0, (off - .02) * st.h / UNIT, 1.2), it.fly);
            it.pivot.rotation.y += it.fly * Math.sign(it.x) * -.5;
            it.pivot.scale.multiplyScalar(1 + it.fly * (1.5 / it.s));
          }
          if(fly && fly !== it) it.pivot.scale.multiplyScalar(Math.max(.001, 1 - st.away));
          it.p.tick(it.clock);
          v.copy(it.pivot.position); v.z = 0;
          it.link.style.transform = `translate(-50%,-50%) translate(${(v.x * UNIT + st.w / 2).toFixed(1)}px,${(st.h / 2 - v.y * UNIT).toFixed(1)}px)`;
          it.link.style.opacity = e.toFixed(2);
        });
      };
    } else {
      const p = props[host.dataset.stage](), pivot = new T.Group();
      pivot.add(p.group); withFloor(scene, -1.35); scene.add(pivot);
      let sx = 0, sy = 0;
      st.layout = () => { pivot.userData.s = st.h / UNIT / 2.25; };
      st.update = (t, dt, rect) => {
        const inn = 1 - Math.pow(1 - clamp(t / 1.2, 0, 1), 3), a = aimAt(st.w / 2, st.h / 2, rect, t);
        sx = damp(sx, a.x, 4, dt); sy = damp(sy, a.y, 4, dt);
        pivot.position.y = Math.sin(t * 1.1) * .07 + .05;
        pivot.rotation.set(sy * .22, sx * .35 + (1 - inn) * -1.1, 0);
        pivot.scale.setScalar(pivot.userData.s * Math.max(.001, inn));
        p.tick(t * .55);
      };
    }
    return st;
  }

  /* ---- The guide: one robot that travels down the page with the reader ----
     It has a small canvas of its own, placed in page coordinates inside <main>, so
     while it stands somewhere it scrolls with that spot. Its places are the assistant
     buttons and the [data-perch] spots; on narrow screens, the corner of each section.
     Between them, and beside the project deck, it waits in the side margin. */
  function makeGuide(heroStage){
    const main = document.getElementById("main"), layer = document.createElement("div"), cv = document.createElement("canvas");
    layer.className = "guide"; layer.setAttribute("aria-hidden", "true"); layer.append(cv); main.append(layer);
    const r = new T.WebGLRenderer({canvas: cv, alpha: true, antialias: true, powerPreference: "low-power"});
    r.toneMapping = T.NeutralToneMapping; r.toneMappingExposure = 1.05;
    cv.addEventListener("webglcontextlost", () => fallback());
    const scene = newScene(studio(r)), camera = new T.PerspectiveCamera(FOV, 1, .1, 60);
    const SPAN = 4.9, TALL = 2.95;                 /* units across the canvas; units the robot fills */
    camera.position.z = SPAN / 2 / Math.tan(FOV * Math.PI / 360);
    const bot = robot(), rig = new T.Group(), turn = new T.Group();
    turn.add(bot.group); rig.add(turn); scene.add(rig);
    const floor = withFloor(scene, -1.5); floor.material = blob.clone();

    const talk = [...document.querySelectorAll("[data-ai-launcher]")];
    const spots = [{key: "hero", el: talk[0], btn: talk[0], hi: true}];
    [["about", "", true], ["work", ""], ["experience", "bag"], ["skills", "kit"], ["education", "cap"]].forEach(([id, outfit, hi]) => {
      const sec = document.getElementById(id), el = sec && sec.querySelector("[data-perch]");
      if(el) spots.push({key: id, sec, el, outfit, hi});
    });
    const last = document.querySelector(".contact__bot-stage");
    if(last) spots.push({key: "contact", el: last, btn: last.closest("button"), hi: true, k: .84});
    const deck = [...document.querySelectorAll(".pstack__item")], wrap = document.querySelector("#work .wrap");
    const rtl = root.dir === "rtl";

    let pad = 0, base = 0, cur = null, u = 1, dur = 1, clock = 0, landed = 0, card = 0, spin = 0, turned = 0, thrust = 0, shown = 0;
    const from = {x: 0, y: 0, h: 0}, at = {x: 0, y: 0, h: 0}, prev = {x: 0, y: 0};
    /* Places are measured in page coordinates when the layout changes, not on every
       frame. Layout offsets, not boxes: entrance and tilt transforms must not move them. */
    let top = 0, left = 0, side = 0, wide = 0, tall = 0, sy = 0, sawY = -1;
    const pageBox = el => {
      let x = 0, y = 0, n = el;
      while(n){ x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent; }
      return {x, y, w: el.offsetWidth, h: el.offsetHeight};
    };
    function measure(){
      const m = pageBox(main), b = pageBox(wrap);
      top = m.y; left = m.x; tall = innerHeight; sawY = -1;
      wide = document.documentElement.clientWidth;
      pad = parseFloat(getComputedStyle(wrap).paddingLeft);
      side = (rtl ? b.x : wide - b.x - b.w) + pad;
      spots.forEach(s => {
        const e = pageBox(s.el);
        s.at = !e.h ? null : s.sec && innerWidth < 900
          ? {x: rtl ? 62 : innerWidth - 62, y: pageBox(s.sec).y + 48, h: 88}
          : {x: e.x + e.w / 2, y: e.y + e.h / 2, h: e.h * (s.k || 1)};
      });
    }
    const place = s => ({x: s.at.x, y: s.at.y - sy, h: s.at.h});
    const margin = () => ({x: rtl ? side / 2 : wide - side / 2, y: tall * .6, h: side > 118 ? Math.min(150, side * .92) : 0});
    function pick(){
      const vh = tall;
      let best = null, score = .5;
      spots.forEach(s => {
        if(!s.at) return;
        const p = place(s), d = Math.abs(p.y / vh - .5) - (cur === s ? .08 : 0);
        /* Move on before the header would cover its head. */
        if(p.y - p.h / 2 < (cur === s ? 56 : 76)) return;
        if(d < score){ score = d; best = s; }
      });
      return best;
    }
    return {
      size(){
        measure();
        base = Math.max(...spots.map(s => s.at ? s.at.h : 0), 90) * SPAN / TALL;
        r.setPixelRatio(ratio(1.75)); r.setSize(base, base, false);
        cv.style.width = cv.style.height = base + "px";
      },
      ready: () => r.compileAsync(scene, camera).then(() => warm(r, scene, camera)),
      measure,
      /* Standing still with nothing to react to, half the frames are enough. */
      resting: () => shown && u >= 1 && landed > 2.3 && thrust < .02 && scrollY === sy && performance.now() - pointer.at > 400,
      draw(dt){
        clock += dt; sy = scrollY;
        const next = pick(), goal = next ? place(next) : margin();
        const heroHere = heroStage && heroStage.seen;
        const ht = heroHere ? heroStage.t || 0 : 99;
        if(!shown){ shown = 1; cur = next; clock = 0; }
        if(next !== cur && ht > BURST + 1){
          from.x = at.x; from.y = at.y; from.h = at.h; cur = next; u = 0;
          dur = clamp(Math.hypot(goal.x - at.x, goal.y - at.y) / 620, .75, 1.35);
        }
        /* Flight: from where it was on screen to the goal, on a rising arc. */
        u = reduce ? 1 : Math.min(1, u + dt / dur);
        const e = u < .5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
        const far = Math.hypot(goal.x - from.x, goal.y - from.y), arc = u < 1 ? Math.sin(Math.PI * u) * Math.min(110, far * .2) : 0;
        at.x = u < 1 ? from.x + (goal.x - from.x) * e : goal.x;
        at.y = (u < 1 ? from.y + (goal.y - from.y) * e : goal.y) - arc;
        at.h = u < 1 ? from.h + (goal.h - from.h) * e : goal.h;
        const vx = u < 1 ? (at.x - prev.x) / Math.max(dt, .008) : 0; prev.x = at.x;
        landed = u < 1 ? 0 : landed + dt;
        thrust = damp(thrust, u < .88 ? 1 : 0, 9, dt);

        const rise = clamp((ht - BURST) / .9, 0, 1), gone = heroStage && heroHere ? heroStage.away || 0 : 0;
        const k = Math.max(0, at.h * outBack(rise) * (rise > 0 ? 1 : 0) * (1 - gone));
        cv.style.visibility = k < 4 ? "hidden" : "";
        if(k < 4) return;
        cv.style.transform = `translate(${(at.x - left - base / 2).toFixed(1)}px,${(at.y + sy - top - base / 2).toFixed(1)}px) scale(${(k * SPAN / TALL / base).toFixed(4)})`;

        /* Beside the deck it turns once for every new card. */
        if(sy !== sawY){
          sawY = sy;
          const n = deck.filter(d => d.getBoundingClientRect().top < tall * .5).length;
          if(n !== card){ if(!cur && !reduce) spin += Math.PI * 2; card = n; }
        }
        turned = damp(turned, spin, 4.5, dt);
        rig.rotation.z = damp(rig.rotation.z, clamp(-vx / 1500, -.5, .5), 8, dt);
        turn.rotation.y = turned + (u < 1 ? Math.sin(Math.PI * e) * clamp((goal.x - from.x) / 500, -1, 1) * .9 : 0) + (1 - rise) * 5;
        turn.rotation.x = cur && cur.key === "hero" && heroStage ? (heroStage.off || 0) * .4 : 0;
        const bump = landed < .5 ? Math.sin(landed / .5 * Math.PI) * .07 : 0;
        turn.scale.set(1 + bump, 1 - bump, 1 + bump);
        floor.material.opacity = (1 - thrust) * (cur ? 1 : 0);
        const aim = pointer.seen && u >= 1
          ? {x: clamp((pointer.x - at.x) / 480, -1, 1), y: clamp((pointer.y - at.y) / 380, -1, 1)}
          : u < 1 ? {x: clamp((goal.x - at.x) / 200, -1, 1), y: .2}
          : {x: cur ? (rtl ? .5 : -.5) : Math.sin(clock * .55) * .5, y: Math.sin(clock * .5) * .2};
        const hello = cur && cur.hi && landed > .1 && landed < 2.2;
        bot.update(reduce ? STILL : clock, dt, aim, hello || hovered(cur && cur.btn), u > .55 && cur ? cur.outfit : "", thrust);
        r.render(scene, camera);
      }
    };
  }

  /* ---- Keeping it smooth ----
     If frames run long for a while, draw fewer pixels, then drop the network lines.
     It only ever steps down, so quality never flickers. */
  const ease = {level: 0, sum: 0, n: 0};
  function watch(ms){
    if(reduce || ms > 250) return;                /* a tab switch, not a slow frame */
    ease.sum += ms; ease.n++;
    if(ease.n < 50) return;
    const slow = ease.sum / ease.n > 27; ease.sum = ease.n = 0;
    if(!slow || ease.level > 2) return;
    ease.level++; fit(); if(guide) guide.size();
  }
  const ratio = cap => Math.max(1, Math.min(devicePixelRatio || 1, cap) - ease.level * .25);

  /* The graphics driver finishes a shader on its first real draw, which can hold the whole
     page for a second on a first visit. One hidden frame of everything, waited for,
     puts that behind the intro instead of in the middle of the opening. */
  function warm(r, scene, camera){
    const off = [];
    scene.traverse(o => { if(!o.visible){ off.push(o); o.visible = true; } });
    r.render(scene, camera);
    off.forEach(o => { o.visible = false; });
    const gl = r.getContext(), done = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), since = performance.now();
    gl.flush();
    return new Promise(go => (function poll(){
      if(done && !gl.isContextLost() && gl.clientWaitSync(done, 0, 0) === gl.TIMEOUT_EXPIRED && performance.now() - since < 2500) setTimeout(poll, 16);
      else { gl.deleteSync(done); go(); }
    })());
  }

  /* ---- Loop ---- */
  let active = null, raf = 0, last = 0;
  const STILL = 60;               /* a settled moment, used for reduced motion */
  const stages = [];
  for(const h of hosts){ stages.push(makeStage(h)); await breathe(); }
  const heroStage = stages.find(s => s.host.dataset.stage === "hero");
  const guide = heroStage ? makeGuide(heroStage) : null;
  await breathe();

  function fit(){
    if(!active) return;
    renderer.setPixelRatio(ratio(active.w < 760 ? 2 : 1.5));
    active.size();
    renderer.setSize(active.w, active.h, false);
  }
  function draw(now){
    raf = 0;
    if(!active) return;
    const dt = Math.min(.05, (now - last) / 1000 || .016); last = now;
    /* The full opening plays once per session; after that it starts at the burst. */
    if(active.t0 === null && !heroWaiting()) active.t0 = now - (heroEl.classList.contains("opening") || active.host.dataset.stage !== "hero" ? 0 : BURST * 1000);
    const t = reduce ? STILL : active.t0 === null ? 0 : (now - active.t0) / 1000;
    active.update(t, reduce ? 1 : dt, active.host.getBoundingClientRect());
    renderer.render(active.scene, active.camera);
    if(!reduce) raf = requestAnimationFrame(draw);
  }
  /* The entrance belongs to the moment the intro wipes away, not to page load. */
  const heroEl = document.querySelector(".hero, .case-hero");
  const heroWaiting = () => heroEl && !heroEl.classList.contains("loaded");
  function kick(){ if(!raf && active){ last = performance.now(); raf = requestAnimationFrame(draw); } }

  function activate(st){
    if(active === st) return;
    active = st;
    if(!st){ cancelAnimationFrame(raf); raf = 0; return; }
    st.host.appendChild(canvas);
    fit(); kick();
  }

  for(const st of stages){ st.size(); st.update(reduce ? STILL : 0, .016, st.host.getBoundingClientRect()); }
  if(guide) guide.size();
  await Promise.all([...stages.map(st => renderer.compileAsync(st.scene, st.camera).then(() => warm(renderer, st.scene, st.camera))), guide && guide.ready()]);

  const seen = new Set();
  const io = new IntersectionObserver(list => {
    list.forEach(e => { const s = stages.find(x => x.host === e.target); s.seen = e.isIntersecting; e.isIntersecting ? seen.add(s) : seen.delete(s); });
    activate(seen.has(active) ? active : [...seen][0] || null);
  });
  hosts.forEach(h => io.observe(h));
  const ro = new ResizeObserver(() => { fit(); kick(); });
  hosts.forEach(h => ro.observe(h));
  if(document.fonts) document.fonts.ready.then(() => { fit(); kick(); });
  if(guide){
    let then = performance.now(), drawn = then;
    const step = now => {
      watch(now - then); then = now;
      if(reduce || now - drawn > 30 || !guide.resting()){
        guide.draw(reduce ? 1 : Math.min(.05, (now - drawn) / 1000)); drawn = now;
      }
      if(!reduce && root.classList.contains("gl")) requestAnimationFrame(step);
    };
    addEventListener("resize", () => { guide.size(); if(reduce) requestAnimationFrame(step); });
    if(document.fonts) document.fonts.ready.then(() => guide.size());
    new ResizeObserver(() => guide.measure()).observe(document.getElementById("main"));
    if(reduce) addEventListener("scroll", () => requestAnimationFrame(step), {passive: true});
    requestAnimationFrame(step);
  }
  root.classList.add("gl-ready");
  dispatchEvent(new Event("scene:ready"));
}
