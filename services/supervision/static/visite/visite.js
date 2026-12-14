// Visite à la première personne de l'usine virtuelle.
import * as THREE from "three";
import { PointerLockControls } from "three/addons/controls/PointerLockControls.js";
import { createScene, LAYOUT } from "../scene3d.js";
import { buildBatiment, roomAt, ROOMS } from "./batiment.js";
import { chargerManifeste, environnement, placerModeles, assetsPresents } from "./textures.js";

const $ = s => document.querySelector(s);
const EYE = 1.68, RADIUS = 0.3, WALK = 2.6, RUN = 5.0, REACH = 2.6;

const PROFILS = {
  visiteur:   { nom: "Visiteur", desc: "Hall uniquement", badge: { id: "VIS-001", technos: { "125k": "0A1B2C3D4E" } } },
  operateur:  { nom: "Opérateur", desc: "Atelier, salle de contrôle", badge: { id: "OPE-014", technos: { desfire: "04A3F2C1D9E280" } } },
  technicien: { nom: "Technicien", desc: "Atelier, local technique, entrepôt", badge: { id: "TEC-007", technos: { "125k": "1200345678" } } },
  magasinier: { nom: "Magasinier", desc: "Atelier, entrepôt", badge: { id: "MAG-003", technos: { "125k": "2E00F1A2B3" } } },
  enseignant: { nom: "Enseignant", desc: "Toutes les portes", badge: { id: "ENS-001", technos: { "125k": "7F00000001", desfire: "04FFEE0001AB80" } } },
};
const INFOS = {
  stockage: "Cuve de stockage S0 : liquide livré par camion-citerne (raccord de dépotage dans le mur), envoyé vers la cuve A par la pompe de gavage quand V1 est ouverte.",
  cuve_a: "Réservoir d'alimentation (1 000 L). Mesure : IR 0. Alimentée par la vanne V1.",
  cuve_b: "Cuve tampon (400 L), régulée sur la consigne HR 1. Mesure : IR 1.",
  pompe: "Pompe centrifuge P1, transfert A → B. Commande : coil 0, retour : DI 0, débit : IR 3.",
  vanne_entree: "Vanne automatique V1 (alimentation de A). Coil 1 / DI 1.",
  vanne_sortie: "Vanne automatique V2 (vers la remplisseuse). Coil 2 / DI 2.",
  convoyeur: "Ligne de conditionnement : réception des palettes de vides, dépalettiseur, table d'accumulation, robot d'alimentation, AGV vers la réserve de palettes vides, remplissage, bouchage, étiquetage, bras robotisé 6 axes de mise en caisse, robot portique de palettisation.",
  automate: "Armoire de l'automate 10.77.40.10 — serveur Modbus TCP 502.",
  entrepot: "Entrepôt : palettes filmées en attente d'expédition. Ambiance surveillée par deux capteurs LoRaWAN.",
  capteur_stockage: "Capteur LoRaWAN (classe A, OTAA) : température, humidité, contact de porte. Un uplink chiffré toutes les 30 s.",
  capteur_quais: "Capteur LoRaWAN des quais : même modèle, contact sur la porte de quai.",
  passerelle_lora: "Passerelle LoRaWAN gw-entrepot : relaie les trames radio vers ChirpStack (UDP 1700). Elle ne déchiffre rien.",
};

// --- Initialisation -----------------------------------------------------------------
await chargerManifeste();
let cctvOn = false;
const ui = createScene($("#vue"), () => {}, {
  visite: true,
  labelsVisibles: () => !cctvOn && ["atelier", "entrepot"].includes(roomAt(ui.camera.position.x, ui.camera.position.z)?.id),
});
const { scene, camera, renderer } = ui;
renderer.toneMappingExposure = 0.72;
camera.rotation.order = "YXZ";
const bat = buildBatiment(ui);
const envMode = await environnement(renderer, scene);
const places = await placerModeles(scene, {
  potted_plant_01: bat.plantes.map(p => [p.position.x, 0, p.position.z, Math.random() * 6]),
  Barrel_01: [[-14.8, 0, -11.6], [-14.1, 0, -11.8], [-14.5, 0, -10.9]],
  Barrel_02: [[20.3, 0, 5.2]],
  WetFloorSign_01: [[-18.8, 0, 2.5, 0.6]],
  Shelf_01: [[-5.5, 0, 9, Math.PI / 2]],
});
if (places.includes("potted_plant_01")) bat.plantes.forEach(p => { p.visible = false; });
$("#etatAssets").textContent = assetsPresents()
  ? `Textures CC0 chargées · éclairage ${envMode}.`
  : "Textures générées par le code (lancez scripts/telecharger_assets.py pour les textures CC0 Poly Haven).";

