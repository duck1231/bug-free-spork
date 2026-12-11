"use strict";
// ---------------------------------------------------------------- basics
const $ = (id) => document.getElementById(id);
const animators = [];
const mobile = matchMedia("(pointer:coarse)").matches;
const store = {
  get(k, d) { try { const v = localStorage.getItem("bjk-" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("bjk-" + k, JSON.stringify(v)); } catch {} },
};
const settings = Object.assign({ vol: 80, mvol: 70, bvol: 60, q: mobile ? "mellan" : "hog", sens: 100 }, store.get("settings", {}));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// ---------------------------------------------------------------- renderer
THREE.ColorManagement.legacyMode = false;
const canvas = $("game");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
renderer.outputEncoding = THREE.sRGBEncoding;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
const SKY = new THREE.Color("#c4d8e6");
scene.fog = new THREE.Fog(SKY, 80, 380);
const camera = new THREE.PerspectiveCamera(60, 1, 0.08, 900);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new THREE.RoomEnvironment(), 0.04).texture;

// ---------------------------------------------------------------- canvas textures
let seed = 7;
const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
function tex(w, h, draw, sRGB = true) {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  draw(c.getContext("2d"), w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
  if (sRGB) t.encoding = THREE.sRGBEncoding;
  return t;
}
const speck = (g, w, h, n, a, col) => { for (let i = 0; i < n; i++) { g.fillStyle = col(rnd()); g.globalAlpha = a * rnd(); g.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 3, 1 + rnd() * 3); } g.globalAlpha = 1; };
const grainLines = (g, w, h, n, col, amp = 4) => { g.strokeStyle = col; for (let i = 0; i < n; i++) { g.beginPath(); let y = rnd() * h; g.moveTo(0, y); for (let x = 0; x <= w; x += 16) g.lineTo(x, y += (rnd() - .5) * amp); g.stroke(); } };
const T = {
  parquet: tex(512, 512, (g, w, h) => { const pw = w / 8;
    for (let i = 0; i < 8; i++) { let y = -rnd() * 200; while (y < h) { const len = 120 + rnd() * 220; g.fillStyle = `hsl(${30 + rnd() * 6},${45 + rnd() * 12}%,${48 + rnd() * 14}%)`; g.fillRect(i * pw, y, pw - 2, len - 2); g.strokeStyle = "rgba(90,50,20,.18)"; for (let k = 0; k < 5; k++) { g.beginPath(); const x = i * pw + 4 + rnd() * (pw - 8); g.moveTo(x, y); g.bezierCurveTo(x + 6, y + len / 3, x - 6, y + len * 2 / 3, x + 2, y + len); g.stroke(); } y += len; } }
    g.fillStyle = "rgba(60,30,10,.35)"; for (let i = 0; i < 8; i++) g.fillRect(i * pw - 2, 0, 2, h); }),
  lino: tex(256, 256, (g, w, h) => { for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) { g.fillStyle = (x + y) % 2 ? "#b5583a" : "#e6d6b1"; g.fillRect(x * w / 2, y * h / 2, w / 2, h / 2); } speck(g, w, h, 900, .25, (r) => r > .5 ? "#fff" : "#6b4a2a"); }),
  bathFloor: tex(256, 256, (g, w, h) => { g.fillStyle = "#d8d8d0"; g.fillRect(0, 0, w, h); for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { g.fillStyle = (x + y) % 2 ? `hsl(200,${18 + rnd() * 8}%,${38 + rnd() * 6}%)` : `hsl(40,${10 + rnd() * 6}%,${86 + rnd() * 5}%)`; g.fillRect(x * 32 + 1, y * 32 + 1, 30, 30); } }),
  bathWall: tex(256, 256, (g, w, h) => { g.fillStyle = "#9fb8b4"; g.fillRect(0, 0, w, h); for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { g.fillStyle = `hsl(${168 + rnd() * 6},${34 + rnd() * 8}%,${72 + rnd() * 5}%)`; g.fillRect(x * 64 + 2, y * 64 + 2, 60, 60); g.fillStyle = "rgba(255,255,255,.25)"; g.fillRect(x * 64 + 6, y * 64 + 6, 20, 4); } }),
  livingPaper: tex(256, 256, (g, w, h) => { g.fillStyle = "#efe2c4"; g.fillRect(0, 0, w, h); g.fillStyle = "#e2cfa6"; for (let x = 0; x < w; x += 32) g.fillRect(x, 0, 10, h); g.fillStyle = "#c69a5a"; for (let y = 16; y < h; y += 64) for (let x = 21; x < w; x += 64) { g.beginPath(); g.arc(x, y + (x % 128 ? 32 : 0), 4, 0, 7); g.fill(); } speck(g, w, h, 600, .12, () => "#7a5a30"); }),
  bedPaper: tex(256, 256, (g, w, h) => { g.fillStyle = "#bcd5ea"; g.fillRect(0, 0, w, h); g.lineWidth = 3; for (let i = 0; i < 14; i++) { g.strokeStyle = ["#2f5fa8", "#e8572c", "#f2c230", "#2c9a7b"][i % 4]; g.beginPath(); const x = rnd() * w, y = rnd() * h; g.moveTo(x, y); g.lineTo(x + 10, y - 8); g.lineTo(x + 20, y); g.lineTo(x + 30, y - 8); g.stroke(); } speck(g, w, h, 500, .15, () => "#1d3d6b"); }),
  kitchenPaper: tex(256, 256, (g, w, h) => { g.fillStyle = "#f6e7a6"; g.fillRect(0, 0, w, h); for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { const cx = x * 64 + (y % 2) * 32 + 16, cy = y * 64 + 24; g.fillStyle = "#e8833a"; for (let p = 0; p < 5; p++) { g.beginPath(); g.arc(cx + Math.cos(p * 1.256) * 6, cy + Math.sin(p * 1.256) * 6, 5, 0, 7); g.fill(); } g.fillStyle = "#7a4a12"; g.beginPath(); g.arc(cx, cy, 3, 0, 7); g.fill(); } }),
  hallPaper: tex(256, 256, (g, w, h) => { g.fillStyle = "#cfdcc3"; g.fillRect(0, 0, w, h); g.strokeStyle = "#a7bb98"; g.lineWidth = 2; for (let x = 16; x < w; x += 32) { g.beginPath(); for (let y = 0; y <= h; y += 8) g.lineTo(x + Math.sin(y / 14) * 5, y); g.stroke(); } }),
  red: tex(256, 256, (g, w, h) => { g.fillStyle = "#8f2318"; g.fillRect(0, 0, w, h); for (let x = 0; x < w; x += 51) { g.fillStyle = "rgba(0,0,0,.35)"; g.fillRect(x, 0, 4, h); g.fillStyle = `rgba(255,255,255,${.03 + rnd() * .04})`; g.fillRect(x + 4, 0, 47, h); g.fillStyle = "rgba(0,0,0,.18)"; g.fillRect(x + 40, 0, 11, h); } speck(g, w, h, 1500, .25, (r) => r > .5 ? "#c0402c" : "#4a0d08"); }),
  roof: tex(256, 256, (g, w, h) => { g.fillStyle = "#3a2a22"; g.fillRect(0, 0, w, h); for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { const l = 24 + rnd() * 9; g.fillStyle = `hsl(${14 + rnd() * 10},${26 + rnd() * 12}%,${l}%)`; g.beginPath(); g.ellipse(x * 32 + (y % 2) * 16 + 16, y * 32 + 18, 15, 16, 0, 0, Math.PI); g.fill(); g.fillStyle = `hsla(20,30%,${l + 10}%,.5)`; g.fillRect(x * 32 + (y % 2) * 16 + 6, y * 32 + 19, 18, 2); } }),
  grass: tex(512, 512, (g, w, h) => { g.fillStyle = "#5c8f35"; g.fillRect(0, 0, w, h); for (let i = 0; i < 9000; i++) { g.strokeStyle = `hsl(${78 + rnd() * 30},${42 + rnd() * 22}%,${24 + rnd() * 24}%)`; g.globalAlpha = .6; const x = rnd() * w, y = rnd() * h; g.beginPath(); g.moveTo(x, y); g.lineTo(x + (rnd() - .5) * 4, y - 4 - rnd() * 6); g.stroke(); } g.globalAlpha = 1; for (let i = 0; i < 70; i++) { g.fillStyle = ["#fff8d0", "#ffe14a", "#f4f4f4", "#c9a6e8"][i % 4]; g.beginPath(); g.arc(rnd() * w, rnd() * h, 1.8, 0, 7); g.fill(); } }),
  gravel: tex(256, 256, (g, w, h) => { g.fillStyle = "#a39682"; g.fillRect(0, 0, w, h); for (let i = 0; i < 2600; i++) { g.fillStyle = `hsl(${28 + rnd() * 20},${8 + rnd() * 10}%,${42 + rnd() * 36}%)`; g.beginPath(); g.arc(rnd() * w, rnd() * h, .8 + rnd() * 2.2, 0, 7); g.fill(); } }),
  pine: tex(256, 256, (g, w, h) => { g.fillStyle = "#d9b27a"; g.fillRect(0, 0, w, h); grainLines(g, w, h, 40, "rgba(140,90,40,.35)"); }),
  teak: tex(256, 256, (g, w, h) => { g.fillStyle = "#8a5531"; g.fillRect(0, 0, w, h); grainLines(g, w, h, 50, "rgba(50,25,10,.35)", 3); }),
  fabric: tex(128, 128, (g, w, h) => { g.fillStyle = "#808080"; g.fillRect(0, 0, w, h); for (let y = 0; y < h; y += 2) { g.fillStyle = `rgba(255,255,255,${rnd() * .12})`; g.fillRect(0, y, w, 1); } for (let x = 0; x < w; x += 2) { g.fillStyle = `rgba(0,0,0,${rnd() * .12})`; g.fillRect(x, 0, 1, h); } }),
  rag: tex(128, 256, (g, w, h) => { let y = 0; const cols = ["#d94a3a", "#3a6fb7", "#f0e6d0", "#4f9a55", "#f2c230", "#7b4a9e"]; while (y < h) { const t = 6 + rnd() * 18; g.fillStyle = cols[Math.floor(rnd() * cols.length)]; g.fillRect(0, y, w, t); y += t; } for (let i = 0; i < 1200; i++) { g.fillStyle = "rgba(0,0,0,.12)"; g.fillRect(rnd() * w, rnd() * h, 2, 1); } }),
  rug: tex(256, 256, (g, w, h) => { g.fillStyle = "#7d1f22"; g.fillRect(0, 0, w, h); g.strokeStyle = "#e9c98a"; g.lineWidth = 6; g.strokeRect(14, 14, w - 28, h - 28); g.strokeStyle = "#1e3866"; g.lineWidth = 4; g.strokeRect(28, 28, w - 56, h - 56); g.fillStyle = "#1e3866"; g.beginPath(); g.moveTo(w / 2, 50); g.lineTo(w - 50, h / 2); g.lineTo(w / 2, h - 50); g.lineTo(50, h / 2); g.fill(); g.fillStyle = "#e9c98a"; g.beginPath(); g.moveTo(w / 2, 90); g.lineTo(w - 90, h / 2); g.lineTo(w / 2, h - 90); g.lineTo(90, h / 2); g.fill(); }),
  roundRug: tex(256, 256, (g, w, h) => { const c = ["#f2c230", "#e8572c", "#2f5fa8", "#2c9a7b", "#f6efe0"]; for (let i = 0; i < 12; i++) { g.fillStyle = c[i % 5]; g.beginPath(); g.arc(w / 2, h / 2, w / 2 - i * 10.5, 0, 7); g.fill(); } }),
  birch: tex(64, 256, (g, w, h) => { g.fillStyle = "#efeee8"; g.fillRect(0, 0, w, h); for (let i = 0; i < 40; i++) { g.fillStyle = "#1d1d1d"; g.globalAlpha = .5 + rnd() * .5; g.fillRect(rnd() * w, rnd() * h, 4 + rnd() * 18, 1 + rnd() * 3); } g.globalAlpha = 1; }),
  ceiling: tex(128, 128, (g, w, h) => { g.fillStyle = "#f4f2ec"; g.fillRect(0, 0, w, h); speck(g, w, h, 900, .15, () => "#c9c4b8"); }),
  stone: tex(256, 256, (g, w, h) => { g.fillStyle = "#6f6a62"; g.fillRect(0, 0, w, h); for (let i = 0; i < 46; i++) { const x = rnd() * w, y = rnd() * h, r = 14 + rnd() * 22; g.fillStyle = `hsl(${30 + rnd() * 20},${4 + rnd() * 6}%,${42 + rnd() * 22}%)`; g.beginPath(); g.ellipse(x, y, r, r * (.6 + rnd() * .3), rnd() * 3, 0, 7); g.fill(); g.strokeStyle = "rgba(0,0,0,.35)"; g.lineWidth = 2; g.stroke(); } speck(g, w, h, 1200, .3, (r) => r > .5 ? "#fff" : "#222"); }),
  concrete: tex(256, 256, (g, w, h) => { g.fillStyle = "#8d8a84"; g.fillRect(0, 0, w, h); speck(g, w, h, 4000, .25, (r) => r > .5 ? "#a8a59f" : "#6f6c67"); for (let i = 0; i < 4; i++) { g.fillStyle = "rgba(40,36,30,.2)"; g.beginPath(); g.ellipse(rnd() * w, rnd() * h, 20 + rnd() * 30, 12 + rnd() * 18, rnd() * 3, 0, 7); g.fill(); } }),
  endGrain: tex(128, 128, (g, w, h) => { g.fillStyle = "#e3c08a"; g.fillRect(0, 0, w, h); for (let r = 4; r < 64; r += 4 + rnd() * 3) { g.strokeStyle = `rgba(150,95,45,${.25 + rnd() * .3})`; g.lineWidth = 1.5; g.beginPath(); g.arc(64 + (rnd() - .5) * 3, 64 + (rnd() - .5) * 3, r, 0, 7); g.stroke(); } g.strokeStyle = "rgba(90,55,25,.5)"; g.beginPath(); g.moveTo(64, 64); g.lineTo(120, 40); g.stroke(); }),
  bark: tex(128, 256, (g, w, h) => { g.fillStyle = "#6b4a2e"; g.fillRect(0, 0, w, h); for (let i = 0; i < 90; i++) { g.fillStyle = `hsl(${25 + rnd() * 10},${25 + rnd() * 15}%,${18 + rnd() * 22}%)`; g.fillRect(rnd() * w, rnd() * h, 3 + rnd() * 10, 10 + rnd() * 40); } }),
  deck: tex(256, 256, (g, w, h) => { for (let i = 0; i < 8; i++) { g.fillStyle = `hsl(36,${8 + rnd() * 6}%,${66 + rnd() * 8}%)`; g.fillRect(0, i * 32, w, 30); g.fillStyle = "rgba(60,50,40,.5)"; g.fillRect(0, i * 32 + 30, w, 2); } grainLines(g, w, h, 30, "rgba(120,100,80,.18)", 2); }),
  boards: tex(256, 256, (g, w, h) => { g.fillStyle = "#f2efe6"; g.fillRect(0, 0, w, h); for (let x = 0; x < w; x += 32) { g.fillStyle = "rgba(0,0,0,.12)"; g.fillRect(x, 0, 2, h); } speck(g, w, h, 600, .08, () => "#8a8070"); }),
  brick: tex(256, 256, (g, w, h) => { g.fillStyle = "#3b2a24"; g.fillRect(0, 0, w, h); for (let y = 0; y < 8; y++) for (let x = -1; x < 4; x++) { g.fillStyle = `hsl(${8 + rnd() * 10},${40 + rnd() * 15}%,${26 + rnd() * 12}%)`; g.fillRect(x * 64 + (y % 2) * 32 + 2, y * 32 + 2, 60, 28); } speck(g, w, h, 900, .3, () => "#000"); }),
  plaster: tex(128, 128, (g, w, h) => { g.fillStyle = "#f1ede4"; g.fillRect(0, 0, w, h); speck(g, w, h, 1500, .12, (r) => r > .5 ? "#fff" : "#b8b0a0"); }),
};
const posterTex = (draw) => tex(256, 360, draw);
const POSTERS = {
  sommar: posterTex((g, w, h) => { const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, "#ff7a3c"); gr.addColorStop(.55, "#ffd23c"); gr.addColorStop(.56, "#2a7ab8"); gr.addColorStop(1, "#123a66"); g.fillStyle = gr; g.fillRect(0, 0, w, h); g.fillStyle = "#fff3b0"; g.beginPath(); g.arc(w / 2, h * .55, 60, Math.PI, 0); g.fill(); g.fillStyle = "#fff"; g.font = "bold 40px Rubik,sans-serif"; g.textAlign = "center"; g.fillText("SOMMAREN", w / 2, 60); g.font = "bold 64px Rubik,sans-serif"; g.fillText("1998", w / 2, 120); }),
  band: posterTex((g, w, h) => { g.fillStyle = "#151020"; g.fillRect(0, 0, w, h); for (let i = 0; i < 9; i++) { g.strokeStyle = `hsl(${280 + i * 12},90%,60%)`; g.lineWidth = 6; g.beginPath(); g.arc(w / 2, h * .45, 20 + i * 12, 0, 7); g.stroke(); } g.fillStyle = "#ffd23c"; g.font = "bold 34px Rubik,sans-serif"; g.textAlign = "center"; g.fillText("RAKETEN", w / 2, h - 70); g.fillStyle = "#fff"; g.font = "18px Rubik,sans-serif"; g.fillText("Sommarturné · Folkets park", w / 2, h - 40); }),
  bandy: posterTex((g, w, h) => { g.fillStyle = "#f4f0e2"; g.fillRect(0, 0, w, h); g.fillStyle = "#1e4f9c"; g.fillRect(0, 0, w, 90); g.fillStyle = "#ffd23c"; g.fillRect(0, 90, w, 16); g.fillStyle = "#fff"; g.font = "bold 26px Rubik,sans-serif"; g.textAlign = "center"; g.fillText("BJÖRKERYDS IF", w / 2, 56); g.fillStyle = "#1e4f9c"; g.font = "bold 22px Rubik,sans-serif"; g.fillText("Lagbild 1998", w / 2, 150); for (let r = 0; r < 2; r++) for (let i = 0; i < 6; i++) { g.fillStyle = "#e7b48a"; g.beginPath(); g.arc(38 + i * 36, 200 + r * 70, 13, 0, 7); g.fill(); g.fillStyle = r ? "#1e4f9c" : "#ffd23c"; g.fillRect(24 + i * 36, 214 + r * 70, 28, 34); } }),
  art: posterTex((g, w, h) => { g.fillStyle = "#7fb0c9"; g.fillRect(0, 0, w, h); g.fillStyle = "#3d6b3a"; g.beginPath(); g.moveTo(0, h * .7); for (let x = 0; x <= w; x += 16) g.lineTo(x, h * .62 + Math.sin(x / 30) * 14); g.lineTo(w, h); g.lineTo(0, h); g.fill(); g.fillStyle = "#9b2a1d"; g.fillRect(w * .55, h * .5, 60, 40); g.fillStyle = "#333"; g.beginPath(); g.moveTo(w * .55 - 6, h * .5); g.lineTo(w * .55 + 30, h * .43); g.lineTo(w * .55 + 66, h * .5); g.fill(); for (let i = 0; i < 6; i++) { g.fillStyle = "#f3f3ee"; g.fillRect(20 + i * 30, h * .45, 4, 80); g.fillStyle = "#4e8a3c"; g.beginPath(); g.arc(22 + i * 30, h * .44, 14, 0, 7); g.fill(); } }),
};

