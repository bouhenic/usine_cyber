// Console d'administration du pare-feu PF-USINE
"use strict";
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clone = o => JSON.parse(JSON.stringify(o));
const fmtDate = ts => ts ? new Date(ts * 1000).toLocaleString("fr-FR") : "—";
const fmtNb = n => (n ?? 0).toLocaleString("fr-FR");

const S = { moi: null, page: "tableau", pol: null, etat: null, surligne: null, ongletObjets: "hotes", minuterie: null };

async function api(methode, chemin, corps) {
  const opts = { method: methode, headers: { "X-Console": "1" }, credentials: "same-origin" };
  if (corps !== undefined) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(corps); }
  const r = await fetch(chemin, opts);
  if (r.status === 401 && chemin !== "/api/connexion") { afficherConnexion(); throw new Error("session expirée"); }
  const t = r.headers.get("Content-Type") || "";
  const d = t.includes("json") ? await r.json() : await r.text();
  if (!r.ok) throw new Error(d.erreur || d || r.statusText);
  return d;
}
function toast(msg, erreur = false) {
  const t = $("#toast"); t.textContent = msg; t.className = "toast" + (erreur ? " erreur" : ""); t.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => (t.hidden = true), erreur ? 7000 : 3500);
}
const peut = n => S.moi && S.moi.niveau >= n;

// ---------------------------------------------------------------- connexion
function afficherConnexion() { $("#appli").hidden = true; $("#connexion").hidden = false; }
$("#formConnexion").addEventListener("submit", async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    await api("POST", "/api/connexion", { compte: f.get("compte"), mdp: f.get("mdp") });
    e.target.reset(); $("#erreurConnexion").textContent = ""; demarrer();
  } catch (err) { $("#erreurConnexion").textContent = err.message; }
});
$("#btnDeconnexion").onclick = async () => { await api("POST", "/api/deconnexion").catch(() => {}); afficherConnexion(); };

async function demarrer() {
  try { S.moi = await api("GET", "/api/moi"); } catch { return afficherConnexion(); }
  $("#connexion").hidden = true; $("#appli").hidden = false;
  $("#utilisateur").textContent = `${S.moi.compte} (${S.moi.role})`;
  await rafraichir(); aller(S.page);
}
async function rafraichir() {
  [S.etat, S.pol] = await Promise.all([api("GET", "/api/etat"), api("GET", "/api/politique")]);
  const p = S.etat.profil;
  $("#badgeProfil").className = `badge badge-${p}`;
  $("#badgeProfil").textContent = `Profil ${p === "protege" ? "protégé" : "PERMISSIF"}`;
  $("#badgeBrouillon").hidden = !S.pol.brouillon;
}
$$(".menu a").forEach(a => (a.onclick = () => aller(a.dataset.page)));
function aller(page) {
  S.page = page; clearInterval(S.minuterie);
  $$(".menu a").forEach(a => a.classList.toggle("actif", a.dataset.page === page));
  ({ tableau, journal, filtrage, objets, nat, profils, tester, nft, historique }[page])();
}
const travail = () => S.pol.brouillon || S.pol.vigueur;     // ce que l'on édite

// ---------------------------------------------------------------- tableau de bord
async function tableau() {
  await rafraichir();
  const e = S.etat, c = e.compteurs;
  const passes = Object.entries(c).filter(([k]) => !k.startsWith("REFUS") && !k.startsWith("SYS") && !k.startsWith("R0"))
    .reduce((a, [, v]) => a + v.paquets, 0);
  $("#contenu").innerHTML = `
    <h1>Tableau de bord</h1>
    <p class="aide">État du pare-feu central : six zones, une interface par zone, adresse .1 de chacune.</p>
    <div class="kpi">
      <div class="carte"><div class="kpi-val">${e.profil === "protege" ? "Protégé" : "Permissif"}</div><div class="kpi-lib">profil actif</div></div>
      <div class="carte"><div class="kpi-val">${fmtNb(passes)}</div><div class="kpi-lib">nouvelles connexions autorisées par la politique</div></div>
      <div class="carte"><div class="kpi-val">${fmtNb(e.refus_total)}</div><div class="kpi-lib">refus journalisés (récents)</div></div>
      <div class="carte"><div class="kpi-val" style="font-size:14px">${fmtDate(e.applique_le)}</div><div class="kpi-lib">dernière application · ${esc(e.applique_par || "—")}</div></div>
    </div>
    <div class="grille">
      <div class="carte"><h2>Interfaces</h2>
        <table class="t"><tr><th>Interface</th><th>Zone</th><th>Adresses</th><th>État</th></tr>
        ${e.interfaces.map(i => `<tr><td class="mono">${esc(i.nom)}</td><td>${i.zone ? esc(i.zone + " · " + i.libelle) : esc(i.libelle)}</td>
          <td class="mono">${i.adresses.map(esc).join("<br>")}</td><td>${i.etat === "UP" ? '<span class="action passer">● actif</span>' : esc(i.etat)}</td></tr>`).join("")}
        </table></div>
      <div class="carte"><h2>Refus les plus fréquents</h2>
        ${e.top_refus.length ? `<table class="t"><tr><th>Source</th><th>Destination</th><th>Port</th><th>Catégorie</th><th class="num">Nb</th></tr>
        ${e.top_refus.map(r => `<tr><td class="mono">${esc(r.src)}</td><td class="mono">${esc(r.dst)}</td><td class="mono">${esc(r.proto)}/${esc(r.dpt || "-")}</td>
          <td>${esc(r.type.replace("PF REFUS ", ""))}</td><td class="num">${r.n}</td></tr>`).join("")}</table>`
        : '<div class="vide">Aucun refus enregistré.</div>'}
        <p class="petit">Détail et filtres dans <a data-aller="journal">Journaux</a>.</p></div>
    </div>`;
  S.minuterie = setInterval(() => S.page === "tableau" && tableau(), 10000);
}