// Collisions des équipements de l'usine
const { X0, END_X, LX, XC, MAG_X, DISP_X } = LAYOUT;
const colliders = bat.colliders.concat([
  [-10.9, -1.8, -7.2, 1.8], [-3.9, -1.4, -1.1, 1.4], [-6.7, 1.1, -4.4, 2.1], [-1.3, -0.3, 1.7, 0.3],
  [X0 - 0.6, -0.75, END_X + 0.6, 0.75], [LX - 0.4, 0.6, LX + 0.4, 1.25], [X0 - 0.5, -2.9, X0 + 0.5, -0.3],
  [X0 - 1.25, -7.1, X0 + 1.25, -2.55], [X0 - 0.85, -12.5, X0 + 0.85, -6.8],   // dépalettiseur, réception
  [XC - 0.7, -0.5, MAG_X + 0.65, 0.5], [XC - 0.75, -2.8, XC + 0.75, -0.5],
  [XC - 1.65, -5.7, XC + 1.65, -1.6], [DISP_X - 1.3, -4.9, DISP_X + 1.3, -2.9], [XC - 0.8, -11.5, XC + 0.8, -7.2], [XC - 0.8, -6.0, XC + 0.8, -5.7],   // convoyeur à palettes, passage piéton entre les deux
  ...[XC - 2.6, XC - 5.2, XC + 2.6].map(x => [x - 1.2, -11.0, x + 1.2, -9.2]),
  [-2.9, 12.9, -1.5, 13.8], [-12.1, -0.1, -11.9, 0.1], [-13.7, -2.1, -13.5, -1.9], [-4.4, 0.3, -4.2, 0.5],
  [-15.4, -8.7, -11.8, -5.1], [-14.15, -4.75, -13.05, -3.85], [-16, -7.1, -15.3, -6.7],   // cuve S0, pompe de gavage, dépotage
  [END_X + 0.5, 0.5, END_X + 1.0, 1.0], [X0 + 0.6, -2.25, X0 + 1.1, -1.75],              // socles des bras robotisés
  [X0 + 1.1, -6.75, X0 + 2.8, -5.05], [3.9, -11.75, 7.75, -9.85], [6.3, -1.95, 6.9, -1.55], // aire AGV, réserve, borne
].map(([x0, z0, x1, z1]) => ({ x0, z0, x1, z1 })));

// Interactions possibles : bâtiment + équipements de l'usine
const interactables = bat.interactables.slice();
for (const [id, e] of Object.entries(ui.equipments)) {
  e.group.traverse(m => { if (m.isMesh && !m.userData.interact) { m.userData.interact = { type: "equipement", id }; interactables.push(m); } });
}

// --- Joueur -------------------------------------------------------------------------
const controls = new PointerLockControls(camera, renderer.domElement);
camera.position.set(bat.spawn.x, EYE, bat.spawn.z);
camera.rotation.set(0, bat.spawn.yaw, 0);
let profil = "operateur";
let mode = "accueil";          // accueil | jeu | pause | app | cctv
const keys = new Set();

const blocked = (x, z) => {
  for (const c of colliders) if (x > c.x0 - RADIUS && x < c.x1 + RADIUS && z > c.z0 - RADIUS && z < c.z1 + RADIUS) return true;
  for (const d of bat.doors) if (d.open < 0.9) { const b = d.box; if (x > b.x0 - RADIUS && x < b.x1 + RADIUS && z > b.z0 - RADIUS && z < b.z1 + RADIUS) return true; }
  return false;
};
const fwd = new THREE.Vector3(), right = new THREE.Vector3();
function move(dt) {
  camera.getWorldDirection(fwd); fwd.y = 0; fwd.normalize();
  right.crossVectors(fwd, camera.up).normalize();
  let f = 0, s = 0;
  if (keys.has("KeyW") || keys.has("ArrowUp")) f += 1;
  if (keys.has("KeyS") || keys.has("ArrowDown")) f -= 1;
  if (keys.has("KeyD") || keys.has("ArrowRight")) s += 1;
  if (keys.has("KeyA") || keys.has("ArrowLeft")) s -= 1;
  if (!f && !s) return;
  const v = (keys.has("ShiftLeft") || keys.has("ShiftRight") ? RUN : WALK) * dt / Math.hypot(f, s);
  const dx = (fwd.x * f + right.x * s) * v, dz = (fwd.z * f + right.z * s) * v;
  const p = camera.position;
  if (!blocked(p.x + dx, p.z)) p.x += dx;
  if (!blocked(p.x, p.z + dz)) p.z += dz;
}

