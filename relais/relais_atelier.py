#!/usr/bin/env python3
"""Relais de l'atelier NMT — lit les imprimantes du réseau local et publie
leur état sur Internet, pour que l'application y accède de n'importe où.

Tourne sur un petit appareil resté allumé à l'atelier (Raspberry Pi).

Vers Internet, il ne fait que sortir : il publie l'état des machines sur
ntfy.sh en HTTPS, et rien n'entre. Sur le réseau local, il ouvre en plus
un petit service (port 8765) qui sert la bibliothèque de gcodes et
l'historique des impressions au téléphone, et qui sait déposer un fichier
sur une machine. Ce service n'est joignable que depuis la maison.

Réglages dans relais.json, à côté de ce fichier :

{
  "sujet": "nmt-atelier-xxxxxxxx",
  "periode": 60,
  "publication": 900,
  "biblio": "/opt/relais-atelier/gcodes",
  "port_api": 8765,
  "jeton": "xxxxxxxxxxxxxxxx",
  "machines": [
    {"nom": "K2 Plus", "type": "moonraker", "hote": "10.1.2.57"},
    {"nom": "Bambu 1", "type": "bambu", "hote": "10.1.3.11",
     "serie": "01P00C462500170", "code": "xxxxxxxx"}
  ]
}
"""

import json
import zlib
import base64
import os
import socket
import ssl
import struct
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

import biblio as bibliotheque
import commerce
import entretien
import erreurs as erreurs_bambu
try:
    import annonces       # l'Echo de la chambre ; sans lui, le relais tourne quand même
except ImportError:
    annonces = None

ICI = os.path.dirname(os.path.abspath(__file__))
SERVEUR = "https://ntfy.sh/"


# --------------------------------------------------------------------------
# Creality / Klipper : Moonraker en HTTP sur le port 7125
# --------------------------------------------------------------------------

def http_json(url, delai=8):
    with urllib.request.urlopen(url, timeout=delai) as r:
        return json.loads(r.read().decode("utf-8"))


MATIERES_CREALITY = {
    "02001": "PLA-CF", "00006": "PLA-CF",
    "03001": "ABS", "07001": "ABS", "00004": "ABS",
    "06001": "PETG", "06002": "PETG", "00003": "PETG",
    "06003": "PETG-CF", "00014": "PETG-CF",
    "07002": "PC", "00021": "PC",
    "10001": "TPU", "16001": "TPU", "00005": "TPU", "00026": "TPU",
    "11001": "PA", "00008": "PA", "00023": "PA",
    "12002": "PA-CF", "12003": "PA-CF", "12004": "PA-CF", "12005": "PA-CF",
    "00009": "PA-CF", "00015": "PA-CF", "00016": "PA-CF", "00022": "PA-CF",
    "00025": "PA-CF",
    "19001": "ASA", "00007": "ASA", "00033": "ASA-CF",
    "00011": "PVA", "00012": "HIPS", "00020": "PET", "00032": "PCTG",
}
PLA_CREALITY = {
    "01001", "01002", "01004", "01601", "04001", "05001", "08001", "09001",
    "09002", "13001", "14001", "15001", "17001", "18001", "29001", "00001",
    "00002", "00024", "00035",
}


def matiere_creality(code):
    code = str(code or "").strip()
    if len(code) == 6:
        code = code[1:]
    if len(code) != 5:
        return ""
    if code in MATIERES_CREALITY:
        return MATIERES_CREALITY[code]
    return "PLA" if code in PLA_CREALITY else ""


def bobines_cfs(box):
    """Les bobines du CFS, module par module, emplacements A à D."""
    sorties = []
    for u in range(1, 5):
        mod = box.get("T%d" % u)
        if not isinstance(mod, dict) or str(mod.get("state", "")).lower() != "connect":
            continue
        couleurs = mod.get("color_value") or []
        matieres = mod.get("material_type") or []
        fabricants = mod.get("vender") or []
        for i, c in enumerate(couleurs[:4]):
            fab = str(fabricants[i] if i < len(fabricants) else "").strip()
            if fab.lower() == "none":
                continue
            c = str(c or "").strip()
            couleur = "#" + c[-6:] if len(c) >= 6 and not c.startswith("-") else ""
            type_ = matiere_creality(matieres[i] if i < len(matieres) else "")
            if not couleur and not type_:
                continue
            sorties.append({"slot": "T%d%s" % (u, "ABCD"[i]),
                            "type": type_ or "?", "color": couleur})
    return sorties


def normalise(etat):
    v = str(etat or "").lower()
    if "running" in v or "printing" in v:
        return "printing"
    if "pause" in v:
        return "paused"
    if "finish" in v or "complete" in v:
        return "finished"
    if "fail" in v or "error" in v:
        return "failed"
    if "prepare" in v or "slicing" in v:
        return "preparing"
    if "idle" in v or "standby" in v or "ready" in v:
        return "idle"
    return v or "unknown"


