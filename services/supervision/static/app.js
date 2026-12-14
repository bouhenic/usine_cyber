// IHM de supervision : WebSocket, vue 2D, conduite, journal et courbes.
import { createScene } from "./scene3d.js";

const ROLE = location.pathname.startsWith("/consultation") ? "consultation" : "operateur";
const STALE_AFTER = 3; // s sans mesure fraîche -> données périmées
const $ = (s) => document.querySelector(s);

// Rôle, zone, mesures et échanges utiles au TP (FON-02)
const EQUIPEMENTS = {
  stockage: { nom: "Cuve de stockage S0 — matière première", zone: "40 · Production",
    mesures: m => `livrée par camion-citerne (raccord de dépotage) · gavage ${m.reel.vanne_entree ? "en cours" : "à l'arrêt"}`,
    modbus: "— (équipement amont non instrumenté dans cette tranche)", echanges: "Alimente la cuve A par la pompe de gavage quand V1 est ouverte" },
  cuve_a: { nom: "Cuve A — réservoir d'alimentation", zone: "40 · Production (procédé 10.77.40.20)",
    mesures: m => `niveau ${m.niveau_a.toFixed(1)} % · niveau bas ${m.niveau_bas_a ? "OUI" : "non"}`,
    modbus: "IR 0 (niveau, 0..1000) · DI 5 (niveau bas)", echanges: "E/S procédé → automate (F13), automate → supervision (F03)" },
  cuve_b: { nom: "Cuve B — cuve tampon", zone: "40 · Production (procédé 10.77.40.20)",
    mesures: m => `niveau ${m.niveau_b.toFixed(1)} % · consigne ${m.consigne_b.toFixed(1)} % · niveau haut ${m.niveau_haut_b ? "OUI" : "non"}`,
    modbus: "IR 1 (niveau) · HR 1 (consigne, 50..950) · DI 4 (niveau haut)", echanges: "F13, F03 ; consigne écrite par l'IHM (FC06)" },
  pompe: { nom: "Pompe P1 — transfert A → B", zone: "40 · Production",
    mesures: m => `demandée ${m.demande.pompe ? "marche" : "arrêt"} · réelle ${m.reel.pompe ? "marche" : "arrêt"} · débit ${m.debit.toFixed(1)} L/min`,
    modbus: "Coil 0 (demande) · DI 0 (état réel) · IR 3 (débit, 1/10 L/min)", echanges: "Commande FC05 en manuel ; interverrouillée si A bas ou B haut" },
  vanne_entree: { nom: "Vanne V1 — alimentation de A", zone: "40 · Production",
    mesures: m => `demandée ${m.demande.vanne_entree ? "ouverte" : "fermée"} · réelle ${m.reel.vanne_entree ? "ouverte" : "fermée"}`,
    modbus: "Coil 1 · DI 1", echanges: "Commande FC05 en manuel" },
  vanne_sortie: { nom: "Vanne V2 — sortie vers la remplisseuse", zone: "40 · Production",
    mesures: m => `demandée ${m.demande.vanne_sortie ? "ouverte" : "fermée"} · réelle ${m.reel.vanne_sortie ? "ouverte" : "fermée"}`,
    modbus: "Coil 2 · DI 2", echanges: "Commande FC05 en manuel" },
  convoyeur: { nom: "Ligne de conditionnement", zone: "40 · Production",
    mesures: m => `réelle ${m.reel.convoyeur ? "marche" : "arrêt"} · ${m.bouteilles} bouteilles · ${Math.floor(m.bouteilles / 6)} caisses · température ${m.temperature.toFixed(1)} °C`,
    modbus: "Coil 3 · DI 3 · IR 4-5 (UINT32, mot fort puis faible) · IR 2 (INT16, 1/10 °C)",
    echanges: "Palette de vides (quai de réception) → dépalettiseur → table d'accumulation → robot d'alimentation → remplissage (cuve B via V2) → bouchage → étiquetage → bras robotisé (mise en caisse de 6) → palette de 12 caisses → entrepôt. La ligne avance d'un pas à chaque bouteille comptée par l'automate. Un AGV range les palettes vidées en réserve (2 piles de 4)." },
  automate: { nom: "Automate virtuel", zone: "40 · Production — 10.77.40.10",
    mesures: m => `mode ${m.mode_texte} · état ${m.etat_cycle_texte} · alarmes 0b${m.alarmes_bits.toString(2).padStart(6, "0")}`,
    modbus: "Serveur Modbus TCP 502, Unit ID 1 · contrat §9", echanges: "F03 depuis la supervision 10.77.30.10 (seul client autorisé par le pare-feu) ; client F13 vers le procédé" },
  entrepot: { nom: "Entrepôt — stockage des palettes", zone: "Bâtiment ; capteurs en zone 50 · IoT",
    mesures: m => `${Math.floor(m.bouteilles / 72)} palette(s) reçue(s) · 72 bouteilles par palette`,
    modbus: "—", echanges: "Reçoit les palettes complètes. Ambiance surveillée par deux capteurs LoRaWAN (F05)" },
  capteur_stockage: { nom: "Capteur LoRaWAN — zone de stockage", zone: "50 · IoT (radio EU868)",
    mesures: () => iotTexte("entrepot-stockage"),
    modbus: "— · LoRaWAN 1.0.3 OTAA, classe A, FPort 10",
    echanges: "Uplink radio toutes les 30 s ➜ passerelle ➜ broker privé 10.77.50.11 (F07) ➜ ChirpStack 10.77.50.10 ➜ relais DMZ 10.77.20.20 (F05) ➜ supervision" },
  capteur_quais: { nom: "Capteur LoRaWAN — quais de chargement", zone: "50 · IoT (radio EU868)",
    mesures: () => iotTexte("entrepot-quais"),
    modbus: "— · LoRaWAN 1.0.3 OTAA, classe A, FPort 10",
    echanges: "Température, humidité et contact de porte de quai ; mêmes chemins que le capteur de stockage" },
  passerelle_lora: { nom: "Passerelle LoRaWAN gw-entrepot", zone: "50 · IoT (émulée en 10.77.50.20)",
    mesures: () => last?.iot ? `${last.iot.capteurs.length} capteur(s) entendu(s) · broker ${last.iot.connecte ? "joint" : "injoignable"}` : "chaîne LoRaWAN non activée",
    modbus: "— · Semtech UDP packet forwarder, UDP 1700",
    echanges: "PUSH_DATA (uplinks) et PULL_DATA vers le Gateway Bridge ; PULL_RESP (Join-Accept) en retour" },
};