// ---------------------------------------------------------------- filtrage
function puces(noms, objets) {
  if (!noms.length) return '<span class="puce any">Any</span>';
  const genre = n => objets.reseaux.some(o => o.nom === n) ? "reseau" : objets.groupes.some(o => o.nom === n) ? "groupe" : "";
  return noms.map(n => `<span class="puce ${genre(n)}" title="${esc(infoObjet(n, objets))}">${esc(n)}</span>`).join("");
}
function infoObjet(n, o) {
  const h = o.hotes.find(x => x.nom === n); if (h) return `${h.ip} — ${h.commentaire}`;
  const r = o.reseaux.find(x => x.nom === n); if (r) return `${r.cidr} — ${r.commentaire}`;
  const g = o.groupes.find(x => x.nom === n); if (g) return `groupe : ${g.membres.join(", ")}`;
  const s = o.services.find(x => x.nom === n); if (s) return `${s.proto}/${s.ports} — ${s.commentaire}`;
  return "";
}
const ACTIONS = { passer: "✔ Passer", bloquer: "✖ Bloquer", rejeter: "↩ Rejeter" };

async function filtrage() {
  await rafraichir();
  const pol = travail(), o = pol.objets, c = S.pol.compteurs, profil = S.pol.profil, ed = peut(2);
  const sys = id => `<tr class="systeme"><td></td><td><span class="interrupteur on verrou"></span></td><td class="mono">${id}</td><td>—</td>
    <td colspan="4">${esc(S.pol.systeme[id] || "")}</td><td>${id.startsWith("REFUS") ? "oui" : ""}</td>
    <td class="num">${fmtNb(c[id]?.paquets)}</td><td>🔒 règle système</td></tr>`;
  $("#contenu").innerHTML = `
    <h1>Politique de filtrage</h1>
    <p class="aide">Les règles sont évaluées de haut en bas ; la première qui correspond décide. Les règles système (grisées)
      encadrent la politique et ne se modifient pas. Une règle limitée à un profil n'est chargée que dans ce profil.
      Les flux internes à une zone ne traversent pas le pare-feu.</p>
    ${S.pol.brouillon ? `<div class="bandeau">✎ <b>Brouillon en cours</b> — les modifications ne sont pas encore appliquées au pare-feu.
      ${ed ? `<span class="espace"></span><button class="btn" id="bVerif">Vérifier</button><button class="btn btn-danger" id="bAbandon">Abandonner</button>
      <button class="btn btn-primaire" id="bAppliquer">Appliquer…</button>` : ""}</div>` : ""}
    <div class="outils">
      ${ed ? '<button class="btn btn-primaire" id="bAjout">＋ Nouvelle règle</button>' : ""}
      <span class="espace"></span>
      <span class="petit">Profil actif : <b>${profil}</b> · compteurs = nouvelles connexions depuis la dernière application</span>
    </div>
    <table class="t" id="tRegles">
      <tr><th></th><th>État</th><th>ID</th><th>Profil</th><th>Source</th><th>Destination</th><th>Service</th><th>Action</th><th>Journal</th><th class="num" title="Nouvelles connexions comptées depuis la dernière application (les paquets suivants passent par le suivi d'état)">Connexions</th><th>Commentaire</th></tr>
      <tr class="sep"><td colspan="11">Règles système d'entrée</td></tr>
      ${["SYS-ETAT", "SYS-INVALIDE", "SYS-USURP", "SYS-REGIE"].map(sys).join("")}
      <tr class="sep"><td colspan="11">Politique (${pol.regles.length} règles)</td></tr>
      ${pol.regles.map((r, i) => {
        const chargee = r.actif && (r.profil === "tous" || r.profil === profil);
        return `<tr class="${chargee ? "" : "inactive"} ${S.surligne === r.id ? "surligne" : ""}" data-i="${i}">
          <td style="white-space:nowrap">${ed ? `<button class="btn-icone" data-haut="${i}" title="Monter">▲</button><button class="btn-icone" data-bas="${i}" title="Descendre">▼</button>` : i + 1}</td>
          <td><span class="interrupteur ${r.actif ? "on" : ""} ${ed ? "" : "verrou"}" data-bascule="${i}" title="Activer / désactiver"></span></td>
          <td class="mono"><b>${esc(r.id)}</b></td>
          <td>${r.profil === "tous" ? "tous" : `<span class="badge badge-${r.profil}">${esc(r.profil)}</span>`}</td>
          <td>${puces(r.source, o)}</td><td>${puces(r.destination, o)}</td>
          <td>${r.service.length ? r.service.map(s => `<span class="puce service" title="${esc(infoObjet(s, o))}">${esc(s)}</span>`).join("") : '<span class="puce any">Any</span>'}</td>
          <td class="action ${r.action}">${ACTIONS[r.action]}</td><td>${r.journal ? "oui" : ""}</td>
          <td class="num">${fmtNb(c[r.id]?.paquets)}</td>
          <td>${esc(r.commentaire)} ${ed ? `<span style="white-space:nowrap"><button class="btn-icone" data-edit="${i}" title="Modifier">✎</button><button class="btn-icone" data-dup="${i}" title="Dupliquer">⧉</button><button class="btn-icone" data-suppr="${i}" title="Supprimer">🗑</button></span>` : ""}</td>
        </tr>`; }).join("")}
      <tr class="sep"><td colspan="11">Refus finaux (tout ce qui n'a pas été autorisé)</td></tr>
      ${["REFUS-ITOT", "REFUS-DMZOT", "REFUS-SORTIE", "REFUS-GESTION", "REFUS-INTERZONE"].map(sys).join("")}
    </table>`;
  if (!ed) return;
  $("#bAjout").onclick = () => editerRegle(null);
  $$("[data-edit]").forEach(b => (b.onclick = () => editerRegle(+b.dataset.edit)));
  $$("[data-dup]").forEach(b => (b.onclick = () => {
    const p = clone(pol), r = clone(p.regles[+b.dataset.dup]); r.id = idLibre(p, r.id); p.regles.splice(+b.dataset.dup + 1, 0, r); enregistrer(p);
  }));
  $$("[data-suppr]").forEach(b => (b.onclick = () => {
    const p = clone(pol), r = p.regles[+b.dataset.suppr];
    if (confirm(`Supprimer la règle ${r.id} du brouillon ?`)) { p.regles.splice(+b.dataset.suppr, 1); enregistrer(p); }
  }));
  $$("[data-bascule]").forEach(b => (b.onclick = () => { const p = clone(pol); p.regles[+b.dataset.bascule].actif ^= true; enregistrer(p); }));
  $$("[data-haut]").forEach(b => (b.onclick = () => deplacer(pol, +b.dataset.haut, -1)));
  $$("[data-bas]").forEach(b => (b.onclick = () => deplacer(pol, +b.dataset.bas, 1)));
  if (S.pol.brouillon) {
    $("#bVerif").onclick = async () => { try { toast((await api("POST", "/api/brouillon/verifier")).message); } catch (e) { toast(e.message, true); } };
    $("#bAbandon").onclick = async () => { if (confirm("Abandonner toutes les modifications du brouillon ?")) { await api("POST", "/api/brouillon/annuler"); filtrage(); } };
    $("#bAppliquer").onclick = appliquerBrouillon;
  }
}
function idLibre(p, base) { let i = 2; while (p.regles.some(r => r.id === `${base}_${i}`.slice(0, 12))) i++; return `${base}_${i}`.slice(0, 12); }
function deplacer(pol, i, d) {
  const j = i + d; if (j < 0 || j >= pol.regles.length) return;
  const p = clone(pol); [p.regles[i], p.regles[j]] = [p.regles[j], p.regles[i]]; enregistrer(p);
}
async function enregistrer(p) {
  try { await api("PUT", "/api/brouillon", p); await rafraichir(); aller(S.page); return true; }
  catch (e) { toast(e.message, true); return false; }
}
function appliquerBrouillon() {
  modale("Appliquer la politique", `
    <p>La politique du brouillon va être générée en nftables, vérifiée, puis chargée d'un bloc dans le pare-feu.
    Une version est enregistrée dans l'historique.</p>
    <label>Commentaire de version <input id="mCom" maxlength="120" placeholder="ex. TP 5 : ajout de la règle F14"></label>`,
    async () => {
      try { const r = await api("POST", "/api/appliquer", { commentaire: $("#mCom").value }); toast(`Politique appliquée (version ${r.version}).`); fermer(); aller(S.page); }
      catch (e) { toast(e.message, true); }
    }, "Appliquer");
}

