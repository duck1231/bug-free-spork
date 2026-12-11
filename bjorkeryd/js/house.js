"use strict";
// ======================================================================= the cottage: falu red, white trim, on a stone plinth
// The house group sits at y = HY; everything below uses house-local y (0 = floor). x and z equal world x and z.
const house = new THREE.Group(); house.position.y = HY; world.add(house);
P = house;
const S = { tvOn: false, pcOn: false, pcT: 0, tvT: 0, stereoOn: false, floorLampOn: false }; // interior state
const seats = [];
function seat(x, z, yaw, topY, label, type = "sit", o = {}) {
  const s = Object.assign({ x, z, yaw, topY, type, fy: HY, label }, o); seats.push(s);
  addInteract({ x: o.ix ?? x, z: o.iz ?? z, r: o.r ?? 1.1, label: () => label, act: () => sitDown(s), seat: s });
  return s;
}

const DOOR = (a) => ({ a: a - .6, b: a + .6, lo: 0, hi: 2.1 });
const WIN = (a, b, lo = .9, hi = 2.1) => ({ a, b, lo, hi });
// exterior walls (outside face = red falu boards)
wall("x", 6, -8.1, -1.5, M.kitchen, M.red, [WIN(-6.6, -5.4), WIN(-4.2, -3.0)]);
wall("x", 6, -1.5, 1.5, M.hall, M.red, [DOOR(0)]);
wall("x", 6, 1.5, 8.1, M.living, M.red, [WIN(2.6, 3.8), WIN(5.0, 6.2)]);
wall("x", -6, -8.1, -1.5, M.red, M.bathWall, [WIN(-5.5, -4.3, 1.25, 2.05)]);
wall("x", -6, -1.5, 1.5, M.red, M.hall, [DOOR(0)]);
wall("x", -6, 1.5, 8.1, M.red, M.bed, [WIN(3.6, 5.2)]);
wall("z", -8, -5.9, .5, M.red, M.bathWall);
wall("z", -8, .5, 5.9, M.red, M.kitchen, [WIN(2.6, 3.9, 1.05, 2.0)]);
wall("z", 8, -5.9, -.5, M.bed, M.red, [WIN(-4.2, -2.8)]);
wall("z", 8, -.5, 5.9, M.living, M.red, [WIN(3.8, 5.2)]);
// interior walls
wall("z", -1.5, -5.9, .5, M.bathWall, M.hall, [DOOR(-3)]);
wall("z", -1.5, .5, 5.9, M.kitchen, M.hall, [DOOR(3)]);
wall("z", 1.5, -5.9, -.5, M.hall, M.bed, [DOOR(-3)]);
wall("z", 1.5, -.5, 5.9, M.hall, M.living, [DOOR(3)]);
wall("x", .5, -7.9, -1.6, M.bathWall, M.kitchen);
wall("x", -.5, 1.6, 7.9, M.bed, M.living);
// floors, ceiling
plane(6.5, 5.5, M.lino, -4.75, .005, 3.25, undefined, .6);
plane(6.5, 6.5, M.bathFloor, -4.75, .005, -2.75, undefined, .4);
plane(3, 12, M.parquet, 0, .005, 0, undefined, 1);
plane(6.5, 6.5, M.parquet, 4.75, .005, 2.75, undefined, 1);
plane(6.5, 5.5, M.parquet, 4.75, .005, -3.25, undefined, 1);
{ const c = plane(16.2, 12.2, M.ceiling, 0, H, 0, Math.PI / 2, 1); c.castShadow = true; camBlock.push(c); }
box(16.4, .18, 12.4, M.white, 0, H, 0);
// roof, gables that meet the roof slope, white barge boards and corner boards
gableRoof(0, 0, 17.2, 6.75, 2.68, 4.7, M.roof);
for (const s of [-1, 1]) {
  gableWall(s * 8.1, 0, Math.PI / 2, 6.1, H, 4.7, gableMat, undefined, .27);
  for (const k of [-1, 1]) bargeBoard(s * 8.63, k * 6.85, 2.73, 0, 4.77, false);
  box(.5, .32, .05, M.trim, s * 8.13, 3.5, 0, { cast: false }).rotation.y = Math.PI / 2; // gable vent
}
for (const x of [-8.1, 8.1]) for (const z of [-6.1, 6.1]) box(.24, H + .05, .24, M.trim, x, 0, z);
// two white chimneys: the open fireplace (right) and the old kitchen stove (left)
box(.62, 1.6, .62, M.plaster, 3.7, 3.85, -.5); box(.74, .07, .74, M.soot, 3.7, 5.45, -.5);
box(.55, 1.55, .55, M.plaster, -3.6, 3.85, .35); box(.67, .07, .67, M.soot, -3.6, 5.4, .35);
box(16.5, HY, 12.5, M.stone, 0, -HY, 0, { cast: false }); // plinth

// ---------------------------------------------------------------- windows: two casement sashes with three panes each
const windows = [];
function windowAt(axis, c, a, b, lo, hi, outSign, ip) {
  const w = b - a, h = hi - lo, mid = (a + b) / 2;
  const g = new THREE.Group(); house.add(g);
  if (axis === "x") { g.position.set(mid, lo, c); g.rotation.y = outSign < 0 ? Math.PI : 0; }
  else { g.position.set(c, lo, mid); g.rotation.y = outSign < 0 ? -Math.PI / 2 : Math.PI / 2; }
  const fr = .07; // local +z points outdoors
  box(w + .1, fr, .26, M.trim, 0, -.02, 0, { parent: g }); box(w + .1, fr, .26, M.trim, 0, h - fr + .02, 0, { parent: g });
  box(fr, h, .26, M.trim, -w / 2 - .02, 0, 0, { parent: g }); box(fr, h, .26, M.trim, w / 2 + .02, 0, 0, { parent: g });
  box(w + .2, .05, .3, M.trim, 0, -.07, -.06, { parent: g, cast: false }); // inner sill
  box(w + .34, .12, .04, M.trim, 0, h + .02, .125, { parent: g }); box(w + .44, .05, .1, M.trim, 0, h + .14, .14, { parent: g });
  box(.11, h + .1, .04, M.trim, -w / 2 - .11, -.04, .125, { parent: g }); box(.11, h + .1, .04, M.trim, w / 2 + .11, -.04, .125, { parent: g });
  box(w + .36, .06, .16, M.trim, 0, -.12, .16, { parent: g });
  const sashes = [];
  for (const s of [-1, 1]) {
    const hinge = dyn(new THREE.Group()); hinge.position.set(s * w / 2, 0, .06); g.add(hinge);
    const sw = w / 2, sash = new THREE.Group(); sash.position.x = -s * sw / 2; hinge.add(sash);
    const f = .05;
    box(sw, f, .05, M.trim, 0, 0, 0, { parent: sash }); box(sw, f, .05, M.trim, 0, h - f, 0, { parent: sash });
    box(f, h, .05, M.trim, -sw / 2 + f / 2, 0, 0, { parent: sash }); box(f, h, .05, M.trim, sw / 2 - f / 2, 0, 0, { parent: sash });
    for (const k of [.34, .67]) box(sw - f * 2, .03, .035, M.trim, 0, h * k, 0, { parent: sash, cast: false });
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(sw - .08, h - .08), M.glass); glass.position.y = h / 2; sash.add(glass);
    compact(hinge);
    sashes.push({ hinge, s });
  }
  const cm = M.fabric(["#e8d9a8", "#f0f0e8", "#d98c5f", "#9fc2d8"][windows.length % 4]);
  const curtains = [];
  for (const s of [-1, 1]) curtains.push(dyn(box(.28, h + .35, .05, cm, s * (w / 2 + .12), -.1, -.22, { parent: g, cast: false })));
  box(w + .8, .04, .04, M.chrome, 0, h + .27, -.22, { parent: g, cast: false });
  const blk = new THREE.Mesh(new THREE.PlaneGeometry(w, h), M.glass); blk.visible = false; blk.position.y = h / 2; g.add(blk); camBlock.push(blk);
  const win = { g, sashes, curtains, open: 0, target: 0 };
  windows.push(win);
  g.updateWorldMatrix(true, true);
  const p = new THREE.Vector3(0, 0, -.9); g.localToWorld(p); if (ip) p.set(ip[0], 0, ip[1]);
  addInteract({ x: p.x, z: p.z, r: 1.35, label: () => win.target ? "Stäng fönstret" : "Öppna fönstret", act: () => { win.target = win.target ? 0 : 1; sfx.window(); } });
  return win;
}
windowAt("x", 6, -6.6, -5.4, .9, 2.1, 1); windowAt("x", 6, -4.2, -3.0, .9, 2.1, 1);
windowAt("x", 6, 2.6, 3.8, .9, 2.1, 1); windowAt("x", 6, 5.0, 6.2, .9, 2.1, 1);
windowAt("x", -6, -5.5, -4.3, 1.25, 2.05, -1);
windowAt("x", -6, 3.6, 5.2, .9, 2.1, -1);
windowAt("z", -8, 2.6, 3.9, 1.05, 2.0, -1, [-6.8, 3.75]);
windowAt("z", 8, -4.2, -2.8, .9, 2.1, 1);
windowAt("z", 8, 3.8, 5.2, .9, 2.1, 1);

