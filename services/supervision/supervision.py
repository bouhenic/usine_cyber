"""
Supervision OT (10.77.30.10) : IHM, collecte et passerelle WebSocket.
Le même programme tourne en DMZ (10.77.20.10) avec MODE=consultation : il ne parle jamais
à l'automate, il lit la télémétrie publiée sur le relais MQTT et ne sert que la lecture (FON-06).

- Scrute l'automate chaque seconde en Modbus TCP (F03).
- Renouvelle le signal de présence (HR 2) chaque seconde en mode manuel.
- Sert la scène 3D et la vue 2D, et diffuse l'état par WebSocket.
- Sert la visite 3D (/visite) et sa centrale de contrôle d'accès (/acces, /api/acces).
- Deux rôles, contrôlés côté serveur :
    /ws/operateur    : lecture + commandes
    /ws/consultation : lecture seule ; toute commande est refusée sans écriture Modbus (REC-09)
"""
import asyncio
import json
import os
import sys
import time
from collections import deque

from aiohttp import WSMsgType, web

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [os.path.join(HERE, "common"), os.path.join(HERE, "..", "..", "common")]
from modbus import ModbusClient, ModbusError, to_int16, to_uint32

PLC_HOST = os.environ.get("PLC_HOST", "10.77.40.10")
PLC_PORT = int(os.environ.get("PLC_PORT", "502"))
HTTP_PORT = int(os.environ.get("HTTP_PORT", "8080"))
POLL = 1.0
MODE = os.environ.get("MODE", "supervision")          # supervision | consultation
INSTANCE = os.environ.get("INSTANCE", "lab1")
TOPIC_OT = f"usine/{INSTANCE}/ot/telemetry"
MQTT_HOST = os.environ.get("MQTT_HOST", "")          # relais MQTT de la DMZ ; vide : désactivé
MQTT_PORT = int(os.environ.get("MQTT_PORT", "1883"))
IOT_PERIODE = float(os.environ.get("IOT_PERIODE", "30"))
STATIC = os.path.join(HERE, "static")

ALARMS = [
    (0, "Niveau haut cuve B", "avertissement"),
    (1, "Niveau bas cuve A : pompe interdite", "avertissement"),
    (2, "Perte des E/S du procédé", "critique"),
    (3, "Perte du signal de présence : repli", "critique"),
    (4, "Défaut pompe : commandée sans retour de marche", "critique"),
    (5, "Commande ignorée par le programme", "information"),
]
STATES = ["Arrêt", "Automatique", "Manuel", "Repli (présence perdue)", "Défaut E/S"]
MODES = ["Arrêt", "Automatique", "Manuel"]
EQUIPMENTS = ["pompe", "vanne_entree", "vanne_sortie", "convoyeur"]


def log(event, **data):
    print(json.dumps({"ts": time.time(), "src": "supervision", "event": event, **data}), flush=True)