function selecteur(id, choisis, groupes) {
  return `<div class="selecteur" id="${id}"><div class="choisis"></div><div class="liste">
    ${groupes.map(([titre, items]) => items.length ? `<div class="petit" style="margin:4px 0 2px">${titre}</div>` +
      items.map(n => `<label title="${esc(n[1])}"><input type="checkbox" value="${esc(n[0])}" ${choisis.includes(n[0]) ? "checked" : ""}> ${esc(n[0])}</label>`).join("") : "").join("")}
  </div></div>`;
}
function valeursSelecteur(id) { return $$(`#${id} input:checked`).map(i => i.value); }
function majChoisis(id) {
  const v = valeursSelecteur(id);
  $(`#${id} .choisis`).innerHTML = v.length ? v.map(n => `<span class="puce">${esc(n)}</span>`).join("") : '<span class="puce any">Any (aucune sélection)</span>';
}

function editerRegle(i) {
  const pol = travail(), o = pol.objets;
  const r = i === null ? { id: "", actif: true, profil: "tous", source: [], destination: [], service: [], action: "passer", journal: false, commentaire: "" } : clone(pol.regles[i]);
  const adr = [["Hôtes", o.hotes.map(h => [h.nom, h.ip])], ["Réseaux", o.reseaux.map(x => [x.nom, x.cidr])], ["Groupes", o.groupes.map(g => [g.nom, g.membres.join(", ")])]];
  modale(i === null ? "Nouvelle règle" : `Modifier la règle ${r.id}`, `
    <div class="ligne-form">
      <label>Identifiant <input id="mId" value="${esc(r.id)}" maxlength="12" placeholder="ex. F14"></label>
      <label>Profil <select id="mProfil">${["tous", "protege", "permissif"].map(p => `<option ${r.profil === p ? "selected" : ""}>${p}</option>`).join("")}</select></label>
      <label>Position <select id="mPos">${i === null ? `<option value="fin">en fin de politique</option><option value="debut">en tête</option>` : `<option value="garder">inchangée</option>`}</select></label>
    </div>
    <label>Commentaire <input id="mCom" value="${esc(r.commentaire)}" maxlength="80"></label>
    <label>Source ${selecteur("mSrc", r.source, adr)}</label>
    <label>Destination ${selecteur("mDst", r.destination, adr)}</label>
    <label>Service ${selecteur("mSvc", r.service, [["Services", o.services.map(s => [s.nom, `${s.proto}/${s.ports}`])]])}</label>
    <div class="ligne-form">
      <div><div class="petit">Action</div><div class="radios">${Object.entries(ACTIONS).map(([k, v]) =>
        `<label><input type="radio" name="mAct" value="${k}" ${r.action === k ? "checked" : ""}> <span class="action ${k}">${v}</span></label>`).join("")}</div></div>
      <div><div class="petit">Options</div><div class="cases">
        <label><input type="checkbox" id="mActif" ${r.actif ? "checked" : ""}> active</label>
        <label><input type="checkbox" id="mJournal" ${r.journal ? "checked" : ""}> journaliser</label></div></div>
    </div>`,
    async () => {
      const p = clone(pol);
      const n = { id: $("#mId").value.trim(), actif: $("#mActif").checked, profil: $("#mProfil").value, commentaire: $("#mCom").value,
        source: valeursSelecteur("mSrc"), destination: valeursSelecteur("mDst"), service: valeursSelecteur("mSvc"),
        action: $("input[name=mAct]:checked").value, journal: $("#mJournal").checked };
      if (i === null) $("#mPos").value === "debut" ? p.regles.unshift(n) : p.regles.push(n); else p.regles[i] = n;
      if (await enregistrer(p)) { fermer(); toast(`Règle ${n.id} enregistrée dans le brouillon.`); }
    });
  ["mSrc", "mDst", "mSvc"].forEach(id => { majChoisis(id); $(`#${id}`).addEventListener("change", () => majChoisis(id)); });
}

