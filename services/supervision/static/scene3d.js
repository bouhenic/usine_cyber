// Scène 3D de l'usine d'embouteillage (Three.js).
//
// Règle de conception : la scène n'invente aucun état. Elle affiche les retours
// d'état RÉELS (DI) lus par l'automate, et la ligne de conditionnement avance
// d'un pas à chaque incrément du compteur de bouteilles (IR 4-5). Seul le
// remplissage progressif de la bouteille sous la buse est interpolé entre deux
// incréments. Quand les données sont périmées, toutes les animations s'arrêtent.
//
// Parcours d'une bouteille :
//   palette de vides -> dépalettiseur -> remplissage (cuve B via V2) -> bouchage
//   -> étiquetage -> mise en caisse (6) -> palette (12 caisses) -> entrepôt
//
// Rendu (V3) : environnement réfléchi (inox), ombres douces, flux animés dans les tuyaux,
// voyants lumineux, marquage au sol peint (allées piétonnes, zones réseau, guidage AGV),
// post-traitement GTAO + halo en qualité haute (modules chargés à la demande : sans eux la
// scène s'affiche quand même). Dans la visite, les écrans sont redessinés après le post-traitement.
// Qualité : auto | basse | moyenne | haute — sélecteur en bas à droite, ?qualite=…, ou
// usineVue.qualite("basse") depuis la console. Le choix est mémorisé dans le navigateur.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CSS2DRenderer, CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";

const STATE = { on: 0x4caf72, off: 0x6b7785, moving: 0xf2a93b, fault: 0xe5534b };

// Géométrie de la ligne
const BELT_Y = 1.0;                 // dessus du tapis
const X0 = 2.5, P = 0.68, N = 18;   // première place, pas, nombre de places
const FILL = 3, CAP = 7, LAB = 10;  // places des postes
const slotX = k => X0 + k * P;
const FX = slotX(FILL), CX = slotX(CAP), LX = slotX(LAB), END_X = slotX(N - 1);
const XC = END_X + 1.15;            // poste de mise en caisse
const TABLE_Y = 0.8;
const PICK_Z = -2.2;                // fin du convoyeur à rouleaux : prise par le robot
const MAG_X = XC + 1.35;            // magasin de caisses vides
const PALLET_Y = 0.14;              // dessus du convoyeur à palettes
const PALLET_POS = new THREE.Vector3(XC, PALLET_Y, -3.9);
const DISP_X = XC + 2.7;            // distributeur de palettes vides
const DOOR_Z = -7.6;
const GANTRY_Y = 3.6, SAFE_Y = 2.95, GRIP = 0.62;   // robot portique : hauteurs utiles
const PER_CRATE = 6, PER_PALLET = 12, LAYER = 25;
const PAL_E_Z = -5.9, TABLE_E_Z = -3.45;     // palette de vides et table d'accumulation (x = X0)
// Repères partagés avec la visite (batiment.js) pour les murs et les collisions
export const LAYOUT = { X0, END_X, LX, XC, MAG_X, DISP_X, DOOR_Z, PICK_Z, PALLET_Z: -3.9 };