// ---------------------------------------------------------------- doors (hinged, collide when closed)
const doors = [];
function doorAt(axis, c, a, openDir, hingeSide, label, outer) {
  const g = new THREE.Group(); house.add(g);
  if (axis === "z") { g.position.set(c, 0, a); g.rotation.y = Math.PI / 2; } else g.position.set(a, 0, c);
  box(1.32, .1, .26, M.trim, 0, 2.1, 0, { parent: g }); box(.08, 2.1, .26, M.trim, -.62, 0, 0, { parent: g }); box(.08, 2.1, .26, M.trim, .62, 0, 0, { parent: g });
  const hinge = dyn(new THREE.Group()); hinge.position.set(hingeSide * .58, 0, 0); g.add(hinge);
  const panel = new THREE.Group(); panel.position.x = -hingeSide * .58; hinge.add(panel);
  const pm = box(1.14, 2.06, .045, outer ? M.doorOut : M.door, 0, .02, 0, { parent: panel }); camBlock.push(pm);
  if (outer) {
    const gl = new THREE.Mesh(new THREE.PlaneGeometry(.7, .45), M.glass); gl.position.set(0, 1.62, 0); panel.add(gl);
    for (const y of [1.36, 1.86]) box(.8, .06, .06, M.trim, 0, y, 0, { parent: panel, cast: false });
    for (const x of [-.37, .37]) box(.06, .56, .06, M.trim, x, 1.36, 0, { parent: panel, cast: false });
    box(.8, .62, .06, M.color("#25463a", .5), 0, .28, 0, { parent: panel, cast: false });
  } else for (const yy of [.35, 1.2]) box(.8, .7, .055, M.color("#e7e3d6", .5), 0, yy, 0, { parent: panel, cast: false });
  for (const zz of [-.05, .05]) box(.12, .03, .03, M.chrome, -hingeSide * .41, 1.0, zz, { parent: panel, cast: false });
  compact(hinge);
  const d = { g, hinge, openDir, hingeSide, ang: 0, target: 0, label };
  g.updateWorldMatrix(true, true);
  const p0 = new THREE.Vector3(-.62, 0, -.06), p1 = new THREE.Vector3(.62, 0, .06); g.localToWorld(p0); g.localToWorld(p1);
  d.solid = rect(Math.min(p0.x, p1.x), Math.min(p0.z, p1.z), Math.max(p0.x, p1.x), Math.max(p0.z, p1.z), () => Math.abs(d.ang) < .5);
  doors.push(d);
  const wp = new THREE.Vector3(); g.getWorldPosition(wp);
  addInteract({ x: wp.x, z: wp.z, r: 1.5, anyZone: true, label: () => (d.target ? "Stäng " : "Öppna ") + label, act: () => { d.target = d.target ? 0 : 1; d.target ? sfx.doorOpen() : sfx.doorClose(); } });
  return d;
}
doorAt("x", 6, 0, -1, 1, "ytterdörren", true);
doorAt("x", -6, 0, 1, -1, "bakdörren", true);
doorAt("z", -1.5, 3, -1, -1, "köksdörren");
doorAt("z", -1.5, -3, -1, 1, "badrumsdörren");
doorAt("z", 1.5, 3, 1, 1, "vardagsrumsdörren");
doorAt("z", 1.5, -3, 1, -1, "dörren till Johans rum");

