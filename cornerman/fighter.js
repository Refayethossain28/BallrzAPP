/**
 * Cornerman fighter: draws the 3D boxer that motion.js moves. One WebGL
 * renderer works off screen and its picture is copied into whichever 2D canvas
 * asked, so the app never holds more than one GL context.
 *
 * Two looks: 'graphite' on the heavy bag for punches, 'chrome' in the ring for
 * footwork. Blue is the lead hand and red the rear, as everywhere in the app.
 */
import * as T from './three.module.min.js';
const M = self.CornermanMotion;
const LEAD = 0x3f8cff, REAR = 0xff3b46, ICE = 0x58b2ff;
const BAG = { z: 1.22, r: 0.18, top: 2.16, len: 1.22, pivot: 2.75 };

function parse(buf) {
  const n = new DataView(buf).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))), o = 4 + n, geo = {};
  for (const [k, m] of Object.entries(head.meshes)) {
    const g = geo[k] = new T.BufferGeometry(), pos = new Float32Array(m.v * 3), src = new Int16Array(buf, o + m.pos, m.v * 3);
    for (let i = 0; i < src.length; i++) pos[i] = src[i] / 15000;
    g.setAttribute('position', new T.BufferAttribute(pos, 3));
    g.setAttribute('normal', new T.BufferAttribute(new Int8Array(buf, o + m.nrm, m.v * 3), 3, true));
    g.setAttribute('skinIndex', new T.BufferAttribute(new Uint8Array(buf, o + m.bone, m.v * 4), 4));
    g.setAttribute('skinWeight', new T.BufferAttribute(new Uint8Array(buf, o + m.wgt, m.v * 4), 4, true));
    g.setAttribute('seam', new T.BufferAttribute(new Int8Array(buf, o + m.seam, m.v * 4), 4, true));
    g.setIndex(new T.BufferAttribute(new Uint16Array(buf, o + m.idx, m.t), 1));
  }
  return { hem: head.hem, waist: head.waist, rig: { bones: head.bones, heads: head.heads, extra: head.extra }, geo };
}