// --- Messages -------------------------------------------------------------------------
let toastTimer = 0;
function toast(text, kind = "") {
  const t = $("#toast");
  t.textContent = text; t.className = `hud toast ${kind}`;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add("hidden"), 3500);
}
let audio = null;
function beep(ok) {
  try {
    audio = audio || new AudioContext();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = ok ? 1800 : 320; o.type = ok ? "sine" : "square";
    g.gain.value = 0.05; o.connect(g); g.connect(audio.destination);
    o.start(); o.stop(audio.currentTime + (ok ? 0.12 : 0.35));
  } catch { /* audio indisponible */ }
}

// --- Portes ---------------------------------------------------------------------------
function ouvrir(d) { d.target = 1; d.closeAt = performance.now() + 4500; }
async function badger(d) {
  const badge = PROFILS[profil].badge;
  try {
    const r = await fetch("/api/acces/badge", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lecteur: d.lecteur, technos: badge.technos, profil }) });
    const res = await r.json();
    const ok = res.decision === "accès";
    d.ledMat.color.setHex(ok ? 0x22c55e : 0xef4444);
    setTimeout(() => d.ledMat.color.setHex(0xd97706), 1500);
    beep(ok);
    if (ok) { ouvrir(d); toast(`Accès autorisé — ${d.nom}`, "ok"); }
    else toast(`Accès refusé — ${res.raison}`, "ko");
  } catch { toast("Centrale d'accès injoignable", "ko"); }
}
async function sortir(d) {
  fetch("/api/acces/sortie", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lecteur: d.lecteur }) }).catch(() => {});
  ouvrir(d);
}
function majPortes(dt) {
  const now = performance.now(), p = camera.position;
  for (const d of bat.doors) {
    const near = Math.hypot(p.x - (d.axis === "x" ? d.at : d.c), p.z - (d.axis === "x" ? d.c : d.at)) < 1.2;
    if (d.target === 1 && now > d.closeAt && !near) d.target = 0;
    d.open += Math.sign(d.target - d.open) * Math.min(Math.abs(d.target - d.open), dt * 1.6);
    const off = d.open * (d.w + 0.05);
    if (d.axis === "x") d.panel.position.x = d.at + off; else d.panel.position.z = d.at + off;
  }
}