// ---------------------------------------------------------------- porch (farstukvist) and back steps
{
  box(3.0, .1, 1.8, M.deck, 0, -.1, 7.0); box(3.0, HY - .1, 1.8, M.white, 0, -HY, 7.0, { cast: false });
  box(2.0, .24, .3, M.deck, 0, -HY, 8.05); box(2.0, .12, .3, M.deck, 0, -HY, 8.35);
  for (const [x, z] of [[-1.42, 6.2], [1.42, 6.2], [-1.42, 7.82], [1.42, 7.82]]) box(.12, 2.45, .12, M.trim, x, 0, z);
  const rail = (x0, z0, x1, z1) => {
    const len = Math.hypot(x1 - x0, z1 - z0), ax = Math.abs(x1 - x0) > Math.abs(z1 - z0), cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    for (const y of [.12, .86]) box(ax ? len : .06, .06, ax ? .06 : len, M.trim, cx, y, cz);
    const n = Math.max(2, Math.floor(len / .13)); for (let i = 1; i < n; i++) { const t = i / n; box(.04, .74, .04, M.trim, x0 + (x1 - x0) * t, .12, z0 + (z1 - z0) * t, { cast: false }); }
    rect(Math.min(x0, x1) - .07, Math.min(z0, z1) - .07, Math.max(x0, x1) + .07, Math.max(z0, z1) + .07);
  };
  rail(-1.42, 6.25, -1.42, 7.78); rail(1.42, 6.25, 1.42, 7.78); rail(-1.42, 7.82, -1.02, 7.82); rail(1.42, 7.82, 1.02, 7.82);
  rect(-1.55, 7.85, -1.0, 8.6); rect(1.0, 7.85, 1.55, 8.6); // step sides
  gableRoof(0, 7.0, 2.4, 1.72, 2.45, 3.32, M.roof, { alongZ: true });
  for (const k of [-1, 1]) bargeBoard(8.22, k * 1.78, 2.5, 0, 3.4, true);
  // decorated gable (snickarglädje): white boards with a carved sunburst
  const gt = tex(256, 128, (g2, w, h) => { g2.fillStyle = "#f4f1e8"; g2.fillRect(0, 0, w, h); g2.strokeStyle = "#cfc8b8"; for (let x = 0; x < w; x += 16) { g2.beginPath(); g2.moveTo(x, 0); g2.lineTo(x, h); g2.stroke(); }
    g2.strokeStyle = "#9b2a1d"; g2.lineWidth = 3; for (let i = 0; i <= 10; i++) { const a = Math.PI + i / 10 * Math.PI; g2.beginPath(); g2.moveTo(w / 2, h - 4); g2.lineTo(w / 2 + Math.cos(a) * 70, h - 4 + Math.sin(a) * 70); g2.stroke(); }
    g2.fillStyle = "#ffd23c"; g2.beginPath(); g2.arc(w / 2, h - 4, 18, Math.PI, 0); g2.fill(); g2.strokeStyle = "#f4f1e8"; g2.lineWidth = 6; g2.beginPath(); g2.arc(w / 2, h - 4, 76, Math.PI, 0); g2.stroke(); });
  const sh = new THREE.Shape(); sh.moveTo(-1.72, 0); sh.lineTo(1.72, 0); sh.lineTo(0, .87); sh.lineTo(-1.72, 0);
  const gg = new THREE.ShapeGeometry(sh); const uv = gg.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) + 1.72) / 3.44, uv.getY(i) / .87);
  const gm = new THREE.Mesh(gg, std({ map: gt, roughness: .7, side: THREE.DoubleSide })); gm.position.set(0, 2.45, 8.12); gm.castShadow = true; house.add(gm);
  box(3.5, .1, .06, M.trim, 0, 2.38, 8.15, { cast: false });
  plane(3.0, 1.9, M.boards, 0, 2.43, 7.0, Math.PI / 2);
  // bench on the porch
  const bg = group(-1.08, 7.0, Math.PI / 2); box(1.2, .05, .38, M.trim, 0, .42, 0, { parent: bg }); box(1.2, .42, .04, M.trim, 0, .45, -.17, { parent: bg });
  for (const a of [-1, 1]) for (const b of [-1, 1]) box(.05, .42, .05, M.trim, a * .55, 0, b * .15, { parent: bg }); solid(bg, 0);
  seat(-.86, 7.0, Math.PI / 2, .47, "Sätt dig på farstukvisten");
  // lantern, house sign, door mat, flower pots
  box(.16, .26, .14, M.iron, .86, 1.82, 6.18); box(.11, .18, .1, std({ color: "#fff3c8", emissive: "#ffd27a", emissiveIntensity: 1.2 }), .86, 1.86, 6.2, { cast: false });
  const signT = tex(256, 96, (g2, w, h) => { g2.fillStyle = "#1f4f9c"; g2.fillRect(0, 0, w, h); g2.strokeStyle = "#fff"; g2.lineWidth = 6; g2.strokeRect(6, 6, w - 12, h - 12); g2.fillStyle = "#fff"; g2.font = "bold 40px Rubik,sans-serif"; g2.textAlign = "center"; g2.fillText("BJÖRKERYD", w / 2, 63); });
  box(.42, .16, .02, std({ map: signT, roughness: .3 }), -.98, 1.8, 6.12, { cast: false, tile: 0 });
  box(.9, .015, .5, M.color("#6b4a2e", 1), 0, 0, 6.5, { cast: false });
  for (const s of [-1, 1]) { cyl(.14, .1, .24, M.color("#b5623a", .8), s * .82, -.12, 8.05); const f = new THREE.Mesh(new THREE.IcosahedronGeometry(.17, 1), M.color(s < 0 ? "#d9344a" : "#e8a33a", .8)); f.position.set(s * .82, .22, 8.05); house.add(f); }
  // back landing
  box(1.8, .1, .9, M.deck, 0, -.1, -6.55); box(1.8, HY - .1, .9, M.white, 0, -HY, -6.55, { cast: false });
  box(1.8, .24, .3, M.deck, 0, -HY, -7.15); box(1.8, .12, .3, M.deck, 0, -HY, -7.45);
}
// heights of the raised areas (world y), used by the player and the camera
function houseHeight(x, z) {
  if (Math.abs(x) <= 8.15 && Math.abs(z) <= 6.15) return HY;
  if (Math.abs(x) <= 1.5 && z > 6.1 && z <= 7.92) return HY;
  if (Math.abs(x) <= 1.0 && z > 7.92 && z <= 8.2) return .24;
  if (Math.abs(x) <= 1.0 && z > 8.2 && z <= 8.5) return .12;
  if (Math.abs(x) <= .9 && z < -6.1 && z >= -7.0) return HY;
  if (Math.abs(x) <= .9 && z < -7.0 && z >= -7.3) return .24;
  if (Math.abs(x) <= .9 && z < -7.3 && z >= -7.6) return .12;
  return null;
}

// ---------------------------------------------------------------- lights and switches
function roomLight(key, x, z, int = 1.1, col = "#ffe2b8", bulb, y = 2.3) {
  const src = lightSrc(x, HY + y, z, col, int, 6.8, 1.2);
  if (!bulb) { bulb = new THREE.Mesh(new THREE.SphereGeometry(.17, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), std({ color: "#fffaf0", emissive: col, emissiveIntensity: 1, roughness: .3 })); bulb.rotation.x = Math.PI; bulb.position.set(x, 2.6, z); house.add(bulb); }
  roomLights[key] = { src, base: int, on: true, bulb };
}
function lampToggle(key, wx, z, dir, label) {
  box(.025, .13, .09, M.trim, wx, 1.12, z, { cast: false }); box(.02, .05, .03, M.color("#d8d4c8", .5), wx + dir * .01, 1.16, z, { cast: false });
  addInteract({ x: wx + dir * .6, z, r: 1.0, label: () => (roomLights[key].on ? "Släck " : "Tänd ") + label, act: () => { const L = roomLights[key]; L.on = !L.on; L.bulb.material.emissiveIntensity = L.on ? 1 : 0; sfx.click(); } });
}

// ---------------------------------------------------------------- hall
box(1.0, .012, 8.4, std({ map: T.rag, roughness: 1 }), 0, .006, .3, { cast: false });
{ const g = group(1.18, 5.2); box(.36, .5, 1.1, M.pine, 0, 0, 0, { parent: g, solid: true });
  for (let i = 0; i < 3; i++) box(.24, .1, .3, M.color(["#2b2b2b", "#e0e0e0", "#7a4b2a"][i]), -.02, .52, -.35 + i * .36, { parent: g }); }
{ box(.06, .12, 1.4, M.pine, -1.37, 1.7, 5.0); for (let i = 0; i < 3; i++) box(.18, .75, .42, M.fabric(["#2f5fa8", "#c23b2a", "#3b6b3a"][i]), -1.28, .95, 4.55 + i * .45); rect(-1.45, 4.3, -1.15, 5.75); }
{ const g = group(1.15, .6); box(.4, .75, .6, M.teak, 0, 0, 0, { parent: g, solid: true }); box(.22, .08, .26, M.color("#e8e2cf", .4), 0, .75, 0, { parent: g }); box(.06, .05, .22, M.color("#e8e2cf", .4), -.05, .83, 0, { parent: g });
  addInteract({ x: .7, z: .6, r: .9, label: () => "Lyft luren", act: () => { sfx.dial(); toast("Tut… ingen svarar. Alla är nog ute och badar."); } }); }
{ cyl(.22, .16, .4, M.color("#b5623a", .8), 1.05, 0, -5.45, { solid: true }); const pl = new THREE.Mesh(new THREE.IcosahedronGeometry(.45, 1), M.color("#3f7a35", .9)); pl.position.set(1.05, .85, -5.45); pl.castShadow = true; house.add(pl); }
{ const p = plane(.5, .7, std({ map: POSTERS.art, roughness: .6 }), -1.39, 1.55, -1.2, 0); p.rotation.y = Math.PI / 2; }
roomLight("hall", 0, 1.5, .8); lampToggle("hall", 1.39, 4.2, -1, "i hallen");