def lire_moonraker(m):
    base = "http://%s:%d" % (m["hote"], m.get("port", 7125))
    st = http_json(base + "/printer/objects/query"
                          "?print_stats&virtual_sdcard&display_status")["result"]["status"]
    ps = st.get("print_stats") or {}
    vs = st.get("virtual_sdcard") or {}
    fichier = ps.get("filename") or ""
    ecoule = float(ps.get("print_duration") or 0)
    avance = float(vs.get("progress") or 0)

    reste = -1
    # Ce que le trancheur a prévu pour ce fichier : c'est à ça qu'on
    # reconnaîtra, côté Pi, quel plateau de la bibliothèque est en train de
    # sortir — quand l'impression a été lancée sur l'écran de la machine et
    # que personne n'a dit au relais de quoi il s'agissait.
    prevu = {}
    if fichier:
        try:
            meta = http_json(base + "/server/files/metadata?filename="
                             + urllib.parse.quote(fichier))["result"]
            estime = float(meta.get("estimated_time") or 0)
            if estime > 0:
                prevu["minutes"] = int(round(estime / 60.0))
            poids = meta.get("filament_weight_total")
            if poids:
                prevu["grammes"] = int(round(float(poids)))
            if estime > 0 and ecoule > 0:
                reste = round((estime - ecoule) / 60.0)
        except Exception:
            pass
    if reste < 0 and avance > 0.01 and ecoule > 0:
        reste = round((ecoule * (1 - avance) / avance) / 60.0)

    out = {"ok": True, "kind": "moonraker", "state": normalise(ps.get("state")),
           "file": fichier, "percent": int(round(avance * 100)),
           "remaining": max(0, reste), "prevu": prevu, "ams": []}
    try:
        box = http_json(base + "/printer/objects/query?box")["result"]["status"].get("box")
        if box:
            out["ams"] = bobines_cfs(box)
    except Exception:
        pass
    return out


# --------------------------------------------------------------------------
# Bambu : MQTT sur le port 8883, code d'accès LAN — client minimal
# --------------------------------------------------------------------------

def _mqtt_longueur(n):
    b = b""
    while True:
        d, n = n % 128, n // 128
        b += bytes([d | 128 if n else d])
        if not n:
            return b


def _mqtt_texte(s):
    s = s.encode()
    return struct.pack(">H", len(s)) + s


def _recevoir(s, n):
    b = b""
    while len(b) < n:
        c = s.recv(n - len(b))
        if not c:
            raise EOFError("connexion fermée")
        b += c
    return b


def _paquet(s):
    entete = _recevoir(s, 1)[0]
    mult, val = 1, 0
    while True:
        x = _recevoir(s, 1)[0]
        val += (x & 127) * mult
        mult *= 128
        if not x & 128:
            break
    return entete >> 4, _recevoir(s, val)


def puce_bambu(t):
    """Ce que la puce RFID d'une bobine Bambu dit d'elle.

    L'identifiant est propre à la bobine physique : c'est lui qui permet de
    la reconnaître quand elle change de machine. Une bobine sans puce (une
    Sunlu, par exemple) le rapporte tout à zéro, et n'en a donc pas. Le
    niveau est un pourcentage estimé par l'AMS, -1 quand il ne sait pas.
    """
    out = {}
    uuid = str(t.get("tray_uuid") or "").strip()
    if uuid and uuid.strip("0"):
        out["uuid"] = uuid
    try:
        r = int(t.get("remain", -1))
        if 0 <= r <= 100:
            out["remain"] = r
    except (TypeError, ValueError):
        pass
    try:
        w = int(float(t.get("tray_weight") or 0))
        if w > 0:
            out["poids"] = w
    except (TypeError, ValueError):
        pass
    for cle, nom in (("tray_sub_brands", "produit"), ("tray_info_idx", "idx")):
        v = str(t.get(cle) or "").strip()
        if v:
            out[nom] = v
    return out