let last = null;           // dernier message d'état
function iotTexte(nom) {
  const c = last?.iot?.capteurs.find(c => c.nom === nom);
  if (!c) return last?.iot ? "aucun uplink reçu" : "chaîne LoRaWAN non activée";
  return `${c.temperature?.toFixed(1)} °C · ${c.humidite} % HR · porte ${c.porte ? "ouverte" : "fermée"} · batterie ${c.batterie} % · FCnt ${c.fcnt} · RSSI ${c.rssi} dBm · reçu il y a ${Math.round(c.age)} s${c.perime ? " (périmé)" : ""}`;
}
let lastLocal = 0;         // heure locale de réception
let selected = "cuve_b";
let ws = null;
let seq = 0;
const pending = new Map(); // commandes en attente d'état réel
const history = [];

// --- Scène 3D -------------------------------------------------------------
const scene = createScene($("#view3d"), id => selectEq(id));

// --- Sélection d'équipement (souris en 3D/2D, clavier via la liste) --------
const sel = $("#eqSelect");
Object.entries(EQUIPEMENTS).forEach(([id, e]) => sel.add(new Option(e.nom, id)));
sel.addEventListener("change", () => selectEq(sel.value));
document.querySelectorAll("#syn [data-eq]").forEach(g => g.addEventListener("click", () => selectEq(g.dataset.eq)));

function selectEq(id) {
  selected = id;
  sel.value = id;
  scene.select(id);
  document.querySelectorAll("#syn [data-eq]").forEach(g => g.classList.toggle("sel", g.dataset.eq === id));
  renderInfo();
}

function renderInfo() {
  const e = EQUIPEMENTS[selected];
  const m = last?.mesures;
  $("#eqInfo").innerHTML = `<dl>
    <dt>Zone</dt><dd>${e.zone}</dd>
    <dt>Mesures</dt><dd>${m ? e.mesures(m) : "aucune mesure"}</dd>
    <dt>Modbus</dt><dd><code>${e.modbus}</code></dd>
    <dt>Échanges</dt><dd>${e.echanges}</dd></dl>`;
}

