// Bâtiment visitable autour de l'usine : pièces, murs, portes à badge, mobilier,
// écrans de la salle de contrôle et caméras de vidéosurveillance.
//
//   z ↑ nord
//   14 ┌──── hall ────┬── salle de contrôle ──┬── local technique ──┐
//      │              D2                      │                     │
//    6 │              ├──── vitrage ──────────┴──── D3 ─────────────┴───────────┐
//      │   accueil    D1          atelier de production                        │
//   -4 └──────────────┤                                       ┌──── D4 ─────────┤
//                     │                                       │   entrepôt      │
// -12.5               └───────────────────────────────────────┴──── quais ──────┘
//      x: -24        -16              -6          2          8.5               21
import * as THREE from "three";
import { LAYOUT } from "../scene3d.js";
import { surface } from "./textures.js";

const T = 0.25;
const H_ATELIER = 7.5, H_BUREAU = 3.2, H_HALL = 3.6;

export const ROOMS = [
  { id: "entrepot", nom: "Entrepôt", x0: 8.5, x1: 21, z0: -12.5, z1: -7.6, sol: "sol_entrepot", h: H_ATELIER },
  { id: "atelier", nom: "Atelier de production", x0: -16, x1: 21, z0: -12.5, z1: 6, sol: "sol_atelier", h: H_ATELIER },
  { id: "hall", nom: "Hall d'accueil", x0: -24, x1: -16, z0: -4, z1: 14, sol: "sol_hall", h: H_HALL },
  { id: "controle", nom: "Salle de contrôle", x0: -16, x1: -6, z0: 6, z1: 14, sol: "sol_bureau", h: H_BUREAU },
  { id: "technique", nom: "Local technique", x0: -6, x1: 2, z0: 6, z1: 14, sol: "sol_technique", h: H_BUREAU },
];
export const roomAt = (x, z) => ROOMS.find(r => x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1);