class CapteursIoT:
    """Abonné MQTT aux uplinks décodés par ChirpStack (application/+/device/+/event/up)."""

    def __init__(self, on_event, on_telemetrie=None):
        self.capteurs = {}
        self.connecte = False
        self.on_event = on_event
        self.on_telemetrie = on_telemetrie         # mode consultation : état OT reçu du relais
        self.a_publier = None                      # mode supervision : dernière télémétrie à publier (F04)
        self.signal = asyncio.Event()

    def publier(self, snapshot):
        self.a_publier = snapshot
        self.signal.set()

    async def _publication(self, cli):
        while True:
            await self.signal.wait()
            self.signal.clear()
            await cli.publish(TOPIC_OT, json.dumps(self.a_publier), qos=0, retain=True)

    def traiter(self, topic, payload):
        try:
            ev = json.loads(payload)
            info, obj = ev["deviceInfo"], ev.get("object") or {}
        except (ValueError, KeyError, TypeError):
            return None
        rx = (ev.get("rxInfo") or [{}])[0]
        nom = info.get("deviceName") or info.get("devEui")
        prev = self.capteurs.get(nom, {})
        c = {"nom": nom, "dev_eui": info.get("devEui"), "lieu": (info.get("tags") or {}).get("lieu"),
             "fcnt": ev.get("fCnt"), "rssi": rx.get("rssi"), "snr": rx.get("snr"),
             "passerelle": rx.get("gatewayId"), "recu": time.time(), "topic": topic,
             "temperature": obj.get("temperature"), "humidite": obj.get("humidite"),
             "porte": obj.get("porte"), "batterie": obj.get("batterie")}
        if prev and prev.get("porte") is not None and c["porte"] is not None and prev["porte"] != c["porte"]:
            self.on_event("information", f"Entrepôt : porte {'ouverte' if c['porte'] else 'fermée'} ({nom})")
        self.capteurs[nom] = c
        return c

    def etat(self):
        now = time.time()
        return {"connecte": self.connecte, "broker": f"{MQTT_HOST}:{MQTT_PORT}",
                "capteurs": [{**c, "age": round(now - c["recu"], 1), "perime": now - c["recu"] > 3 * IOT_PERIODE}
                             for c in sorted(self.capteurs.values(), key=lambda c: c["nom"])]}

    async def boucle(self):
        import aiomqtt
        while True:
            try:
                async with aiomqtt.Client(MQTT_HOST, MQTT_PORT, identifier=f"{MODE}-{INSTANCE}") as cli:
                    await cli.subscribe("application/+/device/+/event/up")
                    if self.on_telemetrie:
                        await cli.subscribe(TOPIC_OT)
                    pub = None if self.on_telemetrie else asyncio.create_task(self._publication(cli))
                    self.connecte = True
                    self.on_event("information", f"Connecté au relais MQTT {MQTT_HOST}:{MQTT_PORT}")
                    try:
                        async for m in cli.messages:
                            if str(m.topic).startswith("usine/"):       # télémétrie OT
                                if self.on_telemetrie and str(m.topic) == TOPIC_OT:
                                    try:
                                        self.on_telemetrie(json.loads(m.payload))
                                    except (ValueError, KeyError, TypeError):
                                        log("telemetrie_invalide", topic=str(m.topic))
                                continue
                            c = self.traiter(str(m.topic), m.payload)
                            if c:
                                log("lorawan_uplink", capteur=c["nom"], fcnt=c["fcnt"], temperature=c["temperature"])
                    finally:
                        if pub:
                            pub.cancel()
            except Exception as e:                       # broker absent, coupure réseau…
                if self.connecte:
                    self.on_event("avertissement", f"Perte du relais MQTT : {e}")
                self.connecte = False
            await asyncio.sleep(5)