// ---------------------------------------------------------------- objets
const GENRES = {
  hotes: { titre: "Hôtes", champs: [["nom", "Nom"], ["ip", "Adresse IPv4"], ["commentaire", "Commentaire"]] },
  reseaux: { titre: "Réseaux", champs: [["nom", "Nom"], ["cidr", "Réseau (CIDR)"], ["commentaire", "Commentaire"]] },
  groupes: { titre: "Groupes", champs: [["nom", "Nom"], ["membres", "Membres"], ["commentaire", "Commentaire"]] },
  services: { titre: "Services", champs: [["nom", "Nom"], ["proto", "Protocole"], ["ports", "Ports"], ["commentaire", "Commentaire"]] },
};
function utilisations(pol, nom) {
  return pol.regles.filter(r => [...r.source, ...r.destination, ...r.service].includes(nom)).map(r => r.id)
    .concat(pol.objets.groupes.filter(g => g.membres.includes(nom)).map(g => "groupe " + g.nom));
}
async function objets() {
  await rafraichir();
  const pol = travail(), g = S.ongletObjets, ed = peut(2), def = GENRES[g];
  $("#contenu").innerHTML = `
    <h1>Objets réseau</h1>
    <p class="aide">Les règles désignent des objets nommés plutôt que des adresses : changer l'adresse d'un hôte met à jour
      toutes les règles qui l'utilisent. Un objet utilisé ne peut pas être supprimé.</p>
    ${S.pol.brouillon ? '<div class="bandeau">✎ Brouillon en cours : appliquez-le depuis <a data-aller="filtrage">Filtrage</a>.</div>' : ""}
    <div class="onglets">${Object.entries(GENRES).map(([k, v]) => `<a data-onglet="${k}" class="${k === g ? "actif" : ""}">${v.titre} (${pol.objets[k].length})</a>`).join("")}</div>
    <div class="outils">${ed ? `<button class="btn btn-primaire" id="bAjoutObj">＋ Nouvel objet</button>` : ""}</div>
    <table class="t"><tr>${def.champs.map(c => `<th>${c[1]}</th>`).join("")}<th>Utilisé par</th><th></th></tr>
    ${pol.objets[g].map((x, i) => `<tr>${def.champs.map(([k]) => `<td class="${k === "commentaire" ? "" : "mono"}">${
        k === "membres" ? x.membres.map(m => `<span class="puce">${esc(m)}</span>`).join("") : esc(x[k])}</td>`).join("")}
      <td>${utilisations(pol, x.nom).map(u => `<span class="puce any">${esc(u)}</span>`).join("") || '<span class="petit">—</span>'}</td>
      <td style="white-space:nowrap">${ed ? `<button class="btn-icone" data-oedit="${i}">✎</button><button class="btn-icone" data-osuppr="${i}">🗑</button>` : ""}</td></tr>`).join("")}
    </table>`;
  $$("[data-onglet]").forEach(a => (a.onclick = () => { S.ongletObjets = a.dataset.onglet; objets(); }));
  if (!ed) return;
  $("#bAjoutObj").onclick = () => editerObjet(g, null);
  $$("[data-oedit]").forEach(b => (b.onclick = () => editerObjet(g, +b.dataset.oedit)));
  $$("[data-osuppr]").forEach(b => (b.onclick = () => {
    const p = clone(pol), x = p.objets[g][+b.dataset.osuppr], u = utilisations(p, x.nom);
    if (u.length) return toast(`« ${x.nom} » est utilisé par : ${u.join(", ")}`, true);
    if (confirm(`Supprimer l'objet ${x.nom} ?`)) { p.objets[g].splice(+b.dataset.osuppr, 1); enregistrer(p); }
  }));
}
function editerObjet(g, i) {
  const pol = travail(), x = i === null ? {} : clone(pol.objets[g][i]), ancien = x.nom;
  const membres = [...pol.objets.hotes.map(h => [h.nom, h.ip]), ...pol.objets.reseaux.map(r => [r.nom, r.cidr])];
  modale(`${i === null ? "Nouvel objet" : "Modifier"} — ${GENRES[g].titre.toLowerCase()}`, GENRES[g].champs.map(([k, lib]) =>
    k === "membres" ? `<label>${lib} ${selecteur("oMembres", x.membres || [], [["Hôtes et réseaux", membres]])}</label>`
    : k === "proto" ? `<label>${lib} <select id="o_proto"><option ${x.proto === "tcp" ? "selected" : ""}>tcp</option><option ${x.proto === "udp" ? "selected" : ""}>udp</option></select></label>`
    : `<label>${lib} <input id="o_${k}" value="${esc(x[k] || "")}" ${k === "ports" ? 'placeholder="502 · 53,123 · 8000-8010"' : ""}></label>`).join(""),
    async () => {
      const p = clone(pol), n = {};
      GENRES[g].champs.forEach(([k]) => (n[k] = k === "membres" ? valeursSelecteur("oMembres") : $(`#o_${k}`).value.trim()));
      if (i === null) p.objets[g].push(n); else {
        p.objets[g][i] = n;
        if (ancien !== n.nom) {                  // renommage : propagation dans les règles et les groupes
          p.regles.forEach(r => ["source", "destination", "service"].forEach(c => (r[c] = r[c].map(v => v === ancien ? n.nom : v))));
          p.objets.groupes.forEach(gr => (gr.membres = gr.membres.map(v => v === ancien ? n.nom : v)));
        }
      }
      if (await enregistrer(p)) fermer();
    });
  if (g === "groupes") { majChoisis("oMembres"); $("#oMembres").addEventListener("change", () => majChoisis("oMembres")); }
}