// ---------------------------------------------------------------- living room (x 1.5..8, z -0.5..6) with the open fireplace
plane(3.2, 2.4, std({ map: T.rug, roughness: 1 }), 5.0, .012, 2.25, undefined, 3.2);
{ const g = group(5.0, 3.35, Math.PI), fab = M.fabric("#3a6a8c");
  box(2.2, .42, .95, fab, 0, .02, 0, { parent: g }); box(2.2, .5, .22, fab, 0, .44, -.37, { parent: g });
  for (const s of [-1, 1]) box(.22, .62, .95, fab, s * 1.0, .02, 0, { parent: g });
  for (let i = -1; i <= 1; i++) box(.64, .1, .7, M.fabric("#4b7da0"), i * .66, .44, .08, { parent: g });
  box(.4, .3, .12, M.fabric("#e8c13a"), -.7, .55, -.22, { parent: g, cast: false }).rotation.z = .15;
  solid(g, .02);
  for (let i = -1; i <= 1; i++) seat(5.0 + i * .66, 3.15, Math.PI, .54, "Sätt dig i soffan");
}
{ const g = group(5.0, 1.85, Math.PI / 2); box(.6, .05, 1.1, M.teak, 0, .4, 0, { parent: g }); for (const a of [-1, 1]) for (const b of [-1, 1]) box(.05, .4, .05, M.teak, a * .25, 0, b * .5, { parent: g }); solid(g, 0);
  box(.25, .03, .18, M.color("#d94a3a"), 4.8, .45, 1.8); cyl(.04, .035, .1, M.color("#f2f2f2", .3), 5.3, .45, 1.95); cyl(.05, .05, .02, M.color("#2b2b2b"), 5.15, .45, 1.7); }
// TV on a bench against the back wall, beside the fireplace
const tvCanvas = document.createElement("canvas"); tvCanvas.width = 256; tvCanvas.height = 192; const tvg = tvCanvas.getContext("2d");
const tvTex = new THREE.CanvasTexture(tvCanvas); tvTex.encoding = THREE.sRGBEncoding;
const tvMat = new THREE.MeshBasicMaterial({ color: "#0b0f0c", toneMapped: false });
{ const g = group(6.75, -.15);
  box(1.6, .5, .5, M.teak, 0, 0, 0, { parent: g }); box(.42, .08, .3, M.black, -.45, .5, .05, { parent: g });
  box(.82, .66, .6, M.color("#2b2b2d", .5), .15, .5, -.05, { parent: g });
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(.62, .47), tvMat); scr.position.set(.1, .84, .255); g.add(scr);
  box(.08, .3, .02, M.color("#444"), .5, .62, .26, { parent: g }); solid(g, .02);
  addInteract({ x: 6.75, z: .85, r: 1.15, label: () => S.tvOn ? "Stäng av TV:n" : "Sätt på TV:n", act: () => { S.tvOn = !S.tvOn; tvMat.map = S.tvOn ? tvTex : null; tvMat.color.set(S.tvOn ? "#ffffff" : "#0b0f0c"); tvMat.needsUpdate = true; sfx.tv(S.tvOn); } }); }
{ const g = group(2.45, 2.05, 2.5); const fab = M.fabric("#a6502d");
  box(.9, .42, .85, fab, 0, .02, 0, { parent: g }); box(.9, .5, .2, fab, 0, .44, -.33, { parent: g }); for (const s of [-1, 1]) box(.16, .6, .85, fab, s * .37, .02, 0, { parent: g }); solid(g, .02);
  seat(2.5, 1.97, 2.5, .46, "Sätt dig i fåtöljen"); }
{ const g = group(1.75, 5.0, Math.PI / 2); box(1.4, 2.0, .34, M.teak, 0, 0, 0, { parent: g }); solid(g, 0);
  for (let r = 0; r < 4; r++) { box(1.3, .03, .3, M.teak, 0, .4 + r * .45, .02, { parent: g }); for (let i = 0; i < 9; i++) if (rnd() > .2) box(.06 + rnd() * .05, .24 + rnd() * .1, .22, M.color(`hsl(${rnd() * 360},45%,${35 + rnd() * 20}%)`), -.55 + i * .13, .43 + r * .45, .04, { parent: g, cast: false }); } }
{ const g = group(7.0, 5.65); box(1.1, .6, .45, M.teak, 0, 0, 0, { parent: g }); solid(g, .02);
  box(.5, .14, .32, M.black, 0, .6, 0, { parent: g }); box(.5, .1, .32, M.color("#3a3a3c", .4), 0, .74, 0, { parent: g });
  for (const s of [-1, 1]) { box(.2, .3, .2, M.color("#2a2a2a", .6), s * .42, .6, 0, { parent: g }); cyl(.06, .06, .02, M.color("#111"), s * .42, .72, .1, { parent: g }).rotation.x = Math.PI / 2; }
  addInteract({ x: 7.0, z: 5.0, r: 1.05, label: () => S.stereoOn ? "Stäng av musiken" : "Sätt på musiken", act: () => { S.stereoOn = !S.stereoOn; S.stereoOn ? music.start("stereo") : music.stop("stereo"); sfx.click(); if (S.stereoOn) taskDone("stereo"); } }); }
{ cyl(.2, .14, .35, M.color("#c46b40", .8), 7.55, 0, 4.1, { solid: true }); const pl = new THREE.Mesh(new THREE.DodecahedronGeometry(.42, 1), M.color("#3e7d38", .9)); pl.position.set(7.55, .85, 4.1); pl.scale.y = 1.4; pl.castShadow = true; house.add(pl); }
const floorLamp = lightSrc(6.55, HY + 1.55, 4.0, "#ffd9a0", 0, 4.5, 1.5);
const shade = cyl(.22, .3, .3, std({ color: "#f5e6c0", emissive: "#000", roughness: .9, side: THREE.DoubleSide }), 6.55, 1.4, 4.0);
cyl(.015, .015, 1.4, M.chrome, 6.55, 0, 4.0); cyl(.16, .18, .04, M.chrome, 6.55, 0, 4.0, { solid: true, pad: .05 });
addInteract({ x: 6.55, z: 4.5, r: .9, label: () => S.floorLampOn ? "Släck golvlampan" : "Tänd golvlampan", act: () => { S.floorLampOn = !S.floorLampOn; floorLamp.intensity = S.floorLampOn ? 1.6 : 0; shade.material.emissive.set(S.floorLampOn ? "#ffcf7a" : "#000"); sfx.click(); } });
{ const p = plane(1.0, .7, std({ map: POSTERS.art, roughness: .6 }), 7.89, 1.55, 1.6, 0); p.rotation.y = -Math.PI / 2; box(.03, .78, 1.08, M.color("#c9a15a", .4), 7.9, 1.16, 1.6, { cast: false }); }
roomLight("living", 4.9, 2.7, 1.0); lampToggle("living", 1.61, 4.0, 1, "taklampan");