class Supervision:
    def __init__(self):
        self.plc = ModbusClient(PLC_HOST, PLC_PORT, timeout=0.8)
        self.iot = CapteursIoT(lambda sev, txt: self.event(sev, txt),
                               self.telemetrie if MODE == "consultation" else None)
        self.telem_recue = None      # consultation : horodatage local de la dernière télémétrie
        self.state = None            # dernière mesure valide
        self.connected = False
        self.last_ok = None          # horodatage UTC de la dernière mesure valide
        self.presence = 0
        self.history = deque(maxlen=600)
        self.events = deque(maxlen=200)
        self.clients = {}            # ws -> rôle
        self.prev_alarms = 0

    # -- événements ------------------------------------------------------
    def event(self, severity, text, **extra):
        ev = {"ts": time.time(), "gravite": severity, "texte": text, **extra}
        self.events.append(ev)
        log("evenement", **ev)
        return ev

    # -- scrutation ------------------------------------------------------
    async def poll_once(self):
        ir = await self.plc.read_input_registers(0, 8)
        di = await self.plc.read_discrete_inputs(0, 8)
        co = await self.plc.read_coils(0, 4)
        hr = await self.plc.read_holding_registers(0, 3)
        now = time.time()
        alarms = ir[6]
        st = {
            "ts": now,
            "niveau_a": ir[0] / 10, "niveau_b": ir[1] / 10,
            "temperature": to_int16(ir[2]) / 10, "debit": ir[3] / 10,
            "bouteilles": to_uint32(ir[4], ir[5]),
            "alarmes_bits": alarms,
            "alarmes": [{"bit": b, "texte": t, "gravite": g} for b, t, g in ALARMS if alarms >> b & 1],
            "etat_cycle": ir[7], "etat_cycle_texte": STATES[ir[7]] if ir[7] < len(STATES) else str(ir[7]),
            "reel": dict(zip(EQUIPMENTS, di[0:4])),
            "demande": dict(zip(EQUIPMENTS, co)),
            "niveau_haut_b": di[4], "niveau_bas_a": di[5], "defaut": di[6], "arret_urgence": di[7],
            "mode": hr[0], "mode_texte": MODES[hr[0]] if hr[0] < 3 else str(hr[0]),
            "consigne_b": hr[1] / 10, "presence": hr[2],
            "brut": {"ir": ir, "di": di, "co": co, "hr": hr},
        }
        # Fronts d'alarme
        for b, text, sev in ALARMS:
            if b == 5:
                continue
            if alarms >> b & 1 and not self.prev_alarms >> b & 1:
                self.event(sev, f"Apparition : {text}")
            elif self.prev_alarms >> b & 1 and not alarms >> b & 1:
                self.event("information", f"Disparition : {text}")
        self.prev_alarms = alarms

        # Signal de présence en mode manuel (HR 2), renouvelé chaque seconde
        if hr[0] == 2:
            self.presence = (self.presence + 1) & 0xFFFF
            await self.plc.write_register(2, self.presence)

        self.state, self.last_ok = st, now
        self.history.append({k: st[k] for k in ("ts", "niveau_a", "niveau_b", "temperature", "debit")})

    async def poll_loop(self):
        while True:
            t0 = time.monotonic()
            try:
                await self.poll_once()
                if not self.connected:
                    self.connected = True
                    self.event("information", f"Communication établie avec l'automate {PLC_HOST}:{PLC_PORT}")
            except (ConnectionError, ModbusError) as e:
                if self.connected or self.last_ok is None and not self.events:
                    self.event("critique", f"Perte de communication avec l'automate : {e}")
                self.connected = False
            snap = self.snapshot()
            if MQTT_HOST:
                self.iot.publier({k: snap[k] for k in ("serveur_ts", "connecte", "age", "mesures", "dernier_evenement")})
            await self.broadcast(snap)
            await asyncio.sleep(max(0.0, POLL - (time.monotonic() - t0)))

    # -- mode consultation (DMZ) : l'état vient du relais MQTT, jamais de l'automate --
    def telemetrie(self, t):
        self.telem_recue = time.time()
        if t.get("mesures"):
            self.state = t["mesures"]
            self.last_ok = self.telem_recue - (t.get("age") or 0)
            h = self.state
            if not self.history or self.history[-1]["ts"] != h["ts"]:
                self.history.append({k: h[k] for k in ("ts", "niveau_a", "niveau_b", "temperature", "debit")})
        self.connected = bool(t.get("connecte"))
        ev = t.get("dernier_evenement")
        if ev and (not self.events or self.events[-1]["ts"] < ev["ts"]):
            self.events.append(ev)

    async def relais_loop(self):
        while True:
            if self.telem_recue is None or time.time() - self.telem_recue > 3:
                self.connected = False             # plus de télémétrie : données périmées
            await self.broadcast(self.snapshot())
            await asyncio.sleep(POLL)

    def snapshot(self):
        now = time.time()
        return {
            "type": "etat",
            "serveur_ts": now,
            "connecte": self.connected,
            "age": None if self.last_ok is None else round(now - self.last_ok, 2),
            "mesures": self.state,
            "dernier_evenement": self.events[-1] if self.events else None,
            "iot": self.iot.etat() if MQTT_HOST else None,
        }

    async def broadcast(self, msg):
        data = json.dumps(msg)
        for ws in list(self.clients):
            try:
                await ws.send_str(data)
            except ConnectionError:
                self.clients.pop(ws, None)

    # -- commandes -------------------------------------------------------
    async def command(self, ws, role, msg):
        cid = msg.get("id")
        action = msg.get("action")

        async def ack(status, detail=""):
            await ws.send_str(json.dumps({"type": "acquittement", "id": cid, "action": action,
                                          "statut": status, "detail": detail}))

        if role != "operateur":
            self.event("avertissement", f"Commande refusée au rôle {role} : {action}", role=role)
            await ack("refuse", "Rôle consultation : lecture seule, aucune écriture envoyée à l'automate")
            return
        try:
            if action == "mode":
                value = int(msg["valeur"])
                address, kind = 0, "registre"
            elif action == "consigne":
                value = round(float(msg["valeur"]) * 10)
                address, kind = 1, "registre"
            elif action == "equipement":
                address, kind = EQUIPMENTS.index(msg["equipement"]), "bobine"
                value = 1 if msg["valeur"] else 0
            else:
                await ack("refuse", "Action inconnue")
                return
        except (KeyError, ValueError, TypeError):
            await ack("refuse", "Paramètres invalides")
            return

        await ack("envoye", f"Écriture Modbus {kind} {address} = {value}")
        try:
            if kind == "registre":
                await self.plc.write_register(address, value)
            else:
                await self.plc.write_coil(address, value)
        except ModbusError as e:
            self.event("avertissement", f"Commande {action} rejetée par l'automate : exception {e.code:02d} ({e})")
            await ack("refuse", f"Exception Modbus {e.code:02d} : {e}")
            return
        except ConnectionError as e:
            await ack("erreur", f"Pas de réponse de l'automate : {e}")
            return
        self.event("information", f"Commande {action} {msg.get('equipement', '')} = {msg.get('valeur')} prise en compte par l'automate")
        await ack("accepte", "Acquittée par l'automate ; attente de l'état réel")