// --- Écrans ---------------------------------------------------------------------------
const cfgEcrans = await (await fetch("/static/visite/ecrans.json", { cache: "no-store" })).json().catch(() => ({}));
const rts = bat.cctv.map(() => new THREE.WebGLRenderTarget(480, 270));
const canvases = [];
for (const s of bat.screens) {
  const cfg = s.cfg.ref ? { ...(cfgEcrans[s.cfg.ref] || { titre: s.cfg.ref, type: "url", url: "about:blank" }), ...s.cfg } : s.cfg;
  s.cfg = cfg;
  s.mesh.userData.interact = { type: "ecran", cfg };
  if (cfg.type === "cctv") {
    s.mesh.material = new THREE.MeshBasicMaterial({ map: rts[cfg.camera].texture, toneMapped: false });
    continue;
  }
  const c = document.createElement("canvas"); c.width = 512; c.height = Math.round(512 * s.h / s.w);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  s.mesh.material = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false });
  canvases.push({ c, tex, cfg });
}
function dessinerEcrans(m, journal) {
  for (const { c, tex, cfg } of canvases) {
    const g = c.getContext("2d"), W = c.width, H = c.height;
    g.fillStyle = "#0b1016"; g.fillRect(0, 0, W, H);
    g.fillStyle = "#18222e"; g.fillRect(0, 0, W, 34);
    g.fillStyle = "#4fc3f7"; g.font = "bold 18px monospace"; g.fillText(cfg.titre || "", 12, 23);
    g.font = "16px monospace"; g.fillStyle = "#d8e1ea";
    if (cfg.type === "affiche") {
      (cfg.lignes || []).forEach((l, i) => g.fillText(l, 14, 70 + i * 26));
    } else if (cfg.url === "/" || cfg.url === "/consultation") {
      if (!m) { g.fillStyle = "#e5534b"; g.fillText("Données périmées", 14, 70); }
      else {
        const bar = (y, label, v, col) => { g.fillStyle = "#7b8a99"; g.fillText(label, 14, y); g.fillStyle = "#243241"; g.fillRect(150, y - 14, 300, 16);
          g.fillStyle = col; g.fillRect(150, y - 14, 3 * v, 16); g.fillStyle = "#d8e1ea"; g.fillText(`${v.toFixed(1)} %`, 460, y); };
        bar(70, "Cuve A", m.niveau_a, "#4fc3f7"); bar(100, "Cuve B", m.niveau_b, "#b388ff");
        g.fillText(`Mode ${m.mode_texte} · ${m.debit.toFixed(1)} L/min`, 14, 140);
        g.fillText(`${m.bouteilles} bouteilles · ${m.temperature.toFixed(1)} °C`, 14, 166);
        g.fillStyle = m.alarmes.length ? "#e5534b" : "#4caf72";
        g.fillText(m.alarmes.length ? `⚠ ${m.alarmes[0].texte}` : "Aucune alarme", 14, 200);
      }
    } else if (cfg.url === "/acces") {
      (journal || []).slice(-8).reverse().forEach((e, i) => {
        g.fillStyle = e.decision === "refus" ? "#e5534b" : e.decision === "sortie" ? "#7b8a99" : "#4caf72";
        g.fillText(`${new Date(e.ts * 1000).toLocaleTimeString("fr-FR")} ${e.decision.padEnd(6)} ${(e.titulaire || "—").slice(0, 14)} ${e.porte.split("→")[1] || ""}`.slice(0, 52), 10, 62 + i * 24);
      });
    } else {
      g.fillStyle = "#7b8a99"; g.fillText(String(cfg.url || "").slice(0, 50), 14, 70);
      g.fillStyle = "#d8e1ea"; g.fillText("[E] ouvrir l'application", 14, 110);
      g.fillStyle = "#4caf72"; g.fillText("_", 14 + ((performance.now() / 500 | 0) % 2) * 0, 140);
    }
    tex.needsUpdate = true;
  }
}

function ouvrirApp(cfg) {
  if (cfg.type === "cctv") return ouvrirCctv(cfg.camera || 0);
  mode = "app";
  controls.unlock();
  $("#appTitre").textContent = cfg.titre || "Application";
  $("#appUrl").textContent = cfg.url;
  $("#appOnglet").href = cfg.url;
  $("#appFrame").src = cfg.url;
  $("#app").classList.remove("hidden");
}
function fermerApp() {
  $("#app").classList.add("hidden");
  $("#appFrame").src = "about:blank";
  mode = "jeu";
  controls.lock();
}