// the open fireplace (öppen spis)
const fire = { logs: 0, burning: false, burn: 0, level: 0, x: 3.7, z: -.12 };
{
  const X = 3.7;
  box(1.9, .06, .78, M.stone, X, 0, -.01);
  box(.36, 1.2, .55, M.plaster, X - .63, .06, -.125); box(.36, 1.2, .55, M.plaster, X + .63, .06, -.125);
  box(.9, .48, .55, M.plaster, X, .78, -.125); box(.9, .72, .06, M.brick, X, .06, -.37);
  for (const s of [-1, 1]) box(.05, .72, .5, M.brick, X + s * .43, .06, -.15, { cast: false });
  box(.9, .04, .5, M.soot, X, .06, -.15, { cast: false });
  box(1.9, .07, .64, M.teak, X, 1.26, -.09);
  box(1.24, 1.27, .36, M.plaster, X, 1.33, -.22);
  for (let i = 0; i < 5; i++) box(.025, .1, .36, M.iron, X - .25 + i * .125, .08, -.13, { cast: false });
  for (const dx of [-.75, .75]) { cyl(.05, .05, .04, M.chrome, X + dx, 1.33, -.12); cyl(.022, .022, .2, M.color("#f6f2e6", .6), X + dx, 1.37, -.12); }
  { const c = cyl(.11, .11, .05, M.color("#f6f2e6", .4), X - .35, 1.45, -.18); c.rotation.x = Math.PI / 2; box(.24, .14, .06, M.teak, X - .35, 1.33, -.18); }
  { const dh = group(X + .3, -.1); dh.position.y = 1.33; const red = M.color("#c3261d", .4); box(.18, .07, .05, red, 0, .07, 0, { parent: dh }); box(.06, .12, .05, red, .08, .12, 0, { parent: dh }).rotation.z = -.3; for (const lx of [-.07, .07]) box(.03, .07, .04, red, lx, 0, 0, { parent: dh }); box(.04, .03, .055, M.color("#2f5fa8", .5), 0, .1, 0, { parent: dh, cast: false }); }
  box(.18, .22, .02, M.color("#d9c49a", .5), X + .62, 1.33, -.3, { cast: false });
  cyl(.24, .2, .32, M.color("#a5763f", .9), X + 1.25, 0, .15, { solid: true, pad: .03 }); // wood basket
  rect(X - .95, -.4, X + .95, .38);
  // logs inside the firebox (shown by count)
  fire.logMeshes = [];
  const lgeo = new THREE.CylinderGeometry(.055, .06, .5, 7);
  const lmat = std({ map: T.bark, roughness: 1, emissive: "#ff5a10", emissiveIntensity: 0 });
  for (const [dx, y, r] of [[-.16, .13, 0], [.16, .13, .4], [0, .13, -.4], [-.08, .23, .7], [.1, .23, -.7], [0, .32, 0]]) { const m = dyn(new THREE.Mesh(lgeo, lmat)); m.rotation.z = Math.PI / 2; m.rotation.y = r; m.position.set(X + dx, y, -.14); m.visible = false; m.castShadow = true; house.add(m); fire.logMeshes.push(m); }
  fire.logMat = lmat;
  // flames: additive sprites with a soft teardrop texture
  const ft = tex(64, 128, (g, w, h) => { const gr = g.createRadialGradient(32, 92, 2, 32, 80, 60); gr.addColorStop(0, "rgba(255,250,200,1)"); gr.addColorStop(.25, "rgba(255,200,80,.9)"); gr.addColorStop(.6, "rgba(255,90,20,.45)"); gr.addColorStop(1, "rgba(200,30,0,0)"); g.fillStyle = gr; g.beginPath(); g.moveTo(32, 2); g.bezierCurveTo(60, 50, 62, 120, 32, 124); g.bezierCurveTo(2, 120, 4, 50, 32, 2); g.fill(); });
  fire.flames = [];
  for (let i = 0; i < 9; i++) { const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: ft, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 })); sp.position.set(X, .3, -.12); house.add(sp); fire.flames.push({ sp, ph: rnd() * 10, dx: (rnd() - .5) * .4, sp2: .8 + rnd() * .8 }); }
  fire.src = lightSrc(X, HY + .55, .35, "#ff9a40", 0, 8, 1.4);
  // chimney smoke
  const st = tex(64, 64, (g) => { const gr = g.createRadialGradient(32, 32, 2, 32, 32, 30); gr.addColorStop(0, "rgba(220,220,225,.8)"); gr.addColorStop(1, "rgba(200,200,210,0)"); g.fillStyle = gr; g.fillRect(0, 0, 64, 64); });
  fire.smoke = [];
  for (let i = 0; i < 14; i++) { const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: st, depthWrite: false, transparent: true, opacity: 0 })); sp.position.set(X, HY + 5.6, -.5); scene.add(sp); fire.smoke.push({ sp, t: i / 14 * 6 }); }
  addInteract({ x: X, z: .95, r: 1.35, label: fireLabel, act: fireAct });
}
function fireLabel() {
  if (player.wood > 0) return fire.burning ? `Lägg på ved (${player.wood})` : `Lägg in ved i spisen (${player.wood})`;
  if (fire.logs > 0 && !fire.burning) return "Tänd brasan";
  if (fire.burning) return "Värm händerna vid brasan";
  return "Öppna spisen";
}
function fireAct() {
  const at = [fire.x, fire.z + 1.0, Math.PI];
  if (player.wood > 0) {
    const n = Math.min(player.wood, 6 - fire.logs);
    if (n <= 0) { toast("Spisen är full. Vänta tills veden brunnit ner lite."); return; }
    startBusy("reach", 1.1, ...at, () => { fire.logs += n; player.wood -= n; sfx.thud(); updateCarry(); toast(fire.burning ? "Mer ved på brasan!" : "Veden ligger i spisen. Tänd brasan!"); });
  } else if (fire.logs > 0 && !fire.burning) {
    startBusy("reach", 1.3, ...at, () => { fire.burning = true; fire.burn = 0; sfx.match(); taskDone("fire"); toast("Det sprakar i spisen. Mysigt!"); });
  } else if (fire.burning) {
    startBusy("reach", 2.2, ...at, () => toast("Varmt och skönt."));
  } else toast("Spisen är tom. Hugg ved vid vedboden och bär in den.");
}
function updateFire(dt, t) {
  if (fire.burning) { fire.burn += dt; if (fire.burn > 45) { fire.burn = 0; fire.logs--; if (fire.logs <= 0) { fire.logs = 0; fire.burning = false; toast("Brasan har brunnit ut. Hämta mer ved!"); } } }
  const want = fire.burning ? .45 + fire.logs * .11 : 0;
  fire.level += (want - fire.level) * Math.min(1, dt * (fire.burning ? 1.2 : .35));
  const L = fire.level;
  fire.logMeshes.forEach((m, i) => (m.visible = i < Math.max(fire.logs, L > .05 ? 1 : 0)));
  fire.logMat.emissiveIntensity = L * (.6 + Math.sin(t * 7) * .15);
  fire.flames.forEach((f, i) => {
    const k = (t * f.sp2 + f.ph) % 1, h = (.22 + L * .32) * (1 - k * .5);
    f.sp.material.opacity = L > .02 ? clamp(L * 1.2, 0, .9) * (1 - k) * (i < 3 + fire.logs ? 1 : 0) : 0;
    f.sp.scale.set(h * .55, h, 1); f.sp.position.set(fire.x + f.dx * (.6 + L * .4) + Math.sin(t * 9 + i) * .02, .18 + k * (.2 + L * .25) + h * .4, -.14);
  });
  fire.src.intensity = L * (1.6 + Math.sin(t * 13) * .25 + Math.sin(t * 7.3) * .2);
  fire.smoke.forEach((s) => { s.t += dt * (fire.burning ? 1 : .6); if (s.t > 6) s.t -= 6; const k = s.t / 6; s.sp.position.set(fire.x + Math.sin(k * 5 + t * .3) * .3 + k * 1.6, HY + 5.6 + k * 5, -.5 + k * .8); s.sp.scale.setScalar(.5 + k * 2.6); s.sp.material.opacity = clamp(L * 1.4, 0, .55) * Math.sin(k * Math.PI); });
}
animators.push(updateFire);