// ---------------------------------------------------------------- NAT, profils
async function nat() {
  await rafraichir();
  const c = S.etat.compteurs;
  $("#contenu").innerHTML = `
    <h1>Traduction d'adresses — accès de la régie</h1>
    <p class="aide">Les ports de l'hôte (127.0.0.1) sont publiés par le conteneur portail-regie (172.30.77.3), qui les relaie vers
      l'interface regie du pare-feu. Chaque connexion y est traduite (DNAT) vers le
      service de la zone, puis autorisée par la règle système SYS-REGIE. Ces règles sont fixes dans ce laboratoire.</p>
    <table class="t"><tr><th>ID</th><th>Port hôte</th><th>Traduit vers</th><th>Service</th><th class="num">Connexions</th></tr>
    ${S.etat.regie.map(r => `<tr><td class="mono">${r.id}</td><td class="mono">127.0.0.1:${r.port}</td><td class="mono">${esc(r.vers)}</td>
      <td>${esc(r.libelle)}</td><td class="num">${fmtNb(c[r.id]?.paquets)}</td></tr>`).join("")}
    <tr class="systeme"><td class="mono">CONSOLE</td><td class="mono">127.0.0.1:8444</td><td class="mono">pare-feu</td><td>Cette console</td><td class="num">${fmtNb(c["SYS-CONSOLE"]?.paquets)}</td></tr>
    </table>`;
}
async function profils() {
  await rafraichir();
  const p = S.etat.profil, ed = peut(2);
  const lignes = prof => travail().regles.filter(r => r.profil === prof).map(r => `<li><b>${esc(r.id)}</b> — ${esc(r.commentaire)}</li>`).join("") || "<li>aucune règle propre</li>";
  $("#contenu").innerHTML = `
    <h1>Profils</h1>
    <p class="aide">Le profil choisit quelles règles sont chargées. Les règles « tous » sont toujours présentes.
      Le changement est immédiat et ne crée pas de version.</p>
    <div class="grille">
      ${["protege", "permissif"].map(x => `<div class="carte"><h2>${x === "protege" ? "Protégé" : "Permissif (pédagogique)"}
        ${x === p ? '<span class="badge badge-' + x + '">actif</span>' : ""}</h2>
        <p>${x === "protege" ? "Matrice F01-F13 du cahier des charges, refus par défaut." : "Ajoute des règles volontairement trop larges pour les scénarios ATT-02 et ATT-04."}</p>
        <ul>${lignes(x)}</ul>
        ${ed && x !== p ? `<button class="btn btn-primaire" data-profil="${x}">Activer ce profil</button>` : ""}</div>`).join("")}
    </div>`;
  $$("[data-profil]").forEach(b => (b.onclick = async () => {
    try { await api("POST", "/api/profil", { profil: b.dataset.profil }); toast(`Profil ${b.dataset.profil} actif.`); profils(); }
    catch (e) { toast(e.message, true); }
  }));
}