/** Standard material plus a snippet that can read `vS` = (distance to seam, side facing, distance to ring, which arm). */
function skin(opts, code) {
  const m = new T.MeshPhysicalMaterial(opts);
  m.onBeforeCompile = (s) => {
    s.uniforms.lead = { value: new T.Color(LEAD) }; s.uniforms.rear = { value: new T.Color(REAR) }; s.uniforms.ice = { value: new T.Color(ICE) };
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 seam; varying vec4 vS; varying vec3 vP;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvS = vec4(seam.x * .1, seam.y, seam.z * .1, seam.w); vP = position;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      varying vec4 vS; varying vec3 vP; uniform vec3 lead, rear, ice;
      float glow(float d, float w){ float a = abs(d), f = fwidth(d) + 1e-5; return (1. - smoothstep(w, w + f * 1.5, a)) + .30 * exp(-a * a / (w * w * 26.)); }
      vec3 limb(){ return vS.w > .3 ? lead : vS.w < -.3 ? rear : ice; }`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + code);
  };
  m.customProgramCacheKey = () => code;
  return m;
}

// Skin under the trunks is never drawn, nor are the bare hands under gloves and wraps.
const hide = (hem, waist) => `if (abs(vP.x) < .30 && vP.y > ${(hem + .05).toFixed(4)} && vP.y < ${(waist - .075).toFixed(4)}) discard;\nif (abs(vS.w) > .3 && vS.z < -.022) discard;\n`;
const LOOKS = {
  graphite: {
    parts: ['body', 'head', 'trunks', 'wraps'],
    body: (hem, waist) => skin({ color: 0x34363b, roughness: .46, metalness: .35, sheen: .5, sheenRoughness: .5, sheenColor: 0x8795a8 }, hide(hem, waist) + `
      float side = smoothstep(.15, .6, vS.y); totalEmissiveRadiance += limb() * (glow(vS.x, .0022) * side + glow(vS.z, .0020) * .9) * 1.15;`),
    head: () => skin({ color: 0x26282c, roughness: .36, metalness: .4, clearcoat: .35, clearcoatRoughness: .4 }, `
      float front = smoothstep(.1, .5, vS.y), jag = vS.x - .006 * sin(vP.y * 95.); totalEmissiveRadiance += ice * glow(jag, .0020) * front * 1.15;`),
    wraps: () => skin({ color: 0x1b1d21, roughness: .8, metalness: 0 }, `
      diffuseColor.rgb *= .75 + .25 * smoothstep(.0, .25, abs(fract(vS.x * 110.) - .5)); totalEmissiveRadiance += limb() * (glow(vS.x - .082, .0022) + glow(vS.x + .004, .0022)) * 1.1;`),
    trunks: () => skin({ color: 0x121417, roughness: .62, metalness: 0, sheen: .2, sheenRoughness: .5, sheenColor: 0x5c6c80, side: T.DoubleSide }, `
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.05,.055,.062), step(0., vS.z)); totalEmissiveRadiance += ice * glow(vS.x, .0022) * smoothstep(.2, .7, vS.y) * .8;`)
  },
  chrome: {
    parts: ['body', 'head', 'trunks', 'gloves', 'boots'],
    body: (hem, waist) => skin({ color: 0xc9ccd2, roughness: .17, metalness: 1, envMapIntensity: 1.25 }, hide(hem, waist) + `
      float side = smoothstep(.15, .6, vS.y), cut = max((1. - smoothstep(.0016, .0036, abs(vS.x))) * side, 1. - smoothstep(.002, .0045, abs(vS.z))); diffuseColor.rgb *= 1. - .92 * cut; roughnessFactor = mix(roughnessFactor, .7, cut);`),
    head: () => skin({ color: 0xb9bcc3, roughness: .12, metalness: 1, envMapIntensity: 1.3 }, `
      float face = smoothstep(-.15, .25, vS.y) * smoothstep(-.085, -.06, vS.z) * (1. - smoothstep(.05, .075, vS.z));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.02), face); metalnessFactor = mix(metalnessFactor, .2, face); totalEmissiveRadiance += rear * (1. - smoothstep(.004, .007, abs(vS.z - .012 + 3. * vS.x * vS.x))) * smoothstep(.0, .3, vS.y) * 3.;`),
    trunks: () => skin({ color: 0x0c0d0f, roughness: .5, metalness: 0, sheen: .25, sheenRoughness: .5, sheenColor: 0x777777, side: T.DoubleSide }, `
      diffuseColor.rgb = mix(diffuseColor.rgb, rear * .55, (1. - smoothstep(.009, .011, abs(vS.x))) * smoothstep(.2, .7, vS.y));`),
    gloves: () => skin({ color: 0x15171a, roughness: .34, metalness: .05, clearcoat: .6, clearcoatRoughness: .3 }, `
      diffuseColor.rgb = mix(limb() * limb() * .62, vec3(.012), step(vS.z, -.022) * step(-.034, vS.z));`),
    boots: () => skin({ color: 0xe9e7e2, roughness: .55, metalness: 0 }, `
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.03), step(vS.z, .0)); diffuseColor.rgb *= 1. - .35 * smoothstep(.2, .8, vS.y) * step(.06, vS.z) * step(.5, fract(vS.z * 90.));`)
  }
};

function mesh(g, m, o = {}) { const x = new T.Mesh(g, m); x.castShadow = o.cast !== false; x.receiveShadow = true; if (o.at) x.position.set(...o.at); return x; }
function texture(w, h, paint) { const c = document.createElement('canvas'); c.width = w; c.height = h; paint(c.getContext('2d'), w, h); const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; t.anisotropy = 4; return t; }

function gym(scene) { // dark room, one heavy bag on a strap
  const g = new T.Group(); scene.add(g);
  const grain = (base, amp) => (c, w, h) => { const d = c.createImageData(w, h); let s = 9; for (let i = 0; i < d.data.length; i += 4) { s = (s * 16807) % 2147483647; const v = base + (s / 2147483647 - .5) * amp; d.data[i] = d.data[i + 1] = v; d.data[i + 2] = v * 1.04; d.data[i + 3] = 255; } c.putImageData(d, 0, 0); };
  const mat = new T.MeshStandardMaterial({ map: texture(256, 256, grain(20, 12)), roughness: .92 }); mat.map.wrapS = mat.map.wrapT = T.RepeatWrapping; mat.map.repeat.set(7, 7);
  const floor = mesh(new T.CircleGeometry(9, 48), mat, { cast: false }); floor.rotation.x = -Math.PI / 2; g.add(floor);
  const swing = new T.Group(); swing.position.set(0, BAG.pivot, BAG.z); g.add(swing);
  const r = BAG.r, L = BAG.len, y = BAG.top - BAG.pivot, pts = [[0, -L], [r * .7, -L], [r * .93, -L + .03], [r, -L + .09]];
  for (let i = 1; i < 30; i++) { const k = i / 30; pts.push([r * (1 + .012 * Math.sin(k * 23) + .025 * Math.sin(Math.PI * k) * (1 - k)), -L + .09 + k * (L - .17)]); } pts.push([r, -.08], [r * .95, -.025], [r * .8, 0], [0, 0]);
  const leather = new T.MeshPhysicalMaterial({ color: 0x0c0d0e, roughness: .5, clearcoat: .18, clearcoatRoughness: .5, bumpMap: texture(256, 256, grain(128, 120)), bumpScale: .6 });
  leather.bumpMap.wrapS = leather.bumpMap.wrapT = T.RepeatWrapping; leather.bumpMap.repeat.set(4, 6);
  const dent = { at: { value: new T.Vector3(0, -1, 0) }, amt: { value: 0 } };
  leather.onBeforeCompile = (s) => { s.uniforms.dAt = dent.at; s.uniforms.dAmt = dent.amt; s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform vec3 dAt; uniform float dAmt;').replace('#include <begin_vertex>', '#include <begin_vertex>\nfloat dd = distance(position, dAt); transformed += normalize(vec3(-position.x * .2, 0., 1.)) * dAmt * exp(-dd * dd / .020);'); };
  const bag = mesh(new T.LatheGeometry(pts.map((p) => new T.Vector2(p[0], p[1])), 56), leather, { at: [0, y, 0] }); swing.add(bag);
  const strap = new T.MeshStandardMaterial({ color: 0x0d0e0f, roughness: .7 }), steel = new T.MeshStandardMaterial({ color: 0x9aa0a8, roughness: .3, metalness: 1 });
  for (const h of [-.10, -L + .16]) swing.add(mesh(new T.TorusGeometry(r + .003, .006, 8, 48).rotateX(Math.PI / 2), strap, { at: [0, y + h, 0] }));
  for (let i = 0; i < 4; i++) { const a = Math.PI / 4 + i * Math.PI / 2, p0 = new T.Vector3(Math.cos(a) * r, y - .12, Math.sin(a) * r), p1 = new T.Vector3(Math.cos(a) * r * .97, y + .01, Math.sin(a) * r * .97), p2 = new T.Vector3(0, -.2, 0); swing.add(mesh(new T.TubeGeometry(new T.CatmullRomCurve3([p0, p1, p2], false, 'catmullrom', .1), 16, .011, 6), strap)); }
  for (let i = 0; i < 14; i++) { const l = mesh(new T.TorusGeometry(.016, .0045, 6, 12), steel, { at: [0, -.18 + i * .027, 0] }); l.rotation.y = (i % 2) * Math.PI / 2; l.scale.y = 1.3; swing.add(l); }
  return { g, swing, dent, bagY: y };
}
function ringSide(scene) { // canvas floor under a warm light, ropes behind, the diamond marked out
  const g = new T.Group(); scene.add(g);
  const canvas = new T.MeshStandardMaterial({ roughness: .95, map: texture(512, 512, (c, w, h) => { c.fillStyle = '#86704f'; c.fillRect(0, 0, w, h); let s = 5; for (let i = 0; i < 5200; i++) { s = (s * 16807) % 2147483647; const x = s % w; s = (s * 16807) % 2147483647; c.fillStyle = s % 2 ? 'rgba(60,40,20,.05)' : 'rgba(255,240,215,.05)'; c.fillRect(x, s % h, 2 + s % 26, 1); } }) });
  canvas.map.wrapS = canvas.map.wrapT = T.RepeatWrapping; canvas.map.repeat.set(3, 3);
  const floor = mesh(new T.PlaneGeometry(7, 7), canvas, { cast: false }); floor.rotation.x = -Math.PI / 2; g.add(floor);
  const wood = new T.MeshStandardMaterial({ color: 0x5a4028, roughness: .7 }), rope = [0xb3232b, 0x8d7350, 0x8d7350].map((c) => new T.MeshStandardMaterial({ color: c, roughness: .6 }));
  for (const [x, z] of [[-2.1, -2.1], [2.1, -2.1], [-2.1, 2.1], [2.1, 2.1]]) g.add(mesh(new T.CylinderGeometry(.07, .07, 1.36, 20), wood, { at: [x, .68, z] }));
  [1.26, .94, .62].forEach((y, i) => { for (const [x, z, ry] of [[0, -2.1, 0], [-2.1, 0, 1], [2.1, 0, 1]]) { const c = mesh(new T.CylinderGeometry(.015, .015, 4.2, 10), rope[i], { at: [x, y, z] }); c.rotation[ry ? 'x' : 'z'] = Math.PI / 2; g.add(c); } });
  const line = new T.LineBasicMaterial({ color: 0xf5e9d2, transparent: true, opacity: .55 }), P = Object.values(M.POINTS).map((p) => new T.Vector3(p[0] * 1.15, .004, p[1] * 1.15)); g.add(new T.LineLoop(new T.BufferGeometry().setFromPoints(P), line));
  const spots = {}; Object.keys(M.POINTS).forEach((k, i) => { const m = new T.MeshBasicMaterial({ color: 0xff2a3a, transparent: true, opacity: .15 }), d = new T.Mesh(new T.CircleGeometry(.07, 32), m); d.rotation.x = -Math.PI / 2; d.position.copy(P[i]); d.position.y = .006; g.add(d); spots[k] = m; });
  return { g, spots };
}
function studio(gl, warm) { // soft boxes for the metal to reflect
  const s = new T.Scene(); s.background = new T.Color(warm ? 0x2a211a : 0x08090b);
  const box = (x, y, z, w, h, c, i) => { const m = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ color: new T.Color(c).multiplyScalar(i), side: T.DoubleSide })); m.position.set(x, y, z); m.lookAt(0, 0, 0); s.add(m); };
  box(0, 6, 0, 5, 5, warm ? 0xffe2b8 : 0xffffff, 5); box(7, 2, -3, 2, 7, 0xffffff, warm ? 4 : 3); box(-7, 2, 2, 2, 7, warm ? 0xffc890 : 0xbcd4ff, 2.6); box(3, 1, 8, 1.4, 6, 0xffffff, warm ? 3 : 1.2); box(-4, 1.5, -8, 2, 6, 0xffffff, 2);
  if (warm) { box(0, -5, 0, 12, 12, 0x8a6a44, .9); box(-3, 2.5, 7, 2.2, 5, 0xfff2df, 3.2); box(6, 4, 5, 2, 3, 0xffffff, 5); box(-6, -1, -5, 3, 3, 0xffb070, 1.4); }
  const p = new T.PMREMGenerator(gl), t = p.fromScene(s, .02).texture; p.dispose(); return t;
}

export async function load(base) {
  const { rig, geo, hem, waist } = parse(await (await fetch(new URL('fighter.bin', base))).arrayBuffer());
  const canvas = document.createElement('canvas'), gl = new T.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
  let lost = false; canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; }); canvas.addEventListener('webglcontextrestored', () => { lost = false; });
  gl.shadowMap.enabled = true; gl.shadowMap.type = T.PCFSoftShadowMap; gl.toneMapping = T.ACESFilmicToneMapping; gl.outputColorSpace = T.SRGBColorSpace;
  const bones = rig.bones.map(() => { const b = new T.Bone(); b.matrixAutoUpdate = b.matrixWorldAutoUpdate = false; return b; });
  const skeleton = new T.Skeleton(bones, rig.heads.map((h) => new T.Matrix4().makeTranslation(-h[0], -h[1], -h[2])));
  const sets = {};
  for (const look of ['graphite', 'chrome']) {
    const warm = look === 'chrome', scene = new T.Scene(); scene.background = new T.Color(warm ? 0x080605 : 0x0f1114); scene.fog = new T.Fog(scene.background, warm ? 4.6 : 4.4, warm ? 8.5 : 8); scene.environment = studio(gl, warm); scene.environmentIntensity = warm ? 1.1 : .6;
    for (const part of LOOKS[look].parts) { const m = new T.SkinnedMesh(geo[part], LOOKS[look][part](hem, waist)); m.bind(skeleton, new T.Matrix4()); m.frustumCulled = false; m.castShadow = m.receiveShadow = true; scene.add(m); }
    const spot = (c, i, x, y, z, tx, ty, tz, a, cast) => { const l = new T.SpotLight(c, i, 0, a, .7, 1.6); l.position.set(x, y, z); l.target.position.set(tx, ty, tz); if (cast) { l.castShadow = true; l.shadow.mapSize.set(1024, 1024); l.shadow.bias = -.0004; l.shadow.normalBias = .02; l.shadow.radius = 5; l.shadow.camera.near = 1; l.shadow.camera.far = 9; } scene.add(l, l.target); return l; };
    if (warm) { spot(0xffd9a6, 50, .6, 4.6, 1.0, 0, 0, 0, .62, true); spot(0xfff0dc, 20, 2.4, 2.6, 3.0, 0, 1, 0, .6); spot(0xff5a3c, 10, -2.6, 2, -2.2, 0, 1.2, 0, .7); }
    else { spot(0xeaf2ff, 70, 1.6, 4.3, 1.5, 0, .8, .2, .62, true); spot(0xbfd6ff, 46, -1.6, 2.6, -2.6, 0, 1.2, 0, .6); spot(0xffffff, 34, 3.6, 1.8, 2.8, 0, 1.1, .2, .6); spot(0xdfe9ff, 22, 3.2, 2.4, -2.4, 0, 1.1, 0, .6); }
    sets[look] = { scene, room: warm ? ringSide(scene) : gym(scene) };
  }
  const cam = new T.PerspectiveCamera(27, 1, .1, 30), m4 = new T.Matrix4();
  let size = '';

  function place(w, h, o) { // frame the boxer, and the bag when it is there
    const a = o.view * Math.PI / 180, ring = o.look === 'chrome', cz = ring ? 0 : +.40 * Math.abs(Math.sin(a)), cy = ring ? .84 : .98, needW = ring ? 1.7 : 1.15 + .78 * Math.abs(Math.sin(a)), needH = ring ? 2.1 : 2.08, f = Math.tan(cam.fov * Math.PI / 360);
    const d = Math.max(needH / 2 / f, needW / 2 / f / (w / h)) * (o.zoom || 1), el = ring ? .17 : .05;
    cam.aspect = w / h; cam.position.set(Math.sin(a) * Math.cos(el) * d, cy + Math.sin(el) * d, cz + Math.cos(a) * Math.cos(el) * d); cam.lookAt(0, cy, cz); cam.updateProjectionMatrix(); cam.updateMatrixWorld();
    const fog = sets[o.look].scene.fog; fog.near = d + .2; fog.far = d + 4; // a tall screen stands further back; don't let it lose the boxer
  }
  /** Draw into g at box. o: {moves, t, gap, loop, clock, view, look, stance, drop, fx} */
  function draw(g, box, o) {
    if (lost) return false;
    const k = Math.min(1, 1200 / box.h), w = Math.max(2, Math.round(box.w * k)), h = Math.max(2, Math.round(box.h * k)), key = w + 'x' + h; if (key !== size) { size = key; gl.setSize(w, h, false); }
    const look = o.look || 'graphite', set = sets[look], flip = o.stance === 'southpaw', moves = flip ? o.moves.map((m) => ({ SL: 'SR', SR: 'SL', DL: 'DR', DR: 'DL' })[m] || m) : o.moves;
    const bag = o.bag !== false && Math.abs(Math.sin(o.view * Math.PI / 180)) > .55; // from the front it would hide the boxer
    place(w, h, { view: o.view, look, zoom: o.zoom });
    const at = (t) => {
      const s = M.pose(moves, t, { gap: o.gap, loop: o.loop, clock: o.clock === undefined ? t : o.clock + t - o.t, drop: o.drop }), J = M.solve(rig, s.p);
      rig.bones.forEach((b, i) => { const r = J[b].r, p = J[b].p; bones[i].matrixWorld.set(r[0], r[1], r[2], p[0], r[3], r[4], r[5], p[1], r[6], r[7], r[8], p[2], 0, 0, 0, 1); });
      if (look === 'graphite') {
        const R = set.room, last = s.where.hits.slice().sort((a, b) => a.ago - b.ago)[0]; R.swing.rotation.x = -M.bagSwing(s.where.hits); R.g.visible = true; R.swing.visible = bag; R.dent.amt.value = 0;
        if (last && last.ago < 260) { const mv = M.MOVES[last.code], tg = mv.keys[1][2][mv.hand + 't'] || M.GUARD[mv.hand + 't']; R.dent.at.value.set(tg[0], tg[1] - BAG.top, -BAG.r); R.dent.amt.value = .055 * mv.power * Math.exp(-last.ago / 90); }
      } else for (const k in set.room.spots) { const on = s.where.cur && M.MOVES[s.where.cur.code].foot === k; set.room.spots[k].opacity = on ? 1 : .16; }
      gl.render(set.scene, cam); return s;
    };
    const paint = (alpha) => { g.save(); g.globalAlpha = alpha; if (flip) { g.translate(box.x * 2 + box.w, 0); g.scale(-1, 1); } g.drawImage(canvas, box.x, box.y, box.w, box.h); g.restore(); };
    // smear the fast part of a punch, as a camera would
    const c = M.locate(moves, o.t, o.gap || 0, o.loop).cur, mv = c && M.MOVES[c.code], fast = mv && mv.hand && c.t > mv.strike - 75 && c.t < mv.strike - 4;
    let s;
    if (fast) { at(o.t - 11); paint(1); at(o.t - 5.5); paint(.5); s = at(o.t); paint(.45); } else { s = at(o.t); paint(1); }
    if (o.fx !== false && bag && look === 'graphite') s.where.hits.forEach((hit) => { // ring of light where the punch lands
      if (hit.ago > 420) return; const mv2 = M.MOVES[hit.code], tg = mv2.keys[1][2][mv2.hand + 't'] || M.GUARD[mv2.hand + 't'], v = new T.Vector3(tg[0], tg[1], BAG.z - BAG.r).project(cam), u = hit.ago / 420;
      const x = box.x + (flip ? 1 - (v.x + 1) / 2 : (v.x + 1) / 2) * box.w, y = box.y + (1 - v.y) / 2 * box.h, r = box.h * (.022 + .062 * (1 - (1 - u) ** 3)), col = mv2.hand === 'L' ? '110,170,255' : '255,92,102', al = (1 - u) ** 1.5;
      g.save(); g.lineCap = 'round'; for (const [lw, a] of [[.016, .22], [.005, 1]]) { g.strokeStyle = `rgba(${col},${a * al})`; g.lineWidth = lw * box.h; g.beginPath(); g.arc(x, y, r, 0, 7); g.stroke(); }
      g.beginPath(); for (let i = 0; i < 12; i++) { const a = i * Math.PI / 6; g.moveTo(x + Math.cos(a) * r * .86, y + Math.sin(a) * r * .86); g.lineTo(x + Math.cos(a) * r * 1.16, y + Math.sin(a) * r * 1.16); } g.lineWidth = .0035 * box.h; g.stroke();
      if (u < .25) { g.fillStyle = `rgba(255,255,255,${1 - u * 4})`; g.beginPath(); g.arc(x, y, box.h * .012, 0, 7); g.fill(); } g.restore();
    });
    return s.where;
  }
  return { draw, rig };
}