// ---------------------------------------------------------------- materials
const std = (o) => new THREE.MeshStandardMaterial(Object.assign({ roughness: .8, metalness: 0 }, o));
const tiled = (m, t) => { m.userData.tile = t; return m; };
const M = {
  parquet: std({ map: T.parquet, roughness: .55 }), lino: std({ map: T.lino, roughness: .45 }),
  bathFloor: std({ map: T.bathFloor, roughness: .35 }), bathWall: std({ map: T.bathWall, roughness: .25 }),
  living: std({ map: T.livingPaper }), bed: std({ map: T.bedPaper }), kitchen: std({ map: T.kitchenPaper }), hall: std({ map: T.hallPaper }),
  red: std({ map: T.red, roughness: .9 }), white: std({ color: "#f3f1ea", roughness: .6 }), trim: std({ color: "#fbfaf4", roughness: .5 }),
  roof: std({ map: T.roof, roughness: .85 }), grass: std({ map: T.grass, roughness: 1 }), gravel: std({ map: T.gravel, roughness: 1 }),
  pine: std({ map: T.pine, roughness: .6 }), teak: std({ map: T.teak, roughness: .5 }), ceiling: std({ map: T.ceiling, roughness: .95 }),
  glass: new THREE.MeshStandardMaterial({ color: "#cfe9ff", transparent: true, opacity: .16, roughness: .02, metalness: .1, envMapIntensity: 1.6, depthWrite: false, side: THREE.DoubleSide }),
  black: std({ color: "#18181a", roughness: .4 }), chrome: std({ color: "#dfe3e6", metalness: 1, roughness: .18 }),
  door: std({ color: "#f2efe6", roughness: .45 }), doorOut: std({ color: "#2f5546", roughness: .45 }), porcelain: std({ color: "#fbfbf8", roughness: .12 }),
  stone: tiled(std({ map: T.stone, roughness: .95 }), 1.2), concrete: tiled(std({ map: T.concrete, roughness: .9 }), 2),
  endGrain: std({ map: T.endGrain, roughness: .9 }), bark: tiled(std({ map: T.bark, roughness: 1 }), .6),
  deck: tiled(std({ map: T.deck, roughness: .8 }), 1.2), boards: tiled(std({ map: T.boards, roughness: .7 }), 1.2),
  brick: tiled(std({ map: T.brick, roughness: .9 }), .8), plaster: tiled(std({ map: T.plaster, roughness: .9 }), 1), soot: std({ color: "#1c1714", roughness: 1 }),
  iron: std({ color: "#2b2b2e", roughness: .5, metalness: .7 }), steel: std({ color: "#9aa3ab", roughness: .3, metalness: .9 }),
};
M.fabric = (c) => tiled(std({ map: T.fabric, color: c, roughness: .95 }), .35);
M.color = (c, r = .7, m = 0) => std({ color: c, roughness: r, metalness: m });