// --- Vidéosurveillance ------------------------------------------------------------------
let cctvIdx = 0, saved = null, rtTurn = 0;
function ouvrirCctv(i) {
  mode = "cctv"; cctvIdx = i; cctvOn = true;
  $("#viseur").classList.add("hidden");
  saved = { p: camera.position.clone(), q: camera.quaternion.clone(), fov: camera.fov };
  $("#cctvHud").classList.remove("hidden");
}
function fermerCctv() {
  camera.position.copy(saved.p); camera.quaternion.copy(saved.q); camera.fov = saved.fov; camera.updateProjectionMatrix();
  $("#cctvHud").classList.add("hidden");
  $("#viseur").classList.remove("hidden");
  cctvOn = false; saved = null;
  mode = "jeu";
}
const ecransCctv = bat.screens.filter(s => s.cfg.type === "cctv");
ui.addTick(() => {
  // une caméra de surveillance rendue par image, à tour de rôle
  const k = rtTurn++ % bat.cctv.length;
  // L'écran qui affiche cette caméra ne peut pas apparaître dans sa propre image (texture lue et écrite
  // à la fois : « Feedback loop formed between Framebuffer and active Texture ») : masqué le temps du rendu.
  const masques = ecransCctv.filter(s => s.cfg.camera === k && s.mesh.visible);
  masques.forEach(s => { s.mesh.visible = false; });
  const ombres = renderer.shadowMap.autoUpdate;
  renderer.shadowMap.autoUpdate = false;       // la carte d'ombres de la vue principale suffit
  renderer.setRenderTarget(rts[k]);
  renderer.render(scene, bat.cctv[k].camera);
  renderer.setRenderTarget(null);
  renderer.shadowMap.autoUpdate = ombres;
  masques.forEach(s => { s.mesh.visible = true; });
  if (mode === "cctv") {
    const c = bat.cctv[cctvIdx].camera;
    camera.position.copy(c.position); camera.quaternion.copy(c.quaternion);
    if (camera.fov !== c.fov) { camera.fov = c.fov; camera.updateProjectionMatrix(); }
    $("#cctvNom").textContent = bat.cctv[cctvIdx].nom;
    $("#cctvHeure").textContent = new Date().toLocaleString("fr-FR");
  }
});

// --- Visée et interaction ---------------------------------------------------------------
const ray = new THREE.Raycaster(); ray.far = REACH;
const center = new THREE.Vector2(0, 0);
let vise = null;
function viser() {
  ray.setFromCamera(center, camera);
  const hit = ray.intersectObjects(interactables, false)[0];
  vise = hit ? hit.object.userData.interact : null;
  const el = $("#indice");
  if (!vise || mode !== "jeu") { el.classList.add("hidden"); return; }
  const txt = {
    lecteur: d => `<kbd>E</kbd> badger — ${d.door.nom}`,
    sortie: d => `<kbd>E</kbd> bouton de sortie`,
    ecran: d => `<kbd>E</kbd> ${d.cfg.titre || "écran"}`,
    equipement: d => `<kbd>E</kbd> examiner — ${ui.equipments[d.id].label.textContent.split("·")[0]}`,
    info: () => `<kbd>E</kbd> examiner`,
  }[vise.type];
  el.innerHTML = txt ? txt(vise) : "";
  el.classList.toggle("hidden", !txt);
}
function interagir() {
  if (!vise) return;
  if (vise.type === "lecteur") badger(vise.door);
  else if (vise.type === "sortie") sortir(vise.door);
  else if (vise.type === "ecran" && vise.cfg.type !== "affiche") ouvrirApp(vise.cfg);
  else if (vise.type === "info") toast(vise.texte);
  else if (vise.type === "equipement") {
    const f = $("#fiche");
    f.innerHTML = `<h3>${ui.equipments[vise.id].label.textContent}</h3><div>${INFOS[vise.id] || ""}</div>`;
    f.classList.remove("hidden");
    clearTimeout(f._t); f._t = setTimeout(() => f.classList.add("hidden"), 7000);
  }
}

// --- Plan ------------------------------------------------------------------------------
const carte = $("#carte"), cg = carte.getContext("2d");
const MX = x => (x + 25) / 47 * carte.width, MZ = z => (15 - z) / 29 * carte.height;
function dessinerCarte() {
  cg.clearRect(0, 0, carte.width, carte.height);
  const ici = roomAt(camera.position.x, camera.position.z);
  for (const r of ROOMS.slice().reverse()) {
    cg.fillStyle = r === ici ? "#1d3446" : "#18222e";
    cg.fillRect(MX(r.x0), MZ(r.z1), MX(r.x1) - MX(r.x0), MZ(r.z0) - MZ(r.z1));
    cg.strokeStyle = "#3a4a5a"; cg.strokeRect(MX(r.x0), MZ(r.z1), MX(r.x1) - MX(r.x0), MZ(r.z0) - MZ(r.z1));
  }
  for (const d of bat.doors) {
    cg.fillStyle = d.open > 0.5 ? "#4caf72" : "#e5534b";
    cg.fillRect(MX(d.axis === "x" ? d.at : d.c) - 3, MZ(d.axis === "x" ? d.c : d.at) - 3, 6, 6);
  }
  const p = camera.position;
  camera.getWorldDirection(fwd);
  const a = Math.atan2(fwd.x, fwd.z);
  cg.save(); cg.translate(MX(p.x), MZ(p.z)); cg.rotate(-a + Math.PI);
  cg.fillStyle = "#4fc3f7"; cg.beginPath(); cg.moveTo(0, -7); cg.lineTo(5, 5); cg.lineTo(-5, 5); cg.closePath(); cg.fill();
  cg.restore();
}