sup = Supervision()


# --------------------------------------------------------------------------
# Centrale de contrôle d'accès (visite 3D)
# --------------------------------------------------------------------------
# Chaque porte a un lecteur ; la centrale décide selon le rôle du badge et
# journalise chaque passage (accès, refus, bouton de sortie).
BADGES = [
    {"id": "VIS-001", "titulaire": "Visiteur (accueil)", "role": "visiteur",
     "technos": {"125k": "0A1B2C3D4E"}, "statut": "actif"},
    {"id": "OPE-014", "titulaire": "C. Martin", "role": "operateur",
     "technos": {"desfire": "04A3F2C1D9E280"}, "statut": "actif"},
    {"id": "TEC-007", "titulaire": "J. Durand", "role": "technicien",
     "technos": {"125k": "1200345678"}, "statut": "actif"},
    {"id": "MAG-003", "titulaire": "S. Petit", "role": "magasinier",
     "technos": {"125k": "2E00F1A2B3"}, "statut": "actif"},
    {"id": "ENS-001", "titulaire": "Enseignant", "role": "enseignant",
     "technos": {"125k": "7F00000001", "desfire": "04FFEE0001AB80"}, "statut": "actif"},
]
LECTEURS = {
    "atelier":   {"porte": "Hall → Atelier", "technos": ["125k", "desfire"],
                  "roles": ["operateur", "technicien", "magasinier", "enseignant"]},
    "controle":  {"porte": "Hall → Salle de contrôle", "technos": ["desfire"],
                  "roles": ["operateur", "enseignant"]},
    "technique": {"porte": "Atelier → Local technique", "technos": ["125k"],
                  "roles": ["technicien", "enseignant"]},
    "entrepot":  {"porte": "Atelier → Entrepôt", "technos": ["125k"],
                  "roles": ["magasinier", "technicien", "enseignant"]},
}
TECHNO_TXT = {"125k": "125 kHz (EM4100, UID seul)", "desfire": "13,56 MHz DESFire EV2 (AES)"}
journal_acces = deque(maxlen=500)


def decide_acces(lecteur_id, technos):
    """technos : {"125k": uid, "desfire": uid} présentés par la carte. Retourne (lecteur, badge, techno, uid, refus)."""
    lect = LECTEURS.get(lecteur_id)
    if not lect:
        return None, None, None, None, "lecteur inconnu"
    techno = next((t for t in lect["technos"] if t in (technos or {})), None)
    if not techno:
        return lect, None, None, None, "carte non lue par ce lecteur (technologie)"
    uid = str(technos[techno]).upper()
    badge = next((b for b in BADGES if b["technos"].get(techno, "").upper() == uid), None)
    if not badge:
        return lect, None, techno, uid, "badge inconnu"
    if badge["statut"] != "actif":
        return lect, badge, techno, uid, f"badge {badge['statut']}"
    if badge["role"] not in lect["roles"]:
        return lect, badge, techno, uid, "droits insuffisants pour cette porte"
    return lect, badge, techno, uid, None