// ---------------------------------------------------------------- builders
const world = new THREE.Group(); scene.add(world);
let P = world; // current parent for the builders
const solids = [], camBlock = [], interact = [];
const H = 2.6, TW = 0.2, HY = 0.36; // wall height, wall thickness, house floor height
function dyn(o) { o.userData.dyn = true; return o; }
function scaleUV(geo, su, sv) { const uv = geo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv); return geo; }
function boxUV(geo, w, h, d, tile) {
  const uv = geo.attributes.uv, dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) for (let k = 0; k < 4; k++) { const i = f * 4 + k; uv.setXY(i, uv.getX(i) * dims[f][0] / tile, uv.getY(i) * dims[f][1] / tile); }
  return geo;
}
// box with its bottom at y
function box(w, h, d, mat, x, y, z, o = {}) {
  const geo = new THREE.BoxGeometry(w, h, d);
  const tile = o.tile ?? (!Array.isArray(mat) && mat.map ? (mat.userData.tile || 1) : 0);
  if (tile) boxUV(geo, w, h, d, tile);
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y + h / 2, z);
  m.castShadow = o.cast !== false; m.receiveShadow = true;
  (o.parent || P).add(m);
  if (o.solid) solid(m, o.pad ?? 0);
  if (o.cam) camBlock.push(m);
  return m;
}
function cyl(rt, rb, h, mat, x, y, z, o = {}) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, o.seg || 20, 1, !!o.open), mat);
  m.position.set(x, y + h / 2, z); m.castShadow = o.cast !== false; m.receiveShadow = true;
  (o.parent || P).add(m);
  if (o.solid) solid(m, o.pad ?? 0);
  return m;
}
function plane(w, d, mat, x, y, z, rotX = -Math.PI / 2, tile = 1, parent) {
  const geo = scaleUV(new THREE.PlaneGeometry(w, d), w / tile, d / tile);
  const m = new THREE.Mesh(geo, mat); m.rotation.x = rotX; m.position.set(x, y, z); m.receiveShadow = true; (parent || P).add(m); return m;
}
const _b = new THREE.Box3();
function solid(obj, pad = 0, on) {
  obj.updateWorldMatrix(true, true); _b.setFromObject(obj);
  return rect(_b.min.x - pad, _b.min.z - pad, _b.max.x + pad, _b.max.z + pad, on);
}
function rect(x0, z0, x1, z1, on) { const s = { x0, x1, z0, z1, on }; solids.push(s); return s; }
function group(x, z, rotY = 0, parent) { const g = new THREE.Group(); g.position.set(x, 0, z); g.rotation.y = rotY; (parent || P).add(g); return g; }
function addInteract(o) { interact.push(o); return o; }
// a straight wall with openings [{a,b,lo,hi}] along its axis; matNeg faces -z (axis x) or -x (axis z)
function wall(axis, c, a0, a1, matNeg, matPos, openings = [], o = {}) {
  const tile = o.tile ?? .9, h = o.h ?? H, t = o.t ?? TW, edge = o.edge || M.white;
  const mats = axis === "z" ? [matPos, matNeg, edge, edge, edge, edge] : [edge, edge, edge, edge, matPos, matNeg];
  const seg = (s0, s1, y0, y1) => {
    const len = s1 - s0; if (len <= .001 || y1 - y0 <= .001) return;
    const mid = (s0 + s1) / 2;
    const [w, d, x, z] = axis === "x" ? [len, t, mid, c] : [t, len, c, mid];
    const m = box(w, y1 - y0, d, mats, x, y0, z, { tile, cam: true });
    if (y0 < 1) solid(m, 0);
  };
  let s = a0;
  for (const op of [...openings].sort((p, q) => p.a - q.a)) { seg(s, op.a, 0, h); seg(op.a, op.b, 0, op.lo); seg(op.a, op.b, op.hi, h); s = op.b; }
  seg(s, a1, 0, h);
}
// gable roof made of two sloped slabs, ridge along x (or z with alongZ)
function gableRoof(cx, cz, len, half, eave, ridge, mat, o = {}) {
  const g = group(cx, cz, o.alongZ ? Math.PI / 2 : 0, o.parent);
  const ang = Math.atan2(ridge - eave, half), slope = Math.hypot(half, ridge - eave);
  for (const s of [-1, 1]) {
    const m = box(len, o.t || .14, slope + .05, mat, 0, 0, 0, { parent: g, tile: o.tile || 1.6 });
    m.position.set(0, (ridge + eave) / 2 + .07, s * half / 2); m.rotation.x = s * ang;
    if (o.fascia !== false) box(len, .16, .06, M.trim, 0, eave - .2, s * (half + .02), { parent: g, cast: false });
  }
  box(len, .12, .2, M.color("#2a211c", .8), 0, ridge + .03, 0, { parent: g, cast: false });
  return g;
}
// gable wall: base edge at y=base, vertical sides up to base+edge, peak at y=peak (in the plane x = const for rotY = PI/2)
function gableWall(x, z, rotY, half, base, peak, mat, parent, edge = 0) {
  const sh = new THREE.Shape(); sh.moveTo(-half, 0); sh.lineTo(half, 0); sh.lineTo(half, edge); sh.lineTo(0, peak - base); sh.lineTo(-half, edge); sh.lineTo(-half, 0);
  const geo = new THREE.ShapeGeometry(sh); const uv = geo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / .9, uv.getY(i) / .9);
  const m = new THREE.Mesh(geo, mat); m.rotation.y = rotY; m.position.set(x, base, z); m.castShadow = true; m.receiveShadow = true; (parent || P).add(m);
  return m;
}
// sloped board along a gable edge (vindskiva): from (a0,y0) to (a1,y1); in the plane x = c, or z = c when alongZ
function bargeBoard(c, a0, y0, a1, y1, alongZ, mat = M.trim, parent) {
  const len = Math.hypot(a1 - a0, y1 - y0) + .1, ang = Math.atan2(y1 - y0, a1 - a0);
  const m = alongZ ? box(len, .2, .07, mat, (a0 + a1) / 2, 0, c, { parent, cast: false }) : box(.07, .2, len, mat, c, 0, (a0 + a1) / 2, { parent, cast: false });
  m.position.y = (y0 + y1) / 2 - .02;
  if (alongZ) m.rotation.z = ang; else m.rotation.x = -ang;
  return m;
}
const gableMat = std({ map: T.red, roughness: .9, side: THREE.DoubleSide });