// ---------------------------------------------------------------- journaux
async function journal() {
  $("#contenu").innerHTML = `
    <h1>Journaux du pare-feu</h1>
    <p class="aide">Paquets refusés (et règles marquées « journaliser »). Un refus TCP apparaît souvent plusieurs fois :
      le client renvoie sa demande de connexion (SYN).</p>
    <div class="outils">
      <select id="fType"><option value="">Tous les types</option><option>REFUS</option><option>PASSE</option><option>usurpation</option>
        <option>IT/IoT-&gt;OT</option><option>DMZ-&gt;OT</option><option>sortie</option><option>interzone</option></select>
      <input id="fTexte" placeholder="adresse, port, interface…" size="28">
      <label class="cases" style="flex-direction:row"><input type="checkbox" id="fAuto" checked> actualisation 5 s</label>
      <span class="espace"></span><span class="petit" id="fNb"></span>
    </div>
    <table class="t" id="tJournal"></table>`;
  const charger = async () => {
    const { lignes } = await api("GET", "/api/journal?n=1000");
    const t = $("#fType").value, q = $("#fTexte").value.trim();
    const f = lignes.filter(l => (!t || l.type.includes(t)) && (!q || Object.values(l).join(" ").includes(q)));
    $("#fNb").textContent = `${f.length} ligne(s)`;
    $("#tJournal").innerHTML = `<tr><th>Heure</th><th>Événement</th><th>Entrée</th><th>Sortie</th><th>Source</th><th>Destination</th><th>Proto</th><th>Port</th></tr>` +
      (f.slice(0, 400).map(l => `<tr><td class="mono">${esc(l.heure)}</td>
        <td class="action ${l.type.includes("PASSE") ? "passer" : "refus"}">${esc(l.type.replace(/^PF /, ""))}</td>
        <td class="mono">${esc(l.entree)}</td><td class="mono">${esc(l.sortie)}</td><td class="mono">${esc(l.src)}:${esc(l.spt || "")}</td>
        <td class="mono">${esc(l.dst)}</td><td>${esc(l.proto)}</td><td class="mono">${esc(l.dpt || "")}</td></tr>`).join("") ||
        '<tr><td colspan="8" class="vide">Aucune ligne.</td></tr>');
  };
  $("#fType").onchange = charger; $("#fTexte").oninput = charger;
  await charger();
  S.minuterie = setInterval(() => $("#fAuto")?.checked && charger(), 5000);
}