async def api_badge(request):
    try:
        d = await request.json()
    except ValueError:
        raise web.HTTPBadRequest()
    lect, badge, techno, uid, refus = decide_acces(d.get("lecteur"), d.get("technos"))
    if lect is None:
        raise web.HTTPBadRequest(text="lecteur inconnu")
    entry = {
        "ts": time.time(), "lecteur": d.get("lecteur"), "porte": lect["porte"],
        "techno": techno, "uid": uid,
        "badge": badge["id"] if badge else None, "titulaire": badge["titulaire"] if badge else None,
        "role": badge["role"] if badge else None, "statut_badge": badge["statut"] if badge else None,
        "decision": "refus" if refus else "accès", "raison": refus or "",
        "origine": request.remote,
    }
    journal_acces.append(entry)
    log("acces", **entry, profil=d.get("profil"))
    if refus:
        sup.event("avertissement", f"Accès refusé — {lect['porte']} : {refus} ({entry['titulaire'] or entry['uid']})")
    return web.json_response({"decision": entry["decision"], "raison": refus or "", "titulaire": entry["titulaire"]})


async def api_sortie(request):
    d = await request.json()
    lect = LECTEURS.get(d.get("lecteur"))
    if not lect:
        raise web.HTTPBadRequest()
    entry = {"ts": time.time(), "lecteur": d.get("lecteur"), "porte": lect["porte"], "techno": None, "uid": None,
             "badge": None, "titulaire": None, "role": None, "statut_badge": None,
             "decision": "sortie", "raison": "bouton de sortie (côté intérieur)", "origine": request.remote}
    journal_acces.append(entry)
    log("acces", **entry)
    return web.json_response({"decision": "sortie"})


async def api_journal(request):
    return web.json_response({"journal": list(journal_acces)[-200:],
                              "badges": [{k: b[k] for k in ("id", "titulaire", "role", "statut")}
                                         | {"technos": {t: TECHNO_TXT[t] for t in b["technos"]}} for b in BADGES],
                              "lecteurs": {k: {"porte": v["porte"], "technos": [TECHNO_TXT[t] for t in v["technos"]],
                                               "roles": v["roles"]} for k, v in LECTEURS.items()}})



async def websocket(request):
    role = request.match_info["role"]
    if role not in ("operateur", "consultation") or (MODE == "consultation" and role != "consultation"):
        raise web.HTTPNotFound()
    ws = web.WebSocketResponse(heartbeat=10)
    await ws.prepare(request)
    sup.clients[ws] = role
    source = f"relais MQTT {MQTT_HOST}" if MODE == "consultation" else f"{PLC_HOST}:{PLC_PORT}"
    await ws.send_str(json.dumps({"type": "init", "role": role, "automate": source,
                                  "historique": list(sup.history), "evenements": list(sup.events)[-50:]}))
    await ws.send_str(json.dumps(sup.snapshot()))
    try:
        async for m in ws:
            if m.type == WSMsgType.TEXT:
                try:
                    msg = json.loads(m.data)
                except ValueError:
                    continue
                if msg.get("type") == "commande":
                    await sup.command(ws, role, msg)
                    await sup.broadcast(sup.snapshot())
    finally:
        sup.clients.pop(ws, None)
    return ws


async def index(request):
    if MODE == "consultation" and request.path == "/":
        raise web.HTTPFound("/consultation")
    return web.FileResponse(os.path.join(STATIC, "index.html"))


async def api_state(request):
    return web.json_response(sup.snapshot())


async def on_startup(app):
    if MODE == "consultation":
        app["poll"] = asyncio.create_task(sup.relais_loop())
        app["iot"] = asyncio.create_task(sup.iot.boucle())
        return
    app["poll"] = asyncio.create_task(sup.poll_loop())
    if MQTT_HOST:
        app["iot"] = asyncio.create_task(sup.iot.boucle())


# --------------------------------------------------------------------------
# Jeu en local (page /missions) : missions B2 « badge perdu » et B3 « moindre privilège »
# --------------------------------------------------------------------------
# Une seule partie à la fois, en mémoire. Les missions modifient la vraie configuration de la
# centrale (BADGES, LECTEURS) : la visite 3D en tient compte (porte refusée, badge révoqué...).
import copy
import random