// --- Rôle ------------------------------------------------------------------
$("#role").textContent = `rôle : ${ROLE}`;
if (ROLE === "consultation") {
  $("#roHint").textContent = "(lecture seule — les commandes seront refusées par le serveur)";
}

// --- WebSocket ---------------------------------------------------------------
function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws/${ROLE}`);
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.type === "init") {
      history.splice(0, history.length, ...msg.historique);
      $("#events").innerHTML = "";
      msg.evenements.forEach(addEvent);
    } else if (msg.type === "etat") {
      onState(msg);
    } else if (msg.type === "acquittement") {
      onAck(msg);
    }
  };
  ws.onclose = () => setTimeout(connect, 2000);
}

function onState(msg) {
  last = msg;
  lastLocal = Date.now();
  const m = msg.mesures;
  if (m && msg.connecte && (!history.length || history.at(-1).ts !== m.ts)) {
    history.push({ ts: m.ts, niveau_a: m.niveau_a, niveau_b: m.niveau_b });
    if (history.length > 600) history.shift();
  }
  if (msg.dernier_evenement && msg.dernier_evenement.ts > (lastEventTs || 0)) addEvent(msg.dernier_evenement);
  renderIot(msg.iot);
  refresh();
}

function isStale() {
  if (!last || !last.mesures) return true;
  const localAge = (Date.now() - lastLocal) / 1000;
  return !last.connecte || (last.age ?? 99) > STALE_AFTER || localAge > STALE_AFTER;
}

function refresh() {
  const stale = isStale();
  const m = last?.mesures;
  const age = last ? (last.age ?? 0) + (Date.now() - lastLocal) / 1000 : null;

  const link = $("#link");
  if (!last || (Date.now() - lastLocal) > STALE_AFTER * 1000) {
    link.className = "badge badge-bad"; link.textContent = "● serveur injoignable";
  } else if (!last.connecte) {
    link.className = "badge badge-bad"; link.textContent = "● automate injoignable";
  } else {
    link.className = "badge badge-ok"; link.textContent = `● en ligne · mesure ${(last.age ?? 0).toFixed(1)} s`;
  }
  $("#stale").classList.toggle("hidden", !stale);
  $("#view3d").classList.toggle("is-stale", stale);
  document.body.classList.toggle("is-stale-2d", stale);
  $("#staleText").textContent = m ? `dernière mesure il y a ${age.toFixed(0)} s — l'affichage n'est plus le procédé en direct` : "aucune mesure reçue";

  scene.update(m, stale);
  if (!m) return;
  $("#mode").textContent = `mode : ${m.mode_texte}`;
  const cyc = $("#cycle");
  cyc.textContent = `état : ${m.etat_cycle_texte}`;
  cyc.className = "badge " + (m.etat_cycle >= 3 ? "badge-bad" : "");

  // Vue 2D
  const setLevel = (id, h, y0, pct) => { const r = $(id); const hh = h * pct / 100; r.setAttribute("height", hh); r.setAttribute("y", y0 - hh); };
  setLevel("#s-la", 108, 129, m.niveau_a);
  setLevel("#s-lb", 88, 129, m.niveau_b);
  $("#s-lb").style.fill = "var(--lb)";
  $("#s-sp").setAttribute("y1", 129 - 88 * m.consigne_b / 100);
  $("#s-sp").setAttribute("y2", 129 - 88 * m.consigne_b / 100);
  $("#t-la").textContent = `${m.niveau_a.toFixed(1)} %`;
  $("#t-lb").textContent = `${m.niveau_b.toFixed(1)} %`;
  $("#t-q").textContent = `${m.debit.toFixed(1)} L/min`;
  $("#t-bt").textContent = `${m.bouteilles} bouteilles`;
  const cls = eq => m.reel[eq] !== m.demande[eq] ? "moving" : m.reel[eq] ? "on" : "";
  const setCls = (sel, c, base) => { const el = $(sel); el.setAttribute("class", `${base} ${c}`); };
  setCls("#s-pump", cls("pompe"), "pumpc");
  ["#s-vin", "#s-vin2"].forEach(s => setCls(s, cls("vanne_entree"), "valve"));
  ["#s-vout", "#s-vout2"].forEach(s => setCls(s, cls("vanne_sortie"), "valve"));
  setCls("#s-conv", cls("convoyeur"), "conv");
  setCls("#p-feed", m.reel.vanne_entree ? "flow" : "", "pipe");
  setCls("#p-pump-out", m.reel.pompe && m.debit > 0 ? "flow" : "", "pipe");
  setCls("#p-pump-in", m.reel.pompe && m.debit > 0 ? "flow" : "", "pipe");
  setCls("#p-out", m.reel.vanne_sortie && m.reel.convoyeur ? "flow" : "", "pipe");

  // Boutons de conduite
  document.querySelectorAll(".btn.mode").forEach(b => b.setAttribute("aria-pressed", String(+b.dataset.mode === m.mode)));
  document.querySelectorAll(".btn.eq").forEach(b => {
    const eq = b.dataset.eq;
    b.classList.toggle("on", !!m.reel[eq] && m.reel[eq] === m.demande[eq]);
    b.classList.toggle("moving", m.reel[eq] !== m.demande[eq]);
    b.disabled = m.mode !== 2 || stale;
    b.title = m.mode !== 2 ? "Commandes manuelles disponibles en mode Manuel" : "";
  });
  if (document.activeElement !== $("#sp") && !spDirty) { $("#sp").value = m.consigne_b; $("#spv").value = `${m.consigne_b.toFixed(0)} %`; }

  // Alarmes (texte + gravité + heure, jamais la couleur seule)
  const ul = $("#alarms");
  ul.innerHTML = m.alarmes.length ? "" : '<li class="dim">aucune</li>';
  m.alarmes.forEach(a => {
    const li = document.createElement("li");
    li.className = `sev-${a.gravite}`;
    li.textContent = `[${a.gravite.toUpperCase()}] ${a.texte}`;
    ul.appendChild(li);
  });

  checkPending(m);
  renderInfo();
  drawChart(m);
}

// --- Commandes -----------------------------------------------------------
function send(action, payload, label, expected) {
  const id = ++seq;
  const li = document.createElement("li");
  $("#cmdlog").prepend(li);
  pending.set(id, { label, expected, li, since: null });
  setCmd(id, "envoye", "envoi…");
  if (!ws || ws.readyState !== 1) { setCmd(id, "erreur", "WebSocket fermé"); return; }
  ws.send(JSON.stringify({ type: "commande", id, action, ...payload }));
}

function setCmd(id, status, detail) {
  const c = pending.get(id);
  if (!c) return;
  const labels = { envoye: "ENVOYÉE", accepte: "ACQUITTÉE", confirme: "ÉTAT RÉEL CONFIRMÉ", refuse: "REFUSÉE", erreur: "ÉCHEC", "sans-effet": "SANS EFFET" };
  c.li.innerHTML = `<span class="t">${new Date().toLocaleTimeString("fr-FR")}</span>${c.label} → <span class="st-${status}">${labels[status]}</span> <span class="dim">${detail || ""}</span>`;
  c.status = status;
  if (["confirme", "refuse", "erreur", "sans-effet"].includes(status)) pending.delete(id);
}

function onAck(msg) {
  const c = pending.get(msg.id);
  if (!c) return;
  setCmd(msg.id, msg.statut, msg.detail);
  if (msg.statut === "accepte") { c.since = Date.now(); if (last?.mesures) checkPending(last.mesures); }
}

function checkPending(m) {
  for (const [id, c] of pending) {
    if (c.status !== "accepte") continue;
    if (c.expected(m)) setCmd(id, "confirme", "lu dans les retours d'état");
    else if (Date.now() - c.since > 6000) setCmd(id, "sans-effet", "l'état réel n'a pas suivi (mode, interverrouillage ou défaut)");
  }
}

document.querySelectorAll(".btn.mode").forEach(b => b.addEventListener("click", () => {
  const v = +b.dataset.mode;
  send("mode", { valeur: v }, `Mode ${b.textContent}`, m => m.mode === v);
}));
document.querySelectorAll(".btn.eq").forEach(b => b.addEventListener("click", () => {
  const eq = b.dataset.eq;
  const v = last?.mesures?.demande[eq] ? 0 : 1;
  send("equipement", { equipement: eq, valeur: v }, `${b.textContent.trim()} ${v ? "marche/ouverture" : "arrêt/fermeture"}`, m => m.reel[eq] === v);
}));
let spDirty = false;
$("#sp").addEventListener("input", e => { spDirty = true; $("#spv").value = `${e.target.value} %`; });
$("#spApply").addEventListener("click", () => {
  const v = +$("#sp").value;
  spDirty = false;
  send("consigne", { valeur: v }, `Consigne B ${v} %`, m => Math.abs(m.consigne_b - v) < 0.05);
});

// --- Journal ----------------------------------------------------------------
let lastEventTs = 0;
function addEvent(ev) {
  if (ev.ts <= lastEventTs) return;
  lastEventTs = ev.ts;
  const li = document.createElement("li");
  li.innerHTML = `<span class="t">${new Date(ev.ts * 1000).toLocaleTimeString("fr-FR")}</span><span class="sev-${ev.gravite}">[${ev.gravite}]</span> `;
  li.append(document.createTextNode(ev.texte));
  $("#events").prepend(li);
  while ($("#events").children.length > 100) $("#events").lastChild.remove();
}

// --- Courbes ---------------------------------------------------------------
function drawChart(m) {
  const cv = $("#chart"), g = cv.getContext("2d");
  const W = cv.width, H = cv.height, pad = 18;
  g.clearRect(0, 0, W, H);
  g.strokeStyle = "#243241"; g.fillStyle = "#7b8a99"; g.font = "10px monospace";
  [0, 50, 100].forEach(v => { const y = H - pad - (H - 2 * pad) * v / 100; g.beginPath(); g.moveTo(pad, y); g.lineTo(W - 4, y); g.stroke(); g.fillText(v, 0, y + 3); });
  if (history.length < 2) return;
  const t1 = history.at(-1).ts, t0 = t1 - 300;
  const X = t => pad + (W - pad - 4) * (t - t0) / 300, Y = v => H - pad - (H - 2 * pad) * v / 100;
  const line = (key, color) => {
    g.strokeStyle = color; g.lineWidth = 1.5; g.beginPath();
    history.filter(p => p.ts >= t0).forEach((p, i) => i ? g.lineTo(X(p.ts), Y(p[key])) : g.moveTo(X(p.ts), Y(p[key])));
    g.stroke();
  };
  line("niveau_a", "#4fc3f7");
  line("niveau_b", "#b388ff");
  g.setLineDash([4, 3]); g.strokeStyle = "#7b8a99"; g.beginPath(); g.moveTo(pad, Y(m.consigne_b)); g.lineTo(W - 4, Y(m.consigne_b)); g.stroke(); g.setLineDash([]);
  g.fillStyle = "#7b8a99"; g.fillText("-5 min", pad, H - 4); g.fillText("maintenant", W - 62, H - 4);
}

// --- Vue 2D seule (FON-03, poste sans accélération graphique) ----------------
$("#toggle3d").addEventListener("click", e => {
  const on = e.target.getAttribute("aria-pressed") !== "true";
  e.target.setAttribute("aria-pressed", String(on));
  e.target.textContent = on ? "Afficher la 3D" : "Vue 2D seule";
  document.querySelector(".layout").classList.toggle("only2d", on);
});

setInterval(refresh, 500);
selectEq(selected);
connect();

// Chaîne LoRaWAN : capteurs ➜ passerelle ➜ ChirpStack ➜ MQTT ➜ supervision
function renderIot(iot) {
  const card = $("#iotCard");
  card.hidden = !iot;
  if (!iot) return;
  scene.iot?.(iot);
  const fmt = (v, d = 0) => (v == null ? "—" : Number(v).toFixed(d));
  $("#iotRows").innerHTML = iot.capteurs.map(c => `<tr class="${c.perime ? "dim" : ""}" title="DevEUI ${c.dev_eui} · FCnt ${c.fcnt} · RSSI ${c.rssi} dBm · SNR ${c.snr} dB">
    <td>${c.lieu ?? c.nom}</td><td>${fmt(c.temperature, 1)}</td><td>${fmt(c.humidite)}</td>
    <td class="${c.porte ? "warn" : ""}">${c.porte == null ? "—" : c.porte ? "ouverte" : "fermée"}</td>
    <td>${fmt(c.batterie)}</td><td>${c.perime ? "⚠ " : ""}${Math.round(c.age)} s</td></tr>`).join("")
    || `<tr><td colspan="6" class="dim">aucun uplink reçu</td></tr>`;
  $("#iotInfo").innerHTML = `broker MQTT ${iot.broker} · <span class="${iot.connecte ? "ok" : "bad"}">${iot.connecte ? "abonné" : "déconnecté"}</span>`;
}