// ---------------------------------------------------------------- vérifier un flux
async function tester() {
  await rafraichir();
  const h = travail().objets.hotes;
  const opts = h.map(x => `<option value="${x.ip}">${esc(x.nom)} — ${x.ip}</option>`).join("");
  $("#contenu").innerHTML = `
    <h1>Vérifier un flux</h1>
    <p class="aide">Simule le parcours d'une nouvelle connexion dans la politique, sans envoyer de paquet, et indique la règle
      qui décide. Pour l'essai réel, lancez la connexion depuis un poste et regardez les compteurs ou les journaux.</p>
    <div class="carte">
      <div class="ligne-form">
        <label>Source <input id="tSrc" list="lHotes" value="10.77.10.10"></label>
        <label>Destination <input id="tDst" list="lHotes" value="10.77.40.10"></label>
        <label>Protocole <select id="tProto"><option>tcp</option><option>udp</option><option>icmp</option></select></label>
        <label>Port <input id="tPort" type="number" min="0" max="65535" value="502"></label>
        <label>Profil <select id="tProfil"><option value="">actif (${S.etat.profil})</option><option>protege</option><option>permissif</option></select></label>
        <label>Politique <select id="tSur"><option value="vigueur">en vigueur</option>${S.pol.brouillon ? '<option value="brouillon">brouillon</option>' : ""}</select></label>
      </div>
      <datalist id="lHotes">${opts}</datalist>
      <div class="outils" style="margin-top:12px"><button class="btn btn-primaire" id="tGo">Vérifier</button></div>
      <div id="tRes"></div>
    </div>`;
  $("#tGo").onclick = async () => {
    try {
      const r = await api("POST", "/api/tester", { src: $("#tSrc").value.trim(), dst: $("#tDst").value.trim(), proto: $("#tProto").value,
        port: +$("#tPort").value, profil: $("#tProfil").value || undefined, sur: $("#tSur").value });
      const lib = { passer: "✔ AUTORISÉ", bloquer: "✖ BLOQUÉ", rejeter: "↩ REJETÉ", refus: "✖ REFUSÉ", local: "⇄ FLUX LOCAL", "hors périmètre": "? HORS PÉRIMÈTRE" }[r.decision];
      $("#tRes").innerHTML = `<div class="resultat ${r.decision === "hors périmètre" ? "" : r.decision}">
        <div class="decision action ${r.decision}">${lib}</div>
        <p>${esc(r.explication)}</p>
        <p class="petit">Zone source : ${esc(r.zone_source ?? "—")} · zone destination : ${esc(r.zone_destination ?? "hors laboratoire")}
          ${r.regle && !r.regle.startsWith("REFUS") && !r.regle.startsWith("SYS") && r.regle !== "F11" ? ` · <a id="tVoir">voir la règle ${esc(r.regle)}</a>` : ""}</p></div>`;
      const v = $("#tVoir"); if (v) v.onclick = () => { S.surligne = r.regle; aller("filtrage"); };
    } catch (e) { toast(e.message, true); }
  };
}