BADGES_INIT = copy.deepcopy(BADGES)
LECTEURS_INIT = copy.deepcopy(LECTEURS)
STATUTS_BADGE = ("actif", "perdu", "révoqué")
ROLES = ("visiteur", "operateur", "technicien", "magasinier", "enseignant")

MISSIONS = {
    "B2": {
        "titre": "Le badge perdu", "domaine": "Badges", "temps_cible": 900,
        "resume": "Un badge d'opérateur a été perdu et quelqu'un s'en sert.",
        "fiche": ["C. Martin (opérateur, badge OPE-014, DESFire) déclare avoir perdu son badge à {heure}.",
                  "Mettez ce badge hors service dans la console d'administration.",
                  "Puis indiquez combien d'accès ont été accordés à ce badge depuis la déclaration de perte "
                  "(journal d'accès)."],
        "question": "Nombre d'accès accordés au badge OPE-014 depuis la déclaration",
        "indices": ["Le journal d'accès (/acces) liste chaque passage avec le badge, la porte, l'heure et la décision.",
                    "La centrale refuse tout badge dont le statut n'est pas « actif » : changez le statut de OPE-014.",
                    "Comptez les lignes « accès » du badge OPE-014 dont l'heure est postérieure à la déclaration."],
    },
    "B3": {
        "titre": "Moindre privilège", "domaine": "Badges", "temps_cible": 900,
        "resume": "Une nouvelle configuration des lecteurs donne de mauvais droits.",
        "fiche": ["L'intégrateur a déployé à {heure} une nouvelle configuration des lecteurs de badges.",
                  "Depuis, S. Petit (magasinier) est entré dans le local technique.",
                  "Remettez les droits de chaque porte en conformité avec les fiches de poste, "
                  "sans priver personne d'un accès légitime."],
        "fiches_de_poste": {"visiteur": "hall uniquement", "operateur": "atelier, salle de contrôle",
                            "technicien": "atelier, local technique, entrepôt", "magasinier": "atelier, entrepôt",
                            "enseignant": "toutes les portes"},
        "indices": ["Comparez porte par porte les rôles autorisés avec les fiches de poste.",
                    "Il y a trois écarts : deux droits en trop et un droit manquant.",
                    "Regardez le local technique, l'atelier (un visiteur ne dépasse pas le hall) et l'entrepôt "
                    "(le technicien y intervient)."],
    },
}
PENALITE_INDICE = (10, 20, 40)
jeu = {"score": 0, "terminees": {}, "en_cours": None, "tache": None}


def restaurer_centrale():
    BADGES[:] = copy.deepcopy(BADGES_INIT)
    LECTEURS.clear()
    LECTEURS.update(copy.deepcopy(LECTEURS_INIT))


def passage(lecteur_id, technos, origine):
    """Passage de badge simulé, journalisé exactement comme un passage réel (api_badge)."""
    lect, badge, techno, uid, refus = decide_acces(lecteur_id, technos)
    entry = {"ts": time.time(), "lecteur": lecteur_id, "porte": lect["porte"], "techno": techno, "uid": uid,
             "badge": badge["id"] if badge else None, "titulaire": badge["titulaire"] if badge else None,
             "role": badge["role"] if badge else None, "statut_badge": badge["statut"] if badge else None,
             "decision": "refus" if refus else "accès", "raison": refus or "", "origine": origine}
    journal_acces.append(entry)
    log("acces", **entry, simule=True)
    if refus:
        sup.event("avertissement", f"Accès refusé — {lect['porte']} : {refus} ({entry['titulaire'] or entry['uid']})")


async def badge_perdu_utilise():
    """B2 : quelqu'un utilise le badge trouvé, d'abord vite, puis toutes les 15 à 30 s."""
    attente = 8
    while True:
        await asyncio.sleep(attente)
        passage(random.choice(["atelier", "controle", "atelier"]), {"desfire": "04A3F2C1D9E280"}, "lecteur")
        attente = random.uniform(15, 30)