export function createScene(container, onSelect, opts = {}) {
  const VISITE = !!opts.visite;   // visite à la première personne : caméra pilotée par visite.js
  // --- Rendu -----------------------------------------------------------------
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;        // r187 : PCF + shadow.radius = ombres douces
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = VISITE ? 1.05 : 1.0;
  container.appendChild(renderer.domElement);

  // --- Qualité de rendu ----------------------------------------------------------
  // basse : PC sans carte graphique (rendu logiciel) ; moyenne : PBR + ombres douces ;
  // haute : + occlusion ambiante (GTAO), halo des voyants (bloom), anticrénelage MSAA.
  // Visite : les écrans (matériaux toneMapped: false) sont redessinés après le post-traitement,
  // qui les assombrirait sinon (voir ecransApresPost).
  const QUALITES = {
    basse:   { pr: 1,    ombres: false, rayon: 0, env: false, post: false },
    moyenne: { pr: 1.5,  ombres: true,  rayon: 3, env: true,  post: false },
    haute:   { pr: 1.5,  ombres: true,  rayon: 4, env: true,  post: true },
  };
  const rendu = (() => {
    try {
      const gl = renderer.getContext(), ext = gl.getExtension("WEBGL_debug_renderer_info");
      return String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    } catch { return ""; }
  })();
  const logiciel = /swiftshader|llvmpipe|softpipe|software/i.test(rendu);
  const CLE_QUALITE = VISITE ? "usine3d.qualite.visite" : "usine3d.qualite";   // réglages distincts (la visite est plus lourde)
  let prefQualite = new URLSearchParams(location.search).get("qualite");
  if (!prefQualite) { try { prefQualite = localStorage.getItem(CLE_QUALITE); } catch { /* stockage indisponible */ } }
  if (!QUALITES[prefQualite]) prefQualite = "auto";
  let reduction = 0;     // paliers retirés automatiquement si l'animation rame (mode auto)
  const qualiteAuto = () => ["basse", "moyenne", "haute"][Math.max(0, (logiciel ? 0 : 2) - reduction)];
  const qualiteEffective = () => prefQualite === "auto" ? qualiteAuto() : prefQualite;

  const labels = new CSS2DRenderer();
  Object.assign(labels.domElement.style, { position: "absolute", top: "0", pointerEvents: "none" });
  container.appendChild(labels.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0d141b);
  scene.fog = new THREE.Fog(0x0d141b, 45, 90);

  const camera = new THREE.PerspectiveCamera(VISITE ? 70 : 45, 1, VISITE ? 0.05 : 0.1, 200);
  camera.position.set(2.5, 13, 23.5);
  const controls = VISITE ? null : new OrbitControls(camera, renderer.domElement);
  if (controls) {
    controls.target.set(2.5, 1.2, -3);
    controls.enableDamping = true;
    window.usineVue = { camera, controls };   // accès console : repositionner la vue
    controls.maxPolarAngle = Math.PI * 0.48;
    controls.minDistance = 4;
    controls.maxDistance = 50;
  }

  // La visite garde son propre éclairage (batiment.js, HDRI) : seules les valeurs de la vue d'ensemble changent.
  const hemi = new THREE.HemisphereLight(0xdfe9f3, 0x1a2028, VISITE ? 0.9 : 0.5);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff4e6, VISITE ? 2.0 : 2.5);
  sun.position.set(8, 20, 12);
  sun.target.position.set(2, 0, -2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.025;
  sun.shadow.radius = 4;
  Object.assign(sun.shadow.camera, { left: -24, right: 24, top: 18, bottom: -18, near: 1, far: 60 });
  scene.add(sun, sun.target);
  const fill = new THREE.DirectionalLight(0x9fc4ff, VISITE ? 0.5 : 0.3);
  fill.position.set(-10, 8, 15);
  scene.add(fill);

  // Environnement réfléchi de la vue d'ensemble : un hall virtuel (rampes lumineuses, luminaires,
  // baies) capturé une fois. Sans lui, l'inox (métal) ne reflète rien et paraît gris foncé.
  // La visite fournit le sien (HDRI ou RoomEnvironment, textures.js).
  let envHall = null;
  if (!VISITE) {
    const s = new THREE.Scene(), g = new THREE.Group();
    g.position.y = -2.5; s.add(g);
    const salle = new THREE.Mesh(new THREE.BoxGeometry(60, 12, 40), new THREE.MeshBasicMaterial({ color: 0x2c333a, side: THREE.BackSide }));
    salle.position.y = 6; g.add(salle);
    const sol = new THREE.Mesh(new THREE.PlaneGeometry(60, 40), new THREE.MeshBasicMaterial({ color: 0x262b31 }));
    sol.rotation.x = -Math.PI / 2; sol.position.y = 0.02; g.add(sol);
    const rampe = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.97, 0.92).multiplyScalar(3.2) });
    for (const z of [-12, -4, 4, 12]) { const p = new THREE.Mesh(new THREE.PlaneGeometry(46, 1.2), rampe); p.rotation.x = Math.PI / 2; p.position.set(0, 11.9, z); g.add(p); }
    const lampe = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.86, 0.68).multiplyScalar(3) });
    for (let x = -20; x <= 20; x += 8) for (const z of [-8, 0, 8]) { const d = new THREE.Mesh(new THREE.CircleGeometry(0.6, 16), lampe); d.rotation.x = Math.PI / 2; d.position.set(x, 9, z); g.add(d); }
    const baie = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.7, 0.82, 1).multiplyScalar(2) });
    for (const x of [-18, -6, 6, 18]) { const p = new THREE.Mesh(new THREE.PlaneGeometry(7, 3), baie); p.position.set(x, 7, -19.9); g.add(p); }
    const pmrem = new THREE.PMREMGenerator(renderer);
    envHall = pmrem.fromScene(s, 0.04).texture;
    pmrem.dispose();
    scene.environmentIntensity = 0.75;
  }

  // --- Matériaux ---------------------------------------------------------------
  const std = (color, metalness = 0.2, roughness = 0.6, extra = {}) =>
    new THREE.MeshStandardMaterial({ color, metalness, roughness, ...extra });
  // Textures procédurales (aucun fichier à télécharger)
  const toile = (w, h, draw) => {
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    draw(c.getContext("2d"), w, h);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    return t;
  };
  let graine = 7;
  const alea = () => ((graine = (graine * 1664525 + 1013904223) >>> 0) / 4294967296);
  // inox brossé : stries horizontales dans la carte de rugosité
  const brosse = toile(512, 512, (g, w, h) => {
    g.fillStyle = "rgb(140,140,140)"; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 2200; i++) {
      const v = 95 + alea() * 100, y = alea() * h, x = alea() * w, l = 60 + alea() * 420;
      g.strokeStyle = `rgba(${v},${v},${v},${0.25 + alea() * 0.35})`; g.lineWidth = 0.6 + alea() * 1.4;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + l, y); g.stroke();
      g.beginPath(); g.moveTo(x - w, y); g.lineTo(x - w + l, y); g.stroke();
    }
  });
  // traînées lumineuses du sens d'écoulement (superposées aux tuyauteries)
  const trainee = toile(256, 32, g => {
    for (const x0 of [0, 128]) {
      const grd = g.createLinearGradient(x0 + 8, 0, x0 + 98, 0);
      grd.addColorStop(0, "rgba(255,255,255,0)"); grd.addColorStop(0.75, "rgba(255,255,255,.55)"); grd.addColorStop(1, "rgba(255,255,255,1)");
      g.fillStyle = grd;
      g.beginPath(); g.moveTo(x0 + 8, 13); g.lineTo(x0 + 92, 9); g.arc(x0 + 92, 16, 7, -Math.PI / 2, Math.PI / 2); g.lineTo(x0 + 8, 19); g.closePath(); g.fill();
    }
  });
  trainee.colorSpace = THREE.SRGBColorSpace;
  // sol en résine : grain, marbrures et joints de dallage (vue d'ensemble)
  const solTex = toile(1024, 1024, (g, w, h) => {
    g.fillStyle = "#40474e"; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 90; i++) {
      const x = alea() * w, y = alea() * h, r = 60 + alea() * 260, a = 0.012 + alea() * 0.025;
      const grd = g.createRadialGradient(x, y, 0, x, y, r);
      grd.addColorStop(0, alea() > 0.5 ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a})`); grd.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = grd; g.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
    for (let i = 0; i < 26000; i++) { g.fillStyle = alea() > 0.5 ? "rgba(255,255,255,.05)" : "rgba(0,0,0,.07)"; g.fillRect(alea() * w, alea() * h, 1.5, 1.5); }
    g.strokeStyle = "rgba(0,0,0,.4)"; g.lineWidth = 3; g.strokeRect(0, 0, w, h);
  });
  solTex.colorSpace = THREE.SRGBColorSpace;
  solTex.repeat.set(20, 12.5);                       // dalles de 4 m
  const solRugo = toile(256, 256, (g, w, h) => {
    g.fillStyle = "rgb(220,220,220)"; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 40; i++) { const x = alea() * w, y = alea() * h, r = 10 + alea() * 50, grd = g.createRadialGradient(x, y, 0, x, y, r);
      grd.addColorStop(0, "rgba(0,0,0,.14)"); grd.addColorStop(1, "rgba(0,0,0,0)"); g.fillStyle = grd; g.fillRect(x - r, y - r, 2 * r, 2 * r); }
  });
  solRugo.repeat.set(36, 22);
  // bardage nervuré du mur du fond
  const bardage = toile(256, 256, (g, w, h) => {
    for (let x = 0; x < w; x += 32) {
      const grd = g.createLinearGradient(x, 0, x + 32, 0);
      grd.addColorStop(0, "#2a3139"); grd.addColorStop(0.2, "#3d4650"); grd.addColorStop(0.35, "#323a43"); grd.addColorStop(0.85, "#2e353e"); grd.addColorStop(1, "#22282f");
      g.fillStyle = grd; g.fillRect(x, 0, 32, h);
    }
  });
  bardage.colorSpace = THREE.SRGBColorSpace;
  bardage.repeat.set(44 / 1.2, 1);
  const M = {
    steel: std(0xd2d8de, 0.95, 0.72, { roughnessMap: brosse }),
    darkSteel: std(0x59636d, 0.7, 0.45),
    frame: std(0x3b4652, 0.5, 0.55),
    blue: std(0x2c5d9e, 0.3, 0.5),
    motor: std(0x3d6fb0, 0.35, 0.45),
    yellow: std(0xe2b33c, 0.1, 0.6),
    actuator: std(0x2f4a6b, 0.3, 0.5),
    glass: new THREE.MeshStandardMaterial({ color: 0xd8ecff, transparent: true, opacity: 0.16, roughness: 0.03, metalness: 0, depthWrite: false, side: THREE.DoubleSide }),
    wood: std(0xa57a48, 0, 0.85),
    crate: std(0x2f6fb0, 0, 0.55),
    floor: std(0xffffff, 0, 0.92, { map: solTex, roughnessMap: solRugo }),
    wall: std(0xffffff, 0.3, 0.6, { map: bardage }),
    building: std(0x4a5562, 0.1, 0.8),
    roof: std(0x36404b, 0.3, 0.6),
    door: std(0x0b0f14, 0, 1),
    pipe: std(0xc8d0d7, 0.95, 0.28),
  };

  // --- Sol, marquages, mur -------------------------------------------------------
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 50), M.floor);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  const mark = (w, d, x, z) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), M.yellow);
    m.rotation.x = -Math.PI / 2; m.position.set(x, 0.01, z); scene.add(m);
  };
  mark(2.8, 0.06, XC, -2.6); mark(2.8, 0.06, XC, -4.8);    // zone palette
  mark(0.06, 2.2, XC - 1.4, -3.7); mark(0.06, 2.2, XC + 1.4, -3.7);
  const wall = new THREE.Mesh(new THREE.BoxGeometry(44, 7, 0.3), M.wall);
  wall.position.set(2, 3.5, -12.5);
  wall.receiveShadow = true;
  scene.add(wall);
  if (VISITE) { floor.visible = false; wall.visible = false; }   // sols et murs fournis par batiment.js
  peindreSol();

  // --- Marquage au sol ---------------------------------------------------------------
  // Peinture posée dans les mêmes coordonnées que l'atelier et l'entrepôt de la visite :
  // allées piétonnes reliant les portes D1, D3, D4 et le passage sur le convoyeur à palettes,
  // limites des zones de machines, zones réseau, guidage de l'AGV, zone à dégager devant l'armoire.
  function peindreSol() {
    const Y = 0.006;
    const ANISO = renderer.capabilities.getMaxAnisotropy();
    const POLICE = '"Inter", "Segoe UI", system-ui, -apple-system, "DejaVu Sans", Arial, sans-serif';
    // usure de la peinture (multiplie la couleur), répétée en coordonnées du monde
    const usure = toile(256, 256, (g, w, h) => {
      g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);
      for (let i = 0; i < 1600; i++) {
        const v = 140 + alea() * 100 | 0;
        g.fillStyle = `rgba(${v},${v},${v},${0.2 + alea() * 0.45})`;
        g.fillRect(alea() * w, alea() * h, 1 + alea() * 4, 1 + alea() * 1.5);
      }
      for (let i = 0; i < 16; i++) {
        const x = alea() * w, y = alea() * h, r = 6 + alea() * 22, grd = g.createRadialGradient(x, y, 0, x, y, r);
        grd.addColorStop(0, "rgba(80,80,80,.4)"); grd.addColorStop(1, "rgba(80,80,80,0)");
        g.fillStyle = grd; g.fillRect(x - r, y - r, 2 * r, 2 * r);
      }
    });
    usure.colorSpace = THREE.SRGBColorSpace;
    const peinture = (color, map = usure) => new THREE.MeshStandardMaterial({ color, map, roughness: 0.5, metalness: 0,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    // quadrilatères posés au sol, orientés vers le haut, UV en mètres / echelle
    function quads(liste, mat, echelle = 1.7) {
      const pos = [], uv = [], idx = [];
      for (const q of liste) {
        const i = pos.length / 3;
        for (const [x, z] of q) { pos.push(x, Y, z); uv.push(x / echelle, -z / echelle); }
        const [a, b, c] = q, haut = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]) > 0;
        idx.push(...(haut ? [i, i + 1, i + 2, i, i + 2, i + 3] : [i, i + 2, i + 1, i, i + 3, i + 2]));
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute("normal", new THREE.Float32BufferAttribute(pos.map((_, k) => k % 3 === 1 ? 1 : 0), 3));
      geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
      geo.setIndex(idx);
      const m = new THREE.Mesh(geo, mat);
      m.receiveShadow = true; m.renderOrder = 1;
      scene.add(m);
      return m;
    }
    // trait [x0, z0, x1, z1] de largeur l ; tiret : [plein, vide] en mètres
    const trait = ([x0, z0, x1, z1], l, tiret) => {
      const len = Math.hypot(x1 - x0, z1 - z0), ux = (x1 - x0) / len, uz = (z1 - z0) / len, nx = -uz * l / 2, nz = ux * l / 2;
      const morceaux = [];
      const pas = tiret ? tiret[0] + tiret[1] : len;
      for (let s = 0; s < len - 1e-6; s += pas) {
        const e = Math.min(len, s + (tiret ? tiret[0] : len));
        const ax = x0 + ux * s, az = z0 + uz * s, bx = x0 + ux * e, bz = z0 + uz * e;
        morceaux.push([[ax - nx, az - nz], [bx - nx, bz - nz], [bx + nx, bz + nz], [ax + nx, az + nz]]);
      }
      return morceaux;
    };
    const rect = ([x0, z0, x1, z1]) => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];

    // Allées piétonnes (jaune) : allée principale, accès aux portes D1 (hall), D3 (local technique),
    // D4 (entrepôt) par le passage sur le convoyeur à palettes
    const jaune = peinture(0xe2b33c);
    const bords = [
      [-14.65, 3.4, 19.6, 3.4], [-15.85, 4.6, -2.6, 4.6], [-1.4, 4.6, 20.8, 4.6],      // allée principale
      [-15.85, -2.2, -15.85, 4.6], [-14.65, -2.2, -14.65, 3.4], [-15.85, -2.2, -14.65, -2.2],   // vers D1
      [-2.6, 4.6, -2.6, 12.25], [-1.4, 4.6, -1.4, 12.25],                                // vers D3 puis l'armoire
      [20.8, -7.2, 20.8, 4.6], [19.6, -6.0, 19.6, 3.4],                                  // descente est
      [10.0, -6.0, 19.6, -6.0], [11.0, -7.2, 20.8, -7.2], [10.0, -7.6, 10.0, -6.0],      // passage vers D4
      [-14.4, 2.45, 1.0, 2.45], [1.6, 1.55, 18.6, 1.55],                                 // limites procédé / ligne
    ];
    quads(bords.flatMap(b => trait(b, 0.09)), jaune);

    // Zone à dégager devant l'armoire de l'automate (hachures jaune / noir)
    const hachures = toile(128, 128, (g, w, h) => {
      g.fillStyle = "#1b1d1f"; g.fillRect(0, 0, w, h);
      g.fillStyle = "#e2b33c";
      for (let d = -w; d < w * 2; d += 64) { g.beginPath(); g.moveTo(d, 0); g.lineTo(d + 32, 0); g.lineTo(d + 32 - h, h); g.lineTo(d - h, h); g.closePath(); g.fill(); }
    });
    hachures.colorSpace = THREE.SRGBColorSpace;
    const zoneArmoire = [-2.95, 12.25, -1.45, 13.0];
    quads([rect(zoneArmoire)], peinture(0xffffff, hachures), 0.6);
    quads(trait([zoneArmoire[0], zoneArmoire[1], zoneArmoire[2], zoneArmoire[1]], 0.06)
      .concat(trait([zoneArmoire[0], zoneArmoire[1], zoneArmoire[0], zoneArmoire[3]], 0.06), trait([zoneArmoire[2], zoneArmoire[1], zoneArmoire[2], zoneArmoire[3]], 0.06)), jaune);

    // Guidage de l'AGV (bleu, en tirets) : borne -> aire de prise -> couloir -> réserve
    const bleu = peinture(0x3b82f6);
    quads([[4.45, -3.25, 7.6, -3.25], [7.6, -3.25, 7.6, -8.05], [4.8, -8.05, 7.6, -8.05]].flatMap(s => trait(s, 0.1, [0.55, 0.3])), bleu);
    quads(trait([6.0, -3.9, 7.2, -3.9], 0.06).concat(trait([6.0, -3.9, 6.0, -2.15], 0.06), trait([7.2, -3.9, 7.2, -2.15], 0.06)), bleu);

    // Grilles d'évacuation près des cuves
    const grille = toile(64, 64, (g, w, h) => {
      g.fillStyle = "#24282b"; g.fillRect(0, 0, w, h);
      g.fillStyle = "#8a9196"; for (let x = 2; x < w; x += 8) g.fillRect(x, 0, 3, h);
      g.strokeStyle = "#5b6166"; g.lineWidth = 3; g.strokeRect(0, 0, w, h);
    });
    grille.colorSpace = THREE.SRGBColorSpace;
    grille.wrapS = grille.wrapT = THREE.ClampToEdgeWrapping;
    for (const [x, z] of [[-6.6, -2.6], [-0.9, -1.9]]) {
      const m = quads([rect([x - 0.3, z - 0.18, x + 0.3, z + 0.18])], new THREE.MeshStandardMaterial({ map: grille, metalness: 0.6, roughness: 0.5,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), 1);
      const uv = m.geometry.attributes.uv;          // la grille entière sur le rectangle
      [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([u, v], k) => uv.setXY(k, u, v));
      uv.needsUpdate = true;
    }

    // Inscriptions peintes : canevas transparent, peinture blanche écaillée. up : direction du haut du texte au sol
    // (-z par défaut : lisible depuis l'allée principale et la caméra de la vue d'ensemble).
    function inscription(lignes, x, z, o = {}) {
      const PXM = 230;                                    // pixels par mètre
      const c = document.createElement("canvas"), g = c.getContext("2d");
      const fonte = ([, t, gr]) => `${gr || 800} ${Math.round(t * PXM)}px ${POLICE}`;
      let W = 0, H = 0;
      for (const l of lignes) { g.font = fonte(l); W = Math.max(W, g.measureText(l[0]).width); H += l[1] * PXM * 1.22; }
      const marge = 0.12 * PXM;
      c.width = Math.ceil(W + 2 * marge); c.height = Math.ceil(H + 2 * marge);
      g.textAlign = o.aligne || "center"; g.textBaseline = "middle";
      g.fillStyle = o.couleur || "#f1f3f4";
      let y = marge;
      for (const l of lignes) {
        g.font = fonte(l); g.globalAlpha = l[3] ?? 0.92;
        const hy = l[1] * PXM * 1.22;
        g.fillText(l[0], o.aligne === "left" ? marge : c.width / 2, y + hy / 2 + l[1] * PXM * 0.04);
        y += hy;
      }
      g.globalAlpha = 1;
      g.globalCompositeOperation = "destination-out";       // écaillage
      for (let i = 0; i < c.width * c.height / 900; i++) {
        g.fillStyle = `rgba(0,0,0,${0.25 + alea() * 0.6})`;
        g.fillRect(alea() * c.width, alea() * c.height, 1 + alea() * 5, 1 + alea() * 2.5);
      }
      g.globalCompositeOperation = "source-over";
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = ANISO;
      const w = c.width / PXM, h = c.height / PXM;
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: tex, transparent: true, depthWrite: false,
        roughness: 0.5, metalness: 0, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }));
      m.rotation.set(-Math.PI / 2, 0, o.rz || 0);
      // ancre : centre du texte, ou bord gauche (aligne: "left")
      const dx = o.aligne === "left" ? w / 2 : 0;
      m.position.set(x + dx * Math.cos(o.rz || 0), Y + 0.001, z - dx * Math.sin(o.rz || 0));
      m.receiveShadow = true; m.renderOrder = 2;
      scene.add(m);
      return m;
    }
    // devant la cuve A, entre l'allée d'accès à D1 et la cuve : visible depuis l'allée principale et la vue d'ensemble
    inscription([["ZONE 40", 0.6], ["PRODUCTION", 0.46], ["z40_production · 10.77.40.0/24", 0.19, 600, 0.85]], -12.65, 0.3);
    inscription([["LIGNE D'EMBOUTEILLAGE", 0.4], ["remplissage · bouchage · étiquetage · mise en caisse · palettisation", 0.17, 600, 0.8]],
      2.0, 2.45, { aligne: "left" });
    inscription([["ZONE 50 · IoT", 0.34], ["z50_iot · 10.77.50.0/24", 0.16, 600, 0.85]], 17.75, -8.45);
    inscription([["AGV", 0.5]], 8.35, -5.6, { rz: Math.PI / 2, couleur: "#cfe0ff" });
    inscription([["ARMOIRE ÉLECTRIQUE", 0.085, 700], ["NE PAS ENCOMBRER", 0.085, 700]], -2.0, 11.95, { rz: Math.PI });   // lisible face à l'armoire

    // Pictogrammes « piéton » le long des allées (alternés pour les deux sens de marche)
    const pieton = toile(256, 256, (g, w) => {
      g.fillStyle = g.strokeStyle = "#f1f3f4"; g.lineCap = "round"; g.lineJoin = "round";
      g.beginPath(); g.arc(w / 2 + 6, 46, 24, 0, Math.PI * 2); g.fill();
      g.lineWidth = 30; g.beginPath(); g.moveTo(w / 2 + 2, 92); g.lineTo(w / 2 - 8, 158); g.stroke();
      g.lineWidth = 22;
      g.beginPath(); g.moveTo(w / 2 - 8, 158); g.lineTo(w / 2 + 34, 236); g.stroke();
      g.beginPath(); g.moveTo(w / 2 - 8, 158); g.lineTo(w / 2 - 44, 232); g.stroke();
      g.lineWidth = 18;
      g.beginPath(); g.moveTo(w / 2, 104); g.lineTo(w / 2 + 40, 150); g.stroke();
      g.beginPath(); g.moveTo(w / 2, 104); g.lineTo(w / 2 - 40, 140); g.stroke();
      g.globalCompositeOperation = "destination-out";
      for (let i = 0; i < 260; i++) { g.fillStyle = `rgba(0,0,0,${0.3 + alea() * 0.6})`; g.fillRect(alea() * w, alea() * w, 2 + alea() * 6, 1 + alea() * 3); }
    });
    pieton.colorSpace = THREE.SRGBColorSpace; pieton.anisotropy = ANISO;
    pieton.wrapS = pieton.wrapT = THREE.ClampToEdgeWrapping;
    const matPieton = new THREE.MeshStandardMaterial({ map: pieton, transparent: true, depthWrite: false, roughness: 0.5,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    const geoPieton = new THREE.PlaneGeometry(0.75, 0.75);
    [[-12, 4.0, -1], [-5, 4.0, 1], [2.2, 4.0, -1], [9.2, 4.0, 1], [16.2, 4.0, -1], [-15.25, 0.6, 0], [20.2, -1.2, 0], [13.0, -6.6, 1]]
      .forEach(([x, z, sens]) => {
        const m = new THREE.Mesh(geoPieton, matPieton);
        m.rotation.set(-Math.PI / 2, 0, sens * Math.PI / 2);   // tête dans le sens de la marche
        m.position.set(x, Y + 0.001, z); m.receiveShadow = true; m.renderOrder = 2;
        scene.add(m);
      });
  }

  // --- Enregistrement des équipements (sélection + étiquettes) ------------------
  const pickables = [];
  const equipments = {};
  const add = (parent, geo, mat, x, y, z, rx = 0, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.set(rx, ry, rz); parent.add(m); return m;
  };
  function register(id, group, text, labelPos) {
    group.traverse(o => { if (o.isMesh) { o.userData.eq = id; o.castShadow = true; o.receiveShadow = true; pickables.push(o); } });
    const div = document.createElement("div");
    div.className = "label3d";
    div.innerHTML = text;
    const lbl = new CSS2DObject(div);
    lbl.position.set(...labelPos);
    group.add(lbl);
    equipments[id] = { group, label: div, obj: lbl };
    scene.add(group);
    return group;
  }
  const stationObjs = [];
  function stationLabel(text, pos) {
    const div = document.createElement("div");
    div.className = "label3d station";
    div.textContent = text;
    const l = new CSS2DObject(div);
    l.position.set(...pos);
    scene.add(l);
    stationObjs.push(l);
  }
  function beacon(parent, x, y, z) {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.35, 8), M.darkSteel);
    pole.position.set(x, y + 0.17, z);
    const mat = new THREE.MeshStandardMaterial({ color: STATE.off, emissive: STATE.off, emissiveIntensity: 0.3, roughness: 0.3 });
    const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.14, 16), mat);
    lamp.position.set(x, y + 0.42, z);
    parent.add(pole, lamp);
    return c => { mat.color.setHex(c); mat.emissive.setHex(c); mat.emissiveIntensity = c === STATE.off ? 0.3 : 2.4; };
  }

  // --- Cuves (inox, fenêtre de niveau en verre) ----------------------------------
  function tank(r, h, liquidColor, ladder) {
    const g = new THREE.Group();
    const legH = 0.6;
    const win = 0.32; // demi-ouverture de la fenêtre (rad), face à la caméra (+z)
    const shell = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 48, 1, true, win, Math.PI * 2 - 2 * win), M.steel);
    shell.material = M.steel.clone(); shell.material.side = THREE.DoubleSide;
    shell.position.y = legH + h / 2;
    const glass = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 12, 1, true, -win, 2 * win), M.glass);
    glass.position.y = legH + h / 2;
    const dome = new THREE.Mesh(new THREE.SphereGeometry(r, 48, 16, 0, Math.PI * 2, 0, Math.PI / 2), M.steel);
    dome.position.y = legH + h;
    const bottom = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 0.9, 0.15, 48), M.steel);
    bottom.position.y = legH;
    const liquid = new THREE.Mesh(new THREE.CylinderGeometry(r - 0.05, r - 0.05, 1, 40),
      new THREE.MeshStandardMaterial({ color: liquidColor, transparent: true, opacity: 0.88, roughness: 0.3,
        emissive: liquidColor, emissiveIntensity: 0.14 }));
    g.add(shell, glass, dome, bottom, liquid);
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + i * Math.PI / 2;
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, legH + 0.2, 10), M.darkSteel);
      leg.position.set(Math.cos(a) * r * 0.85, (legH + 0.2) / 2, Math.sin(a) * r * 0.85);
      g.add(leg);
    }
    for (const y of [legH + 0.05, legH + h]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r + 0.01, 0.035, 8, 48), M.darkSteel);
      ring.rotation.x = Math.PI / 2; ring.position.y = y; g.add(ring);
    }
    if (ladder) {
      const lz = -r - 0.18, top = legH + h + 0.3;      // à l'arrière de la cuve
      for (const x of [-0.2, 0.2]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(0.05, top, 0.05), M.yellow);
        rail.position.set(x, top / 2, lz); g.add(rail);
      }
      for (let y = 0.4; y < top; y += 0.35) {
        const rung = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.04, 0.04), M.yellow);
        rung.position.set(0, y, lz); g.add(rung);
      }
    }
    g.userData = { liquid, base: legH, height: h - 0.05 };
    return g;
  }
  const tankA = register("cuve_a", tank(1.6, 4.2, 0x4fc3f7, true), "Cuve A", [0, 7.0, 0]);
  tankA.position.set(-9, 0, 0);
  const tankB = register("cuve_b", tank(1.2, 3.2, 0x8e5bd8, false), "Cuve B", [0, 5.6, 0]);
  tankB.position.set(-2.5, 0, 0);
  const spMark = new THREE.Mesh(new THREE.TorusGeometry(1.22, 0.025, 6, 48, 0.9), new THREE.MeshBasicMaterial({ color: 0xb388ff }));
  spMark.rotation.set(Math.PI / 2, 0, Math.PI / 2 - 0.45);
  tankB.add(spMark);

  // --- Tuyauteries -----------------------------------------------------------------
  const fluxs = [];
  function pipe(points, radius = 0.1, couleurFlux = 0x6fd3ff) {
    const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)), false, "catmullrom", 0.05);
    const m = new THREE.Mesh(new THREE.TubeGeometry(curve, 80, radius, 12, false), M.pipe.clone());
    m.castShadow = true;
    scene.add(m);
    // flux : traînées lumineuses qui avancent dans le sens de la courbe quand le liquide circule
    const len = curve.getLength();
    const tex = trainee.clone(); tex.needsUpdate = true; tex.repeat.set(len / 0.9, 3);
    const mat = new THREE.MeshBasicMaterial({ map: tex, color: couleurFlux, transparent: true, opacity: 0, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending });
    const over = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.max(24, Math.ceil(len * 20)), radius * 1.14, 10, false), mat);
    over.visible = false; over.renderOrder = 3;
    scene.add(over);
    m.userData.flux = { mat, tex, over, actif: false, op: 0, v: 0.6 };
    fluxs.push(m.userData.flux);
    return m;
  }
  function support(x, z, h) {
    const p = new THREE.Mesh(new THREE.BoxGeometry(0.1, h, 0.1), M.darkSteel);
    p.position.set(x, h / 2, z); p.castShadow = true; scene.add(p);
  }
  // Origine du liquide : livré par camion-citerne (raccord de dépotage dans le mur ouest),
  // stocké dans la cuve S0, puis envoyé vers la cuve A par la pompe de gavage quand V1 est ouverte.
  const storage = register("stockage", tank(1.7, 5.0, 0x5aa9d6, true), "Cuve de stockage S0", [0, 8.0, 0]);
  storage.position.set(-13.6, 0, -6.9);
  setLevel(storage, 72);
  pipe([[-15.95, 1.1, -6.9], [-15.4, 1.1, -6.9]], 0.09);                     // dépotage -> S0
  add(scene, new THREE.CylinderGeometry(0.16, 0.16, 0.12, 18), M.darkSteel, -15.86, 1.1, -6.9, 0, 0, Math.PI / 2);
  add(scene, new THREE.CylinderGeometry(0.13, 0.13, 0.06, 18), M.yellow, -15.78, 1.1, -6.9, 0, 0, Math.PI / 2);
  stationLabel("Dépotage camion-citerne", [-15.6, 1.8, -6.9]);
  const feedPump = new THREE.Group();
  add(feedPump, new THREE.BoxGeometry(1.0, 0.1, 0.6), M.darkSteel, 0, 0.05, 0);
  add(feedPump, new THREE.CylinderGeometry(0.26, 0.26, 0.24, 24), M.blue, 0, 0.42, -0.2, Math.PI / 2);
  add(feedPump, new THREE.CylinderGeometry(0.22, 0.22, 0.6, 20), M.motor, 0, 0.42, 0.2, Math.PI / 2);
  const feedFan = add(feedPump, new THREE.BoxGeometry(0.4, 0.02, 0.05), M.steel, 0, 0.42, 0.52);
  feedPump.position.set(-13.6, 0, -4.4);
  feedPump.traverse(o => { if (o.isMesh) o.castShadow = true; });
  scene.add(feedPump);
  stationLabel("Pompe de gavage", [-13.6, 1.3, -4.4]);
  pipe([[-13.6, 0.9, -5.25], [-13.6, 0.6, -4.9], [-13.6, 0.42, -4.75]], 0.09); // S0 -> pompe
  const pipeFeed = pipe([[-13.6, 0.7, -4.15], [-13.6, 1.2, -3.95], [-13.6, 4.4, -3.95], [-13.6, 4.8, -3.4], [-13.6, 4.8, -0.6], [-13.3, 4.8, 0], [-10.6, 4.8, 0]]);
  support(-13.6, -2.0, 4.7); support(-12.0, 0, 4.7);
  const pipeSuction = pipe([[-7.45, 0.9, 0], [-6.95, 0.9, 0.1], [-6.8, 0.6, 1.0], [-6.7, 0.55, 1.6], [-6.45, 0.55, 1.6]]);
  const pipeDischarge = pipe([[-6.05, 1.25, 1.6], [-6.05, 4.3, 1.6], [-5.7, 5.3, 1.3], [-4.3, 5.55, 0.4], [-2.9, 5.55, 0], [-2.5, 5.4, 0], [-2.5, 5.0, 0]]);
  support(-4.3, 0.4, 5.5);
  const pipeOut = pipe([[-1.3, 0.9, 0], [1.2, 0.9, 0], [1.5, 1.3, 0], [1.5, 2.9, 0], [1.8, 3.1, 0], [FX - 0.45, 3.1, 0]], 0.08, 0xb388ff);

  // --- Pompe centrifuge ----------------------------------------------------------
  const pump = new THREE.Group();
  add(pump, new THREE.BoxGeometry(2.0, 0.12, 0.8), M.darkSteel, 0, 0.06, 0);
  add(pump, new THREE.CylinderGeometry(0.42, 0.42, 0.34, 28), M.blue, -0.55, 0.55, 0, Math.PI / 2);
  add(pump, new THREE.CylinderGeometry(0.12, 0.12, 0.4, 14), M.blue, -0.9, 0.55, 0, 0, 0, Math.PI / 2);
  add(pump, new THREE.CylinderGeometry(0.11, 0.11, 0.55, 14), M.blue, -0.55, 1.0, 0);
  add(pump, new THREE.BoxGeometry(0.35, 0.3, 0.36), M.yellow, -0.15, 0.55, 0);
  add(pump, new THREE.CylinderGeometry(0.33, 0.33, 0.9, 24), M.motor, 0.45, 0.55, 0, 0, 0, Math.PI / 2);
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4;
    add(pump, new THREE.BoxGeometry(0.85, 0.035, 0.05), M.motor, 0.45, 0.55 + Math.sin(a) * 0.35, Math.cos(a) * 0.35, a);
  }
  add(pump, new THREE.CylinderGeometry(0.3, 0.34, 0.18, 24), M.darkSteel, 0.99, 0.55, 0, 0, 0, Math.PI / 2);
  const fan = add(pump, new THREE.BoxGeometry(0.02, 0.48, 0.07), M.steel, 1.1, 0.55, 0);
  add(pump, new THREE.BoxGeometry(0.25, 0.18, 0.25), M.darkSteel, 0.45, 0.97, 0);
  const pumpLamp = beacon(pump, 0.85, 0.12, 0.3);
  pump.position.set(-5.5, 0, 1.6);
  register("pompe", pump, "Pompe P1", [0, 1.8, 0]);

  // --- Vannes automatiques (indicateur de position) -------------------------------
  function valve() {
    const g = new THREE.Group();
    add(g, new THREE.CylinderGeometry(0.19, 0.19, 0.3, 20), M.steel, 0, 0, 0, 0, 0, Math.PI / 2);
    for (const x of [-0.17, 0.17]) add(g, new THREE.CylinderGeometry(0.27, 0.27, 0.05, 20), M.darkSteel, x, 0, 0, 0, 0, Math.PI / 2);
    add(g, new THREE.CylinderGeometry(0.05, 0.05, 0.3, 10), M.steel, 0, 0.3, 0);
    add(g, new THREE.BoxGeometry(0.42, 0.24, 0.28), M.actuator, 0, 0.55, 0);
    const mat = new THREE.MeshStandardMaterial({ color: STATE.off, emissive: STATE.off, emissiveIntensity: 0.4 });
    const flag = add(g, new THREE.BoxGeometry(0.36, 0.05, 0.07), mat, 0, 0.71, 0);
    g.userData = { flag, mat, target: Math.PI / 2 };
    return g;
  }
  const vIn = register("vanne_entree", valve(), "Vanne V1", [0, 1.2, 0]);
  vIn.position.set(-13, 4.8, 0);
  const vOut = register("vanne_sortie", valve(), "Vanne V2", [0, 1.2, 0]);
  vOut.position.set(0.2, 0.9, 0);

  // --- Ligne de conditionnement -------------------------------------------------
  function beltTexture() {
    const c = document.createElement("canvas"); c.width = 64; c.height = 64;
    const x = c.getContext("2d");
    x.fillStyle = "#2a3038"; x.fillRect(0, 0, 64, 64);
    x.fillStyle = "#3d4650"; for (let i = 0; i < 64; i += 16) x.fillRect(i, 0, 4, 64);
    x.fillStyle = "#1d2228"; x.fillRect(0, 31, 64, 2);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }
  const belts = [];
  // Convoyeur à tapis construit le long de +x (local), à placer et orienter ensuite
  function conveyor(len, width = 0.8) {
    const g = new THREE.Group();
    const tex = beltTexture(); tex.repeat.set(len / 0.3, 1); belts.push(tex);
    const belt = add(g, new THREE.PlaneGeometry(len, width), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 }), 0, BELT_Y, 0, -Math.PI / 2);
    belt.receiveShadow = true;
    for (const z of [-width / 2 - 0.05, width / 2 + 0.05]) {
      add(g, new THREE.BoxGeometry(len, 0.16, 0.06), M.frame, 0, BELT_Y - 0.08, z);
      add(g, new THREE.BoxGeometry(len, 0.03, 0.03), M.steel, 0, BELT_Y + 0.26, z * 0.55);   // guides
    }
    for (let x = -len / 2 + 0.3; x <= len / 2 - 0.2; x += 1.6) {
      for (const z of [-width / 2, width / 2]) add(g, new THREE.BoxGeometry(0.07, BELT_Y - 0.08, 0.07), M.frame, x, (BELT_Y - 0.08) / 2, z);
      for (const z of [-width / 2 - 0.05, width / 2 + 0.05]) add(g, new THREE.BoxGeometry(0.04, 0.3, 0.04), M.steel, x, BELT_Y + 0.12, z * 0.55);
    }
    return g;
  }
  const line = new THREE.Group();
  const mainLen = END_X - X0 + 1.2;
  const main = conveyor(mainLen);
  main.position.set((X0 + END_X) / 2, 0, 0);
  line.add(main);
  const infeed = conveyor(2.3);
  infeed.rotation.y = -Math.PI / 2;          // +x local -> +z monde
  infeed.position.set(X0, 0, -1.45);
  line.add(infeed);

  // --- Amont : réception des palettes de vides, dépalettiseur, table d'accumulation -----
  const bottleProfile = [[0, 0], [0.15, 0], [0.168, 0.02], [0.168, 0.31], [0.14, 0.39], [0.075, 0.46], [0.062, 0.5], [0.07, 0.51], [0.07, 0.545], [0, 0.545]]
    .map(([x, y]) => new THREE.Vector2(x, y));
  const GB = {
    body: new THREE.LatheGeometry(bottleProfile, 20).translate(0, 0.004, 0),   // 4 mm au-dessus du support : pas de scintillement
    liquid: new THREE.CylinderGeometry(0.152, 0.152, 1, 16).translate(0, 0.5, 0),
    cap: new THREE.CylinderGeometry(0.078, 0.078, 0.05, 12),
    label: new THREE.CylinderGeometry(0.171, 0.171, 0.15, 20, 1, true),
  };
  const MB = {
    glass: new THREE.MeshStandardMaterial({ color: 0xa7c2d6, transparent: true, opacity: 0.7, roughness: 0.1, metalness: 0.1 }),
    liquid: new THREE.MeshStandardMaterial({ color: 0x7b3fc4, roughness: 0.2, emissive: 0x7b3fc4, emissiveIntensity: 0.12 }),
    cap: std(0xd8452f, 0, 0.5),
    label: std(0xf2f4f6, 0, 0.7, { side: THREE.DoubleSide }),
  };
  const sheetMat = std(0xcdbb95, 0, 0.9);
  const PAS_B = 0.34, B0 = -2 * PAS_B;               // grille 5 × 5 des couches de vides (diamètre 0,336 m)
  // Palette de bouteilles vides : 3 couches de 25 séparées par des intercalaires
  function makeEmptiesPallet(layers) {
    const g = new THREE.Group();
    for (const x of [-0.78, 0, 0.78]) for (const z of [-0.78, 0, 0.78]) add(g, new THREE.BoxGeometry(0.16, 0.1, 0.16), M.wood, x, 0.05, z);
    for (const z of [-0.78, 0, 0.78]) add(g, new THREE.BoxGeometry(1.76, 0.02, 0.16), M.wood, 0, 0.11, z);
    add(g, new THREE.BoxGeometry(1.76, 0.03, 1.76), M.wood, 0, 0.135, 0);
    const stack = new THREE.InstancedMesh(GB.body, MB.glass, LAYER * 3);
    const mtx = new THREE.Matrix4();
    let n = 0;
    const sheets = [];
    for (let layer = 0; layer < 3; layer++) {
      sheets.push(add(g, new THREE.BoxGeometry(1.76, 0.01, 1.76), sheetMat, 0, 0.145 + layer * 0.56, 0));
      for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) {
        mtx.makeTranslation(B0 + i * PAS_B, 0.15 + layer * 0.56, B0 + j * PAS_B);
        stack.setMatrixAt(n++, mtx);
      }
    }
    g.add(stack);
    g.userData = { stack, sheets };
    setLayers(g, layers);
    g.traverse(o => { if (o.isMesh) o.castShadow = true; });
    scene.add(g);
    return g;
  }
  function setLayers(p, layers) {
    p.userData.layers = layers;
    p.userData.stack.count = layers * LAYER;
    p.userData.sheets.forEach((s, i) => { s.visible = i < layers; });
  }
  // Convoyeur à rouleaux de réception (depuis le quai sud)
  for (let z = -12.2; z <= -6.9; z += 0.3) add(line, new THREE.CylinderGeometry(0.045, 0.045, 1.5, 10), M.steel, X0, 0.07, z, 0, 0, Math.PI / 2);
  for (const dx of [-0.78, 0.78]) add(line, new THREE.BoxGeometry(0.08, 0.12, 5.6), M.frame, X0 + dx, 0.06, -9.55);
  // Table d'accumulation (au niveau du tapis) avec entonnoir vers le convoyeur d'amenée
  add(line, new THREE.BoxGeometry(1.86, BELT_Y - 0.02, 1.86), M.frame, X0, (BELT_Y - 0.02) / 2, TABLE_E_Z);
  add(line, new THREE.BoxGeometry(1.82, 0.02, 1.82), M.steel, X0, BELT_Y - 0.01, TABLE_E_Z);
  for (const dx of [-0.94, 0.94]) add(line, new THREE.BoxGeometry(0.04, 0.2, 1.86), M.steel, X0 + dx, BELT_Y + 0.1, TABLE_E_Z);
  add(line, new THREE.BoxGeometry(1.92, 0.2, 0.04), M.steel, X0, BELT_Y + 0.1, TABLE_E_Z - 0.94);
  // Portique du dépalettiseur : tête à cloche qui prend une couche complète
  const dz0 = PAL_E_Z - 1.1, dz1 = TABLE_E_Z + 1.0, DEP_TOP = 3.4;
  for (const dx of [-1.15, 1.15]) {
    for (const z of [dz0, dz1]) add(line, new THREE.BoxGeometry(0.12, DEP_TOP, 0.12), M.yellow, X0 + dx, DEP_TOP / 2, z);
    add(line, new THREE.BoxGeometry(0.14, 0.18, dz1 - dz0 + 0.12), M.yellow, X0 + dx, DEP_TOP, (dz0 + dz1) / 2);
  }
  const depBeam = add(scene, new THREE.BoxGeometry(2.4, 0.2, 0.22), M.frame, X0, DEP_TOP + 0.05, PAL_E_Z);
  const depHead = new THREE.Group();
  add(depHead, new THREE.BoxGeometry(1.78, 0.08, 1.78), M.darkSteel, 0, 0.04, 0);
  for (const [w, d, x, z] of [[1.62, 0.03, 0, 0.8], [1.62, 0.03, 0, -0.8], [0.03, 1.62, 0.8, 0], [0.03, 1.62, -0.8, 0]])
    add(depHead, new THREE.BoxGeometry(w, 0.22, d), M.actuator, x, -0.09, z);
  const depRods = [-0.5, 0.5].map(dx => add(scene, new THREE.BoxGeometry(0.07, 1, 0.07), M.steel, X0 + dx, 2.5, PAL_E_Z));
  depHead.position.set(X0, 2.9, PAL_E_Z);
  depHead.traverse(o => { if (o.isMesh) o.castShadow = true; });
  scene.add(depHead);
  // Pile des palettes vidées (reprises par le fournisseur)
  const PILE_X = X0 + 1.95;

  function gantry(x, h) {
    const g = new THREE.Group();
    for (const z of [-0.65, 0.65]) add(g, new THREE.BoxGeometry(0.12, h, 0.12), M.frame, 0, h / 2, z);
    add(g, new THREE.BoxGeometry(0.16, 0.16, 1.45), M.frame, 0, h, 0);
    g.position.x = x;
    line.add(g);
    return g;
  }
  // Remplisseuse
  gantry(FX, 2.75);
  add(line, new THREE.CylinderGeometry(0.45, 0.45, 0.42, 24), M.steel, FX, 3.15, 0);
  const nozzle = add(line, new THREE.CylinderGeometry(0.035, 0.035, 0.6, 10), M.steel, FX, 2.1, 0);
  const fillerLamp = beacon(line, FX, 3.36, 0.3);
  // Bouchonneuse
  gantry(CX, 2.6);
  add(line, new THREE.ConeGeometry(0.38, 0.55, 20), M.steel, CX, 3.05, 0, Math.PI);
  const capHead = add(line, new THREE.CylinderGeometry(0.11, 0.11, 0.35, 16), M.darkSteel, CX, 2.0, 0);
  // Étiqueteuse (côté opérateur)
  add(line, new THREE.BoxGeometry(0.7, 1.2, 0.45), M.actuator, LX, 0.6, 0.95);
  const reels = [-0.17, 0.2].map(dx => add(line, new THREE.CylinderGeometry(0.2, 0.2, 0.08, 24), MB.label, LX + dx, 1.4, 0.95, Math.PI / 2));
  // Poste de mise en caisse : table + magasin de caisses vides
  add(line, new THREE.BoxGeometry(1.4, TABLE_Y, 1.0), M.frame, XC, TABLE_Y / 2, 0);
  add(line, new THREE.BoxGeometry(1.25, TABLE_Y, 1.0), M.frame, MAG_X, TABLE_Y / 2, 0);
  for (const dx of [-0.6, 0.6]) for (const dz of [-0.42, 0.42])
    add(line, new THREE.BoxGeometry(0.05, 1.5, 0.05), M.yellow, MAG_X + dx, TABLE_Y + 0.75, dz);
  // Convoyeur à rouleaux table -> robot
  for (let z = -0.6; z >= -2.7; z -= 0.22) add(line, new THREE.CylinderGeometry(0.05, 0.05, 1.3, 10), M.steel, XC, TABLE_Y - 0.05, z, 0, 0, Math.PI / 2);
  for (const x of [-0.7, 0.7]) add(line, new THREE.BoxGeometry(0.06, 0.12, 2.3), M.frame, XC + x, TABLE_Y - 0.06, -1.65);
  for (const z of [-1.0, -2.4]) for (const x of [-0.65, 0.65]) add(line, new THREE.BoxGeometry(0.06, TABLE_Y - 0.12, 0.06), M.frame, XC + x, (TABLE_Y - 0.12) / 2, z);
  add(line, new THREE.BoxGeometry(1.3, 0.16, 0.05), M.yellow, XC, TABLE_Y + 0.08, -2.75);          // butée

  // Convoyeur à chaînes des palettes : distributeur -> poste de palettisation -> entrepôt
  for (const dx of [-0.7, 0.7]) add(line, new THREE.BoxGeometry(0.12, PALLET_Y, 8.4), M.frame, XC + dx, PALLET_Y / 2, -6.8);
  for (const dz of [-0.6, 0.6]) add(line, new THREE.BoxGeometry(2.9, PALLET_Y, 0.12), M.frame, XC + 1.5, PALLET_Y / 2, PALLET_POS.z + dz);
  // Distributeur de palettes vides
  for (const dx of [-1.2, 1.2]) for (const dz of [-0.9, 0.9])
    add(line, new THREE.BoxGeometry(0.08, 1.6, 0.08), M.yellow, DISP_X + dx, 0.8, PALLET_POS.z + dz);

  // Robot portique 3 axes (cellule de palettisation)
  const cellZ0 = -1.7, cellZ1 = -5.3, cellX0 = XC - 1.55, cellX1 = XC + 1.55;
  for (const x of [cellX0, cellX1]) for (const z of [cellZ0, cellZ1])
    add(line, new THREE.BoxGeometry(0.16, GANTRY_Y, 0.16), M.yellow, x, GANTRY_Y / 2, z);
  for (const x of [cellX0, cellX1]) add(line, new THREE.BoxGeometry(0.18, 0.2, cellZ0 - cellZ1 + 0.2), M.yellow, x, GANTRY_Y, (cellZ0 + cellZ1) / 2);
  const robot = { x: XC, z: PICK_Z, y: SAFE_Y, grip: 0, busy: false, carry: null };
  const bridge = add(line, new THREE.BoxGeometry(cellX1 - cellX0, 0.22, 0.24), M.frame, XC, GANTRY_Y + 0.05, PICK_Z);
  const carriage = add(line, new THREE.BoxGeometry(0.4, 0.3, 0.4), M.actuator, XC, GANTRY_Y - 0.12, PICK_Z);
  const mast = add(line, new THREE.BoxGeometry(0.14, 1, 0.14), M.steel, XC, 3, PICK_Z);
  const plate = add(line, new THREE.BoxGeometry(1.18, 0.06, 0.9), M.darkSteel, XC, SAFE_Y, PICK_Z);
  const fingers = [-1, 1].map(sz => add(line, new THREE.BoxGeometry(1.0, 0.55, 0.04), M.actuator, XC, SAFE_Y - 0.3, PICK_Z + sz * 0.5));
  // Barrière de sécurité de la cellule (côté allée)
  for (let x = cellX0; x <= cellX1 + 0.01; x += (cellX1 - cellX0) / 3) add(line, new THREE.BoxGeometry(0.06, 1.8, 0.06), M.yellow, x, 0.9, cellZ1 - 0.3);
  add(line, new THREE.BoxGeometry(cellX1 - cellX0, 0.05, 0.05), M.yellow, XC, 1.8, cellZ1 - 0.3);
  add(line, new THREE.BoxGeometry(cellX1 - cellX0, 1.7, 0.02), new THREE.MeshStandardMaterial({ color: 0xe2b33c, transparent: true, opacity: 0.12, depthWrite: false }), XC, 0.9, cellZ1 - 0.3);
  const robotLamp = beacon(line, cellX1, GANTRY_Y + 0.1, cellZ0);

  const lineLamp = beacon(line, X0 - 0.4, BELT_Y, 0.55);
  register("convoyeur", line, "Ligne", [(X0 + END_X) / 2, 2.6, 0.6]);

  stationLabel("1 · Dépalettiseur (couche de 25)", [X0, 3.9, (PAL_E_Z + TABLE_E_Z) / 2]);
  stationLabel("Réception des palettes de bouteilles vides", [X0, 0.9, -10.5]);
  stationLabel("Table d'accumulation", [X0 - 1.0, 1.5, TABLE_E_Z]);
  stationLabel("Robot d'alimentation", [X0 + 0.85, 2.9, -2.0]);
  stationLabel("2 · Remplissage", [FX, 3.8, 0]);
  stationLabel("3 · Bouchage", [CX, 3.7, 0]);
  stationLabel("4 · Étiquetage", [LX, 1.95, 1.1]);
  stationLabel("5 · Robot de mise en caisse", [END_X + 0.75, 2.6, 0.75]);
  stationLabel("Magasin de caisses vides", [MAG_X, 2.5, 0.5]);
  stationLabel("6 · Robot de palettisation", [XC, GANTRY_Y + 0.6, -3.5]);
  stationLabel("Distributeur de palettes vides", [DISP_X, 2.0, PALLET_POS.z]);
  stationLabel("7 · Convoyeur vers l'entrepôt", [XC + 1.0, 0.6, -6.6]);

  // --- Armoire automate --------------------------------------------------------
  const cab = new THREE.Group();
  add(cab, new THREE.BoxGeometry(1.4, 2.2, 0.7), std(0x26323e, 0.3, 0.6), 0, 1.1, 0);
  add(cab, new THREE.PlaneGeometry(0.9, 0.5), new THREE.MeshBasicMaterial({ color: 0x0f3d52 }), 0, 1.5, 0.36);
  const ledMat = new THREE.MeshBasicMaterial({ color: STATE.off });
  add(cab, new THREE.SphereGeometry(0.08, 12, 12), ledMat, 0.45, 0.9, 0.36);
  cab.position.set(-2.2, 0, 13.4);     // dans le local technique (visite)
  cab.rotation.y = Math.PI;
  register("automate", cab, "Automate 10.77.40.10", [0, 2.8, 0]);

  // --- Entrepôt ----------------------------------------------------------------
  const wh = new THREE.Group();
  const WH_X = XC - 1.5, WH_D = 4.4;
  const whShell = [
    add(wh, new THREE.BoxGeometry(8, 3.8, WH_D), M.building, 0, 1.9, 0),
    add(wh, new THREE.BoxGeometry(8.4, 0.2, WH_D + 0.4), M.roof, 0, 3.9, 0),
    add(wh, new THREE.PlaneGeometry(2.2, 2.7), M.door, XC - WH_X, 1.35, WH_D / 2 + 0.01),
  ];
  if (VISITE) whShell.forEach(m => { m.visible = false; });     // l'entrepôt devient une pièce visitable
  const rollDoor = add(wh, new THREE.BoxGeometry(2.2, 2.7, 0.05), std(0x8a96a3, 0.5, 0.5), XC - WH_X, 1.35, WH_D / 2 + 0.04);
  add(wh, new THREE.BoxGeometry(2.4, 0.3, 0.3), M.darkSteel, XC - WH_X, 2.85, WH_D / 2 + 0.12);
  for (const dx of [-1.15, 1.15]) add(wh, new THREE.BoxGeometry(0.1, 2.8, 0.1), M.yellow, XC - WH_X + dx, 1.4, WH_D / 2 + 0.05);
  wh.position.set(WH_X, 0, DOOR_Z - WH_D / 2);
  register("entrepot", wh, "Entrepôt", [0, 4.6, 0]);

  // --- Bouteilles, caisses, palettes -------------------------------------------
  function makeBottle() {
    const g = new THREE.Group();
    const liquid = new THREE.Mesh(GB.liquid, MB.liquid); liquid.position.y = 0.02; liquid.visible = false;
    const body = new THREE.Mesh(GB.body, MB.glass); body.renderOrder = 2;
    const cap = new THREE.Mesh(GB.cap, MB.cap); cap.position.y = 0.57; cap.visible = false;
    const label = new THREE.Mesh(GB.label, MB.label); label.position.y = 0.17; label.visible = false;
    g.add(liquid, body, cap, label);
    g.userData = { liquid, cap, label, fill: 0, bottle: true };
    g.traverse(o => { o.castShadow = true; });
    scene.add(g);
    return g;
  }
  function setFill(b, f) {
    b.userData.fill = f;
    b.userData.liquid.visible = f > 0.01;
    b.userData.liquid.scale.y = Math.max(0.001, 0.3 * f);
  }
  function finished(b) { setFill(b, 1); b.userData.cap.visible = true; b.userData.label.visible = true; }

  const CW = 1.1, CD = 0.76;
  const crateSlot = i => new THREE.Vector3(-0.36 + (i % 3) * 0.36, 0.04, i < 3 ? -0.18 : 0.18);
  const TABLE_POS = new THREE.Vector3(XC, TABLE_Y, 0);
  function makeCrate() {
    const g = new THREE.Group();
    add(g, new THREE.BoxGeometry(CW, 0.04, CD), M.crate, 0, 0.02, 0);
    for (const z of [-CD / 2, CD / 2]) add(g, new THREE.BoxGeometry(CW, 0.24, 0.03), M.crate, 0, 0.12, z);
    for (const x of [-CW / 2, CW / 2]) add(g, new THREE.BoxGeometry(0.03, 0.24, CD), M.crate, x, 0.12, 0);
    g.traverse(o => { if (o.isMesh) o.castShadow = true; });
    scene.add(g);
    return g;
  }
  function fillCrate(crate, n) {
    for (let i = 0; i < n; i++) {
      const b = makeBottle(); finished(b); scene.remove(b);
      crate.add(b); b.position.copy(crateSlot(i));
    }
  }
  // Pile décorative du magasin de caisses vides (alimentée par l'opérateur)
  for (let i = 0; i < 5; i++) { const c = makeCrate(); c.position.set(MAG_X, TABLE_Y + i * 0.25, 0); }
  // Pile décorative du distributeur de palettes vides
  const stackLocal = k => new THREE.Vector3(k % 2 ? 0.57 : -0.57, 0.14 + Math.floor(k / 4) * 0.62, (k % 4) < 2 ? -0.42 : 0.42);
  function makePallet(pos = PALLET_POS) {
    const g = new THREE.Group();
    for (const z of [-0.7, 0, 0.7]) add(g, new THREE.BoxGeometry(2.3, 0.1, 0.12), M.wood, 0, 0.05, z);
    add(g, new THREE.BoxGeometry(2.3, 0.04, 1.6), M.wood, 0, 0.12, 0);
    g.position.copy(pos);
    scene.add(g);
    return g;
  }
  for (let i = 1; i < 6; i++) makePallet(new THREE.Vector3(DISP_X, PALLET_Y + i * 0.15, PALLET_POS.z));

  // --- Tweens et séquences --------------------------------------------------------
  const tweens = [];
  const tween = (dur, update, done, begin) => tweens.push({ t: 0, dur, update, done, begin, begun: false });
  function runTweens(dt) {
    for (let i = tweens.length - 1; i >= 0; i--) {
      const tw = tweens[i];
      if (!tw.begun) { tw.begun = true; tw.begin && tw.begin(); }
      tw.t += dt;
      const k = Math.min(1, tw.t / tw.dur);
      tw.update(k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
      if (k >= 1) { tweens.splice(i, 1); tw.done && tw.done(); }
    }
  }
  // Enchaîne des étapes {dur, begin?, update?, done?} l'une après l'autre
  function seq(steps, i = 0) {
    if (i >= steps.length) return;
    const st = steps[i];
    tween(st.dur, st.update || (() => {}), () => { st.done && st.done(); seq(steps, i + 1); }, st.begin);
  }

  // --- Robot portique : déplacements axe par axe -----------------------------------
  function applyRobot() {
    const R = robot;
    bridge.position.z = R.z;
    carriage.position.set(R.x, GANTRY_Y - 0.12, R.z);
    const len = GANTRY_Y - 0.27 - R.y;
    mast.scale.y = Math.max(0.05, len);
    mast.position.set(R.x, R.y + len / 2, R.z);
    plate.position.set(R.x, R.y, R.z);
    fingers.forEach((f, i) => f.position.set(R.x, R.y - 0.3, R.z + (i ? 1 : -1) * (0.5 - 0.08 * R.grip)));
    if (R.carry) R.carry.position.set(R.x, R.y - GRIP, R.z);
  }
  function move(dur, target, done) {
    let from;
    return { dur, begin: () => { from = { x: robot.x, y: robot.y, z: robot.z }; },
      update: e => { for (const k in target) robot[k] = from[k] + (target[k] - from[k]) * e; }, done };
  }
  function grip(dur, value, done) {
    let from;
    return { dur, begin: () => { from = robot.grip; }, update: e => { robot.grip = from + (value - from) * e; }, done };
  }

  // --- Logique de la ligne, pilotée par le compteur réel -------------------------
  const L = { slots: [], crate: null, inCrate: 0, pallet: null, onPallet: 0, palletReady: true, waiting: [],
              queue: 0, stepping: false, count: null, lastInc: 0, interval: 2.0, flying: new Set(), stored: [],
              ePal: null, table: [], depBusy: false, ePalletReady: true, pile: [], infeed: null };

  function initLine(total) {
    tweens.length = 0;
    L.flying.forEach(o => scene.remove(o));
    L.flying.clear();
    L.waiting.forEach(c => scene.remove(c));
    L.waiting = [];
    L.slots.forEach(b => b && scene.remove(b));
    if (L.crate) scene.remove(L.crate);
    if (L.pallet) scene.remove(L.pallet);
    if (robot.carry) scene.remove(robot.carry);
    Object.assign(robot, { x: XC, z: PICK_Z, y: SAFE_Y, grip: 0, busy: false, carry: null });
    rollDoor.scale.y = 1; rollDoor.position.y = 1.35;
    L.slots = [];
    for (let k = 0; k < N; k++) {
      const b = makeBottle();
      b.position.set(slotX(k), BELT_Y, 0);
      if (k > FILL) setFill(b, 1);
      b.userData.cap.visible = k >= CAP;
      b.userData.label.visible = k >= LAB;
      L.slots.push(b);
    }
    L.crate = makeCrate();
    L.crate.position.copy(TABLE_POS);
    L.inCrate = total % PER_CRATE;
    fillCrate(L.crate, L.inCrate);
    L.pallet = makePallet();
    L.palletReady = true;
    L.onPallet = Math.floor(total / PER_CRATE) % PER_PALLET;
    for (let k = 0; k < L.onPallet; k++) {
      const c = makeCrate(); fillCrate(c, PER_CRATE); scene.remove(c);
      L.pallet.add(c); c.position.copy(stackLocal(k));
    }
    L.stored.forEach(s => scene.remove(s.pallet));
    L.stored = [];
    const shipped = Math.floor(total / (PER_CRATE * PER_PALLET));
    for (let i = 0; i < Math.min(3, shipped); i++) {
      const p = makePallet(new THREE.Vector3(STORE_X[i], PALLET_Y, STORE_Z));
      for (let k = 0; k < PER_PALLET; k++) { const c = makeCrate(); scene.remove(c); p.add(c); c.position.copy(stackLocal(k)); }
      wrapPallet(p);
      L.stored.push({ pallet: p, slot: i });
    }
    // Amont : palette de vides (couches restantes) et table d'accumulation, déduites du compteur
    if (L.ePal) scene.remove(L.ePal);
    L.table.forEach(t => scene.remove(t.b)); L.table = [];
    resetAGV(total);
    depHead.children.filter(c => c.userData.bottle).forEach(c => depHead.remove(c));
    depHead.position.set(X0, 2.9, PAL_E_Z);
    const remaining = 3 * LAYER - (total % (3 * LAYER));
    const onTable = remaining % LAYER;
    L.ePal = makeEmptiesPallet((remaining - onTable) / LAYER);
    L.ePal.position.set(X0, 0.08, PAL_E_Z);
    L.ePalletReady = true; L.depBusy = false;
    const order = [];
    for (let r = 4; r >= 0; r--) for (const c of COL_ORDER) order.push([r, c]);
    for (const [r, c] of order.slice(0, onTable)) {
      const b = makeBottle(); b.position.copy(tablePos(r, c)); L.table.push({ b, r, c });
    }
    L.queue = 0; L.stepping = false; L.crateReady = true;
    arm.reset(); feeder.reset();
    if (L.infeed) scene.remove(L.infeed);
    L.infeed = null;
  }

  // Les caisses en attente avancent sur les rouleaux jusqu'à la butée
  const waitZ = i => PICK_Z + Math.min(i, 2) * 0.85;   // 3 places d'accumulation sur les rouleaux
  function advanceWaiting() {
    L.waiting.forEach((c, i) => {
      const from = c.position.z, to = waitZ(i);
      if (Math.abs(from - to) < 0.01) return;
      c.userData.ready = false;
      tween(0.5, e => { c.position.z = from + (to - from) * e; }, () => { c.userData.ready = i === 0; });
    });
  }

  // Caisse pleine : part sur les rouleaux, une caisse vide sort du magasin
  function sendCrate() {
    const crate = L.crate;
    crate.userData.ready = false;
    L.waiting.push(crate);
    const i = L.waiting.length - 1, to = waitZ(i);
    tween(0.6, e => { crate.position.z = TABLE_POS.z + (to - TABLE_POS.z) * e; }, () => { crate.userData.ready = i === 0 || L.waiting[0] === crate; });
    const fresh = makeCrate();
    fresh.position.set(MAG_X, TABLE_Y, 0);
    L.crate = fresh;
    L.inCrate = 0;
    L.crateReady = false;
    tween(0.5, e => { fresh.position.x = MAG_X + (XC - MAG_X) * e; }, () => { L.crateReady = true; });
  }

  // Cycle du robot : prise sur butée -> dépose sur la palette au rang suivant
  function startPick() {
    const crate = L.waiting[0];
    const k = L.onPallet;
    const T = PALLET_POS.clone().add(stackLocal(k));
    const f = L.waiting.length > 3 ? 0.25 : L.waiting.length > 1 ? 0.4 : 0.6;   // cadence relevée si les caisses s'accumulent
    robot.busy = true;
    seq([
      move(0.5 * f, { x: XC, z: PICK_Z, y: SAFE_Y }),
      move(0.45 * f, { y: TABLE_Y + GRIP }),
      grip(0.2 * f, 1, () => { robot.carry = crate; L.waiting.shift(); L.flying.add(crate); advanceWaiting(); }),
      move(0.45 * f, { y: SAFE_Y }),
      move(0.8 * f, { x: T.x, z: T.z }),
      move(0.5 * f, { y: T.y + GRIP }),
      grip(0.2 * f, 0, () => {
        robot.carry = null;
        L.flying.delete(crate);
        scene.remove(crate);
        L.pallet.add(crate);
        crate.position.copy(stackLocal(k));
        L.onPallet++;
        if (L.onPallet >= PER_PALLET) evacuatePallet();
      }),
      move(0.4 * f, { y: SAFE_Y }, () => { robot.busy = false; }),
    ]);
  }

  // Palette complète : la porte rapide s'ouvre, le convoyeur l'emmène dans l'entrepôt,
  // puis le distributeur pousse une palette vide sur le poste.
  // Entrepôt : 3 emplacements au sol devant les quais ; la plus ancienne palette part par son quai
  const STORE_Z = DOOR_Z - 2.5, STORE_X = [XC - 2.6, XC - 5.2, XC + 2.6];
  function wrapPallet(p) {          // filmage : on retire les bouteilles, un film couvre la charge
    p.children.forEach(c => c.children.filter(b => b.userData.bottle).forEach(b => c.remove(b)));
    const layers = Math.ceil(Math.min(PER_PALLET, p.children.length) / 4) || 1;
    const film = new THREE.Mesh(new THREE.BoxGeometry(2.32, layers * 0.62 + 0.05, 1.7),
      new THREE.MeshStandardMaterial({ color: 0xe8eef5, transparent: true, opacity: 0.55, roughness: 0.25 }));
    film.position.y = 0.14 + (layers * 0.62) / 2;
    p.add(film);
  }
  function storePallet(p) {
    wrapPallet(p);
    let slot = [0, 1, 2].find(i => !L.stored.some(s => s.slot === i));
    if (slot === undefined) {
      const old = L.stored.shift();
      slot = old.slot;
      L.flying.add(old.pallet);
      const z0 = old.pallet.position.z;
      tween(2.0, e => { old.pallet.position.z = z0 - 3.5 * e; }, () => { scene.remove(old.pallet); L.flying.delete(old.pallet); });
    }
    L.stored.push({ pallet: p, slot });
    const x0 = p.position.x, x1 = STORE_X[slot];
    tween(1.6, e => { p.position.x = x0 + (x1 - x0) * e; });
  }

  function evacuatePallet() {
    const full = L.pallet;
    L.palletReady = false;
    L.flying.add(full);
    const z0 = full.position.z, zIn = DOOR_Z - 2.5;
    seq([
      { dur: 0.4, update: e => { rollDoor.scale.y = 1 - 0.95 * e; rollDoor.position.y = 2.7 - 1.35 * rollDoor.scale.y; } },
      { dur: 2.4, update: e => { full.position.z = z0 + (zIn - z0) * e; } },
      { dur: 0.4, begin: () => { L.flying.delete(full); storePallet(full); },
        update: e => { rollDoor.scale.y = 0.05 + 0.95 * e; rollDoor.position.y = 2.7 - 1.35 * rollDoor.scale.y; } },
    ]);
    const fresh = makePallet(new THREE.Vector3(DISP_X, PALLET_Y, PALLET_POS.z));
    L.flying.add(fresh);
    seq([
      { dur: 1.1 },                                   // attendre que la palette pleine ait quitté le poste
      { dur: 1.0, update: e => { fresh.position.x = DISP_X + (XC - DISP_X) * e; } },
      { dur: 0.01, done: () => { L.flying.delete(fresh); L.pallet = fresh; L.onPallet = 0; L.palletReady = true; } },
    ]);
  }

  // --- Dépalettiseur et table d'accumulation -------------------------------------------
  const COL_ORDER = [2, 1, 3, 0, 4];                     // sortie par le centre de l'entonnoir
  const tablePos = (r, c) => new THREE.Vector3(X0 + B0 + c * PAS_B, BELT_Y, TABLE_E_Z + B0 + r * PAS_B);
  const layerBaseY = i => 0.08 + 0.15 + i * 0.56;
  function applyDepal() {
    const h = depHead.position;
    depBeam.position.z = h.z;
    const len = Math.max(0.05, DEP_TOP - (h.y + 0.08));
    depRods.forEach((r, i) => { r.scale.y = len; r.position.set(X0 + (i ? 0.5 : -0.5), h.y + 0.08 + len / 2, h.z); });
  }
  function headTo(dur, target, done) {
    let from;
    return { dur, begin: () => { from = depHead.position.clone(); }, update: e => depHead.position.lerpVectors(from, target, e), done };
  }
  // Prend la couche du dessus de la palette et la pose sur la table d'accumulation
  function startDepal() {
    const p = L.ePal, li = p.userData.layers - 1;
    L.depBusy = true;
    const above = new THREE.Vector3(X0, 2.9, PAL_E_Z), overT = new THREE.Vector3(X0, 2.9, TABLE_E_Z);
    const layer = [];
    seq([
      headTo(0.5, above),
      headTo(0.5, new THREE.Vector3(X0, layerBaseY(li) + 0.57, PAL_E_Z), () => {
        setLayers(p, li);
        for (let c = 0; c < 5; c++) for (let r = 0; r < 5; r++) {
          const b = makeBottle(); scene.remove(b); depHead.add(b);
          b.position.set(B0 + c * PAS_B, -0.57, B0 + r * PAS_B);
          layer.push({ b, r, c });
        }
      }),
      headTo(0.6, above),
      headTo(0.7, overT),
      headTo(0.5, new THREE.Vector3(X0, BELT_Y + 0.57, TABLE_E_Z), () => {
        for (const t of layer) { depHead.remove(t.b); scene.add(t.b); t.b.position.copy(tablePos(t.r, t.c)); L.table.push(t); }
      }),
      headTo(0.5, overT, () => { L.depBusy = false; if (p.userData.layers === 0) changeEmptiesPallet(); }),
    ]);
  }
  // Palette vidée -> pile des palettes vides ; une palette pleine arrive du quai de réception
  function changeEmptiesPallet() {
    const old = L.ePal;
    L.ePalletReady = false;
    L.flying.add(old);
    const from = old.position.clone(), to = new THREE.Vector3(PILE_X, 0, PAL_E_Z);
    tween(1.2, e => { old.position.lerpVectors(from, to, e); }, () => missionAGV(old));   // poussée sur l'aire de prise
    const fresh = makeEmptiesPallet(3);
    fresh.position.set(X0, 0.08, -12.2);
    L.flying.add(fresh);
    seq([{ dur: 0.4 }, { dur: 3.0, update: e => { fresh.position.z = -12.2 + (PAL_E_Z + 12.2) * e; },
      done: () => { L.flying.delete(fresh); L.ePal = fresh; L.ePalletReady = true; } }]);
  }
  function takeFromTable() {
    const maxR = Math.max(...L.table.map(t => t.r));
    const t = L.table.filter(q => q.r === maxR).sort((a, b) => COL_ORDER.indexOf(a.c) - COL_ORDER.indexOf(b.c))[0];
    L.table.splice(L.table.indexOf(t), 1);
    return t.b;
  }
  function compactTable() {           // la barre de poussée avance les rangées vers l'entonnoir
    if (!L.table.length) return;
    const d = 4 - Math.max(...L.table.map(t => t.r));
    if (d <= 0) return;
    const moves = L.table.map(t => ({ t, z0: t.b.position.z }));
    L.table.forEach(t => { t.r += d; });
    tween(0.3, e => moves.forEach(m => { m.t.b.position.z = m.z0 + d * PAS_B * e; }));
  }

  function step(dur) {
    L.stepping = true;
    nozzle.position.y = 2.1;
    const incoming = L.infeed;                             // posée par le bras d'alimentation
    L.infeed = null;
    const p0 = incoming.position.clone(), endIn = new THREE.Vector3(X0, BELT_Y, 0);
    const starts = L.slots.map(b => b && b.position.x);
    if (L.slots[FILL]) setFill(L.slots[FILL], 1);     // la bouteille comptée est pleine
    tween(dur, e => {
      for (let k = 0; k < N - 1; k++) if (L.slots[k]) L.slots[k].position.x = starts[k] + P * e;
      incoming.position.lerpVectors(p0, endIn, e);
      belts.forEach(t => { t.offset.x = (t.offset.x - 0.02) % 1; });
    }, () => {
      for (let k = N - 1; k > 0; k--) L.slots[k] = L.slots[k - 1];
      L.slots[0] = incoming;
      setFill(L.slots[FILL], 0);
      L.slots[CAP].userData.cap.visible = true;
      tween(0.2, e => { capHead.position.y = 2.0 - 0.25 * Math.sin(Math.PI * e); });
      L.slots[LAB].userData.label.visible = true;
      tween(0.3, e => reels.forEach(r => { r.rotation.y = e * Math.PI; }));
      L.stepping = false;
    });
  }

  // --- Bras robotisés 6 axes (modèle commun) ----------------------------------------------
  // Cinématique simplifiée : rotation de base, épaule, coude, poignet qui garde la pince verticale.
  const armMat = { white: std(0xe9edf1, 0.1, 0.35), joint: std(0x2a2f36, 0.5, 0.4) };
  function makeArm(cfg) {
    const A = { TOOL: 0.3, SH: 0.3, ...cfg };
    const accent = std(cfg.accent, 0.2, 0.4);
    const root = new THREE.Group();
    root.position.set(A.x, 0, A.z);
    scene.add(root);
    add(root, new THREE.CylinderGeometry(0.3, 0.3, 0.04, 24), M.darkSteel, 0, 0.02, 0);
    add(root, new THREE.CylinderGeometry(0.17, 0.2, A.top, 24), armMat.joint, 0, A.top / 2, 0);
    const yawG = new THREE.Group(); yawG.position.y = A.top; root.add(yawG);
    add(yawG, new THREE.CylinderGeometry(0.15, 0.16, 0.14, 24), armMat.white, 0, 0.07, 0);
    add(yawG, new THREE.CylinderGeometry(0.152, 0.152, 0.02, 24), accent, 0, 0.15, 0);
    add(yawG, new THREE.BoxGeometry(0.16, 0.2, 0.16), armMat.white, 0, 0.22, 0);
    const shoulder = new THREE.Group(); shoulder.position.y = A.SH; yawG.add(shoulder);
    add(shoulder, new THREE.CylinderGeometry(0.1, 0.1, 0.24, 20), armMat.joint, 0, 0, 0, 0, 0, Math.PI / 2);
    add(shoulder, new THREE.BoxGeometry(0.12, 0.12, A.L1), armMat.white, 0, 0, A.L1 / 2);
    const elbow = new THREE.Group(); elbow.position.z = A.L1; shoulder.add(elbow);
    add(elbow, new THREE.CylinderGeometry(0.085, 0.085, 0.2, 20), armMat.joint, 0, 0, 0, 0, 0, Math.PI / 2);
    add(elbow, new THREE.BoxGeometry(0.09, 0.09, A.L2), armMat.white, 0, 0, A.L2 / 2);
    const wrist = new THREE.Group(); wrist.position.z = A.L2; elbow.add(wrist);
    add(wrist, new THREE.CylinderGeometry(0.06, 0.06, 0.14, 16), armMat.joint, 0, 0, 0, 0, 0, Math.PI / 2);
    add(wrist, new THREE.CylinderGeometry(0.045, 0.045, 0.12, 16), accent, 0, 0, 0.08, Math.PI / 2);
    add(wrist, new THREE.BoxGeometry(0.2, 0.06, 0.09), armMat.joint, 0, 0, 0.17);
    const fingers = [-1, 1].map(s => add(wrist, new THREE.BoxGeometry(0.025, 0.06, 0.14), M.steel, s * 0.11, 0, 0.26));
    root.traverse(o => { if (o.isMesh) o.castShadow = true; });
    const shY = A.top + A.SH;
    const arm = {
      t: A.rest.clone(), rest: A.rest.clone(), grip: 0, busy: false, carry: null,
      apply() {
        const T = arm.t, dx = T.x - A.x, dz = T.z - A.z;
        const r = Math.hypot(dx, dz), h = T.y + A.TOOL - shY;
        const D = Math.max(-1, Math.min(1, (r * r + h * h - A.L1 ** 2 - A.L2 ** 2) / (2 * A.L1 * A.L2)));
        const q2 = Math.acos(D);
        const q1 = Math.atan2(h, r) + Math.atan2(A.L2 * Math.sin(q2), A.L1 + A.L2 * Math.cos(q2));
        yawG.rotation.y = Math.atan2(dx, dz);
        shoulder.rotation.x = -q1;
        elbow.rotation.x = q2;
        wrist.rotation.x = Math.PI / 2 + (q1 - q2);       // pince toujours verticale
        fingers.forEach((f, i) => { f.position.x = (i ? 1 : -1) * (0.11 - 0.03 * arm.grip); });
        if (arm.carry) arm.carry.position.set(T.x, T.y - 0.45, T.z);
      },
      to(dur, target, done) {
        let from;
        return { dur, begin: () => { from = arm.t.clone(); }, update: e => { arm.t.lerpVectors(from, target, e); }, done };
      },
      gripTo(dur, value, done) {
        let from;
        return { dur, begin: () => { from = arm.grip; }, update: e => { arm.grip = from + (value - from) * e; }, done };
      },
      reset() {
        if (arm.carry) scene.remove(arm.carry);
        Object.assign(arm, { grip: 0, busy: false, carry: null });
        arm.t.copy(arm.rest);
      },
    };
    return arm;
  }
  const up = v => v.clone().add(new THREE.Vector3(0, 0.6, 0));
  const cadence = () => L.queue > 12 ? 0.2 : L.queue > 6 ? 0.3 : L.queue > 3 ? 0.45 : L.queue > 1 ? 0.7 : 1;   // plus vite si la ligne attend

  // Bras de mise en caisse : bout de convoyeur -> case de la caisse
  const arm = makeArm({ x: END_X + 0.75, z: 0.75, top: 1.0, L1: 0.85, L2: 0.8, accent: 0x3b82f6,
                        rest: new THREE.Vector3(END_X, BELT_Y + 1.0, 0.3) });
  function startArm() {
    const b = L.slots[N - 1];
    const k = L.inCrate, crate = L.crate;
    const G = new THREE.Vector3(END_X, BELT_Y + 0.45, 0);              // prise au col de la bouteille
    const S = crate.position.clone().add(crateSlot(k)).add(new THREE.Vector3(0, 0.45, 0));
    const f = cadence();
    arm.busy = true;
    seq([
      arm.to(0.35 * f, up(G)),
      arm.to(0.25 * f, G),
      arm.gripTo(0.12 * f, 1, () => { arm.carry = b; }),
      arm.to(0.25 * f, up(G), () => { L.slots[N - 1] = null; }),
      arm.to(0.45 * f, up(S)),
      arm.to(0.25 * f, S),
      arm.gripTo(0.12 * f, 0, () => {
        arm.carry = null;
        scene.remove(b);
        crate.add(b);
        b.position.copy(crateSlot(k));
        L.inCrate++;
        if (L.inCrate >= PER_CRATE) sendCrate();
      }),
      arm.to(0.25 * f, up(S), () => { arm.busy = false; }),
    ]);
  }

  // Bras d'alimentation : rangée avant de la table d'accumulation -> tête du convoyeur d'amenée
  const FEED = new THREE.Vector3(X0, BELT_Y, -2.45);
  const feeder = makeArm({ x: X0 + 0.85, z: -2.0, top: 1.25, L1: 1.0, L2: 0.95, accent: 0x22c55e,
                           rest: new THREE.Vector3(X0 + 0.2, BELT_Y + 1.0, -2.6) });
  function startFeed() {
    const b = takeFromTable();
    const G = b.position.clone().add(new THREE.Vector3(0, 0.45, 0));
    const D = FEED.clone().add(new THREE.Vector3(0, 0.45, 0));
    const f = cadence();
    feeder.busy = true;
    seq([
      feeder.to(0.35 * f, up(G)),
      feeder.to(0.25 * f, G),
      feeder.gripTo(0.12 * f, 1, () => { feeder.carry = b; }),
      feeder.to(0.25 * f, up(G), () => compactTable()),
      feeder.to(0.4 * f, up(D)),
      feeder.to(0.25 * f, D),
      feeder.gripTo(0.12 * f, 0, () => { feeder.carry = null; b.position.copy(FEED); L.infeed = b; }),
      feeder.to(0.25 * f, up(D), () => { feeder.busy = false; }),
    ]);
  }
  function applyArm() { arm.apply(); feeder.apply(); }

  // --- AGV à fourches : palettes vidées -> réserve (2 piles de 4) ------------------------
  // Aire de prise : PILE_X ; réserve au sud de l'atelier ; borne de recharge au nord.
  const RES_Z = -10.8, RES_X = [4.8, 6.8], PER_STACK = 4, CORRIDOR_X = 7.6;
  const AGV_HOME = new THREE.Vector3(6.6, 0, -3.0), FORK_OFF = 1.25;
  mark(3.9, 0.06, 5.8, -9.85); mark(3.9, 0.06, 5.8, -11.75); mark(0.06, 1.9, 3.85, -10.8); mark(0.06, 1.9, 7.75, -10.8);
  mark(1.9, 0.06, PILE_X, -5.0); mark(1.9, 0.06, PILE_X, -6.8);
  add(scene, new THREE.BoxGeometry(0.5, 0.9, 0.3), M.actuator, AGV_HOME.x, 0.45, -1.75);          // borne de recharge
  add(scene, new THREE.BoxGeometry(0.3, 0.05, 0.02), new THREE.MeshBasicMaterial({ color: 0x22c55e }), AGV_HOME.x, 0.75, -1.59);
  stationLabel("Réserve de palettes vides (2 × 4)", [5.8, 1.2, RES_Z]);
  stationLabel("Aire de prise AGV", [PILE_X, 0.8, PAL_E_Z]);
  stationLabel("Borne de recharge AGV", [AGV_HOME.x, 1.3, -1.75]);

  const agv = new THREE.Group();
  const agvBody = std(0xf28c28, 0.2, 0.5);
  add(agv, new THREE.BoxGeometry(0.9, 0.42, 1.2), agvBody, 0, 0.29, -0.1);
  add(agv, new THREE.BoxGeometry(0.92, 0.06, 1.22), M.darkSteel, 0, 0.1, -0.1);
  add(agv, new THREE.BoxGeometry(0.7, 0.04, 0.02), new THREE.MeshBasicMaterial({ color: 0x38bdf8 }), 0, 0.38, -0.71);
  for (const [x, z] of [[-0.36, -0.55], [0.36, -0.55], [-0.36, 0.35], [0.36, 0.35]])
    add(agv, new THREE.CylinderGeometry(0.075, 0.075, 0.08, 14), M.frame, x, 0.075, z, 0, 0, Math.PI / 2);
  const lidar = add(agv, new THREE.CylinderGeometry(0.07, 0.07, 0.08, 16), M.frame, 0, 0.54, -0.5);
  add(agv, new THREE.CylinderGeometry(0.035, 0.035, 0.12, 10), new THREE.MeshBasicMaterial({ color: 0xf59e0b }), 0.32, 0.56, -0.55);
  for (const x of [-0.32, 0.32]) add(agv, new THREE.BoxGeometry(0.07, 2.0, 0.09), M.darkSteel, x, 1.0, 0.56);
  add(agv, new THREE.BoxGeometry(0.72, 0.07, 0.09), M.darkSteel, 0, 1.98, 0.56);
  const carriageF = new THREE.Group(); agv.add(carriageF);
  add(carriageF, new THREE.BoxGeometry(0.78, 0.42, 0.05), M.frame, 0, 0.2, 0.62);
  for (const x of [-0.24, 0.24]) add(carriageF, new THREE.BoxGeometry(0.1, 0.04, 1.15), M.steel, x, -0.02, FORK_OFF);
  agv.traverse(o => { if (o.isMesh) o.castShadow = true; });
  scene.add(agv);
  const AG = { q: [], cur: null, fork: 0.07, carry: null, busy: false };
  const wrapA = a => Math.atan2(Math.sin(a), Math.cos(a));

  // Actions élémentaires : tourner vers un point, rouler en ligne droite, lever/baisser, appeler
  const face = (x, z) => ({ type: "face", x, z });
  const yaw = y => ({ type: "yaw", y });
  const go = (x, z) => ({ type: "move", x, z });
  const fork = h => ({ type: "fork", h });
  const call = fn => ({ type: "call", fn });
  const drive = (x, z) => [face(x, z), go(x, z)];
  function agvTick(dt) {
    lidar.rotation.y += dt * 8;
    if (!AG.cur) AG.cur = AG.q.shift();
    const a = AG.cur;
    if (a) {
      if (a.type === "face" || a.type === "yaw") {
        const target = a.type === "yaw" ? a.y : Math.atan2(a.x - agv.position.x, a.z - agv.position.z);
        const d = wrapA(target - agv.rotation.y), st = 1.4 * dt;
        if (Math.abs(d) <= st || Math.hypot(a.x - agv.position.x, a.z - agv.position.z) < 0.01) { agv.rotation.y = a.type === "yaw" || Math.abs(d) <= st ? target : agv.rotation.y; AG.cur = null; }
        else agv.rotation.y += Math.sign(d) * st;
      } else if (a.type === "move") {
        const dx = a.x - agv.position.x, dz = a.z - agv.position.z, dist = Math.hypot(dx, dz), st = 1.1 * dt;
        if (dist <= st) { agv.position.x = a.x; agv.position.z = a.z; AG.cur = null; }
        else { agv.position.x += dx / dist * st; agv.position.z += dz / dist * st; }
      } else if (a.type === "fork") {
        const d = a.h - AG.fork, st = 0.45 * dt;
        if (Math.abs(d) <= st) { AG.fork = a.h; AG.cur = null; } else AG.fork += Math.sign(d) * st;
      } else { a.fn(); AG.cur = null; }
    }
    carriageF.position.y = AG.fork + 0.02;
    if (AG.carry) {
      const r = agv.rotation.y;
      AG.carry.position.set(agv.position.x + Math.sin(r) * FORK_OFF, AG.fork - 0.1, agv.position.z + Math.cos(r) * FORK_OFF);
      AG.carry.rotation.y = r;
    }
  }
  // Mission : prendre la palette de l'aire de prise et la poser sur la pile disponible
  function missionAGV(p) {
    let s = RES_X.findIndex((_, i) => L.reserve[i].length < PER_STACK);
    if (s < 0) {                                             // réserve pleine : enlèvement par le fournisseur
      L.reserve.forEach(st => st.forEach(q => scene.remove(q)));
      L.reserve = RES_X.map(() => []);
      s = 0;
    }
    const k = L.reserve[s].length, sx = RES_X[s];
    L.reserve[s].push(p);                                    // emplacement réservé
    const pre = PAL_E_Z + FORK_OFF + 1.4, under = PAL_E_Z + FORK_OFF;
    const sPre = RES_Z + FORK_OFF + 1.5, sIn = RES_Z + FORK_OFF;
    AG.busy = true;
    AG.q.push(
      ...drive(PILE_X, pre), yaw(Math.PI), fork(0.07), go(PILE_X, under),
      fork(0.18), call(() => { AG.carry = p; L.flying.delete(p); }), go(PILE_X, pre),
      ...drive(CORRIDOR_X, pre), ...drive(CORRIDOR_X, sPre), ...drive(sx, sPre), yaw(Math.PI),
      fork(k * 0.15 + 0.3), go(sx, sIn), fork(k * 0.15 + 0.1),
      call(() => { AG.carry = null; p.position.set(sx, k * 0.15, RES_Z); p.rotation.y = Math.PI; }),
      fork(k * 0.15 + 0.05), go(sx, sPre), fork(0.07),
      ...drive(CORRIDOR_X, sPre), ...drive(CORRIDOR_X, pre), ...drive(AGV_HOME.x, AGV_HOME.z), yaw(Math.PI),
      call(() => { AG.busy = false; }),
    );
  }
  function resetAGV(total) {
    AG.q = []; AG.cur = null; AG.fork = 0.07; AG.busy = false;
    if (AG.carry) scene.remove(AG.carry);
    AG.carry = null;
    agv.position.copy(AGV_HOME); agv.rotation.y = Math.PI;
    (L.reserve || []).forEach(st => st.forEach(q => scene.remove(q)));
    L.reserve = RES_X.map(() => []);
    const n = Math.floor(total / (3 * LAYER)) % (RES_X.length * PER_STACK);
    for (let i = 0; i < n; i++) {
      const s = Math.floor(i / PER_STACK), k = i % PER_STACK;
      const p = makeEmptiesPallet(0);
      p.position.set(RES_X[s], k * 0.15, RES_Z); p.rotation.y = Math.PI;
      L.reserve[s].push(p);
    }
  }

  // --- Sélection ------------------------------------------------------------------
  const selRing = new THREE.Mesh(new THREE.RingGeometry(1.0, 1.12, 48), new THREE.MeshBasicMaterial({ color: 0x4fc3f7, side: THREE.DoubleSide }));
  selRing.rotation.x = -Math.PI / 2;
  selRing.visible = false;
  scene.add(selRing);

  function select(id) {
    Object.entries(equipments).forEach(([k, e]) => e.label.classList.toggle("sel", k === id));
    if (!id || !equipments[id]) { selRing.visible = false; return; }
    const box = new THREE.Box3().setFromObject(equipments[id].group);
    const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
    selRing.scale.setScalar(Math.min(9, Math.max(size.x, size.z) * 0.6 + 0.3));
    selRing.position.set(center.x, 0.03, center.z);
    selRing.visible = true;
  }

  const ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
  let down = null;
  renderer.domElement.addEventListener("pointerdown", e => { down = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener("pointerup", e => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    const r = renderer.domElement.getBoundingClientRect();
    mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(mouse, camera);
    const hit = ray.intersectObjects(pickables, false)[0];
    if (hit) onSelect(hit.object.userData.eq);
  });

  // --- Mise à jour depuis l'état reçu --------------------------------------------
  let live = null, stale = true;
  const colorFor = (real, demanded) => real !== demanded ? STATE.moving : real ? STATE.on : STATE.off;
  const txt = (real, demanded, on, off) => real !== demanded ? "manœuvre" : real ? on : off;

  function setLevel(t, pct) {
    const l = t.userData.liquid;
    l.scale.y = Math.max(0.001, t.userData.height * pct / 100);
    l.position.y = t.userData.base + l.scale.y / 2;
  }

  function update(m, isStale) {
    live = m; stale = isStale;
    if (!m) return;
    const r = m.reel, d = m.demande;
    setLevel(tankA, m.niveau_a);
    setLevel(tankB, m.niveau_b);
    spMark.position.y = tankB.userData.base + tankB.userData.height * m.consigne_b / 100;

    pumpLamp(m.defaut && r.pompe !== d.pompe ? STATE.fault : colorFor(r.pompe, d.pompe));
    for (const [v, key] of [[vIn, "vanne_entree"], [vOut, "vanne_sortie"]]) {
      const c = colorFor(r[key], d[key]);
      v.userData.mat.color.setHex(c); v.userData.mat.emissive.setHex(c); v.userData.mat.emissiveIntensity = c === STATE.off ? 0.3 : 1.4;
      v.userData.target = r[key] ? 0 : Math.PI / 2;     // drapeau aligné sur la conduite = ouverte
    }
    lineLamp(colorFor(r.convoyeur, d.convoyeur));
    robotLamp(robot.busy ? STATE.on : STATE.off);
    const filling = r.vanne_sortie && r.convoyeur && m.niveau_b > 0.3;
    fillerLamp(filling ? STATE.on : STATE.off);
    ledMat.color.setHex(m.defaut ? STATE.fault : m.mode === 0 ? STATE.off : STATE.on);

    const flow = (p, on, v = 0.6) => { p.material.emissive.setHex(on ? 0x06303f : 0x000000); p.userData.flux.actif = on; p.userData.flux.v = v; };
    flow(pipeFeed, r.vanne_entree);
    equipments.stockage.label.innerHTML = `Cuve de stockage S0 · <b>${r.vanne_entree ? "gavage en cours" : "au repos"}</b>`;
    flow(pipeSuction, r.pompe && m.debit > 0, 0.4 + m.debit / 25);
    flow(pipeDischarge, r.pompe && m.debit > 0, 0.4 + m.debit / 25);
    flow(pipeOut, filling);

    // Compteur réel -> pas de la ligne
    const now = performance.now() / 1000;
    if (L.count === null || m.bouteilles < L.count || m.bouteilles - L.count > 12) {
      initLine(m.bouteilles);
    } else if (m.bouteilles > L.count) {
      const delta = m.bouteilles - L.count;
      if (L.lastInc) L.interval = Math.min(30, Math.max(0.2, 0.6 * L.interval + 0.4 * (now - L.lastInc) / delta));
      L.lastInc = now;
      L.queue += delta;
      if (L.queue > 40) initLine(m.bouteilles);     // retard visuel excessif (onglet en arrière-plan…) : on resynchronise
    }
    L.count = m.bouteilles;

    const E = equipments;
    E.cuve_a.label.innerHTML = `Cuve A · <b>${m.niveau_a.toFixed(1)} %</b>`;
    E.cuve_b.label.innerHTML = `Cuve B · <b>${m.niveau_b.toFixed(1)} %</b> <span class="dim">consigne ${m.consigne_b.toFixed(0)} %</span>`;
    E.pompe.label.innerHTML = `Pompe P1 · <b>${txt(r.pompe, d.pompe, "marche", "arrêt")}</b> · ${m.debit.toFixed(1)} L/min`;
    E.vanne_entree.label.innerHTML = `V1 · <b>${txt(r.vanne_entree, d.vanne_entree, "ouverte", "fermée")}</b>`;
    E.vanne_sortie.label.innerHTML = `V2 · <b>${txt(r.vanne_sortie, d.vanne_sortie, "ouverte", "fermée")}</b>`;
    E.convoyeur.label.innerHTML = `Ligne · <b>${txt(r.convoyeur, d.convoyeur, "marche", "arrêt")}</b> · ${m.bouteilles} bouteilles`;
    E.automate.label.innerHTML = `Automate · <b>${m.etat_cycle_texte}</b>`;
    const pallets = Math.floor(m.bouteilles / (PER_CRATE * PER_PALLET));
    E.entrepot.label.innerHTML = `Entrepôt · <b>${pallets}</b> palette${pallets > 1 ? "s" : ""} reçue${pallets > 1 ? "s" : ""}`;
  }

  // --- Boucle de rendu -------------------------------------------------------------
  const ticks = [];
  const _v = new THREE.Vector3();
  const timer = new THREE.Timer();
  timer.connect(document);
  function resize() {
    const w = container.clientWidth, h = container.clientHeight;
    renderer.setSize(w, h);
    labels.setSize(w, h);
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
    if (composer) { composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); }
  }

  // --- Qualité : application, post-traitement chargé à la demande, surveillance --------
  let composer = null, postEnCours = false, qualiteActive = null;
  async function activerPost() {
    if (composer || postEnCours) return;
    postEnCours = true;
    try {
      const [{ EffectComposer }, { RenderPass }, { GTAOPass }, { UnrealBloomPass }, { OutputPass }] = await Promise.all([
        import("three/addons/postprocessing/EffectComposer.js"), import("three/addons/postprocessing/RenderPass.js"),
        import("three/addons/postprocessing/GTAOPass.js"), import("three/addons/postprocessing/UnrealBloomPass.js"),
        import("three/addons/postprocessing/OutputPass.js")]);
      if (!QUALITES[qualiteActive].post) return;
      const w = Math.max(1, container.clientWidth), h = Math.max(1, container.clientHeight);
      const c = new EffectComposer(renderer, new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4 }));
      c.addPass(new RenderPass(scene, camera));
      const ao = new GTAOPass(scene, camera, w, h);
      // vitres, bouteilles, film et flux : hors de l'occlusion ambiante (méthodes internes de GTAOPass r187)
      const masques = [], baseO = ao._overrideVisibility?.bind(ao), baseR = ao._restoreVisibility?.bind(ao);
      if (baseO && baseR) {
        ao._overrideVisibility = () => {
          baseO();
          scene.traverse(o => { if (o.isMesh && o.visible && [].concat(o.material).some(m => m.transparent)) { o.visible = false; masques.push(o); } });
        };
        ao._restoreVisibility = () => { baseR(); for (const o of masques) o.visible = true; masques.length = 0; };
      }
      ao.updateGtaoMaterial({ radius: 0.5, distanceExponent: 1.6, thickness: 1.2, distanceFallOff: 1, scale: 1.1, samples: 16 });
      ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
      ao.blendIntensity = VISITE ? 0.75 : 0.85;
      c.addPass(ao);
      // seuil bien plus haut dans la visite (pièces très éclairées) : seuls les luminaires et voyants diffusent un halo
      c.addPass(new UnrealBloomPass(new THREE.Vector2(w, h), VISITE ? 0.22 : 0.3, VISITE ? 0.35 : 0.5, VISITE ? 2.4 : 0.9));
      c.addPass(new OutputPass());
      composer = c;
      resize();
    } catch (e) {
      console.warn("Post-traitement indisponible (vendor/jsm/postprocessing ?) :", e);
    } finally { postEnCours = false; }
  }
  function appliquerQualite() {
    const nom = qualiteEffective(), Q = QUALITES[nom];
    qualiteActive = nom;
    renderer.setPixelRatio(logiciel && nom === "basse" ? 0.85 : Math.min(window.devicePixelRatio, Q.pr));
    if (renderer.shadowMap.enabled !== Q.ombres) {
      renderer.shadowMap.enabled = Q.ombres;
      scene.traverse(o => { if (o.material) [].concat(o.material).forEach(m => { m.needsUpdate = true; }); });
    }
    sun.castShadow = Q.ombres;
    sun.shadow.radius = Q.rayon;
    if (!VISITE) {
      // basse : sans reflets (coûteux en rendu logiciel) -> métaux ramenés à 0,5 pour rester lisibles
      scene.environment = Q.env ? envHall : null;
      hemi.intensity = Q.env ? 0.5 : 0.9;
      metauxSansReflets(!Q.env);
      if (vignette) vignette.hidden = !Q.env;
    }
    if (Q.post) activerPost();
    else if (composer) { composer.dispose(); composer = null; }
    resize();
    if (selQualite) selQualite.title = `Rendu : ${rendu || "inconnu"}${logiciel ? " (logiciel)" : ""}`;
  }
  // qualite() -> état courant ; qualite("basse" | "moyenne" | "haute" | "auto") -> change et mémorise
  function qualite(q) {
    if (q === undefined) return { choix: prefQualite, active: qualiteActive, post: !!composer, rendu, logiciel };
    choisirQualite(q);
    return qualite();
  }
  function choisirQualite(q) {
    prefQualite = QUALITES[q] ? q : "auto";
    reduction = 0;
    try { localStorage.setItem(CLE_QUALITE, prefQualite); } catch { /* stockage indisponible */ }
    if (selQualite) selQualite.value = prefQualite;
    appliquerQualite();
  }
  const metalOrig = new Map();
  function metauxSansReflets(actif) {
    if (actif) scene.traverse(o => { for (const m of [].concat(o.material || [])) {
      if (m.isMeshStandardMaterial && m.metalness > 0.5 && !metalOrig.has(m)) { metalOrig.set(m, m.metalness); m.metalness = 0.5; }
    } });
    else { for (const [m, v] of metalOrig) m.metalness = v; metalOrig.clear(); }
  }
  let fpsT = 0, fpsN = 0, lent = 0;
  function surveillerFps(dt) {
    fpsT += dt; fpsN++;
    if (fpsT < 2) return;
    const fps = fpsN / fpsT;
    fpsT = 0; fpsN = 0;
    if (prefQualite !== "auto" || document.hidden) { lent = 0; return; }
    if (fps < 24 && qualiteEffective() !== "basse") {
      if (++lent >= 3) { reduction++; lent = 0; console.info(`Scène 3D : ${fps.toFixed(0)} i/s, qualité réduite à « ${qualiteEffective()} »`); appliquerQualite(); }
    } else lent = 0;
  }
  // Sélecteur de qualité et vignettage (vue d'ensemble uniquement)
  let selQualite = null, vignette = null;
  if (!VISITE) {
    vignette = document.createElement("div");
    vignette.className = "vignette3d";
    container.prepend(vignette);   // au-dessus du canevas, sous le bandeau, l'aide et les étiquettes
    const lab = document.createElement("label");
    lab.className = "q3d";
    lab.innerHTML = `Qualité 3D <select aria-label="Qualité du rendu 3D">
      <option value="auto">auto</option><option value="basse">basse</option><option value="moyenne">moyenne</option><option value="haute">haute</option></select>`;
    container.appendChild(lab);
    selQualite = lab.querySelector("select");
    selQualite.value = prefQualite;
    selQualite.addEventListener("change", () => choisirQualite(selQualite.value));
  }
  (window.usineVue ??= {}).qualite = qualite;   // la visite ne définit pas usineVue

  // Écrans (matériaux opaques toneMapped: false, ceux de la visite) : OutputPass applique le tone
  // mapping à toute l'image et les assombrirait. Ils sont donc redessinés par-dessus, en couleurs
  // exactes, après un remplissage de la profondeur pour rester cachés derrière murs et mobilier.
  // Rien n'est fait tant qu'aucun écran n'est dans le champ.
  const CALQUE_ECRANS = 7;
  const profondeurSeule = new THREE.MeshBasicMaterial({ colorWrite: false });
  const _champ = new THREE.Frustum(), _pv = new THREE.Matrix4();
  let ecrans = [], transparents = [], inventaireDans = 0;
  function ecransApresPost(dt) {
    if ((inventaireDans -= dt) <= 0) {          // inventaire toutes les 2 s (écrans créés par visite.js)
      inventaireDans = 2;
      ecrans = []; transparents = [];
      scene.traverse(o => {
        if (!o.isMesh || Array.isArray(o.material)) return;
        if (o.material.transparent) transparents.push(o);
        else if (o.material.toneMapped === false) { o.layers.enable(CALQUE_ECRANS); ecrans.push(o); }
      });
    }
    if (!ecrans.length) return;
    _pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _champ.setFromProjectionMatrix(_pv);
    if (!ecrans.some(o => o.visible && _champ.intersectsObject(o))) return;
    const autoClear = renderer.autoClear, ombres = renderer.shadowMap.autoUpdate, fond = scene.background, masque = camera.layers.mask;
    renderer.autoClear = false;
    renderer.shadowMap.autoUpdate = false;      // cartes d'ombres déjà calculées pour cette image
    renderer.setRenderTarget(null);
    renderer.clearDepth();
    scene.background = null;                    // un fond couleur effacerait l'image
    const caches = transparents.filter(o => o.visible);
    caches.forEach(o => { o.visible = false; });   // le verre ne masque pas ce qu'il y a derrière
    scene.overrideMaterial = profondeurSeule;
    renderer.render(scene, camera);             // 1) profondeur seule
    scene.overrideMaterial = null;
    caches.forEach(o => { o.visible = true; });
    camera.layers.set(CALQUE_ECRANS);
    renderer.render(scene, camera);             // 2) les écrans, sans tone mapping
    camera.layers.mask = masque;
    scene.background = fond;
    renderer.shadowMap.autoUpdate = ombres;
    renderer.autoClear = autoClear;
  }
  new ResizeObserver(resize).observe(container);
  appliquerQualite();

  renderer.setAnimationLoop(() => {
    timer.update();
    const dt = Math.min(timer.getDelta(), 0.1);
    if (live && !stale) {
      const r = live.reel;
      if (r.pompe && live.debit > 0) fan.rotation.x += dt * 30;
      if (r.vanne_entree) feedFan.rotation.z += dt * 30;
      for (const v of [vIn, vOut]) {
        const f = v.userData.flag;
        f.rotation.y += (v.userData.target - f.rotation.y) * Math.min(1, dt * 4);
      }
      if (r.convoyeur) belts.forEach(t => { t.offset.x = (t.offset.x - dt * 0.4) % 1; });
      for (const f of fluxs) {
        f.op += ((f.actif ? 1 : 0) - f.op) * Math.min(1, dt * 4);
        f.mat.opacity = f.op * 0.85;
        f.over.visible = f.op > 0.01;
        f.tex.offset.x = (f.tex.offset.x - f.v * dt / 0.9) % 1;
      }
      runTweens(dt);
      agvTick(dt);
      if (!robot.busy && L.palletReady && L.waiting.length && L.waiting[0].userData.ready) startPick();
      if (!arm.busy && !L.stepping && L.crateReady && L.slots[N - 1]) startArm();
      if (!L.depBusy && !L.table.length && L.ePalletReady && L.ePal?.userData.layers > 0) startDepal();
      if (!feeder.busy && !L.infeed && !L.depBusy && L.table.length) startFeed();
      if (L.queue > 0 && !L.stepping && L.slots.length && !L.slots[N - 1] && L.infeed) {
        L.queue--;
        step(L.queue > 6 ? 0.12 : L.queue > 2 ? 0.18 : 0.42);
      }
      // Remplissage progressif interpolé entre deux incréments réels du compteur
      const filling = r.vanne_sortie && r.convoyeur && live.niveau_b > 0.3;
      nozzle.position.y += ((filling && !L.stepping ? 1.82 : 2.1) - nozzle.position.y) * Math.min(1, dt * 6);
      const b = L.slots[FILL];
      if (b && filling && !L.stepping && L.queue === 0 && L.lastInc) {
        const est = Math.min(0.95, (performance.now() / 1000 - L.lastInc) / L.interval);
        if (est > b.userData.fill) setFill(b, est);
      }
    }
    applyRobot();
    applyArm();
    applyDepal();
    selRing.rotation.z += dt * 0.5;
    if (controls) controls.update();
    ticks.forEach(fn => fn(dt));
    if (VISITE) {
      const gate = opts.labelsVisibles ? opts.labelsVisibles() : true;   // pas d'étiquettes à travers les murs
      for (const e of Object.values(equipments)) e.obj.visible = gate && e.obj.getWorldPosition(_v).distanceTo(camera.position) < 11;
      for (const l of stationObjs) l.visible = gate && l.position.distanceTo(camera.position) < 8;
    }
    if (composer) { composer.render(dt); ecransApresPost(dt); } else renderer.render(scene, camera);
    labels.render(scene, camera);
    surveillerFps(dt);
  });

  // --- Chaîne LoRaWAN de l'entrepôt (zone 50) : 2 capteurs + 1 passerelle ---------
  const iotMat = new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.55 });
  const waves = [];
  function capteurIot(id, nom, x, y, z, ry) {
    const g = new THREE.Group();
    g.position.set(x, y, z); g.rotation.y = ry;
    add(g, new THREE.BoxGeometry(0.16, 0.22, 0.06), iotMat, 0, 0, 0);
    add(g, new THREE.CylinderGeometry(0.008, 0.008, 0.12, 6), M.darkSteel, 0.05, 0.17, 0);
    const ledMat = new THREE.MeshStandardMaterial({ color: 0x2a3a2a, emissive: 0x000000 });
    add(g, new THREE.SphereGeometry(0.012, 8, 6), ledMat, -0.04, 0.07, 0.032);
    const grille = add(g, new THREE.BoxGeometry(0.1, 0.05, 0.005), M.darkSteel, 0, -0.06, 0.032);
    grille.castShadow = false;
    register(id, g, `${nom}<br><small>LoRaWAN —</small>`, [0, 0.35, 0]);
    return { id, g, ledMat, fcnt: null };
  }
  // visite : pièce x 8,5→21 / z −12,5→−7,6 (h 7,5 m) ; vue d'ensemble : bâtiment de 8 × 4,4 m (h 3,8 m)
  const WHE = WH_X + 4.03, WHZ = DOOR_Z - WH_D / 2;
  const GW = VISITE ? { x: 20.85, y: 5.2, z: -8.6 } : { x: WH_X + 3.2, y: 4.2, z: WHZ };
  const gwGroup = new THREE.Group();
  gwGroup.position.set(GW.x, GW.y, GW.z);
  add(gwGroup, new THREE.BoxGeometry(0.12, 0.34, 0.26), iotMat, 0, 0, 0);
  add(gwGroup, new THREE.CylinderGeometry(0.012, 0.016, 0.7, 8), iotMat, -0.02, 0.52, 0);
  add(gwGroup, new THREE.BoxGeometry(0.1, 0.03, 0.03), M.darkSteel, 0.03, -0.05, 0);   // patte murale
  register("passerelle_lora", gwGroup, "Passerelle LoRaWAN<br><small>gw-entrepot</small>", [0, 1.0, 0]);
  const capteurs = {
    "entrepot-stockage": VISITE ? capteurIot("capteur_stockage", "Capteur stockage", 19.32, 1.6, -8.4, -Math.PI / 2)
                                : capteurIot("capteur_stockage", "Capteur stockage", WHE, 1.7, WHZ + 0.9, Math.PI / 2),
    "entrepot-quais": VISITE ? capteurIot("capteur_quais", "Capteur quais", 17.8, 3.35, -12.43, 0)
                             : capteurIot("capteur_quais", "Capteur quais", WHE, 2.9, WHZ - 1.5, Math.PI / 2),
  };
  function onde(from) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12),
      new THREE.MeshBasicMaterial({ color: 0x6ea8fe, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false }));
    m.position.copy(from); m.scale.setScalar(0.05); m.userData.t = 0;
    scene.add(m); waves.push(m);
  }
  ticks.push(dt => {
    for (let i = waves.length - 1; i >= 0; i--) {
      const w = waves[i]; w.userData.t += dt;
      const k = w.userData.t / 1.6;
      w.scale.setScalar(0.05 + k * 3.5); w.material.opacity = 0.22 * (1 - k) * (1 - k);
      if (k >= 1) { scene.remove(w); w.geometry.dispose(); w.material.dispose(); waves.splice(i, 1); }
    }
    for (const c of Object.values(capteurs)) c.ledMat.emissive.setHex(c.flash > 0 ? 0x33ff66 : 0x000000), c.flash = Math.max(0, (c.flash || 0) - dt);
  });
  function iot(etat) {
    for (const [nom, c] of Object.entries(capteurs)) {
      const d = etat?.capteurs.find(x => x.nom === nom);
      const lbl = equipments[c.id].label;
      lbl.innerHTML = `${lbl.innerHTML.split("<br>")[0]}<br><small>${d ? `${d.temperature?.toFixed(1)} °C · ${d.humidite} % · porte ${d.porte ? "ouverte" : "fermée"}${d.perime ? " · périmé" : ""}` : "pas d'uplink"}</small>`;
      if (d && c.fcnt !== null && d.fcnt !== c.fcnt) { onde(c.g.position); c.flash = 0.4; }
      if (d) c.fcnt = d.fcnt;
    }
  }

  return { update, select, scene, camera, renderer, add, std, M, equipments, iot, qualite,
           addTick: fn => ticks.push(fn), isStale: () => stale, getState: () => live };
}