// ---------------------------------------------------------------- kitchen (x -8..-1.5, z 0.5..6)
{
  const top = M.color("#e9e3d3", .35);
  for (const [z0, z1] of [[.9, 2.35], [2.35, 4.15], [4.15, 4.8]]) { const len = z1 - z0; box(.62, .86, len, M.color("#f1ece0", .5), -7.58, .04, (z0 + z1) / 2); box(.66, .04, len, top, -7.58, .9, (z0 + z1) / 2, { cast: false }); }
  rect(-7.92, .9, -7.25, 4.8);
  for (let i = 0; i < 6; i++) box(.02, .7, .42, M.color("#e6dfcd", .45), -7.26, .1, 1.15 + i * .62, { cast: false });
  for (const [z0, z1] of [[.9, 2.4], [4.1, 4.8]]) box(.36, .7, z1 - z0, M.color("#f1ece0", .5), -7.75, 1.45, (z0 + z1) / 2);
  box(.42, .06, .7, M.chrome, -7.6, .9, 3.25, { cast: false }); box(.36, .02, .62, M.color("#9aa1a5", .3, .8), -7.6, .91, 3.25, { cast: false });
  cyl(.015, .015, .3, M.chrome, -7.82, .92, 3.25); box(.18, .02, .02, M.chrome, -7.75, 1.2, 3.25);
  const water = dyn(cyl(.008, .008, .26, new THREE.MeshStandardMaterial({ color: "#bfe6ff", transparent: true, opacity: .6, roughness: .05 }), -7.68, .93, 3.25, { cast: false })); water.visible = false;
  addInteract({ x: -6.85, z: 2.85, r: .8, label: () => water.visible ? "Stäng kranen" : "Spola vatten", act: () => { water.visible = !water.visible; sfx.water(water.visible); } });
  const burners = [];
  for (const [dz, dx] of [[-.18, -.15], [.18, -.15], [-.18, .12], [.18, .12]]) burners.push(cyl(.09, .09, .012, std({ color: "#222", emissive: "#000", roughness: .4 }), -7.58 + dx, .94, 1.6 + dz, { cast: false }));
  let hot = false;
  addInteract({ x: -6.9, z: 1.6, r: .9, label: () => hot ? "Stäng av spisen" : "Sätt på spisen", act: () => { hot = !hot; burners.forEach((b, i) => b.material.emissive.set(hot && i % 2 === 0 ? "#ff3a10" : "#000")); sfx.click(); } });
  cyl(.12, .1, .16, M.color("#c9473a", .4, .2), -7.6, .95, 1.42);
  box(.72, 1.82, .7, M.color("#f4f1e8", .35), -7.6, 0, 5.45, { solid: true });
  const fh = dyn(new THREE.Group()); fh.position.set(-7.23, 0, 5.8); house.add(fh);
  box(.05, 1.78, .7, M.color("#f7f4ec", .3), 0, .02, -.35, { parent: fh }); box(.03, .4, .03, M.chrome, .04, 1.0, -.62, { parent: fh, cast: false });
  const fridgeIn = tex(128, 256, (g, w, h) => { g.fillStyle = "#eef6f8"; g.fillRect(0, 0, w, h); g.fillStyle = "#c9dde3"; for (const y of [60, 120, 180]) g.fillRect(0, y, w, 5);
    [["#fff", 10, 20, 22, 40], ["#2f8fd0", 14, 22, 8, 10], ["#e8c13a", 46, 30, 28, 30], ["#d94a3a", 84, 34, 30, 26], ["#3a9a4a", 12, 84, 16, 36], ["#f4e2b0", 40, 96, 40, 24], ["#ff8c2a", 92, 92, 24, 28], ["#ffffff", 16, 146, 44, 34], ["#9c3a6a", 72, 150, 36, 30], ["#7ac36a", 20, 204, 90, 40]].forEach(([c, x, y, ww, hh]) => { g.fillStyle = c; g.fillRect(x, y, ww, hh); }); });
  const fin = box(.01, 1.62, .62, std({ map: fridgeIn, emissiveMap: fridgeIn, emissive: "#ffffff", emissiveIntensity: 0, roughness: .5 }), -7.237, .12, 5.45, { cast: false, tile: 0 });
  const fr = { open: 0, target: 0 };
  addInteract({ x: -6.75, z: 5.4, r: 1.0, label: () => fr.target ? "Stäng kylskåpet" : "Öppna kylskåpet", act: () => { fr.target = fr.target ? 0 : 1; sfx.fridge(); if (fr.target) toast("Mjölk, saft och lite kalla pannkakor."); } });
  animators.push((dt) => { fr.open += (fr.target - fr.open) * Math.min(1, dt * 6); fh.rotation.y = -fr.open * 1.9; fin.material.emissiveIntensity = fr.open * .85; });
}
{ const g = group(-4.3, 3.4); box(1.5, .05, .95, M.pine, 0, .72, 0, { parent: g }); for (const a of [-1, 1]) for (const b of [-1, 1]) box(.06, .72, .06, M.pine, a * .66, 0, b * .4, { parent: g }); solid(g, .02);
  box(.3, .2, .3, M.color("#e1e8e9", .3), 0, .77, 0, { parent: g, cast: false }); box(.9, .006, .5, M.color("#c9473a", .9), 0, .772, 0, { parent: g, cast: false });
  for (const [dx, dz, yaw] of [[-.38, -.85, 0], [.38, -.85, 0], [-.38, .85, Math.PI], [.38, .85, Math.PI]]) {
    const c = group(-4.3 + dx, 3.4 + dz, yaw); box(.44, .04, .44, M.pine, 0, .44, 0, { parent: c }); for (const a of [-1, 1]) for (const b of [-1, 1]) box(.04, .44, .04, M.pine, a * .19, 0, b * .19, { parent: c }); box(.44, .5, .04, M.pine, 0, .48, -.2, { parent: c }); solid(c, 0);
    seat(-4.3 + dx, 3.4 + dz, yaw, .48, "Sätt dig vid köksbordet");
  }
  const lampShade = cyl(.05, .32, .22, std({ color: "#d9472f", emissive: "#ffb070", emissiveIntensity: 1, roughness: .5, side: THREE.DoubleSide }), -4.3, 1.75, 3.4, { cast: false });
  cyl(.006, .006, .65, M.black, -4.3, 1.95, 3.4, { cast: false });
  roomLight("kitchen", -4.3, 3.4, 1.0, "#ffe2b8", lampShade, 1.65);
}
{ const p = plane(.6, .8, std({ map: POSTERS.bandy, roughness: .6 }), -1.62, 1.5, 1.6, 0); p.rotation.y = -Math.PI / 2; }
{ const clock = cyl(.17, .17, .04, M.color("#fff", .3), -4.3, 1.9, .62, { cast: false }); clock.rotation.x = Math.PI / 2; }
lampToggle("kitchen", -1.61, 4.3, -1, "i köket");