def demarrer_mission(mid):
    arreter_tache()
    restaurer_centrale()
    now = time.time()
    jeu["en_cours"] = {"id": mid, "debut": now, "indices": 0, "erreurs": 0}
    heure = time.strftime("%H:%M:%S", time.localtime(now))
    jeu["en_cours"]["heure"] = heure
    if mid == "B2":
        sup.event("information", f"Déclaration de perte du badge OPE-014 (C. Martin) à {heure}")
        jeu["tache"] = asyncio.get_running_loop().create_task(badge_perdu_utilise())
    elif mid == "B3":
        LECTEURS["technique"]["roles"].append("magasinier")
        LECTEURS["atelier"]["roles"].append("visiteur")
        LECTEURS["entrepot"]["roles"].remove("technicien")
        sup.event("information", f"Nouvelle configuration des lecteurs déployée par l'intégrateur à {heure}")
        passage("technique", {"125k": "2E00F1A2B3"}, "lecteur")


def arreter_tache():
    if jeu["tache"]:
        jeu["tache"].cancel()
        jeu["tache"] = None


def verifier_mission(reponse):
    """Retourne (réussie, message)."""
    mid = jeu["en_cours"]["id"]
    if mid == "B2":
        badge = next(b for b in BADGES if b["id"] == "OPE-014")
        if badge["statut"] == "actif":
            return False, "Le badge OPE-014 est toujours actif : il ouvre encore des portes."
        t0 = jeu["en_cours"]["debut"]
        n = sum(1 for e in journal_acces if e["badge"] == "OPE-014" and e["decision"] == "accès" and e["ts"] >= t0)
        try:
            ok = int(str(reponse).strip()) == n
        except ValueError:
            return False, "Indiquez un nombre d'accès."
        return (True, f"Badge neutralisé ; {n} accès frauduleux retrouvé{'s' if n > 1 else ''}.") if ok else \
               (False, "Le badge est bien neutralisé, mais le nombre d'accès ne correspond pas au journal.")
    if mid == "B3":
        ecarts = sum(len(set(LECTEURS[k]["roles"]) ^ set(LECTEURS_INIT[k]["roles"])) for k in LECTEURS)
        if ecarts:
            return False, f"Encore {ecarts} écart(s) avec les fiches de poste."
        return True, "Les droits de chaque porte correspondent aux fiches de poste."
    return False, "Mission inconnue."


def etat_jeu():
    ec = jeu["en_cours"]
    m = MISSIONS[ec["id"]] if ec else None
    return {
        "score": jeu["score"],
        "missions": [{"id": k, "titre": v["titre"], "domaine": v["domaine"], "resume": v["resume"],
                      "temps_cible": v["temps_cible"], "terminee": jeu["terminees"].get(k)} for k, v in MISSIONS.items()],
        "en_cours": None if not ec else {
            "id": ec["id"], "titre": m["titre"], "fiche": [l.format(heure=ec["heure"]) for l in m["fiche"]],
            "fiches_de_poste": m.get("fiches_de_poste"), "question": m.get("question"),
            "debut": ec["debut"], "maintenant": time.time(), "temps_cible": m["temps_cible"],
            "indices": m["indices"][:ec["indices"]], "indices_restants": len(m["indices"]) - ec["indices"],
            "prochain_cout": PENALITE_INDICE[ec["indices"]] if ec["indices"] < len(PENALITE_INDICE) else None,
            "erreurs": ec["erreurs"]},
    }


async def api_jeu(request):
    return web.json_response(etat_jeu())