def lire_bambu(m, duree=15):
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    s = ctx.wrap_socket(socket.create_connection((m["hote"], 8883), timeout=10))
    complet, partiel = None, None
    try:
        tete = _mqtt_texte("MQTT") + bytes([4, 0xC2]) + struct.pack(">H", 30)
        corps = (_mqtt_texte("relais-nmt-%d" % int(time.time()))
                 + _mqtt_texte("bblp") + _mqtt_texte(m["code"]))
        s.sendall(bytes([0x10]) + _mqtt_longueur(len(tete + corps)) + tete + corps)
        t, b = _paquet(s)
        if t != 2 or b[1] != 0:
            raise Exception("refusé par la machine — code d'accès LAN ou numéro de série erroné")

        sujet = "device/%s/report" % m["serie"]
        ab = struct.pack(">H", 1) + _mqtt_texte(sujet) + b"\x00"
        s.sendall(bytes([0x82]) + _mqtt_longueur(len(ab)) + ab)
        dem = json.dumps({"pushing": {"sequence_id": "1", "command": "pushall"}}).encode()
        pub = _mqtt_texte("device/%s/request" % m["serie"]) + dem
        s.sendall(bytes([0x30]) + _mqtt_longueur(len(pub)) + pub)

        fin = time.time() + duree
        s.settimeout(1)
        while time.time() < fin and complet is None:
            try:
                t, b = _paquet(s)
            except socket.timeout:
                continue
            if t != 3:
                continue
            lt = struct.unpack(">H", b[:2])[0]
            try:
                msg = json.loads(b[2 + lt:].decode("utf-8")).get("print") or {}
            except Exception:
                continue
            etat = "gcode_state" in msg or "mc_percent" in msg
            bobines = "ams" in msg or "vt_tray" in msg
            if etat and bobines:
                complet = msg
            elif etat and partiel is None:
                partiel = msg
    finally:
        try:
            s.close()
        except Exception:
            pass

    p = complet or partiel
    if p is None:
        raise Exception("aucune donnée reçue en %d s" % duree)

    bobines = []
    ams = p.get("ams") or {}
    # L'emplacement que la machine tire en ce moment. C'est lui qui permet
    # a l'app de retirer les grammes de la bonne bobine : sans ca, avec
    # quatre bobines dans l'AMS, personne ne sait laquelle a imprime.
    #
    # Lu defensivement : le champ n'est pas documente publiquement et son
    # absence ne doit rien casser. Quand il manque, l'app demande.
    slot_actif = ""
    brut_slot = ams.get("tray_now")
    if brut_slot is None:
        brut_slot = (p.get("vt_tray") or {}).get("id")
    try:
        n = int(str(brut_slot).strip())
        # 254 et 255 designent la bobine exterieure chez Bambu
        slot_actif = "ext" if n >= 254 else str(n)
    except (TypeError, ValueError):
        slot_actif = ""

    try:
        presentes = int(str(ams.get("tray_exist_bits", "0")), 16)
    except Exception:
        presentes = 0
    for i, unite in enumerate(ams.get("ams") or []):
        num = int(unite.get("id", i))
        for j, t in enumerate(unite.get("tray") or []):
            idx = int(t.get("id", j))
            type_ = str(t.get("tray_type") or "")
            occupe = (presentes >> (num * 4 + idx)) & 1
            if not type_ and occupe:
                bobines.append({"slot": str(idx), "type": "?", "color": "", "inconnue": True})
            elif type_:
                c = str(t.get("tray_color") or "")
                b = {"slot": str(idx), "type": type_,
                     "color": "#" + c[:6] if len(c) >= 6 else "",
                     # l'indice que la machine attend dans ams_mapping :
                     # quatre emplacements par AMS, et un AMS-HT (id 128
                     # et plus) n'en a qu'un, qui porte son propre numéro
                     "tray": num if num >= 128 else num * 4 + idx}
                b.update(puce_bambu(t))
                bobines.append(b)
    ext = p.get("vt_tray") or {}
    if ext.get("tray_type"):
        c = str(ext.get("tray_color") or "")
        bobines.append({"slot": "ext", "type": ext["tray_type"],
                        "color": "#" + c[:6] if len(c) >= 6 else "", "tray": 254})

    fichier = p.get("subtask_name") or p.get("gcode_file") or ""

    # Ce que la machine dit d'elle-même, gardé tel quel. Un .gcode.3mf peut
    # contenir plusieurs plateaux, et rien dans la documentation publique ne
    # dit si la P1S annonce lequel elle imprime. On enregistre donc ses
    # champs bruts : une vraie impression multi-plateaux tranchera.
    brut = {}
    for champ in ("gcode_file", "subtask_name", "subtask_id", "task_id",
                  "print_type", "job_id", "mc_print_sub_stage", "layer_num",
                  "total_layer_num"):
        if p.get(champ) not in (None, ""):
            brut[champ] = p.get(champ)
    for champ in p:
        if "plate" in champ.lower() and p.get(champ) not in (None, ""):
            brut[champ] = p.get(champ)

    # Une Bambu n'annonce pas ce que le trancheur avait prévu, seulement ce
    # qui reste. Au début de l'impression c'est la même chose ; plus loin on
    # extrapole sur l'avancement. Ça suffit à distinguer deux plateaux d'un
    # même fichier, ce n'est pas fait pour vérifier une horloge.
    prevu = {}
    reste_min = int(p.get("mc_remaining_time", -1))
    avance = int(p.get("mc_percent", -1))
    if reste_min > 0 and 0 <= avance <= 90:
        prevu["minutes"] = int(round(reste_min * 100.0 / (100 - avance)))

    # Les ennuis de la machine, ceux que Bambu Handy notifie. Un message
    # partiel n'en parle pas : None, et le relevé garde ceux d'avant.
    erreurs = erreurs_bambu.decoder(p)
    if erreurs is None and partiel is not None and complet is not None:
        erreurs = erreurs_bambu.decoder(partiel)
    for champ in ("print_error", "mc_print_error_code", "print_type"):
        if p.get(champ) not in (None, "", 0, "0"):
            brut[champ] = p.get(champ)

    return {"ok": True, "kind": "bambu", "state": normalise(p.get("gcode_state")),
            "erreurs": erreurs,
            "erreur": erreurs_bambu.principale(erreurs) if erreurs is not None else None,
            "brut": brut, "prevu": prevu, "slot": slot_actif,
            "file": fichier, "percent": int(p.get("mc_percent", -1)),
            "remaining": int(p.get("mc_remaining_time", -1)),
            "nozzle": p.get("nozzle_temper", 0), "bed": p.get("bed_temper", 0),
            "ams": bobines}


# --------------------------------------------------------------------------
# Relevé et publication
# --------------------------------------------------------------------------

def lisible(e, hote):
    t = str(e).lower()
    if "code d'accès" in t or "not authorized" in t:
        return str(e)
    if "timed out" in t or "timeout" in t:
        return "pas de réponse de %s — machine éteinte ?" % hote
    if "refused" in t:
        return "%s refuse la connexion — service coupé ?" % hote
    if "unreachable" in t or "no route" in t:
        return "%s hors du réseau" % hote
    return str(e)[:120]


# Dernière lecture réussie de chaque machine, gardée d'un cycle à l'autre.
DERNIERS = {}

# Au-delà, on cesse de republier l'ancienne lecture : la machine est
# vraiment partie, et il vaut mieux le dire que de montrer du périmé.
PEREMPTION = 15 * 60 * 1000