// ---------------------------------------------------------------- bathroom (x -8..-1.5, z -6..0.5)
let bathMirror;
{ const tub = M.porcelain;
  box(1.75, .56, .8, tub, -7.1, 0, -5.55, { solid: true }); box(1.55, .02, .6, M.color("#bfe3f2", .05), -7.1, .5, -5.55, { cast: false });
  cyl(.015, .015, 1.6, M.chrome, -7.9, .56, -5.55); cyl(.07, .04, .05, M.chrome, -7.8, 2.12, -5.55);
  box(.5, 1.45, .03, M.fabric("#7fc8d8"), -6.5, .65, -5.12, { cast: false }); box(1.8, .025, .025, M.chrome, -7.1, 2.12, -5.12, { cast: false });
  const g = group(-7.6, -1.4, Math.PI / 2); box(.38, .4, .5, tub, 0, 0, .05, { parent: g }); box(.4, .05, .46, M.porcelain, 0, .4, .06, { parent: g }); box(.42, .42, .18, tub, 0, .38, -.22, { parent: g }); solid(g, .02);
  seat(-7.4, -1.4, Math.PI / 2, .45, "Sätt dig på toaletten");
  addInteract({ x: -7.0, z: -.75, r: .7, label: () => "Spola", act: () => sfx.flush() });
  box(.45, .14, .6, tub, -7.7, .78, -3.2); cyl(.05, .07, .78, tub, -7.75, 0, -3.2, { solid: true, pad: .15 }); box(.08, .2, .03, M.chrome, -7.85, .92, -3.2);
  const bm = bathMirror = new THREE.Reflector(new THREE.PlaneGeometry(.9, .75), { clipBias: .003, textureWidth: mobile ? 384 : 640, textureHeight: mobile ? 320 : 540, color: 0xb8c2c4 });
  bm.position.set(-7.88, 1.55, -3.2); bm.rotation.y = Math.PI / 2; house.add(bm);
  box(.03, .83, .98, M.chrome, -7.9, 1.17, -3.2, { cast: false });
  box(.6, .85, .6, M.color("#f5f5f0", .3), -2.0, 0, -5.55, { solid: true }); const port = cyl(.2, .2, .02, M.color("#9fb2bd", .1, .5), -2.0, .45, -5.24, { cast: false }); port.rotation.x = Math.PI / 2;
  box(.06, .5, .7, M.fabric("#e86a8a"), -1.66, 1.1, -4.6, { cast: false });
  box(1.4, .01, .8, std({ color: "#7aa7c7", roughness: 1 }), -4.5, .006, -3.0, { cast: false });
}
roomLight("bath", -4.5, -2.8, .9, "#f2f6ff"); lampToggle("bath", -1.61, -1.9, -1, "i badrummet");

// ---------------------------------------------------------------- Johans rum (x 1.5..8, z -6..-0.5)
plane(2.2, 2.2, std({ map: T.roundRug, roughness: 1, transparent: true, alphaTest: .5 }), 4.9, .012, -3.0, undefined, 2.2);
const bedSeat = { x: 5.95, z: -5.15, yaw: -Math.PI / 2, topY: .6, type: "lie", fy: HY, label: "Lägg dig i sängen" };
{ const g = group(6.85, -5.15); box(2.1, .3, 1.25, M.pine, 0, 0, 0, { parent: g }); box(2.0, .22, 1.15, M.color("#f4f1ea", .9), 0, .3, 0, { parent: g });
  box(1.35, .08, 1.2, M.fabric("#2f5fa8"), -.3, .52, 0, { parent: g }); box(.45, .12, .7, M.color("#ffffff", .9), .72, .52, 0, { parent: g });
  box(.06, .9, 1.25, M.pine, 1.04, 0, 0, { parent: g }); solid(g, .02);
  seats.push(bedSeat);
  addInteract({ x: 5.6, z: -4.4, r: 1.2, label: () => "Lägg dig i sängen", act: () => sitDown(bedSeat), seat: bedSeat }); }
const pcCanvas = document.createElement("canvas"); pcCanvas.width = 256; pcCanvas.height = 192; const pcg = pcCanvas.getContext("2d");
const pcTex = new THREE.CanvasTexture(pcCanvas); pcTex.encoding = THREE.sRGBEncoding;
const pcMat = new THREE.MeshBasicMaterial({ color: "#0c0f0d", toneMapped: false });
{ const g = group(7.55, -1.75, -Math.PI / 2);
  box(1.5, .04, .7, M.pine, 0, .72, 0, { parent: g }); for (const a of [-1, 1]) box(.04, .72, .66, M.pine, a * .72, 0, 0, { parent: g }); solid(g, .02);
  box(.42, .38, .4, M.color("#d8d2bf", .5), 0, .76, .05, { parent: g });
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(.32, .24), pcMat); scr.position.set(0, .96, .255); g.add(scr);
  box(.44, .03, .16, M.color("#d8d2bf", .5), 0, .76, .23, { parent: g }); box(.2, .45, .45, M.color("#d8d2bf", .5), .58, .76, 0, { parent: g });
  cyl(.08, .1, .02, M.black, -.55, .76, .1, { parent: g }); cyl(.01, .01, .4, M.black, -.55, .78, .1, { parent: g });
  addInteract({ x: 6.8, z: -1.75, r: 1.0, label: () => S.pcOn ? "Stäng av datorn" : "Starta datorn", act: () => { S.pcOn = !S.pcOn; S.pcT = 0; pcMat.map = S.pcOn ? pcTex : null; pcMat.color.set(S.pcOn ? "#fff" : "#0c0f0d"); pcMat.needsUpdate = true; sfx.pc(S.pcOn); } });
  const ch = group(6.75, -1.75, Math.PI / 2); box(.46, .05, .46, M.fabric("#2b2b2b"), 0, .45, 0, { parent: ch }); box(.46, .5, .06, M.fabric("#2b2b2b"), 0, .5, -.21, { parent: ch }); cyl(.03, .03, .45, M.chrome, 0, 0, 0, { parent: ch }); solid(ch, 0);
  seat(6.78, -1.75, Math.PI / 2, .5, "Sätt dig vid datorn");
}
for (const [p, x, y, z, ry] of [[POSTERS.band, 2.9, 1.15, -5.88, 0], [POSTERS.sommar, 1.62, 1.1, -5.1, Math.PI / 2]]) { const m = plane(.62, .87, std({ map: p, roughness: .7 }), x, y + .43, z, 0); m.rotation.y = ry; }
// a proper wardrobe: hollow pine cabinet with a rail, the four outfits on hangers, shelf boxes and shoes; front faces the room (-z)
const wardrobe = { open: 0, target: 0, doors: [] };
{ const g = group(3.0, -.9), pine = M.pine;
  box(1.5, 2.1, .03, pine, 0, .1, .285, { parent: g }); box(1.44, 1.96, .01, M.color("#5a4128", .9), 0, .12, .265, { parent: g, cast: false });
  for (const s of [-1, 1]) box(.03, 2.2, .6, pine, s * .735, 0, 0, { parent: g });
  box(1.5, .1, .6, pine, 0, 0, 0, { parent: g }); box(1.5, .04, .6, pine, 0, 2.16, 0, { parent: g }); box(1.62, .06, .68, pine, 0, 2.2, -.01, { parent: g });
  box(1.44, .025, .55, pine, 0, 1.92, .02, { parent: g, cast: false });
  box(1.4, .02, .02, M.chrome, 0, 1.82, .02, { parent: g, cast: false });
  solid(g, .02);
  const plaid = tex(64, 64, (g2) => { g2.fillStyle = "#a8261e"; g2.fillRect(0, 0, 64, 64); g2.fillStyle = "rgba(20,30,70,.65)"; g2.fillRect(0, 20, 64, 12); g2.fillRect(20, 0, 12, 64); g2.fillStyle = "rgba(0,0,0,.25)"; g2.fillRect(0, 50, 64, 3); g2.fillRect(50, 0, 3, 64); });
  const cl = [[M.fabric("#9a9a9a"), M.fabric("#3f5f9a")], [M.fabric("#4f74b0"), M.fabric("#5d6b80")], [M.fabric("#5b6338"), M.fabric("#3f5f9a")], [tiled(std({ map: plaid, roughness: .95 }), .3), M.fabric("#3f5f9a")], [M.fabric("#2f2f2f"), M.fabric("#2f2f2f")], [M.fabric("#c8b28a"), M.fabric("#7a5a3a")]];
  cl.forEach(([topM, pants], i) => { const x = -.58 + i * .23; box(.07, .6, .42, topM, x, 1.16, .02, { parent: g, cast: false }); box(.05, .5, .28, pants, x + .02, .62, .02, { parent: g, cast: false }); box(.3, .02, .02, M.chrome, x, 1.78, .02, { parent: g, cast: false }).rotation.y = Math.PI / 2; });
  for (let i = 0; i < 3; i++) box(.3, .14, .26, M.color(["#f3f1ea", "#3f7a35", "#4a3a2a"][i], .7), -.45 + i * .45, 1.945, .04, { parent: g, cast: false });
  for (let i = 0; i < 3; i++) box(.12, .08, .26, M.color(["#f3f1ea", "#2b2b2b", "#7a4b2a"][i], .6), -.42 + i * .34, .1, -.05, { parent: g, cast: false });
  for (const s of [-1, 1]) { const h = dyn(new THREE.Group()); h.position.set(s * .75, 0, -.31); g.add(h); box(.74, 2.1, .03, pine, -s * .37, .08, 0, { parent: h }); box(.6, 1.7, .01, M.color("#c79a62", .6), -s * .37, .28, -.016, { parent: h, cast: false }); box(.03, .25, .03, M.chrome, -s * .68, 1.0, -.03, { parent: h, cast: false }); compact(h); wardrobe.doors.push({ h, s }); }
  addInteract({ x: 3.0, z: -1.75, r: 1.3, label: () => "Öppna garderoben · byt kläder", act: () => openWardrobe() });
}
const MIRROR = { x: 4.95, z: -.62 };
const mirror = new THREE.Reflector(new THREE.PlaneGeometry(1.2, 2.0), { clipBias: .003, textureWidth: mobile ? 640 : 1024, textureHeight: mobile ? 1066 : 1706, color: 0xc4ccce });
mirror.position.set(MIRROR.x, 1.22, MIRROR.z); mirror.rotation.y = Math.PI; house.add(mirror);
box(1.32, 2.12, .04, M.chrome, MIRROR.x, .16, -.58, { cast: false }); box(1.42, .08, .1, M.pine, MIRROR.x, 2.26, -.6, { cast: false });
addInteract({ x: MIRROR.x, z: -1.6, r: .9, label: () => "Titta i spegeln · byt kläder", act: () => openWardrobe() });
roomLight("bed", 4.9, -3.1, 1.0); lampToggle("bed", 1.61, -4.0, 1, "i Johans rum");

