// Matériaux de la visite : textures CC0 de Poly Haven si elles ont été téléchargées
// (scripts/telecharger_assets.py), sinon textures générées par le code.
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const BASE = "/static/visite/assets/";
let manifest = { textures: {}, hdri: null, models: {} };
const texLoader = new THREE.TextureLoader();
const cache = new Map();

export async function chargerManifeste() {
  try {
    const r = await fetch(BASE + "manifest.json", { cache: "no-store" });
    if (r.ok) manifest = await r.json();
  } catch { /* pas d'assets : repli procédural */ }
  // Images chargées avant de construire le bâtiment : sinon chaque copie répétée (withRepeat) est
  // « à mettre à jour » sans image et three.js le signale à chaque image tant qu'elle n'est pas arrivée.
  await Promise.all(Object.values(manifest.textures || {}).flatMap(f =>
    Object.entries(f).map(([cle, chemin]) => precharger(chemin, cle === "diff"))));
  return manifest;
}
function precharger(path, srgb) {
  return texLoader.loadAsync(BASE + path).then(t => {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    cache.set(path, t);
  }).catch(() => { /* fichier absent : chargé (ou ignoré) à la demande */ });
}
export const assetsPresents = () => Object.keys(manifest.textures || {}).length > 0;

// --- Textures procédurales (repli) ---------------------------------------------
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function canvas(size, draw, seed = 7) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  draw(g, size, rng(seed));
  return c;
}
function speckle(g, n, r, colors, rand, maxR = 2) {
  for (let i = 0; i < n; i++) {
    g.fillStyle = colors[Math.floor(rand() * colors.length)];
    g.globalAlpha = 0.05 + rand() * 0.12;
    g.beginPath(); g.arc(rand() * r, rand() * r, 0.5 + rand() * maxR, 0, 7); g.fill();
  }
  g.globalAlpha = 1;
}
const GEN = {
  epoxy: (g, s, r) => { g.fillStyle = "#6f7a76"; g.fillRect(0, 0, s, s); speckle(g, 5000, s, ["#5d6864", "#838e8a", "#4f5955"], r, 3); },
  concrete: (g, s, r) => { g.fillStyle = "#8b8a86"; g.fillRect(0, 0, s, s); speckle(g, 7000, s, ["#6f6e6a", "#a19f9a", "#7c7a75"], r, 3);
    g.strokeStyle = "rgba(60,60,60,.35)"; g.lineWidth = 2; g.strokeRect(0, 0, s, s); },
  tiles: (g, s, r) => { g.fillStyle = "#b9b6ae"; g.fillRect(0, 0, s, s); speckle(g, 3000, s, ["#a7a49c", "#cdc9c0"], r);
    g.strokeStyle = "#8f8c85"; g.lineWidth = 3; for (let i = 0; i <= 4; i++) { g.beginPath(); g.moveTo(i * s / 4, 0); g.lineTo(i * s / 4, s); g.moveTo(0, i * s / 4); g.lineTo(s, i * s / 4); g.stroke(); } },
  tilesDark: (g, s, r) => { g.fillStyle = "#52575c"; g.fillRect(0, 0, s, s); speckle(g, 3000, s, ["#474b50", "#5e6369"], r);
    g.strokeStyle = "#3d4145"; g.lineWidth = 3; for (let i = 0; i <= 4; i++) { g.beginPath(); g.moveTo(i * s / 4, 0); g.lineTo(i * s / 4, s); g.moveTo(0, i * s / 4); g.lineTo(s, i * s / 4); g.stroke(); } },
  blocks: (g, s, r) => { g.fillStyle = "#9a9993"; g.fillRect(0, 0, s, s); speckle(g, 4000, s, ["#87867f", "#acaba5"], r);
    g.strokeStyle = "#76756f"; g.lineWidth = 4; const h = s / 4;
    for (let row = 0; row < 4; row++) { g.beginPath(); g.moveTo(0, row * h); g.lineTo(s, row * h); g.stroke();
      const off = row % 2 ? s / 4 : 0; for (let x = off; x <= s; x += s / 2) { g.beginPath(); g.moveTo(x, row * h); g.lineTo(x, row * h + h); g.stroke(); } } },
  corrugated: (g, s) => { for (let x = 0; x < s; x++) { const v = 150 + 40 * Math.sin(x / s * Math.PI * 2 * 8); g.fillStyle = `rgb(${v - 10},${v},${v + 8})`; g.fillRect(x, 0, 1, s); } },
  plaster: (g, s, r) => { g.fillStyle = "#d9d4c8"; g.fillRect(0, 0, s, s); speckle(g, 6000, s, ["#cfc9bc", "#e4dfd4"], r, 2); },
  ceiling: (g, s, r) => { g.fillStyle = "#e6e6e2"; g.fillRect(0, 0, s, s); speckle(g, 2500, s, ["#d4d4cf"], r, 1.2);
    g.strokeStyle = "#b9b9b4"; g.lineWidth = 3; g.strokeRect(0, 0, s, s); },
  asphalt: (g, s, r) => { g.fillStyle = "#3b3d40"; g.fillRect(0, 0, s, s); speckle(g, 8000, s, ["#2f3134", "#4a4c50", "#55575b"], r, 1.5); },
};