// ---------------------------------------------------------------- configuration générée
async function nft() {
  await rafraichir();
  const quoi = S.pol.brouillon ? "brouillon" : "vigueur";
  $("#contenu").innerHTML = `
    <h1>Configuration générée</h1>
    <p class="aide">Jeu de règles nftables produit à partir de la politique ${S.pol.brouillon ? "(onglet « brouillon » : ce qui sera chargé à l'application)" : ""}.
      C'est exactement ce que le noyau du pare-feu applique.</p>
    <div class="onglets"><a data-q="vigueur" class="${quoi === "vigueur" ? "actif" : ""}">En vigueur</a>${S.pol.brouillon ? `<a data-q="brouillon" class="${quoi === "brouillon" ? "actif" : ""}">Brouillon</a>` : ""}</div>
    <pre class="code" id="code"></pre>`;
  const charger = async q => { $$("[data-q]").forEach(a => a.classList.toggle("actif", a.dataset.q === q)); $("#code").textContent = await api("GET", "/api/nft?quoi=" + q); };
  $$("[data-q]").forEach(a => (a.onclick = () => charger(a.dataset.q)));
  charger(quoi);
}

// ---------------------------------------------------------------- historique
async function historique() {
  const { versions, audit } = await api("GET", "/api/historique");
  $("#contenu").innerHTML = `
    <h1>Historique et audit</h1>
    <p class="aide">Chaque application crée une version. « Charger » place une version dans le brouillon : vérifiez-la, puis appliquez-la.</p>
    <div class="outils">${peut(3) ? '<button class="btn btn-danger" id="bRef">Charger la politique de référence</button>' : ""}</div>
    <div class="grille">
      <div class="carte"><h2>Versions appliquées</h2>
        <table class="t"><tr><th>Version</th><th>Date</th><th>Auteur</th><th>Règles</th><th>Commentaire</th><th></th></tr>
        ${versions.map(v => `<tr><td class="mono">v${v.version}</td><td>${fmtDate(v.date)}</td><td>${esc(v.auteur)}</td><td class="num">${v.regles}</td>
          <td>${esc(v.commentaire)}</td><td>${peut(2) ? `<button class="btn" data-v="${v.version}">Charger</button>` : ""}</td></tr>`).join("") ||
          '<tr><td colspan="6" class="vide">Aucune version.</td></tr>'}</table></div>
      <div class="carte"><h2>Actions des administrateurs</h2>
        <table class="t"><tr><th>Date</th><th>Compte</th><th>Action</th><th>Détail</th></tr>
        ${audit.map(a => `<tr><td>${fmtDate(a.ts)}</td><td>${esc(a.compte)}</td><td>${esc(a.action)}</td><td>${esc(a.detail)}</td></tr>`).join("") ||
          '<tr><td colspan="4" class="vide">Aucune action depuis le démarrage.</td></tr>'}</table></div>
    </div>`;
  $$("[data-v]").forEach(b => (b.onclick = async () => { await api("POST", "/api/restaurer", { version: +b.dataset.v }); toast(`Version ${b.dataset.v} chargée dans le brouillon.`); aller("filtrage"); }));
  const r = $("#bRef"); if (r) r.onclick = async () => { if (confirm("Remplacer le brouillon par la politique de référence ?")) { await api("POST", "/api/reference"); aller("filtrage"); } };
}

// ---------------------------------------------------------------- modale
function modale(titre, corps, valider, libelle = "Enregistrer") {
  $("#modaleBoite").innerHTML = `<div class="modale-titre">${esc(titre)}</div><div class="modale-corps">${corps}</div>
    <div class="modale-pied"><button class="btn" id="mAnnuler">Annuler</button><button class="btn btn-primaire" id="mValider">${esc(libelle)}</button></div>`;
  $("#modale").hidden = false;
  $("#mAnnuler").onclick = fermer;
  $("#mValider").onclick = valider;
}
function fermer() { $("#modale").hidden = true; }
document.addEventListener("keydown", e => e.key === "Escape" && fermer());
document.addEventListener("click", e => { const a = e.target.closest("[data-aller]"); if (a) aller(a.dataset.aller); });

demarrer();