export function buildBatiment(ctx) {
  const { scene, std } = ctx;
  const colliders = [], interactables = [], doors = [], screens = [], cctv = [];
  const block = (x0, z0, x1, z1) => colliders.push({ x0: Math.min(x0, x1), z0: Math.min(z0, z1), x1: Math.max(x0, x1), z1: Math.max(z0, z1) });
  const box = (w, h, d, mat, x, y, z, ry = 0, parent = scene) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z); m.rotation.y = ry; m.castShadow = m.receiveShadow = true; parent.add(m); return m;
  };
  const info = (m, texte) => { m.userData.interact = { type: "info", texte }; interactables.push(m); return m; };
  const MAT = {
    metal: std(0x8d969e, 0.7, 0.4), dark: std(0x2b3138, 0.4, 0.6), black: std(0x15181b, 0.2, 0.5),
    white: std(0xe8e8e4, 0, 0.6), desk: std(0xd9d2c3, 0, 0.55), deskEdge: std(0x5b6168, 0.3, 0.5),
    fabric: std(0x30475e, 0, 0.9), leather: std(0x1f2327, 0, 0.7), orange: std(0xe0782a, 0.3, 0.5),
    blueBeam: std(0x2f5ea8, 0.3, 0.5), wood: std(0x9b7448, 0, 0.8), cardboard: std(0xb08a5a, 0, 0.9),
    red: std(0xc2302b, 0.2, 0.5), green: std(0x2e9e57, 0.1, 0.5), plant: std(0x3f7d3a, 0, 0.8),
    glass: new THREE.MeshPhysicalMaterial({ color: 0xbfd8e6, transparent: true, opacity: 0.16, roughness: 0.05, depthWrite: false }),
    dockDark: new THREE.MeshBasicMaterial({ color: 0x0a0d10 }),
  };
  const { XC, DOOR_Z } = LAYOUT;
  const STORE_X = [XC - 2.6, XC - 5.2, XC + 2.6];

  // --- Sols, plafonds, extérieur ------------------------------------------------------
  for (const r of ROOMS) {
    const w = r.x1 - r.x0, d = r.z1 - r.z0;
    const f = new THREE.Mesh(new THREE.PlaneGeometry(w, d), surface(r.sol, w, d));
    f.rotation.x = -Math.PI / 2;
    f.position.set((r.x0 + r.x1) / 2, r.id === "entrepot" ? 0.004 : 0, (r.z0 + r.z1) / 2);
    f.receiveShadow = true; scene.add(f);
    if (r.h < 5) {
      const c = new THREE.Mesh(new THREE.PlaneGeometry(w, d), surface("plafond", w, d));
      c.rotation.x = Math.PI / 2; c.position.set((r.x0 + r.x1) / 2, r.h, (r.z0 + r.z1) / 2); scene.add(c);
    }
  }
  const ext = new THREE.Mesh(new THREE.PlaneGeometry(40, 60), surface("exterieur", 40, 60));
  ext.rotation.x = -Math.PI / 2; ext.position.set(-44.5, -0.01, 0); scene.add(ext);
  scene.background = new THREE.Color(0x8fa8bd);
  scene.fog = new THREE.Fog(0x8fa8bd, 35, 110);

  // --- Murs ---------------------------------------------------------------------------
  // axis 'x' : mur le long de x à z = c ; axis 'z' : mur le long de z à x = c
  function wall(axis, c, a, b, h, kind, openings = []) {
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const at = (s, y, len, hh, mat) => {
      const geo = axis === "x" ? new THREE.BoxGeometry(len, hh, T) : new THREE.BoxGeometry(T, hh, len);
      const m = new THREE.Mesh(geo, mat);
      m.position.set(axis === "x" ? s : c, y, axis === "x" ? c : s);
      m.castShadow = m.receiveShadow = true; scene.add(m);
    };
    const solid = (s0, s1) => axis === "x" ? block(s0, c - T / 2, s1, c + T / 2) : block(c - T / 2, s0, c + T / 2, s1);
    const seg = (s0, s1, y0, y1) => {
      if (s1 - s0 < 0.01 || y1 - y0 < 0.01) return;
      const len = s1 - s0, mid = (s0 + s1) / 2;
      if (kind === "atelier") {
        if (y0 < 3) at(mid, (y0 + Math.min(3, y1)) / 2, len, Math.min(3, y1) - y0, surface("mur_bas", len, Math.min(3, y1) - y0));
        if (y1 > 3) at(mid, (Math.max(3, y0) + y1) / 2, len, y1 - Math.max(3, y0), surface("mur_bardage", len, y1 - Math.max(3, y0)));
      } else {
        at(mid, (y0 + y1) / 2, len, y1 - y0, surface("mur_bureau", len, y1 - y0));
      }
      if (y0 < 2) solid(s0, s1);
    };
    let cur = lo;
    for (const o of openings.slice().sort((p, q) => p.at - q.at)) {
      const s0 = o.at - o.w / 2, s1 = o.at + o.w / 2;
      seg(cur, s0, 0, h);
      seg(s0, s1, o.h, h);
      if (o.sill) seg(s0, s1, 0, o.sill);
      if (o.type === "fenetre") {
        const g = axis === "x" ? new THREE.BoxGeometry(s1 - s0, o.h - o.sill, 0.03) : new THREE.BoxGeometry(0.03, o.h - o.sill, s1 - s0);
        const gl = new THREE.Mesh(g, MAT.glass);
        gl.position.set(axis === "x" ? (s0 + s1) / 2 : c, (o.sill + o.h) / 2, axis === "x" ? c : (s0 + s1) / 2);
        scene.add(gl);
        solid(s0, s1);
        const n = Math.max(1, Math.round((s1 - s0) / 2.1));
        for (let k = 0; k <= n; k++) {
          const p = s0 + k * (s1 - s0) / n;
          if (axis === "x") box(0.06, o.h - o.sill, 0.1, MAT.dark, p, (o.sill + o.h) / 2, c);
          else box(0.1, o.h - o.sill, 0.06, MAT.dark, c, (o.sill + o.h) / 2, p);
        }
      }
      if (o.type === "quai") {
        const p = new THREE.Mesh(new THREE.PlaneGeometry(s1 - s0, o.h), MAT.dockDark);
        p.position.set((s0 + s1) / 2, o.h / 2, c - 0.9); scene.add(p);
        box(s1 - s0 + 0.3, 0.25, 0.4, MAT.dark, (s0 + s1) / 2, o.h + 0.12, c + 0.1);
        solid(s0, s1);   // les piétons ne sortent pas par les quais
      }
      cur = s1;
    }
    seg(cur, hi, 0, h);
  }
  wall("z", -24, -4, 14, H_HALL, "bureau", [{ at: 5, w: 2.4, h: 2.6 }]);
  wall("x", -4, -24, -16, H_HALL, "bureau");
  wall("x", 14, -24, 2, H_HALL, "bureau");
  wall("z", 2, 6, 14, H_BUREAU, "bureau");
  wall("x", 6, 2, 21, H_ATELIER, "atelier");
  wall("z", 21, -12.5, 6, H_ATELIER, "atelier");
  // Quais : réception des palettes de bouteilles vides (x = X0) et expédition (entrepôt)
  wall("x", -12.5, -16, 21, H_ATELIER, "atelier", [LAYOUT.X0, ...STORE_X].map(x => ({ at: x, w: 2.6, h: 3.0, type: "quai" })));
  wall("z", -16, -12.5, 6, H_ATELIER, "atelier", [{ at: -1, w: 1.6, h: 2.4 }]);
  wall("z", -16, 6, 14, H_HALL, "bureau", [{ at: 10, w: 1.0, h: 2.2 }]);
  wall("x", 6, -16, 2, H_ATELIER, "atelier", [{ at: -11, w: 8.4, h: 2.6, sill: 1.0, type: "fenetre" }, { at: -2, w: 1.0, h: 2.2 }]);
  wall("z", -6, 6, 14, H_BUREAU, "bureau");
  wall("x", DOOR_Z, 8.5, 21, H_ATELIER, "atelier", [{ at: XC, w: 2.2, h: 2.75 }, { at: 10.5, w: 1.0, h: 2.2 }]);
  wall("z", 8.5, -12.5, DOOR_Z, H_ATELIER, "atelier");
  block(XC - 1.1, DOOR_Z - 0.2, XC + 1.1, DOOR_Z + 0.2);   // porte rapide : réservée au convoyeur

  // Porte d'entrée vitrée, fermée pendant la visite
  info(box(0.06, 2.6, 2.4, MAT.glass, -24, 1.3, 5), "Entrée principale : fermée pendant la visite.");
  box(0.12, 2.7, 0.08, MAT.dark, -24, 1.35, 3.8); box(0.12, 2.7, 0.08, MAT.dark, -24, 1.35, 6.2);
  block(-24.2, 3.8, -23.8, 6.2);

  // --- Toiture et éclairage de l'atelier ----------------------------------------------
  const roof = new THREE.Mesh(new THREE.PlaneGeometry(37, 18.5), surface("mur_bardage", 37, 18.5, { side: THREE.DoubleSide }));
  roof.rotation.x = Math.PI / 2; roof.position.set(2.5, H_ATELIER, -3.25); scene.add(roof);
  // luminaires : couleur au-delà de 1 pour qu'ils restent blancs après le tone mapping et diffusent un halo (qualité haute)
  const bulbMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff6e0).multiplyScalar(4) });
  for (let x = -14; x <= 20; x += 4.25) {
    box(0.18, 0.5, 18.5, MAT.metal, x, H_ATELIER - 0.3, -3.25).castShadow = false;
    for (let z = -11; z <= 5; z += 4) {
      const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.45, 0.35, 16, 1, true), MAT.metal);
      lamp.position.set(x, H_ATELIER - 1.3, z); scene.add(lamp);
      const bulb = new THREE.Mesh(new THREE.CircleGeometry(0.33, 16), bulbMat);
      bulb.rotation.x = Math.PI / 2; bulb.position.set(x, H_ATELIER - 1.47, z); scene.add(bulb);
      box(0.02, 1.0, 0.02, MAT.dark, x, H_ATELIER - 0.65, z).castShadow = false;
    }
  }
  for (const [x, z] of [[-9, -3], [3, -3], [14, -3], [-9, 3], [8, 3], [14, -10]]) {
    const l = new THREE.PointLight(0xfff2dc, 38, 22, 1.6); l.position.set(x, H_ATELIER - 1.6, z); scene.add(l);
  }
  const panelMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xf4f6ff).multiplyScalar(3.2) });
  for (const r of ROOMS.filter(r => r.h < 5)) {
    const n = Math.max(2, Math.round((r.x1 - r.x0) / 4));
    for (let i = 0; i < n; i++) for (const f of [0.3, 0.7]) {
      const p = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.6), panelMat);
      p.rotation.x = Math.PI / 2;
      p.position.set(r.x0 + (i + 0.5) * (r.x1 - r.x0) / n, r.h - 0.01, r.z0 + (r.z1 - r.z0) * f);
      scene.add(p);
    }
    for (const f of [0.3, 0.7]) {
      const l = new THREE.PointLight(0xf1f4ff, 8, 12, 1.5);
      l.position.set((r.x0 + r.x1) / 2, r.h - 0.3, r.z0 + (r.z1 - r.z0) * f); scene.add(l);
    }
  }

  // --- Signalétique ---------------------------------------------------------------------
  // Le texte est réduit si besoin pour tenir dans le panneau, avec le même facteur pour toutes les
  // lignes : la largeur de « sans-serif » varie d'un système à l'autre (Helvetica, Arial, DejaVu…).
  function sign(lines, w, h, bg, fg, x, y, z, ry) {
    const c = document.createElement("canvas"); c.width = 1024; c.height = Math.round(1024 * h / w);
    const g = c.getContext("2d");
    g.fillStyle = bg; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = fg; g.textAlign = "center"; g.textBaseline = "middle";
    const police = (i, k) => `${i ? 400 : 700} ${Math.floor((i ? 60 : 88) * k)}px sans-serif`;
    let k = 1;
    lines.forEach((t, i) => { g.font = police(i, 1); k = Math.min(k, c.width * 0.9 / g.measureText(t).width); });
    lines.forEach((t, i) => { g.font = police(i, k); g.fillText(t, c.width / 2, c.height * (i + 1) / (lines.length + 1)); });
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 }));
    m.position.set(x, y, z); m.rotation.y = ry; scene.add(m);
  }
  sign(["ATELIER", "EPI obligatoire"], 1.4, 0.5, "#1f5fa8", "#fff", -16.14, 2.9, -1, -Math.PI / 2);
  sign(["SALLE DE CONTRÔLE", "Accès réservé"], 1.2, 0.42, "#1f5fa8", "#fff", -16.14, 2.6, 10, -Math.PI / 2);
  sign(["LOCAL TECHNIQUE", "Personnel habilité"], 1.2, 0.42, "#c8102e", "#fff", -2, 2.65, 5.86, Math.PI);
  sign(["ENTREPÔT", "Chariots en circulation"], 1.4, 0.5, "#e2b33c", "#1a1a1a", 10.5, 2.65, DOOR_Z + 0.14, 0);
  sign(["SORTIE"], 0.5, 0.18, "#16a34a", "#fff", -15.86, 2.6, -1, Math.PI / 2);
  sign(["Bienvenue — Usine d'embouteillage", "Badge obligatoire au-delà de l'accueil"], 2.4, 0.7, "#10202e", "#d8e1ea", -23.86, 2.4, -0.5, Math.PI / 2);

  // --- Portes à badge -------------------------------------------------------------------
  // outside = côté du lecteur (+1 : coordonnée plus grande que le mur)
  function door(id, lecteur, nom, axis, c, at, w, h, outside) {
    const panel = new THREE.Group();
    const leaf = new THREE.Mesh(axis === "x" ? new THREE.BoxGeometry(w, h, 0.06) : new THREE.BoxGeometry(0.06, h, w), std(0x9aa3ab, 0.5, 0.45));
    leaf.position.y = h / 2; leaf.castShadow = true; panel.add(leaf);
    const vis = new THREE.Mesh(axis === "x" ? new THREE.BoxGeometry(w * 0.35, 0.6, 0.07) : new THREE.BoxGeometry(0.07, 0.6, w * 0.35), MAT.glass);
    vis.position.y = 1.6; panel.add(vis);
    panel.position.set(axis === "x" ? at : c, 0, axis === "x" ? c : at);
    scene.add(panel);
    const off = T / 2 + 0.03;
    const side = s => axis === "x" ? [at + w / 2 + 0.3, 1.25, c + s * off] : [c + s * off, 1.25, at + w / 2 + 0.3];
    const face = s => axis === "x" ? (s > 0 ? 0 : Math.PI) : (s > 0 ? Math.PI / 2 : -Math.PI / 2);
    const reader = new THREE.Group();
    reader.add(new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.15, 0.035), MAT.black));
    const ledMat = new THREE.MeshBasicMaterial({ color: 0xd97706 });
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.012, 8, 8), ledMat); led.position.set(0, 0.055, 0.02); reader.add(led);
    reader.position.set(...side(outside)); reader.rotation.y = face(outside); scene.add(reader);
    const btn = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.03), MAT.green);
    btn.position.set(...side(-outside)); btn.position.y = 1.2; btn.rotation.y = face(-outside); scene.add(btn);
    const d = { id, lecteur, nom, axis, c, at, w, panel, ledMat, open: 0, target: 0, closeAt: 0,
      box: axis === "x" ? { x0: at - w / 2, z0: c - 0.15, x1: at + w / 2, z1: c + 0.15 } : { x0: c - 0.15, z0: at - w / 2, x1: c + 0.15, z1: at + w / 2 } };
    reader.children.forEach(m => { m.userData.interact = { type: "lecteur", door: d }; interactables.push(m); });
    btn.userData.interact = { type: "sortie", door: d }; interactables.push(btn);
    doors.push(d);
  }
  door("D1", "atelier", "Hall → Atelier", "z", -16, -1, 1.6, 2.4, -1);
  door("D2", "controle", "Hall → Salle de contrôle", "z", -16, 10, 1.0, 2.2, -1);
  door("D3", "technique", "Atelier → Local technique", "x", 6, -2, 1.0, 2.2, -1);
  door("D4", "entrepot", "Atelier → Entrepôt", "x", DOOR_Z, 10.5, 1.0, 2.2, +1);

  // --- Passage piéton sur le convoyeur à palettes (accès à la porte de l'entrepôt) -------
  const plate = std(0x9aa3ab, 0.7, 0.45);
  box(1.7, 0.02, 1.2, plate, XC, 0.125, -6.6).castShadow = false;
  const hazard = (() => {
    const c = document.createElement("canvas"); c.width = 128; c.height = 16;
    const g = c.getContext("2d");
    for (let i = -16; i < 128; i += 16) { g.fillStyle = "#e2b33c"; g.beginPath(); g.moveTo(i, 16); g.lineTo(i + 8, 0); g.lineTo(i + 16, 0); g.lineTo(i + 8, 16); g.fill(); }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  })();
  for (const z of [-7.15, -6.05]) {
    const strip = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 0.12), new THREE.MeshStandardMaterial({ map: hazard, roughness: 0.7 }));
    strip.rotation.x = -Math.PI / 2; strip.position.set(XC, 0.14, z); scene.add(strip);
  }
  box(0.06, 1.4, 0.06, MAT.metal, XC + 1.2, 0.7, -7.25);
  sign(["PASSAGE PIÉTON", "Regarder le convoyeur"], 0.7, 0.3, "#16a34a", "#fff", XC + 1.2, 1.55, -7.21, 0);

  // --- Mobilier -------------------------------------------------------------------------
  function desk(x, z, w = 1.6, d = 0.8) {
    box(w, 0.04, d, MAT.desk, x, 0.74, z);
    for (const sx of [-1, 1]) box(0.05, 0.72, d - 0.1, MAT.deskEdge, x + sx * (w / 2 - 0.05), 0.36, z);
    box(w - 0.1, 0.4, 0.02, MAT.deskEdge, x, 0.5, z - d / 2 + 0.05);
    block(x - w / 2, z - d / 2, x + w / 2, z + d / 2);
  }
  function chair(x, z, ry = 0) {
    const g = new THREE.Group();
    box(0.48, 0.08, 0.46, MAT.fabric, 0, 0.47, 0, 0, g);
    const back = box(0.46, 0.55, 0.06, MAT.fabric, 0, 0.8, -0.22, 0, g); back.rotation.x = -0.12;
    box(0.05, 0.36, 0.05, MAT.metal, 0, 0.26, 0, 0, g);
    for (let i = 0; i < 5; i++) { const a = i * Math.PI * 2 / 5; box(0.03, 0.03, 0.3, MAT.black, Math.sin(a) * 0.15, 0.07, Math.cos(a) * 0.15, a, g); }
    for (const sx of [-1, 1]) box(0.04, 0.04, 0.3, MAT.black, sx * 0.25, 0.66, 0, 0, g);
    g.position.set(x, 0, z); g.rotation.y = ry; scene.add(g);
  }
  function monitor(x, y, z, ry, cfg, w = 0.6, h = 0.36) {
    const g = new THREE.Group();
    const frame = box(w + 0.04, h + 0.04, 0.03, MAT.black, 0, 0, 0, 0, g);
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: 0x0b1016 }));
    panel.position.z = 0.016; g.add(panel);
    if (h < 0.8) { box(0.05, 0.16, 0.05, MAT.black, 0, -h / 2 - 0.08, -0.03, 0, g); box(0.22, 0.015, 0.16, MAT.black, 0, -h / 2 - 0.16, -0.03, 0, g); }
    g.position.set(x, y, z); g.rotation.y = ry; scene.add(g);
    panel.userData.interact = frame.userData.interact = { type: "ecran", cfg };
    interactables.push(panel, frame);
    screens.push({ mesh: panel, cfg, w, h });
  }
  // Hall
  box(2.6, 1.05, 0.7, MAT.white, -21, 0.525, 7.2); box(2.7, 0.05, 0.8, MAT.desk, -21, 1.08, 7.2); block(-22.35, 6.8, -19.65, 7.6);
  monitor(-21.3, 1.33, 7.45, Math.PI, { type: "affiche", titre: "Accueil", lignes: ["Bienvenue", "Badge obligatoire au-delà de l'accueil"] }, 0.5, 0.3);
  chair(-21, 8.1, Math.PI);
  for (const z of [-2.6, -1.0]) { box(0.9, 0.42, 0.9, MAT.leather, -23.3, 0.21, z); box(0.2, 0.75, 0.9, MAT.leather, -23.7, 0.38, z); }
  block(-23.8, -3.1, -22.8, -0.5);
  box(0.6, 0.42, 1.2, MAT.wood, -22.2, 0.21, -1.8); block(-22.5, -2.4, -21.9, -1.2);
  info(box(0.6, 1.7, 0.55, MAT.dark, -19.4, 0.85, 13.55), "Machine à café — hors service pendant la visite.");
  block(-19.7, 13.25, -19.1, 13.8);
  // Plantes : remplacées par le modèle CC0 « potted_plant_01 » s'il a été téléchargé
  const leafTex = (() => {
    const c = document.createElement("canvas"); c.width = 64; c.height = 128;
    const g = c.getContext("2d");
    const grad = g.createLinearGradient(0, 0, 64, 0);
    grad.addColorStop(0, "#2f5d2a"); grad.addColorStop(0.5, "#4f8a3c"); grad.addColorStop(1, "#2a5226");
    g.fillStyle = grad;
    g.beginPath(); g.moveTo(32, 126); g.bezierCurveTo(2, 90, 4, 30, 32, 2); g.bezierCurveTo(60, 30, 62, 90, 32, 126); g.fill();
    g.strokeStyle = "rgba(200,230,170,.45)"; g.lineWidth = 2; g.beginPath(); g.moveTo(32, 124); g.lineTo(32, 8); g.stroke();
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  })();
  const leafMat = new THREE.MeshStandardMaterial({ map: leafTex, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.55 });
  const leafGeo = new THREE.PlaneGeometry(0.13, 0.3).translate(0, 0.15, 0);
  const potMat = std(0x3a3f45, 0.1, 0.7), soilMat = std(0x3b2a1e, 0, 1), stemMat = std(0x5a4632, 0, 0.9);
  const plantes = [];
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (const [x, z] of [[-23.4, 12.9], [-16.7, -3.3], [-23.4, 2.6], [-15.4, 13.4], [-6.6, 13.4]]) {
    const g = new THREE.Group();
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.18, 0.46, 24), potMat); pot.position.y = 0.23; g.add(pot);
    const soil = new THREE.Mesh(new THREE.CircleGeometry(0.22, 20), soilMat); soil.rotation.x = -Math.PI / 2; soil.position.y = 0.44; g.add(soil);
    for (let st = 0; st < 3; st++) {
      const lean = (rnd() - 0.5) * 0.3, yaw = st * 2.1 + rnd();
      const hgt = 0.7 + rnd() * 0.5;
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.018, hgt, 6), stemMat);
      stem.position.set(Math.sin(yaw) * 0.05, 0.44 + hgt / 2, Math.cos(yaw) * 0.05); stem.rotation.z = lean; g.add(stem);
      for (let k = 0; k < 9; k++) {
        const leaf = new THREE.Mesh(leafGeo, leafMat);
        const y = 0.6 + (k / 9) * hgt, a = yaw + k * 2.4;
        leaf.position.set(Math.sin(a) * 0.04 + lean * (y - 0.44), y, Math.cos(a) * 0.04);
        leaf.rotation.set(0.9 + rnd() * 0.6, a, 0, "YXZ");
        leaf.scale.setScalar(0.8 + rnd() * 0.6);
        g.add(leaf);
      }
    }
    g.position.set(x, 0, z);
    g.traverse(o => { if (o.isMesh) o.castShadow = true; });
    scene.add(g);
    plantes.push(g);
    block(x - 0.3, z - 0.3, x + 0.3, z + 0.3);
  }
  for (const [x, z] of [[-16.3, -2.2], [-6.4, 6.4], [8.8, -7.3], [20.6, 4]]) {
    const e = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.5, 14), MAT.red); e.position.set(x, 0.55, z); scene.add(e);
    info(e, "Extincteur CO₂ — vérifié le 03/09.");
  }
  // Salle de contrôle : 3 pupitres face au mur d'images, vitrage sur l'atelier dans le dos
  [-13.5, -11, -8.5].forEach((x, i) => {
    desk(x, 9.3, 2.0, 0.85); chair(x, 8.5, 0);
    monitor(x - 0.36, 1.12, 9.55, Math.PI, { ref: `pupitre${i + 1}_gauche` });
    monitor(x + 0.36, 1.12, 9.55, Math.PI, { ref: `pupitre${i + 1}_droite` });
    box(0.45, 0.02, 0.15, MAT.black, x, 0.77, 9.05);   // clavier
  });
  for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++)
    monitor(-11.85 + i * 1.7, 1.55 + j * 0.98, 13.82, Math.PI, { ref: "videosurveillance", camera: j * 2 + i }, 1.64, 0.92);
  box(3.6, 0.12, 0.3, MAT.dark, -11, 0.9, 13.8); block(-12.9, 13.5, -9.1, 14);
  // Local technique : baie réseau, onduleur, poste de maintenance
  const rack = new THREE.Group();
  box(0.62, 2.0, 1.0, MAT.black, 0, 1.0, 0, 0, rack);
  const ledMat = new THREE.MeshBasicMaterial({ color: 0x22c55e });
  for (let u = 0; u < 7; u++) {
    const y = 0.35 + u * 0.24;
    box(0.56, 0.17, 0.02, u === 3 ? MAT.red : MAT.dark, 0, y, 0.505, 0, rack);
    for (let k = 0; k < 8; k++) {
      const l = new THREE.Mesh(new THREE.SphereGeometry(0.008, 6, 6), ledMat); l.position.set(-0.22 + k * 0.05, y + 0.05, 0.52); rack.add(l);
    }
  }
  rack.position.set(0.8, 0, 13.3); rack.rotation.y = Math.PI; scene.add(rack);
  info(rack.children[0], "Baie réseau : commutateurs et pare-feu central (façade rouge) — sa console est sur l'écran de maintenance.");
  block(0.45, 12.75, 1.15, 13.85);
  info(box(0.5, 0.9, 0.7, MAT.dark, -4.9, 0.45, 13.4), "Onduleur 3 kVA — autonomie 25 min.");
  block(-5.2, 13.0, -4.6, 13.8);
  desk(-3.8, 7.4, 1.4, 0.7); chair(-3.8, 6.9 + 0.1, 0);
  monitor(-3.8, 1.1, 7.6, Math.PI, { ref: "maintenance" });
  // Entrepôt : poste de la logistique contre le mur nord (PC Linux en zone 50)
  desk(12.6, -8.05, 1.4, 0.7); chair(12.6, -8.6, 0);
  monitor(12.6, 1.1, -7.85, Math.PI, { ref: "pc_entrepot" });
  // Entrepôt : racks à palettes le long du mur est
  for (let z = -12; z <= -8.4; z += 1.8) {
    for (const x of [19.4, 20.7]) box(0.08, 5.2, 0.08, MAT.orange, x, 2.6, z);
  }
  for (const y of [0.15, 2.0, 3.85]) for (const x of [19.4, 20.7]) box(0.06, 0.12, 3.7, MAT.blueBeam, x, y, -10.2);
  for (const y of [2.1, 3.95]) for (const z of [-11.3, -9.4]) {
    box(1.1, 0.1, 1.0, MAT.wood, 20.05, y + 0.05, z);
    box(1.0, 0.8, 0.9, MAT.cardboard, 20.05, y + 0.5, z);
  }
  block(19.3, -12.1, 20.8, -8.3);

  // --- Caméras de vidéosurveillance -----------------------------------------------------
  const camDefs = [
    { nom: "CAM 1 — Hall d'accueil", pos: [-16.5, 3.2, 13.6], cible: [-21, 0.8, 3] },
    { nom: "CAM 2 — Atelier", pos: [-15.6, 6.3, -12.1], cible: [2, 0, 1] },
    { nom: "CAM 3 — Palettisation", pos: [20.6, 5.8, 5.6], cible: [15, 0.5, -3.5] },
    { nom: "CAM 4 — Accès local technique", pos: [4.5, 4.5, 2.0], cible: [-2, 1.1, 6] },
  ];
  for (const c of camDefs) {
    const cam = new THREE.PerspectiveCamera(62, 16 / 9, 0.1, 80);
    cam.position.set(...c.pos); cam.lookAt(...c.cible);
    const body = new THREE.Group();
    box(0.14, 0.12, 0.3, MAT.white, 0, 0, 0, 0, body);
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.04, 12), MAT.black);
    lens.rotation.x = Math.PI / 2; lens.position.z = -0.17; body.add(lens);
    body.position.copy(cam.position); body.quaternion.copy(cam.quaternion); scene.add(body);
    cam.translateZ(-0.35);   // l'image est prise devant l'objectif, pas à travers le boîtier
    cctv.push({ nom: c.nom, camera: cam });
  }

  return { colliders, interactables, doors, screens, cctv, plantes, spawn: { x: -21.5, z: 1.5, yaw: -Math.PI / 2 } };
}