// --- Données en direct -------------------------------------------------------------------
let last = null, lastLocal = 0, journal = [];
function stale() {
  return !last?.mesures || !last.connecte || (last.age ?? 99) > 3 || (Date.now() - lastLocal) > 3000;
}
function connect() {
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/consultation`);
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.type === "etat") { last = msg; lastLocal = Date.now(); ui.update(msg.mesures, stale()); ui.iot(msg.iot); }
  };
  ws.onclose = () => setTimeout(connect, 2000);
}
connect();
setInterval(async () => {
  ui.update(last?.mesures, stale());
  $("#perime").classList.toggle("hidden", !stale() || mode === "accueil");
  try { journal = (await (await fetch("/api/acces")).json()).journal; } catch { /* centrale injoignable */ }
  dessinerEcrans(stale() ? null : last.mesures, journal);
}, 1000);

// --- Boucle par image -------------------------------------------------------------------
let prev = performance.now();
ui.addTick(() => {
  const now = performance.now(), dt = Math.min(0.1, (now - prev) / 1000); prev = now;
  if (mode === "jeu") { move(dt); viser(); }
  majPortes(dt);
  const r = roomAt(camera.position.x, camera.position.z);
  $("#lieu").textContent = mode === "cctv" ? "Vidéosurveillance" : r ? r.nom : "—";
  dessinerCarte();
});

// --- Écran d'accueil, pause, clavier -------------------------------------------------------
const choix = $("#choixProfil");
for (const [id, p] of Object.entries(PROFILS)) {
  const b = document.createElement("button");
  b.setAttribute("role", "radio"); b.dataset.id = id;
  b.innerHTML = `<b>${p.nom}</b><small>${p.desc}</small><small>badge ${p.badge.id}</small>`;
  b.addEventListener("click", () => { profil = id; majChoix(); });
  choix.appendChild(b);
}
function majChoix() { choix.querySelectorAll("button").forEach(b => b.setAttribute("aria-checked", String(b.dataset.id === profil))); }
majChoix();
function demarrer() {
  $("#profil").innerHTML = `Profil <b>${PROFILS[profil].nom}</b> · badge ${PROFILS[profil].badge.id}`;
  controls.lock();
}
$("#entrer").addEventListener("click", demarrer);
$("#reprendre").addEventListener("click", () => controls.lock());
$("#appFermer").addEventListener("click", fermerApp);
controls.addEventListener("lock", () => {
  mode = "jeu";
  ["#accueil", "#pause"].forEach(s => $(s).classList.add("hidden"));
  ["#viseur", "#lieu", "#profil", "#carte"].forEach(s => $(s).classList.remove("hidden"));
});
controls.addEventListener("unlock", () => {
  keys.clear();
  if (mode === "app") return;
  if (mode === "cctv") fermerCtvSafe();
  mode = "pause";
  $("#pause").classList.remove("hidden");
  $("#indice").classList.add("hidden");
});
function fermerCtvSafe() { if (saved) fermerCctv(); }
document.addEventListener("keydown", e => {
  if (mode === "app" && e.code === "Escape") { fermerApp(); return; }
  if (mode === "cctv") {
    if (e.code === "ArrowRight") cctvIdx = (cctvIdx + 1) % bat.cctv.length;
    if (e.code === "ArrowLeft") cctvIdx = (cctvIdx + bat.cctv.length - 1) % bat.cctv.length;
    if (e.code === "KeyE") fermerCctv();
    return;
  }
  if (mode !== "jeu") return;
  keys.add(e.code);
  if (e.code === "KeyE") interagir();
});
document.addEventListener("keyup", e => keys.delete(e.code));
window.usineVisite = { blocked, ouvrirCctv, controls, camera, profil: () => profil, setProfil: p => { profil = p; majChoix(); }, interagir, viser: () => vise, bat, mode: () => mode };
