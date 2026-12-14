"""
Console web d'administration du pare-feu (port 8444, bibliothèque standard Python uniquement).

Comptes et rôles (mots de passe fournis par l'environnement, voir compose.yaml) :
    auditeur   : lecture (tableau de bord, politique, objets, journaux, historique) et test de flux
    defenseur  : + modification du brouillon, application, changement de profil, restauration
    enseignant : + retour à la politique de référence
Toute action d'écriture est tracée (audit) dans la console et sur la sortie du conteneur.
"""
import hashlib
import hmac
import json
import os
import secrets
import threading
import time
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import politique as P

HERE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(HERE, "console")
ROLES = {"auditeur": 1, "defenseur": 2, "enseignant": 3}
DUREE_SESSION = 8 * 3600
VERROU = threading.Lock()
SESSIONS = {}           # jeton -> {"compte", "role", "expire"}
AUDIT = []              # 200 dernières actions


def _hash(mdp, sel):
    return hashlib.pbkdf2_hmac("sha256", mdp.encode(), sel, 200_000)


COMPTES = {}
for compte in ROLES:
    mdp = os.environ.get(f"FW_MDP_{compte.upper()}")
    if mdp:
        sel = secrets.token_bytes(16)
        COMPTES[compte] = (sel, _hash(mdp, sel))


def audit(compte, action, detail=""):
    ev = {"ts": time.time(), "compte": compte, "action": action, "detail": P.texte_sur(detail, 200)}
    AUDIT.append(ev)
    del AUDIT[:-200]
    print(json.dumps({"src": "console-pare-feu", **ev}, ensure_ascii=False), flush=True)


def brouillon():
    b = P.lire_json("brouillon.json")
    return P.valider(b) if b else None