// ---------------------------------------------------------------- lights
const hemi = new THREE.HemisphereLight("#cfe2f5", "#6b7a45", .55); scene.add(hemi);
const sun = new THREE.DirectionalLight("#ffe4bd", 2.5);
sun.castShadow = true;
Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, near: 1, far: 120 });
sun.shadow.bias = -.0004; sun.shadow.normalBias = .03;
const SUN_DIR = new THREE.Vector3(-24, 34, 22).normalize();
scene.add(sun); scene.add(sun.target);
const roomLights = {};
const lightSources = [];
function lightSrc(x, y, z, color, intensity = 0, distance = 7, decay = 1.2) { const s = { pos: new THREE.Vector3(x, y, z), color: new THREE.Color(color), intensity, distance, decay }; lightSources.push(s); return s; }
const POOL = Array.from({ length: 4 }, () => { const l = new THREE.PointLight("#ffffff", 0, 7, 1.2); scene.add(l); return l; });
function updateLightPool(p) {
  const list = [];
  for (const s of lightSources) if (s.intensity > .01) list.push([s, s.pos.distanceToSquared(p)]);
  list.sort((a, b) => a[1] - b[1]);
  POOL.forEach((l, i) => { const e = list[i]; if (!e) { l.intensity = 0; return; } const s = e[0]; l.position.copy(s.pos); l.color.copy(s.color); l.intensity = s.intensity; l.distance = s.distance; l.decay = s.decay; });
}
function applyQuality() {
  const q = settings.q;
  renderer.setPixelRatio(Math.min(devicePixelRatio, q === "hog" ? 1.75 : q === "mellan" ? 1.3 : 1));
  const size = q === "hog" ? 2048 : q === "mellan" ? 1536 : 1024;
  if (sun.shadow.mapSize.x !== size) { sun.shadow.mapSize.set(size, size); if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; } }
  resize();
}
function resize() { const w = innerWidth, h = innerHeight; renderer.setSize(w, h, false); camera.aspect = w / h; camera.fov = w < h ? 72 : 60; camera.updateProjectionMatrix(); }
addEventListener("resize", resize);