// Type de surface -> texture Poly Haven, repli procédural, taille couverte par une répétition (m).
// teinte : couleur de la texture repeinte (relief et usure conservés, contraste réduit) ; rugosite : facteur.
const KINDS = {
  sol_atelier:  { ph: "concrete_floor_painted", gen: "epoxy", size: 4, teinte: { couleur: "#7c8689", contraste: 0.3 }, rugosite: 0.62 },
  sol_entrepot: { ph: "concrete_floor_02", gen: "concrete", size: 3 },
  sol_hall:     { ph: "granite_tile", gen: "tiles", size: 2 },
  sol_bureau:   { ph: "floor_tiles_06", gen: "tiles", size: 2 },
  sol_technique:{ ph: "anti_skid_tiles", gen: "tilesDark", size: 1.5 },
  exterieur:    { ph: "asphalt_02", gen: "asphalt", size: 4 },
  mur_bas:      { ph: "concrete_block_wall", gen: "blocks", size: 2.4, teinte: { couleur: "#b3b7b6", contraste: 0.45 } },
  mur_bardage:  { ph: "corrugated_iron_02", gen: "corrugated", size: 2.5 },
  mur_bureau:   { ph: "beige_wall_001", gen: "plaster", size: 2.5 },
  plafond:      { ph: null, gen: "ceiling", size: 1.2 },
};

function procTex(kind) {
  const key = "proc:" + kind;
  if (!cache.has(key)) {
    const t = new THREE.CanvasTexture(canvas(512, GEN[kind]));
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    cache.set(key, t);
  }
  return cache.get(key);
}
function fileTex(path, srgb) {
  if (!cache.has(path)) {
    const t = texLoader.load(BASE + path);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    cache.set(path, t);
  }
  return cache.get(path);
}
// Copie « repeinte » d'une texture couleur : sol époxy gris, parpaings peints en gris clair.
// Chaque pixel prend la couleur cible, modulée par l'écart de luminance à la moyenne (× contraste).
function repeint(path, { couleur, contraste }) {
  const key = `repeint:${path}:${couleur}:${contraste}`;
  if (!cache.has(key)) {
    const img = fileTex(path, true).image;
    if (!img || !img.width) return null;                 // pas encore chargée : texture d'origine
    const c = document.createElement("canvas");
    c.width = img.width; c.height = img.height;
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height), p = d.data, n = p.length / 4;
    let moy = 0;
    for (let i = 0; i < p.length; i += 4) moy += 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2];
    moy = Math.max(1, moy / n);
    const cible = new THREE.Color(couleur), [r, v, b] = [cible.r, cible.g, cible.b].map(x => x * 255);   // composantes sRGB
    for (let i = 0; i < p.length; i += 4) {
      const f = 1 + ((0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2]) - moy) / moy * contraste;
      p[i] = r * f; p[i + 1] = v * f; p[i + 2] = b * f;
    }
    g.putImageData(d, 0, 0);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    cache.set(key, t);
  }
  return cache.get(key);
}
function withRepeat(t, rx, ry) {
  const c = t.clone();
  c.repeat.set(rx, ry);
  c.needsUpdate = true;
  return c;
}

// Matériau d'une surface de w x h mètres
export function surface(kind, w = 1, h = 1, extra = {}) {
  const k = KINDS[kind];
  const rx = w / k.size, ry = h / k.size;
  const files = k.ph && manifest.textures?.[k.ph];
  if (files?.diff) {
    const couleur = (k.teinte && repeint(files.diff, k.teinte)) || fileTex(files.diff, true);
    return new THREE.MeshStandardMaterial({
      map: withRepeat(couleur, rx, ry),
      normalMap: files.nor_gl ? withRepeat(fileTex(files.nor_gl, false), rx, ry) : null,
      roughnessMap: files.rough ? withRepeat(fileTex(files.rough, false), rx, ry) : null,
      roughness: k.rugosite ?? 1, metalness: kind === "mur_bardage" ? 0.4 : 0, ...extra,
    });
  }
  return new THREE.MeshStandardMaterial({ map: withRepeat(procTex(k.gen), rx, ry), roughness: kind.startsWith("sol") ? 0.7 : 0.85,
    metalness: kind === "mur_bardage" ? 0.35 : 0, ...extra });
}

// Éclairage d'environnement : HDRI Poly Haven si présent, sinon environnement de pièce procédural
export async function environnement(renderer, scene) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  if (manifest.hdri) {
    try {
      const hdr = await new HDRLoader().loadAsync(BASE + manifest.hdri);
      scene.environment = pmrem.fromEquirectangular(hdr).texture;
      scene.environmentIntensity = 0.45;
      hdr.dispose();
      return "hdri";
    } catch { /* repli */ }
  }
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.35;
  return "procédural";
}

// Modèles glTF optionnels : place des copies aux positions demandées, ignore les absents
const gltfLoader = new GLTFLoader();
export async function placerModeles(scene, placements) {
  const places = [];
  for (const [id, poses] of Object.entries(placements)) {
    const path = manifest.models?.[id];
    if (!path) continue;
    try {
      const gltf = await gltfLoader.loadAsync(BASE + path);
      for (const p of poses) {
        const o = gltf.scene.clone(true);
        o.position.set(p[0], p[1] ?? 0, p[2]);
        o.rotation.y = p[3] ?? 0;
        if (p[4]) o.scale.setScalar(p[4]);
        o.traverse(m => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } });
        scene.add(o);
      }
      places.push(id);
    } catch { /* modèle illisible : ignoré */ }
  }
  return places;
}