// party rig for the wardrobe show (always in the scene so shaders never recompile)
const party = { level: 0, target: 0, spots: [] };
{ const cols = ["#ff2fd0", "#2fe6ff", "#fff03a"];
  [[2.0, -5.6], [7.7, -5.6], [7.7, -1.0]].forEach(([x, z], i) => { const s = new THREE.SpotLight(cols[i], 0, 12, .38, .55, 1); s.position.set(x, HY + 2.5, z); scene.add(s); scene.add(s.target); party.spots.push(s); });
  party.ball = dyn(new THREE.Mesh(new THREE.IcosahedronGeometry(.2, 2), new THREE.MeshStandardMaterial({ color: "#dfe6ee", metalness: 1, roughness: .12, flatShading: true, envMapIntensity: 2.5 })));
  party.ball.position.set(4.55, 2.9, -2.85); house.add(party.ball);
  party.wire = dyn(cyl(.006, .006, 1, M.black, 4.55, 2.0, -2.85, { cast: false }));
  const n = 220, pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const u = rnd() * 2 - 1, a = rnd() * 6.283, r = 2.2 + rnd() * .8; pos.set([Math.sqrt(1 - u * u) * Math.cos(a) * r, u * r * .6, Math.sqrt(1 - u * u) * Math.sin(a) * r], i * 3); const c = new THREE.Color(cols[i % 3]).lerp(new THREE.Color("#fff"), .4); col.set([c.r, c.g, c.b], i * 3); }
  const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.BufferAttribute(pos, 3)); geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  party.dots = new THREE.Points(geo, new THREE.PointsMaterial({ size: .05, vertexColors: true, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
  party.dots.position.copy(party.ball.position); house.add(party.dots);
  party.flash = lightSrc(MIRROR.x, HY + 1.3, -2.15, "#ffffff", 0, 6, 1.2);
}

// ---------------------------------------------------------------- TV and PC screens
function drawTV(dt) {
  S.tvT += dt; const g = tvg, w = 256, h = 192, t = S.tvT;
  const hue = (t * 40) % 360; const gr = g.createLinearGradient(0, 0, w, h); gr.addColorStop(0, `hsl(${hue},80%,55%)`); gr.addColorStop(1, `hsl(${(hue + 120) % 360},80%,45%)`); g.fillStyle = gr; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 6; i++) { g.fillStyle = `hsla(${(hue + i * 60) % 360},90%,60%,.7)`; g.beginPath(); g.arc((Math.sin(t * (1 + i * .3) + i) * .5 + .5) * w, (Math.cos(t * (.8 + i * .2) + i * 2) * .5 + .5) * h, 18 + i * 3, 0, 7); g.fill(); }
  g.fillStyle = "rgba(0,0,0,.45)"; g.fillRect(0, h - 34, w, 34); g.fillStyle = "#fff"; g.font = "bold 18px Rubik,sans-serif"; g.fillText("SOMMARHITS '98 · KANAL 98 · ", w - ((t * 60) % 560), h - 11);
  g.fillStyle = "#ffd23c"; g.font = "bold 14px Rubik,sans-serif"; g.fillText("K98", 10, 22);
  for (let y = 0; y < h; y += 3) { g.fillStyle = "rgba(0,0,0,.12)"; g.fillRect(0, y, w, 1); }
  tvTex.needsUpdate = true;
}
function drawPC() {
  const g = pcg, w = 256, h = 192, t = S.pcT;
  if (t < 2.2) { g.fillStyle = "#000"; g.fillRect(0, 0, w, h); g.fillStyle = "#c0c0c0"; g.font = "12px monospace"; ["BIOS v4.51  Minne: 32768 KB OK", "Hårddisk: 4,3 GB", "Startar systemet..."].forEach((l, i) => { if (t > i * .5) g.fillText(l, 8, 20 + i * 16); }); }
  else { g.fillStyle = "#007b7b"; g.fillRect(0, 0, w, h); [["Den här datorn", 10], ["Spel", 52], ["Papperskorg", 94], ["Sommarlov.doc", 136]].forEach(([n, y]) => { g.fillStyle = "#fff"; g.fillRect(14, y, 22, 18); g.fillStyle = "#0000a8"; g.fillRect(16, y + 2, 18, 10); g.fillStyle = "#fff"; g.font = "9px sans-serif"; g.fillText(n, 6, y + 30); });
    g.fillStyle = "#c0c0c0"; g.fillRect(0, h - 20, w, 20); g.fillStyle = "#000"; g.font = "bold 11px sans-serif"; g.fillText("Start", 8, h - 6); const d = new Date(); g.fillText(`${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`, w - 38, h - 6);
    g.fillStyle = "#c0c0c0"; g.fillRect(70, 40, 150, 80); g.fillStyle = "#000080"; g.fillRect(72, 42, 146, 14); g.fillStyle = "#fff"; g.font = "bold 10px sans-serif"; g.fillText("Patiens", 76, 52); g.fillStyle = "#0a7a0a"; g.fillRect(74, 58, 142, 58); for (let i = 0; i < 4; i++) { g.fillStyle = "#fff"; g.fillRect(80 + i * 34, 64, 26, 36); g.fillStyle = i % 2 ? "#c00" : "#000"; g.fillText(["A", "K", "D", "7"][i], 84 + i * 34, 76); } }
  pcTex.needsUpdate = true;
}
animators.push((dt) => {
  if (S.tvOn) drawTV(dt);
  if (S.pcOn) { const before = S.pcT; S.pcT += dt; if (S.pcT < 2.5 || Math.floor(S.pcT) !== Math.floor(before)) drawPC(); }
});
P = world;