def relever(machines):
    etats = {}
    for m in machines:
        cle = m["hote"]
        debut = time.time()
        try:
            etat = lire_moonraker(m) if m["type"] == "moonraker" else lire_bambu(m)
        except Exception as e:
            etat = {"ok": False, "kind": m["type"], "error": lisible(e, m["hote"])}
        etat["nom"] = m.get("nom", m["hote"])
        etat["at"] = int(time.time() * 1000)
        etat["ms"] = int((time.time() - debut) * 1000)

        if etat.get("ok"):
            if etat.get("kind") == "bambu" and etat.get("erreurs") is None:
                # rien appris sur les erreurs à ce tour : on garde celles
                # du tour d'avant plutôt que de les effacer
                garde = DERNIERS.get(cle) or {}
                etat["erreurs"] = garde.get("erreurs")
                etat["erreur"] = garde.get("erreur") or ""
            if etat.get("erreur") is None:
                etat["erreur"] = ""
            DERNIERS[cle] = etat
        else:
            # Une lecture ratée ne doit pas effacer la précédente : une
            # Bambu qui met trop longtemps à répondre ferait sinon
            # disparaître l'impression en cours de l'écran pendant une
            # minute. On republie la dernière bonne, datée et signalée.
            garde = DERNIERS.get(cle)
            if garde and (etat["at"] - garde.get("at", 0)) <= PEREMPTION:
                raison = etat.get("error", "")
                etat = dict(garde)
                etat["stale"] = True
                if raison:
                    etat["staleError"] = raison
        etats[cle] = etat
    return etats


# ntfy.sh n'accepte que 250 messages par jour sans compte. Une publication
# par minute en ferait 1440 : le quota tombe en quatre heures et l'état des
# machines ne sort plus de l'atelier jusqu'au lendemain. On ne publie donc
# que lorsqu'il s'est passé quelque chose, plus une publication de principe
# de temps en temps pour que l'app ait toujours un relevé frais.
#
# Les machines, elles, restent relevées chaque minute : c'est gratuit, ça
# sert au service local et à l'historique, et c'est ce qui permet de voir
# un changement.

PUBLICATION = {"at": 0, "signature": None, "muet_jusqu_a": 0}

# Le rythme du relevé de principe, tel qu'il est réglé pour ce tour. Il
# voyage avec le relevé parce que l'app doit pouvoir juger un silence :
# sans le rythme, elle le compare à la période de relève — une minute — et
# conclut que le Pi est éteint alors qu'il se repose simplement entre deux
# relevés de principe, quinze minutes plus loin.
RYTHME = {"repos": 900}

# le pourcentage d'avancement n'entre pas dans la signature : il bouge en
# permanence, et l'app recalcule la fin prévue depuis l'heure du relevé
def signature(etats):
    out = []
    for cle in sorted(etats):
        e = etats[cle]
        bobines = ",".join("%s:%s:%s" % (b.get("slot"), b.get("type"), b.get("color"))
                           for b in (e.get("ams") or []))
        out.append("|".join(str(x) for x in (
            cle, e.get("ok"), e.get("state"), e.get("file"), e.get("erreur", ""),
            e.get("stale", False), bobines)))
    return "\n".join(out)