// ---------------------------------------------------------------- audio
const A = { ctx: null, master: null, music: null, birds: null, muted: store.get("muted", false) };
function audio() {
  if (!A.ctx) {
    const C = window.AudioContext || window.webkitAudioContext; if (!C) return null;
    A.ctx = new C(); A.master = A.ctx.createGain(); A.master.connect(A.ctx.destination);
    A.music = A.ctx.createGain(); A.music.connect(A.master);
    A.birds = A.ctx.createGain(); A.birds.connect(A.master);
    applyVolume();
  }
  if (A.ctx.state === "suspended") A.ctx.resume();
  return A.ctx;
}
function applyVolume() { if (!A.ctx) return; A.master.gain.value = A.muted ? 0 : settings.vol / 100; A.music.gain.value = settings.mvol / 100; A.birds.gain.value = settings.bvol / 100; }
function noiseBuf() { if (A.nb) return A.nb; const c = A.ctx, b = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; return (A.nb = b); }
function tone(f, t, dur, type = "sine", vol = .2, dest, f2) { const c = A.ctx, o = c.createOscillator(), g = c.createGain(); o.type = type; o.frequency.setValueAtTime(f, t); if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dur); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + .01); g.gain.exponentialRampToValueAtTime(.0001, t + dur); o.connect(g); g.connect(dest || A.master); o.start(t); o.stop(t + dur + .05); }
function nz(t, dur, vol, ftype, f0, f1, dest) { const c = A.ctx, s = c.createBufferSource(); s.buffer = noiseBuf(); const f = c.createBiquadFilter(); f.type = ftype; f.frequency.setValueAtTime(f0, t); if (f1) f.frequency.exponentialRampToValueAtTime(f1, t + dur); const g = c.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0001, t + dur); s.connect(f); f.connect(g); g.connect(dest || A.master); s.start(t, Math.random()); s.stop(t + dur + .05); }
const loops = {};
function loopNoise(key, on, vol, ftype, freq) {
  if (!audio()) return;
  if (loops[key]) { loops[key].g.gain.setTargetAtTime(0, A.ctx.currentTime, .1); const s = loops[key].s; setTimeout(() => s.stop(), 600); loops[key] = null; }
  if (!on) return;
  const c = A.ctx, s = c.createBufferSource(); s.buffer = noiseBuf(); s.loop = true; const f = c.createBiquadFilter(); f.type = ftype; f.frequency.value = freq; const g = c.createGain(); g.gain.value = 0; g.gain.setTargetAtTime(vol, c.currentTime, .15); s.connect(f); f.connect(g); g.connect(A.master); s.start(); loops[key] = { s, g };
}
const sfx = {
  click() { if (!audio()) return; tone(1800, A.ctx.currentTime, .03, "square", .07); },
  doorOpen() { if (!audio()) return; const t = A.ctx.currentTime; nz(t, .5, .15, "bandpass", 500, 1400); tone(180, t, .25, "triangle", .05, null, 120); },
  doorClose() { if (!audio()) return; const t = A.ctx.currentTime; nz(t + .25, .2, .35, "lowpass", 300, 80); tone(90, t + .25, .2, "sine", .3, null, 50); },
  window() { if (!audio()) return; const t = A.ctx.currentTime; nz(t, .18, .2, "highpass", 2000); tone(260, t, .12, "triangle", .08); },
  fridge() { if (!audio()) return; nz(A.ctx.currentTime, .25, .25, "lowpass", 600, 200); },
  water(on) { loopNoise("water", on, .18, "bandpass", 1800); },
  tv(on) { loopNoise("tv", on, .04, "highpass", 3000); if (on && audio()) tone(15600, A.ctx.currentTime, .4, "sine", .02); },
  pc(on) { if (!audio()) return; loopNoise("pc", on, .03, "lowpass", 400); if (on) { const t = A.ctx.currentTime + .8; [523, 659, 784, 1047].forEach((f, i) => tone(f, t + i * .14, .6, "triangle", .08)); } },
  dial() { if (!audio()) return; tone(425, A.ctx.currentTime, 1.6, "sine", .08); },
  flush() { if (!audio()) return; nz(A.ctx.currentTime, 2.2, .35, "bandpass", 900, 300); },
  whoosh(d = 1) { if (!audio()) return; nz(A.ctx.currentTime, d, .35, "bandpass", 300, 3500); },
  poof() { if (!audio()) return; const t = A.ctx.currentTime; nz(t, .6, .6, "lowpass", 4000, 200); tone(80, t, .4, "sine", .5, null, 40); },
  sparkle() { if (!audio()) return; const t = A.ctx.currentTime; for (let i = 0; i < 6; i++) tone(1500 + Math.random() * 2500, t + i * .06, .3, "sine", .05); },
  tada() { if (!audio()) return; const t = A.ctx.currentTime; [523, 659, 784, 1047].forEach((f) => { tone(f, t, 1.2, "sawtooth", .05); tone(f * 1.005, t, 1.2, "square", .03); }); },
  chop() { if (!audio()) return; const t = A.ctx.currentTime; tone(140, t, .18, "sine", .7, null, 45); nz(t, .09, .6, "lowpass", 1800, 300); nz(t + .02, .22, .35, "highpass", 2500); },
  thud() { if (!audio()) return; const t = A.ctx.currentTime; tone(110, t, .15, "sine", .35, null, 60); nz(t, .1, .2, "lowpass", 600); },
  match() { if (!audio()) return; const t = A.ctx.currentTime; nz(t, .12, .5, "bandpass", 3200); nz(t + .1, .7, .4, "lowpass", 900, 200); },
  horn() { if (!audio()) return; const t = A.ctx.currentTime; tone(392, t, .55, "square", .12); tone(494, t, .55, "square", .1); },
  rope() { if (!audio()) return; const t = A.ctx.currentTime; for (let i = 0; i < 5; i++) tone(900 + Math.random() * 300, t + i * .18, .12, "triangle", .05, null, 1300); },
  creak() { if (!audio()) return; const t = A.ctx.currentTime; tone(220, t, .5, "sawtooth", .05, null, 330); nz(t, .3, .08, "bandpass", 1200); },
  card() { if (!audio()) return; nz(A.ctx.currentTime, .04, .3, "highpass", 3500); },
  shuffle() { if (!audio()) return; const t = A.ctx.currentTime; for (let i = 0; i < 14; i++) nz(t + i * .035, .03, .25, "highpass", 3000); },
  chime() { if (!audio()) return; const t = A.ctx.currentTime; tone(880, t, .5, "sine", .12); tone(1320, t + .12, .7, "sine", .1); tone(1760, t + .24, .8, "sine", .06); },
  win() { if (!audio()) return; const t = A.ctx.currentTime; [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, t + i * .11, .6, "triangle", .12)); },
  step(kind) { if (!audio()) return; const t = A.ctx.currentTime; if (kind === "wood") { tone(95, t, .08, "sine", .12, null, 60); nz(t, .05, .05, "lowpass", 700); } else if (kind === "gravel") nz(t, .09, .12, "bandpass", 2400, 1200); else nz(t, .07, .06, "lowpass", 1400, 500); },
  bump() { if (!audio()) return; const t = A.ctx.currentTime; tone(70, t, .25, "sine", .5, null, 40); nz(t, .2, .3, "lowpass", 500); },
};
// birdsong and the odd cuckoo, outdoors only
const birds = (() => {
  let next = 0, cuckoo = 18;
  function chirp(t) { const base = 2400 + Math.random() * 2400, n = 2 + Math.floor(Math.random() * 5); for (let i = 0; i < n; i++) { const f = base * (1 + (Math.random() - .5) * .3); tone(f, t + i * (.07 + Math.random() * .05), .08 + Math.random() * .06, "sine", .03 + Math.random() * .03, A.birds, f * (Math.random() > .5 ? 1.3 : .75)); } }
  return { update(dt, outside) { if (!A.ctx || A.ctx.state !== "running") return; next -= dt; cuckoo -= dt; if (!outside) return; if (next < 0) { chirp(A.ctx.currentTime); next = .8 + Math.random() * 3; } if (cuckoo < 0) { const t = A.ctx.currentTime; for (let k = 0; k < 2; k++) { tone(660, t + k * .9, .32, "sine", .05, A.birds, 640); tone(540, t + k * .9 + .36, .45, "sine", .05, A.birds, 525); } cuckoo = 40 + Math.random() * 40; } } };
})();
// 128 BPM eurodance loop, Am - F - C - G (stereo, wardrobe party, EPA radio)
const music = (() => {
  let next = 0, step = 0, timer = null, gain = null; const users = new Set();
  const s16 = 60 / 128 / 4, chords = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]];
  const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
  function sched() {
    const c = A.ctx; while (next < c.currentTime + .15) {
      const bar = Math.floor(step / 16) % 4, s = step % 16, ch = chords[bar], t = next;
      if (s % 4 === 0) tone(150, t, .28, "sine", .9, gain, 45);
      if (s % 4 === 2) nz(t, .07, .25, "highpass", 7000, null, gain);
      if (s === 4 || s === 12) nz(t, .16, .35, "bandpass", 1500, 900, gain);
      if (s % 2 === 0) tone(mtof(ch[0] - 24 + (s % 4 === 2 ? 12 : 0)), t, s16 * 1.8, "sawtooth", .16, gain);
      tone(mtof(ch[[0, 1, 2, 1, 2, 0, 2, 1][s % 8]] + 12), t, s16 * 1.5, "square", .045, gain);
      if (s === 0) ch.forEach((m) => tone(mtof(m + 12), t, s16 * 14, "sawtooth", .03, gain));
      step++; next += s16;
    }
  }
  return {
    start(who) { if (!audio()) return; users.add(who); if (timer) return; gain = A.ctx.createGain(); const lp = A.ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 5000; gain.connect(lp); lp.connect(A.music); gain.gain.value = 0; gain.gain.setTargetAtTime(.55, A.ctx.currentTime, .3); next = A.ctx.currentTime + .05; step = 0; timer = setInterval(sched, 40); },
    stop(who) { users.delete(who); if (users.size || !timer) return; const g = gain; g.gain.setTargetAtTime(0, A.ctx.currentTime, .4); const tm = timer; timer = null; setTimeout(() => { clearInterval(tm); g.disconnect(); }, 1800); },
    has(who) { return users.has(who); },
  };
})();
// static mesh merging: one draw call per material for everything that never moves
const camBoxes = []; // axis-aligned boxes of baked camera blockers (walls, ceilings)
function geoFor(o, m) {
  const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
  g.applyMatrix4(m);
  for (const k of Object.keys(g.attributes)) if (k !== "position" && k !== "normal" && k !== "uv") g.deleteAttribute(k);
  if (!g.attributes.uv) g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  if (g.morphAttributes) g.morphAttributes = {};
  return g;
}
function splitGroups(o, g, add) {
  if (!Array.isArray(o.material)) { g.clearGroups(); add(o.material, o.castShadow, g); return; }
  for (const gr of g.groups) {
    const mat = o.material[gr.materialIndex]; if (!mat) continue;
    const sub = new THREE.BufferGeometry();
    for (const k of ["position", "normal", "uv"]) { const a = g.attributes[k]; sub.setAttribute(k, new THREE.BufferAttribute(a.array.slice(gr.start * a.itemSize, (gr.start + gr.count) * a.itemSize), a.itemSize)); }
    add(mat, o.castShadow, sub);
  }
}
function mergeInto(buckets, parent, matrixAuto) {
  let n = 0;
  for (const b of buckets.values()) {
    const g = THREE.BufferGeometryUtils.mergeBufferGeometries(b.geos, false); if (!g) continue;
    const m = new THREE.Mesh(g, b.mat); m.castShadow = b.cast; m.receiveShadow = true; if (!matrixAuto) { m.matrixAutoUpdate = false; m.updateMatrix(); } parent.add(m); n++;
  }
  return n;
}
function bucketAdder(buckets) { return (mat, cast, g) => { const key = mat.uuid + (cast ? "s" : "-"); let b = buckets.get(key); if (!b) buckets.set(key, (b = { mat, cast, geos: [] })); b.geos.push(g); }; }
function bake(root) {
  root.updateMatrixWorld(true);
  const buckets = new Map(), kill = [], add = bucketAdder(buckets);
  root.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || o.isReflector || !o.visible || o.userData.keep) return;
    for (let p = o; p; p = p.parent) if (p.userData.dyn) return;
    splitGroups(o, geoFor(o, o.matrixWorld), add);
    const ci = camBlock.indexOf(o); if (ci >= 0) { camBoxes.push(new THREE.Box3().setFromObject(o).expandByScalar(.01)); camBlock.splice(ci, 1); }
    kill.push(o);
  });
  for (const o of kill) o.parent.remove(o);
  return { merged: kill.length, into: mergeInto(buckets, scene, false) };
}
// merge the static meshes inside a moving group (in the group's own frame)
function compact(g) {
  g.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(g.matrixWorld).invert(), m = new THREE.Matrix4();
  const buckets = new Map(), kill = [], add = bucketAdder(buckets);
  g.traverse((o) => {
    if (o === g || !o.isMesh || o.isInstancedMesh || o.isReflector || !o.visible || o.userData.keep || camBlock.includes(o)) return;
    for (let p = o; p && p !== g; p = p.parent) if (p.userData.dyn) return;
    splitGroups(o, geoFor(o, m.multiplyMatrices(inv, o.matrixWorld)), add); kill.push(o);
  });
  for (const o of kill) o.parent.remove(o);
  return mergeInto(buckets, g, true);
}