class Console(BaseHTTPRequestHandler):
    server_version = "ConsolePareFeu/1.0"

    def log_message(self, *a):           # pas de journal d'accès bavard
        pass

    # -- réponses ------------------------------------------------------------------------
    def envoyer(self, code, data, ctype="application/json; charset=utf-8", entetes=()):
        corps = data if isinstance(data, bytes) else json.dumps(data, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(corps)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors *")
        for k, v in entetes:
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(corps)

    def erreur(self, code, msg):
        self.envoyer(code, {"erreur": msg})

    def session(self):
        c = SimpleCookie(self.headers.get("Cookie", ""))
        jeton = c["pf_session"].value if "pf_session" in c else None
        s = SESSIONS.get(jeton)
        if s and s["expire"] > time.time():
            return jeton, s
        SESSIONS.pop(jeton, None)
        return None, None

    def corps(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 512_000:
            raise P.ErreurPolitique("requête trop volumineuse")
        try:
            return json.loads(self.rfile.read(n) or b"{}")
        except ValueError:
            raise P.ErreurPolitique("JSON invalide")

    # -- routage -------------------------------------------------------------------------
    def do_GET(self):
        u = urlparse(self.path)
        if not u.path.startswith("/api/"):
            return self.statique(u.path)
        self.api("GET", u.path, parse_qs(u.query))

    def do_POST(self):
        self.api("POST", urlparse(self.path).path, {})

    def do_PUT(self):
        self.api("PUT", urlparse(self.path).path, {})

    def statique(self, chemin):
        nom = {"/": "index.html"}.get(chemin, chemin.lstrip("/"))
        if "/" in nom or nom.startswith(".") or not os.path.isfile(os.path.join(STATIC, nom)):
            return self.erreur(404, "introuvable")
        types = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
                 ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml"}
        with open(os.path.join(STATIC, nom), "rb") as f:
            self.envoyer(200, f.read(), types.get(os.path.splitext(nom)[1], "application/octet-stream"))

    def api(self, methode, chemin, q):
        try:
            if methode != "GET" and self.headers.get("X-Console") != "1":
                return self.erreur(403, "en-tête X-Console manquant (protection contre les requêtes intersites)")
            if chemin == "/api/connexion" and methode == "POST":
                return self.connexion()
            jeton, s = self.session()
            if not s:
                return self.erreur(401, "connexion requise")
            route = ROUTES.get((methode, chemin))
            if not route:
                return self.erreur(404, "route inconnue")
            fn, niveau = route
            if ROLES[s["role"]] < niveau:
                return self.erreur(403, f"droits insuffisants pour le rôle {s['role']}")
            return fn(self, s, q, jeton)
        except P.ErreurPolitique as e:
            return self.erreur(400, str(e))

    # -- authentification ----------------------------------------------------------------
    def connexion(self):
        d = self.corps()
        compte, mdp = str(d.get("compte", "")), str(d.get("mdp", ""))
        ref = COMPTES.get(compte)
        if not ref or not hmac.compare_digest(_hash(mdp, ref[0]), ref[1]):
            time.sleep(1.0)                                     # ralentit les essais en série
            audit(compte or "?", "connexion refusée", self.client_address[0])
            return self.erreur(401, "compte ou mot de passe incorrect")
        jeton = secrets.token_urlsafe(32)
        SESSIONS[jeton] = {"compte": compte, "role": compte, "expire": time.time() + DUREE_SESSION}
        audit(compte, "connexion", self.client_address[0])
        cookie = f"pf_session={jeton}; HttpOnly; SameSite=Strict; Path=/; Max-Age={DUREE_SESSION}"
        self.envoyer(200, {"compte": compte, "role": compte}, entetes=[("Set-Cookie", cookie)])


# ---------------------------------------------------------------------------------------------
# Routes de l'API
# ---------------------------------------------------------------------------------------------
def r_moi(h, s, q, j):
    h.envoyer(200, {"compte": s["compte"], "role": s["role"], "niveau": ROLES[s["role"]]})


def r_deconnexion(h, s, q, j):
    SESSIONS.pop(j, None)
    audit(s["compte"], "déconnexion")
    h.envoyer(200, {"ok": True}, entetes=[("Set-Cookie", "pf_session=; Path=/; Max-Age=0")])


def r_etat(h, s, q, j):
    etat = P.lire_json("etat.json") or {}
    jr = P.journal(2000)
    refus = [e for e in jr if "REFUS" in e["type"]]
    top = {}
    for e in refus:
        k = (e["src"], e["dst"], e["proto"], e["dpt"], e["type"])
        top[k] = top.get(k, 0) + 1
    h.envoyer(200, {
        "profil": P.profil_actif(), "applique_le": etat.get("applique_le"), "applique_par": etat.get("par"),
        "interfaces": P.interfaces(), "compteurs": P.compteurs(), "systeme": P.SYSTEME,
        "regie": [{"id": r[0], "port": r[1], "vers": f"{r[2]}:{r[3]}", "libelle": r[4]} for r in P.REGIE],
        "refus_total": len(refus), "brouillon": os.path.exists(P._chemin("brouillon.json")),
        "top_refus": [{"src": k[0], "dst": k[1], "proto": k[2], "dpt": k[3], "type": k[4], "n": n}
                      for k, n in sorted(top.items(), key=lambda x: -x[1])[:8]],
    })


def r_politique(h, s, q, j):
    h.envoyer(200, {"vigueur": P.en_vigueur(), "brouillon": brouillon(), "profil": P.profil_actif(),
                    "compteurs": P.compteurs(), "systeme": P.SYSTEME})


def r_brouillon(h, s, q, j):
    pol = P.valider(h.corps())
    with VERROU:
        P.ecrire_json("brouillon.json", pol)
    audit(s["compte"], "brouillon modifié", f"{len(pol['regles'])} règles")
    h.envoyer(200, {"brouillon": pol})


def r_annuler(h, s, q, j):
    with VERROU:
        try:
            os.remove(P._chemin("brouillon.json"))
        except FileNotFoundError:
            pass
    audit(s["compte"], "brouillon abandonné")
    h.envoyer(200, {"ok": True})


def r_appliquer(h, s, q, j):
    d = h.corps()
    with VERROU:
        pol = brouillon() or P.en_vigueur()
        v = P.appliquer(pol, auteur=s["compte"], commentaire=d.get("commentaire", ""))
        try:
            os.remove(P._chemin("brouillon.json"))
        except FileNotFoundError:
            pass
    audit(s["compte"], "politique appliquée", f"version {v} — {d.get('commentaire', '')}")
    h.envoyer(200, {"version": v})


def r_verifier(h, s, q, j):
    pol = brouillon() or P.en_vigueur()
    P.verifier_nft(P.generer(pol, P.profil_actif()))
    h.envoyer(200, {"ok": True, "message": "Le brouillon est accepté par nftables."})


def r_profil(h, s, q, j):
    p = h.corps().get("profil")
    with VERROU:
        P.appliquer(profil=p, auteur=s["compte"], historique=False)
    audit(s["compte"], "profil changé", p)
    h.envoyer(200, {"profil": p})


def r_nft(h, s, q, j):
    quoi = (q.get("quoi") or ["vigueur"])[0]
    pol = (brouillon() if quoi == "brouillon" else None) or P.en_vigueur()
    h.envoyer(200, P.generer(pol, P.profil_actif()).encode(), "text/plain; charset=utf-8")


def r_journal(h, s, q, j):
    n = min(int((q.get("n") or ["300"])[0]), 5000)
    h.envoyer(200, {"lignes": P.journal(n)[::-1]})


def r_tester(h, s, q, j):
    d = h.corps()
    pol = (brouillon() if d.get("sur") == "brouillon" else None) or P.en_vigueur()
    profil = d.get("profil") or P.profil_actif()
    h.envoyer(200, P.tester(pol, profil, d.get("src"), d.get("dst"), d.get("proto", "tcp"), d.get("port") or 0))


def r_historique(h, s, q, j):
    h.envoyer(200, {"versions": (P.lire_json("historique/index.json", []))[::-1], "audit": AUDIT[::-1]})


def r_restaurer(h, s, q, j):
    v = int(h.corps().get("version", 0))
    pol = P.lire_json(f"historique/v{v:04d}.json")
    if not pol:
        raise P.ErreurPolitique(f"version {v} introuvable")
    with VERROU:
        P.ecrire_json("brouillon.json", P.valider(pol))
    audit(s["compte"], "version chargée dans le brouillon", f"v{v}")
    h.envoyer(200, {"ok": True})


def r_reference(h, s, q, j):
    with VERROU:
        P.ecrire_json("brouillon.json", P.reference())
    audit(s["compte"], "politique de référence chargée dans le brouillon")
    h.envoyer(200, {"ok": True})


ROUTES = {
    ("GET", "/api/moi"): (r_moi, 1),
    ("POST", "/api/deconnexion"): (r_deconnexion, 1),
    ("GET", "/api/etat"): (r_etat, 1),
    ("GET", "/api/politique"): (r_politique, 1),
    ("GET", "/api/nft"): (r_nft, 1),
    ("GET", "/api/journal"): (r_journal, 1),
    ("POST", "/api/tester"): (r_tester, 1),
    ("GET", "/api/historique"): (r_historique, 1),
    ("PUT", "/api/brouillon"): (r_brouillon, 2),
    ("POST", "/api/brouillon/annuler"): (r_annuler, 2),
    ("POST", "/api/brouillon/verifier"): (r_verifier, 2),
    ("POST", "/api/appliquer"): (r_appliquer, 2),
    ("POST", "/api/profil"): (r_profil, 2),
    ("POST", "/api/restaurer"): (r_restaurer, 2),
    ("POST", "/api/reference"): (r_reference, 3),
}

if __name__ == "__main__":
    if not COMPTES:
        print("console : aucun mot de passe FW_MDP_* défini, console désactivée", flush=True)
    else:
        print(f"console d'administration : port {P.CONSOLE_PORT}, comptes {', '.join(COMPTES)}", flush=True)
        ThreadingHTTPServer(("0.0.0.0", P.CONSOLE_PORT), Console).serve_forever()