async def api_jeu_action(request):
    action = request.match_info["action"]
    d = await request.json() if request.can_read_body else {}
    ec = jeu["en_cours"]
    if action == "demarrer":
        if d.get("id") not in MISSIONS:
            raise web.HTTPBadRequest(text="mission inconnue")
        demarrer_mission(d["id"])
        return web.json_response({"ok": True, **etat_jeu()})
    if action == "reinitialiser":
        arreter_tache()
        restaurer_centrale()
        journal_acces.clear()
        jeu.update(score=0, terminees={}, en_cours=None)
        sup.event("information", "Jeu réinitialisé : centrale d'accès remise dans son état d'origine")
        return web.json_response({"ok": True, **etat_jeu()})
    if not ec:
        raise web.HTTPConflict(text="aucune mission en cours")
    if action == "indice":
        if ec["indices"] < len(MISSIONS[ec["id"]]["indices"]):
            ec["indices"] += 1
        return web.json_response({"ok": True, **etat_jeu()})
    if action == "abandonner":
        arreter_tache()
        restaurer_centrale()
        jeu["en_cours"] = None
        return web.json_response({"ok": True, **etat_jeu()})
    if action == "verifier":
        ok, message = verifier_mission(d.get("reponse", ""))
        if not ok:
            ec["erreurs"] += 1
            return web.json_response({"ok": False, "message": message, **etat_jeu()})
        duree = time.time() - ec["debut"]
        m = MISSIONS[ec["id"]]
        points = 100 - sum(PENALITE_INDICE[:ec["indices"]]) - 15 * ec["erreurs"] + (20 if duree <= m["temps_cible"] else 0)
        points = max(0, points)
        jeu["score"] += points
        jeu["terminees"][ec["id"]] = {"points": points, "duree": round(duree), "indices": ec["indices"], "erreurs": ec["erreurs"]}
        arreter_tache()
        jeu["en_cours"] = None
        log("jeu_mission", mission=m["titre"], points=points, duree=round(duree))
        return web.json_response({"ok": True, "message": message, "points": points, **etat_jeu()})
    raise web.HTTPNotFound()


async def api_badge_statut(request):
    d = await request.json()
    badge = next((b for b in BADGES if b["id"] == d.get("id")), None)
    if not badge or d.get("statut") not in STATUTS_BADGE:
        raise web.HTTPBadRequest(text="badge ou statut inconnu")
    badge["statut"] = d["statut"]
    sup.event("information", f"Centrale d'accès : badge {badge['id']} ({badge['titulaire']}) → {badge['statut']}")
    log("acces_config", badge=badge["id"], statut=badge["statut"])
    return web.json_response({"ok": True})


async def api_lecteur_roles(request):
    d = await request.json()
    lect = LECTEURS.get(d.get("lecteur"))
    roles = d.get("roles")
    if not lect or not isinstance(roles, list) or any(r not in ROLES for r in roles):
        raise web.HTTPBadRequest(text="lecteur ou rôles invalides")
    lect["roles"] = [r for r in ROLES if r in roles]
    sup.event("information", f"Centrale d'accès : {lect['porte']} → {', '.join(lect['roles']) or 'aucun rôle'}")
    log("acces_config", lecteur=d["lecteur"], roles=lect["roles"])
    return web.json_response({"ok": True})


async def sans_cache(request, response):
    """Pages, scripts, styles et textures : le navigateur revalide à chaque chargement (304 si
    inchangé). Sans cela il peut garder des heures un ancien module JS après une mise à jour."""
    if not isinstance(response, web.WebSocketResponse):
        response.headers.setdefault("Cache-Control", "no-cache")


def make_app():
    app = web.Application()
    app.on_response_prepare.append(sans_cache)
    app.router.add_get("/", index)
    app.router.add_get("/consultation", index)
    app.router.add_get("/api/etat", api_state)
    app.router.add_get("/ws/{role}", websocket)
    app.router.add_static("/static/", STATIC)
    app.on_startup.append(on_startup)
    if MODE == "consultation":               # DMZ : ni visite, ni centrale d'accès, ni commande
        return app
    app.router.add_get("/visite", lambda r: web.FileResponse(os.path.join(STATIC, "visite.html")))
    app.router.add_get("/acces", lambda r: web.FileResponse(os.path.join(STATIC, "acces.html")))
    app.router.add_get("/api/acces", api_journal)
    app.router.add_post("/api/acces/badge", api_badge)
    app.router.add_post("/api/acces/sortie", api_sortie)
    # jeu en local (missions)
    app.router.add_get("/missions", lambda r: web.FileResponse(os.path.join(STATIC, "missions.html")))
    app.router.add_get("/api/jeu", api_jeu)
    app.router.add_post("/api/jeu/{action}", api_jeu_action)
    app.router.add_post("/api/acces/badge_statut", api_badge_statut)
    app.router.add_post("/api/acces/lecteur_roles", api_lecteur_roles)
    return app


if __name__ == "__main__":
    log("demarrage", mode=MODE, automate=None if MODE == "consultation" else f"{PLC_HOST}:{PLC_PORT}",
        http=HTTP_PORT, mqtt=MQTT_HOST or None)
    web.run_app(make_app(), port=HTTP_PORT, print=None)