def signature_de(envois):
    return "|".join("%s:%s:%d" % (e["id"], e["etat"],
                                  (e["octets"] * 10 // e["total"]) if e["total"] else 0)
                    for e in envois)


def signature_envois():
    """L'avancement, arrondi au dixième. Republier pour un pour-cent de plus
    ne vaut pas un message ; et le quota de ntfy est de 250 par jour, dont
    96 vont déjà au relevé de principe. Dix crans par envoi, pas plus."""
    return "|".join("%s:%s:%d" % (e["id"], e["etat"],
                                  (e["octets"] * 10 // e["total"]) if e["total"] else 0)
                    for e in bibliotheque.envois_publics())


def faut_publier(etats, repos):
    """(oui, pourquoi) — le pourquoi part dans le journal."""
    maintenant = time.time()
    if maintenant < PUBLICATION["muet_jusqu_a"]:
        return False, "quota ntfy atteint"
    sig = signature(etats)
    if sig != PUBLICATION["signature"]:
        return True, "changement"
    envois = signature_envois()
    if envois != PUBLICATION.get("envois", ""):
        return True, "envoi en cours"
    if maintenant - PUBLICATION["at"] >= repos:
        return True, "relevé de principe"
    return False, "rien de neuf"


def noter_publication(etats, sig_envois):
    """On enregistre comme publié ce qui l'a vraiment été. Recalculer la
    signature APRÈS le POST vers ntfy enregistrait l'état d'arrivée alors
    qu'on avait publié celui du départ : un envoi qui se terminait pendant
    ces quelques centaines de millisecondes passait pour publié sans l'être,
    et la barre restait figée en « en cours » jusqu'à disparaître."""
    PUBLICATION["at"] = time.time()
    PUBLICATION["signature"] = signature(etats)
    PUBLICATION["envois"] = sig_envois
    PUBLICATION["muet_jusqu_a"] = 0


def lire_ordres(sujet, depuis):
    """Les ordres que l'app a publiés sur le canal depuis la dernière fois.

    C'est le chemin de retour : hors de l'atelier, l'app ne peut pas appeler
    le service local, alors elle publie et le relais vient lire."""
    url = SERVEUR + urllib.parse.quote(sujet) + "/json?poll=1&since=" + str(depuis)
    req = urllib.request.Request(url, headers={"User-Agent": "relais-atelier/1"})
    with urllib.request.urlopen(req, timeout=15) as rep:
        brut = rep.read().decode("utf-8", "replace")
    ordres = []
    for ligne in brut.splitlines():
        ligne = ligne.strip()
        if not ligne:
            continue
        try:
            evt = json.loads(ligne)
            if evt.get("event") != "message":
                continue
            charge = json.loads(evt.get("message") or "{}")
        except ValueError:
            continue
        if charge.get("t") == "ordre":
            ordres.append(charge)
    return ordres


def publier_corps(sujet, corps, titre):
    req = urllib.request.Request(SERVEUR + urllib.parse.quote(sujet),
                                 data=corps.encode("utf-8"), method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("Title", titre)
    req.add_header("Priority", "min")
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.status


# Au-delà de 4096 octets, ntfy ne transmet plus un message comme du texte :
# il en fait une pièce jointe, et ni l'app ni Alexa n'y trouvent plus de
# relevé. Six machines avec les puces de leurs bobines dépassent ce seuil.
# Le JSON d'un relevé se répète énormément et se compresse d'un facteur 4
# ou 5 ; on ne le compresse qu'au-delà de ce seuil, pour qu'une app pas
# encore mise à jour continue de lire un relevé qui tient en clair.
SEUIL_CLAIR = 3500
LIMITE_NTFY = 4096


def emballer_releve(charge):
    clair = json.dumps(charge, ensure_ascii=False).encode("utf-8")
    if len(clair) <= SEUIL_CLAIR:
        return clair
    z = base64.b64encode(zlib.compress(clair, 9)).decode("ascii")
    corps = json.dumps({"v": charge.get("v", 1), "at": charge.get("at"),
                        "z": z}).encode("utf-8")
    if len(corps) > LIMITE_NTFY:
        print("Attention : relevé de %d octets même compressé, ntfy en fera "
              "une pièce jointe." % len(corps), file=sys.stderr)
    return corps


def deballer_releve(charge):
    """L'inverse, pour les tests et le diagnostic."""
    if isinstance(charge, dict) and "z" in charge:
        return json.loads(zlib.decompress(base64.b64decode(charge["z"])).decode("utf-8"))
    return charge


def publier(sujet, etats, envois=None):
    # les champs bruts des machines servent au diagnostic sur place ; ntfy
    # limite un message à quelques kilo-octets, ils n'y vont pas. « prevu »
    # non plus : il ne sert qu'ici, à reconnaître le plateau qui tourne.
    legers = dict((k, dict((c, v) for c, v in e.items()
                           if c not in ("brut", "prevu", "slot", "erreurs")))
                  for k, e in etats.items())
    # les envois en cours voyagent avec le relevé : c'est le seul message
    # que le relais publie de toute façon chaque minute, et une barre de
    # progression qui coûterait un message par pour-cent viderait le quota
    # de ntfy en une après-midi
    charge = {"v": 1, "at": int(time.time() * 1000), "machines": legers,
              "envois": bibliotheque.envois_publics()
                        if envois is None else envois}
    # ce que la boutique affiche voyage avec le relevé : sans ça, l'app
    # demande à Nathan de régler un délai qu'elle ne sait pas lire
    if VITRINE:
        charge["vitrine"] = VITRINE
    # l'etat du Pi lui-meme : l'app doit pouvoir dire « le partage est
    # arrete » plutot que de laisser Nathan deviner pourquoi Windows ne
    # montre plus rien
    try:
        pi = entretien.etat()
        pi["repos"] = int(RYTHME["repos"])
        charge["pi"] = pi
    except Exception:
        pass
    # Les dernières impressions conclues, avec leur poids : l'app en retire
    # les grammes de la bobine chargée dans la machine. Le stock vit sur le
    # téléphone, pas ici, et c'est le relevé qui le lui dit.
    consos = bibliotheque.consos_publiques()
    if consos:
        charge["consos"] = consos
    corps = emballer_releve(charge)
    req = urllib.request.Request(SERVEUR + sujet, data=corps, method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("Title", "atelier")
    req.add_header("Priority", "min")  # pas de notification, juste du stockage
    with urllib.request.urlopen(req, timeout=15) as r:
        return r.status


# Les alertes : une vraie notification, tout de suite, sur un canal à part.
#
# Le relevé part en priorité « min » pour ne réveiller personne, et l'app ne
# le relit qu'au quart d'heure : une panne à 14 h 02 se voyait à 14 h 15.
# Les fins et les erreurs partent donc aussi, à l'instant où le relais les
# voit, sur <sujet>-alertes. L'app ntfy abonnée à ce canal sonne comme
# Bambu Handy. Quelques messages par jour : le quota tient.
def _duree_dite(minutes):
    m = int(minutes or 0)
    return "en %d h %02d" % (m // 60, m % 60) if m >= 60 else "en %d min" % m


def sujet_alertes(c):
    return str(c.get("alertes") or (c.get("sujet", "") + "-alertes"))


def alerter(c, titre, texte, urgent=False, etiquette="printer"):
    if c.get("alertes") is False or not c.get("sujet"):
        return False
    if time.time() < PUBLICATION["muet_jusqu_a"]:
        return False
    req = urllib.request.Request(SERVEUR + urllib.parse.quote(sujet_alertes(c)),
                                 data=texte.encode("utf-8"), method="POST")
    # ntfy lit les en-têtes en latin-1 : un titre accentué passe par la
    # forme encodée qu'il sait décoder
    req.add_header("Title", "=?UTF-8?B?%s?=" % base64.b64encode(titre.encode("utf-8")).decode())
    req.add_header("Priority", "high" if urgent else "default")
    req.add_header("Tags", etiquette)
    with urllib.request.urlopen(req, timeout=15) as r:
        return r.status == 200


def charger_reglages():
    chemin = os.path.join(ICI, "relais.json")
    if not os.path.exists(chemin):
        print("Fichier relais.json manquant à côté du programme.", file=sys.stderr)
        sys.exit(2)
    with open(chemin, encoding="utf-8") as f:
        c = json.load(f)
    if not c.get("sujet"):
        print("Le champ « sujet » est vide dans relais.json.", file=sys.stderr)
        sys.exit(2)
    return c


def demarrer_api(c, machines):
    """Ouvre le service du réseau local. S'il ne peut pas s'ouvrir, le
    relais continue à publier : la bibliothèque n'est qu'un supplément."""
    racine = c.get("biblio") or os.path.join(ICI, "gcodes")
    familles = []
    for m in machines:
        f = bibliotheque.famille_de(m)
        if f not in familles:
            familles.append(f)
    biblio = bibliotheque.Bibliotheque(racine, familles)
    contexte = bibliotheque.Contexte(biblio, machines, c.get("jeton"))
    commerce.SERVEUR = SERVEUR
    port = int(c.get("port_api", 8765))
    try:
        bibliotheque.servir(contexte, port)
        print("Bibliothèque servie sur http://%s:%d — %s%s"
              % (bibliotheque.adresse_locale(), port, biblio.racine,
                 "" if c.get("jeton") else " (aucun jeton : réseau local seul)"),
              flush=True)
    except Exception as e:
        print("Service local non ouvert (%s) : le relais publie quand même."
              % e, file=sys.stderr, flush=True)
        contexte = None
    return biblio, contexte


# La table des libellés d'erreurs Bambu est relue chaque jour ; elle ne se
# retélécharge que si elle a plus d'une semaine.
TABLE_ERREURS = {"at": 0}


# La boutique n'est prévenue qu'une fois par heure : un délai de
# fabrication ne change pas à la minute, et chaque écriture coûte du quota.
BOUTIQUE = {"at": 0}


# Le dernier calcul, gardé pour que le relevé l'emporte : l'app montre ce
# que la boutique annonce, et d'où le chiffre vient.
VITRINE = {}


def prevenir_boutique(c, biblio, machines, commandes, vitrine, boutique,
                      forcer=False):
    """Apprendre les commandes, calculer le délai, le dire à la boutique.

    Renvoie une phrase pour le journal, ou None s'il n'y avait rien à
    faire. Toute panne est rendue telle quelle : une boutique qui affiche
    un délai faux est pire qu'une boutique qui n'en affiche pas."""
    lignes, at = commerce.lire_compta(c["sujet"])
    neuves = commandes.maj(lignes, at)
    commandes.oublier_expediees()

    d = commerce.delai(commandes.en_cours(), biblio.index(), machines,
                       bibliotheque.famille_de, vitrine.etat().get("marge", 0))
    valeurs = vitrine.a_envoyer(d["jours"])

    oui, pourquoi = vitrine.faut_envoyer(valeurs)
    VITRINE.clear()
    VITRINE.update({
        "jours": d["jours"], "heures": d["heures"],
        "par_famille": d["par_famille"], "machines": d["machines"],
        "marge": d["marge"], "commandes": d["commandes"],
        "sans_fichier": d["sans_fichier"],
        "peinture": dict(vitrine.etat()["peinture"]),
        "envoye_at": int(float(vitrine.etat().get("at") or 0) * 1000),
        "boutique": ("" if boutique and boutique.prete()
                     else (boutique.pourquoi_pas() if boutique
                           else "aucune boutique configurée")),
    })
    if not (oui or forcer):
        return ("%d commande(s) apprise(s), délai %d j — %s"
                % (neuves, d["jours"], pourquoi)) if neuves else None
    if not boutique or not boutique.prete():
        return ("délai %d j calculé, mais pas envoyé : %s"
                % (d["jours"],
                   boutique.pourquoi_pas() if boutique
                   else "aucune boutique configurée"))

    valeurs["lead_time_updated_at"] = ("date_time", commerce.horodatage())
    boutique.ecrire(valeurs)
    vitrine.noter_envoi({k: v for k, v in valeurs.items()
                         if k != "lead_time_updated_at"})
    return ("boutique prévenue : délai %d j (%s) — %s"
            % (d["jours"],
               ", ".join("%s %.0f h" % (f, h) for f, h in sorted(d["par_famille"].items()))
               or "rien à sortir",
               pourquoi))


def main():
    c = charger_reglages()
    periode = max(30, int(c.get("periode", 60)))
    repos = max(120, int(c.get("publication", 900)))
    RYTHME["repos"] = repos
    unique = "--une-fois" in sys.argv
    machines = c.get("machines") or []
    biblio, contexte = demarrer_api(c, machines)
    # le « cloud » de l'atelier : chaque fichier de la bibliothèque copié sur
    # la clé ou la carte de chaque machine de sa famille
    if c.get("synchro") is not False:
        try:
            import synchro
            synchro.Synchro(biblio.racine, machines,
                            journal=lambda t: print("%s — %s" % (time.strftime("%H:%M:%S"), t),
                                                    flush=True)).demarrer()
            print("Synchro des fichiers vers les machines : active", flush=True)
        except Exception as e:
            print("Synchro des fichiers impossible : %s" % e, file=sys.stderr, flush=True)
    commandes = commerce.Commandes(os.path.join(biblio.racine, "commandes.json"))
    vitrine = commerce.Vitrine(os.path.join(biblio.racine, "vitrine.json"))
    sh = c.get("shopify") or {}
    boutique = commerce.Boutique(sh.get("domaine"), sh.get("jeton"),
                                 sh.get("version") or "2026-04")
    if c.get("marge_delai") is not None:
        vitrine.regler(marge=c.get("marge_delai"))
    print("Boutique : %s" % ("%s, délai publié chaque heure" % boutique.domaine
                             if boutique.prete() else "non configurée"), flush=True)
    # au démarrage on regarde deux heures en arrière, pour reprendre un ordre
    # publié pendant que le Pi redémarrait ; ensuite une fenêtre glissante
    derniers_ordres = "2h"
    # les erreurs des machines : la table des libellés se télécharge en
    # fond, et chaque erreur s'écrit dans erreurs/<machine>.txt
    def dire(m):
        print("%s — %s" % (time.strftime("%H:%M:%S"), m), flush=True)
    modeles = [m.get("serie") for m in c.get("machines") or [] if m.get("type") == "bambu"]
    erreurs_bambu.charger_en_fond(biblio.racine, journal=dire, modeles=modeles)
    TABLE_ERREURS["at"] = time.time()
    carnet = erreurs_bambu.Journal(biblio.racine)
    print("Erreurs des machines écrites dans %s" % carnet.dossier, flush=True)

    chambre = None
    if annonces is not None:
        chambre = annonces.Annonces(c.get("alexa"),
                                    os.path.join(biblio.racine, "annonces.json"))
    print("Echo de la chambre : %s" % ("annonce les fins" if chambre and chambre.pret()
                                       else "non configuré"), flush=True)
    while True:
        debut = time.time()
        etats = relever(machines)
        try:
            import synchro
            synchro.OCCUPEES.clear()
            synchro.OCCUPEES.update(e.get("nom") or k for k, e in etats.items()
                                    if e.get("state") in ("printing", "paused", "preparing"))
        except Exception:
            pass
        if contexte is not None:
            contexte.etats = etats
        try:
            for ligne in carnet.noter(etats):
                print("%s — erreurs : %s" % (time.strftime("%H:%M:%S"), ligne[20:]),
                      flush=True)
            for nom, er, e in erreurs_bambu.a_notifier(carnet.nouvelles):
                try:
                    alerter(c, "%s — %s" % (nom, "en pause" if e.get("state") == "paused"
                                            else er.get("gravite") or "alerte"),
                            erreurs_bambu.phrase(er) + (("\n" + e["file"]) if e.get("file") else ""),
                            urgent=er.get("niveau", 3) <= 2, etiquette="warning")
                except Exception as x:
                    print("%s — alerte non envoyée : %s" % (time.strftime("%H:%M:%S"), x),
                          file=sys.stderr, flush=True)
        except Exception as e:
            print("%s — journal des erreurs impossible : %s"
                  % (time.strftime("%H:%M:%S"), e), file=sys.stderr, flush=True)
        if time.time() - TABLE_ERREURS["at"] > 24 * 3600:
            TABLE_ERREURS["at"] = time.time()
            erreurs_bambu.charger_en_fond(biblio.racine, journal=dire, modeles=modeles)
        lignes = bibliotheque.suivre(biblio, etats)
        for ligne in lignes:
            print("%s — %s : %s %s en %d min"
                  % (time.strftime("%H:%M:%S"), ligne["machine"], ligne["etat"],
                     ligne["fichier"], ligne["minutes"]), flush=True)
            if ligne["etat"] in ("fini", "échec"):
                try:
                    alerter(c, "%s — %s" % (ligne["machine"],
                                            "impression terminée" if ligne["etat"] == "fini"
                                            else "impression en échec"),
                            "%s\n%s" % (ligne["fichier"], _duree_dite(ligne["minutes"])),
                            urgent=ligne["etat"] != "fini",
                            etiquette="white_check_mark" if ligne["etat"] == "fini" else "x")
                except Exception as x:
                    print("%s — alerte non envoyée : %s" % (time.strftime("%H:%M:%S"), x),
                          file=sys.stderr, flush=True)
        # --- l'Echo de la chambre : dit maintenant, ou au réveil -----
        if chambre is not None:
            try:
                chambre.noter(lignes)
                dit = chambre.parler()
                if dit:
                    print("%s — Echo : « %s »" % (time.strftime("%H:%M:%S"), dit),
                          flush=True)
            except urllib.error.HTTPError as e:
                print("%s — Echo muet (Voice Monkey HTTP %s)"
                      % (time.strftime("%H:%M:%S"), e.code), file=sys.stderr, flush=True)
            except Exception as e:
                print("%s — Echo muet : %s" % (time.strftime("%H:%M:%S"), e),
                      file=sys.stderr, flush=True)
        joignables = sum(1 for e in etats.values() if e.get("ok"))
        datees = sum(1 for e in etats.values() if e.get("stale"))
        # --- les ordres venus de l'app, appliqués avant de republier ---
        if c.get("sujet"):
            try:
                for ordre in lire_ordres(c["sujet"], derniers_ordres):
                    dit = bibliotheque.appliquer_ordre(biblio, ordre,
                                                       c.get("jeton"), machines,
                                                       vitrine)
                    if dit:
                        print("%s — %s" % (time.strftime("%H:%M:%S"), dit), flush=True)
                        bibliotheque.oublier_publication()
                    if ordre.get("quoi") == "vitrine":
                        # il vient de décider quelque chose : la boutique le
                        # saura à ce tour-ci, pas à l'heure suivante
                        BOUTIQUE["at"] = 0
                # Le rattrapage est fini : ce qui arrivera maintenant est
                # publié par quelqu'un qui regarde l'app, et le matériel
                # peut obéir. Avant cette ligne, il n'obéit pas.
                bibliotheque.fin_du_rattrapage()
                derniers_ordres = "70s"
            except Exception as e:
                print("%s — lecture des ordres impossible : %s"
                      % (time.strftime("%H:%M:%S"), e), file=sys.stderr, flush=True)

        # --- la boutique, une fois par heure -------------------------
        if c.get("sujet") and (time.time() - BOUTIQUE["at"] >= 3600 or unique):
            BOUTIQUE["at"] = time.time()
            try:
                dit = prevenir_boutique(c, biblio, machines, commandes,
                                        vitrine, boutique, forcer=unique)
                if dit:
                    print("%s — %s" % (time.strftime("%H:%M:%S"), dit), flush=True)
            except Exception as e:
                print("%s — boutique non prévenue : %s"
                      % (time.strftime("%H:%M:%S"), e), file=sys.stderr, flush=True)

        oui, pourquoi = faut_publier(etats, repos)
        if oui or unique:
            try:
                # la liste exacte qu'on publie, figée AVANT le POST, et
                # sa signature prise sur cette liste-là : sinon un envoi
                # qui se termine pendant le POST passe pour publié
                envois = bibliotheque.envois_publics()
                publier(c["sujet"], etats, envois)
                noter_publication(etats, signature_de(envois))
                print("%s — %d/%d machines%s, publié (%s)"
                      % (time.strftime("%H:%M:%S"), joignables, len(etats),
                         (", %d datée%s" % (datees, "s" if datees > 1 else "")) if datees else "",
                         pourquoi),
                      flush=True)
            except urllib.error.HTTPError as e:
                if e.code == 429:
                    # quota journalier de ntfy : réessayer chaque minute ne fait
                    # que remplir le journal. On se tait une demi-heure.
                    PUBLICATION["muet_jusqu_a"] = time.time() + 1800
                    print("%s — quota ntfy atteint (250 messages par jour sans "
                          "compte) : publication suspendue 30 min. Les machines "
                          "restent visibles sur le réseau de l'atelier."
                          % time.strftime("%H:%M:%S"), file=sys.stderr, flush=True)
                else:
                    print("%s — publication refusée (HTTP %s)"
                          % (time.strftime("%H:%M:%S"), e.code), file=sys.stderr, flush=True)
            except Exception as e:
                print("%s — publication impossible : %s" % (time.strftime("%H:%M:%S"), e),
                      file=sys.stderr, flush=True)

        # --- la bibliothèque, pour qu'elle soit lisible hors de l'atelier ---
        if c.get("sujet") and time.time() >= PUBLICATION["muet_jusqu_a"]:
            try:
                # Republier avant que le canal ne l'oublie : sans ça, une
                # bibliothèque qui ne change pas finit par disparaître et
                # l'onglet Fichiers se vide hors de l'atelier.
                if bibliotheque.publication_perimee():
                    bibliotheque.oublier_publication()
                lots = bibliotheque.lots_biblio(biblio.index())
                for morceau in lots:
                    publier_corps(c["sujet"], morceau, "biblio")
                if lots:
                    print("%s — bibliothèque publiée (%d message%s)"
                          % (time.strftime("%H:%M:%S"), len(lots),
                             "s" if len(lots) > 1 else ""), flush=True)
            except urllib.error.HTTPError as e:
                if e.code == 429:
                    PUBLICATION["muet_jusqu_a"] = time.time() + 1800
                bibliotheque.oublier_publication()
                print("%s — bibliothèque non publiée (HTTP %s)"
                      % (time.strftime("%H:%M:%S"), e.code), file=sys.stderr, flush=True)
            except Exception as e:
                bibliotheque.oublier_publication()
                print("%s — bibliothèque non publiée : %s"
                      % (time.strftime("%H:%M:%S"), e), file=sys.stderr, flush=True)
        # --- le Pi se remet d'aplomb, une fois la releve partie ------
        # Apres la publication : les deux gestes lourds coupent le relais,
        # et l'accuse doit etre parti avant, sinon l'app conclut au silence.
        try:
            dit = entretien.executer_si_demande(
                journal=lambda m: print("%s — %s" % (time.strftime("%H:%M:%S"), m),
                                        flush=True))
            if dit:
                print("%s — %s" % (time.strftime("%H:%M:%S"), dit), flush=True)
        except Exception as e:
            print("%s — entretien impossible : %s" % (time.strftime("%H:%M:%S"), e),
                  file=sys.stderr, flush=True)

        if unique:
            print(json.dumps(etats, ensure_ascii=False, indent=1))
            return
        if bibliotheque.envoi_actif():
            time.sleep(max(5, min(20.0, periode - (time.time() - debut))))
        else:
            time.sleep(max(5, periode - (time.time() - debut)))


if __name__ == "__main__":
    main()
