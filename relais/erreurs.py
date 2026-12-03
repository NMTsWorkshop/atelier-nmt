# -*- coding: utf-8 -*-
"""Les erreurs des machines : les lire, les dire en clair, les garder.

Une Bambu signale ses ennuis de deux façons, dans le même message que son
état :

  « hms »          la liste des alertes en cours, chacune un couple
                   (attr, code) qui s'écrit 0700_2000_0002_0001 ;
  « print_error »  un code unique, quand l'impression s'arrête ou se met
                   en pause, qui s'écrit 0300400C.

C'est ce que Bambu Handy transforme en notification. Bambu publie la table
des libellés, en français, à une adresse que Bambu Studio interroge
lui-même : on la télécharge une fois par semaine et on la garde à côté de
la bibliothèque. Sans elle, le code reste lisible et se cherche sur le wiki.

Chaque erreur est écrite dans erreurs/<machine>.txt, sous la bibliothèque —
donc visible depuis le partage réseau, \\\\<pi>\\gcodes\\erreurs. Une ligne
quand elle apparaît, une quand elle disparaît avec sa durée, et autour ce
que faisait la machine : fichier, avancement, couche, températures. C'est
ce qui permet de chercher après coup ce qui revient.
"""

import json
import os
import threading
import time
import urllib.request

ADRESSE_TABLE = "https://e.bambulab.com/query.php?lang=%s"
VALIDITE_TABLE = 7 * 24 * 3600

GRAVITE = {1: "panne", 2: "grave", 3: "alerte", 4: "info"}

_TABLE = {"hms": {}, "erreur": {}, "at": 0}
_VERROU = threading.Lock()


# ----------------------------------------------------------------------
# la table des libellés
# ----------------------------------------------------------------------

def _depuis_json(d):
    data = (d or {}).get("data") or {}
    out = {"hms": {}, "erreur": {}}
    for cle, dest in (("device_hms", "hms"), ("device_error", "erreur")):
        bloc = data.get(cle) or {}
        for langue in ("fr", "en"):
            for e in bloc.get(langue) or []:
                code = str(e.get("ecode") or "").upper()
                texte = " ".join(str(e.get("intro") or "").split())
                if code and texte and code not in out[dest]:
                    out[dest][code] = texte
    return out


def _une_table(dossier, cle, url, telecharger, journal):
    """Une table, gardée dans le dossier, renouvelée chaque semaine."""
    chemin = os.path.join(dossier, ".bambu-erreurs%s.json" % ("-" + cle if cle else ""))
    brut, age = None, None
    try:
        with open(chemin, encoding="utf-8") as f:
            brut = json.load(f)
        age = time.time() - os.path.getmtime(chemin)
    except (OSError, ValueError):
        pass
    if telecharger and (brut is None or age is None or age > VALIDITE_TABLE):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "relais-atelier/1"})
            with urllib.request.urlopen(req, timeout=30) as r:
                neuf = json.loads(r.read().decode("utf-8"))
            if (neuf.get("data") or {}).get("device_hms"):
                brut = neuf
                provisoire = chemin + ".tmp"
                with open(provisoire, "w", encoding="utf-8") as f:
                    json.dump(neuf, f, ensure_ascii=False)
                os.replace(provisoire, chemin)
        except Exception as e:
            if journal:
                journal("table des erreurs Bambu %s non téléchargée : %s" % (cle or "", str(e)[:80]))
    return brut


def charger_table(dossier, telecharger=True, journal=None, modeles=()):
    """Les libellés, en français. Bambu en publie une générale et une par
    modèle, plus complète : celle des P1S connaît le ventilateur de pièce
    (0300_3100_0001_0001), la générale non. On prend celle de chaque modèle
    du parc — les trois premiers caractères du numéro de série — puis la
    générale pour ce qui manque. Ne lève jamais : sans table, on affiche
    les codes."""
    tables = []
    for m in sorted(set(str(x)[:3].upper() for x in modeles if x)):
        t = _une_table(dossier, m, ADRESSE_TABLE % "fr" + "&d=" + m, telecharger, journal)
        if t is not None:
            tables.append(t)
    t = _une_table(dossier, "", ADRESSE_TABLE % "fr", telecharger, journal)
    if t is not None:
        tables.append(t)
    if not tables:
        return 0
    hms, erreur = {}, {}
    for t in tables:
        d = _depuis_json(t)
        for k, v in d["hms"].items():
            hms.setdefault(k, v)
        for k, v in d["erreur"].items():
            erreur.setdefault(k, v)
    with _VERROU:
        _TABLE["hms"] = hms
        _TABLE["erreur"] = erreur
        _TABLE["at"] = time.time()
    if journal:
        journal("table des erreurs Bambu : %d alertes, %d codes" % (len(hms), len(erreur)))
    return len(hms) + len(erreur)


def charger_en_fond(dossier, journal=None, modeles=()):
    """Au démarrage, sans retenir la première relève."""
    def tache():
        charger_table(dossier, journal=journal, modeles=modeles)
    threading.Thread(target=tache, daemon=True).start()


def regler_table(hms=None, erreur=None):
    """Pour les essais."""
    with _VERROU:
        _TABLE["hms"] = dict(hms or {})
        _TABLE["erreur"] = dict(erreur or {})


# ----------------------------------------------------------------------
# décoder ce que la machine envoie
# ----------------------------------------------------------------------

def _entier(v):
    try:
        return int(str(v).strip(), 0) if isinstance(v, str) else int(v)
    except (TypeError, ValueError):
        return 0


def decoder(p):
    """La liste des erreurs en cours d'un message Bambu, ou None quand le
    message ne dit rien des erreurs — un message partiel n'efface pas
    celles qu'on connaît.

    Chaque erreur : {code, sorte, gravite, niveau, texte}."""
    if not isinstance(p, dict):
        return None
    if "hms" not in p and "print_error" not in p:
        return None
    out = []
    for h in p.get("hms") or []:
        if not isinstance(h, dict):
            continue
        attr, code = _entier(h.get("attr")), _entier(h.get("code"))
        if not attr and not code:
            continue
        brut = "%08X%08X" % (attr & 0xFFFFFFFF, code & 0xFFFFFFFF)
        niveau = (code >> 16) & 0xFFFF
        lisible = "_".join(brut[i:i + 4] for i in range(0, 16, 4))
        with _VERROU:
            texte = _TABLE["hms"].get(brut, "")
        out.append({"code": lisible, "sorte": "hms", "niveau": niveau,
                    "gravite": GRAVITE.get(niveau, "alerte"),
                    "texte": texte})
    pe = _entier(p.get("print_error"))
    if pe:
        brut = "%08X" % (pe & 0xFFFFFFFF)
        with _VERROU:
            texte = _TABLE["erreur"].get(brut, "")
        lisible = brut[:4] + "_" + brut[4:]
        if not any(e["code"] == lisible for e in out):
            out.append({"code": lisible, "sorte": "erreur", "niveau": 2,
                        "gravite": "grave", "texte": texte})
    return out


# « La tâche a été annulée » : ce n'est pas une panne, c'est quelqu'un qui
# a appuyé sur stop. On le garde au journal, on ne le notifie pas.
SANS_ALERTE = {"0300_400C"}


def principale(erreurs):
    """Le texte d'alerte à montrer — la plus grave, hors simples infos —
    ou '' quand rien ne mérite une notification."""
    pire = None
    for e in erreurs or []:
        if e["niveau"] >= 4 or e["code"] in SANS_ALERTE:
            continue
        if pire is None or e["niveau"] < pire["niveau"]:
            pire = e
    if pire is None:
        return ""
    return phrase(pire)


def a_notifier(nouvelles):
    """Une notification par machine et par relevé : une pause arrive
    souvent avec une alerte HMS et un code d'arrêt qui disent la même
    chose. On garde la plus grave, et parmi elles celle qui a un texte."""
    par = {}
    for nom, er, e in nouvelles or []:
        cle = (er.get("niveau", 3), 0 if er.get("texte") else 1)
        if nom not in par or cle < par[nom][0]:
            par[nom] = (cle, er, e)
    return [(nom, er, e) for nom, (_, er, e) in par.items()]


def phrase(e):
    """« Le filament de l'AMS A est épuisé. (0700_2000_0002_0001) »"""
    if e.get("texte"):
        return "%s (%s)" % (e["texte"], e["code"])
    return "%s %s — à chercher sur wiki.bambulab.com" % (
        "Panne" if e["niveau"] == 1 else "Alerte", e["code"])


# ----------------------------------------------------------------------
# le journal, un fichier par machine
# ----------------------------------------------------------------------

def _nom_fichier(nom):
    garde = "".join(c if c.isalnum() or c in " -_." else "_" for c in str(nom))
    return (garde.strip() or "machine") + ".txt"


def _contexte(etat):
    morceaux = []
    if etat.get("state"):
        morceaux.append(etat["state"])
    if etat.get("file"):
        morceaux.append("« %s »" % etat["file"])
    if isinstance(etat.get("percent"), int) and etat["percent"] >= 0:
        morceaux.append("%d %%" % etat["percent"])
    brut = etat.get("brut") or {}
    if brut.get("layer_num") not in (None, "") and brut.get("total_layer_num"):
        morceaux.append("couche %s/%s" % (brut["layer_num"], brut["total_layer_num"]))
    if etat.get("nozzle"):
        morceaux.append("buse %d°" % round(float(etat["nozzle"])))
    if etat.get("bed"):
        morceaux.append("plateau %d°" % round(float(etat["bed"])))
    if etat.get("slot"):
        morceaux.append("bobine %s" % etat["slot"])
    return ", ".join(morceaux)


def _duree(s):
    s = int(max(0, s))
    if s < 90:
        return "%d s" % s
    if s < 5400:
        return "%d min" % round(s / 60.0)
    return "%d h %02d" % (s // 3600, (s % 3600) // 60)


class Journal(object):
    """Ce qui change d'un relevé à l'autre, écrit au fil de l'eau.

    Retient les erreurs en cours dans .actives.json : un redémarrage du Pi
    ne doit pas réécrire comme nouvelles toutes celles qui duraient."""

    # combien de relevés ratés d'affilée avant d'écrire « injoignable »
    RATES_AVANT_INJOIGNABLE = 3

    def __init__(self, racine):
        self.dossier = os.path.join(racine, "erreurs")
        try:
            os.makedirs(self.dossier, exist_ok=True)
        except OSError:
            pass
        self.chemin_actives = os.path.join(self.dossier, ".actives.json")
        self.actives = {}
        self.phases = {}
        self.rates = {}
        self.injoignables = {}
        self.nouvelles = []
        try:
            with open(self.chemin_actives, encoding="utf-8") as f:
                d = json.load(f)
            self.actives = d.get("actives") or {}
            self.phases = d.get("phases") or {}
            self.injoignables = d.get("injoignables") or {}
        except (OSError, ValueError):
            pass

    def _garder(self):
        try:
            provisoire = self.chemin_actives + ".tmp"
            with open(provisoire, "w", encoding="utf-8") as f:
                json.dump({"actives": self.actives, "phases": self.phases,
                           "injoignables": self.injoignables}, f, ensure_ascii=False)
            os.replace(provisoire, self.chemin_actives)
        except OSError:
            pass

    def _ecrire(self, nom, t, quoi):
        ligne = "%s  %s\n" % (time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(t)), quoi)
        try:
            with open(os.path.join(self.dossier, _nom_fichier(nom)), "a",
                      encoding="utf-8") as f:
                f.write(ligne)
        except OSError:
            pass
        return ligne.strip()

    def noter(self, etats, maintenant=None):
        """À chaque relevé. Renvoie les lignes écrites, pour le journal
        systemd."""
        t = maintenant if maintenant is not None else time.time()
        ecrites = []
        change = False
        # ce qui mérite une notification, pour celui qui appelle
        self.nouvelles = []
        for cle, e in (etats or {}).items():
            nom = e.get("nom") or cle

            # --- joignable ou pas : ce que la H2S 2 a fait pendant des jours
            if not e.get("ok") or e.get("stale"):
                self.rates[nom] = self.rates.get(nom, 0) + 1
                if (self.rates[nom] == self.RATES_AVANT_INJOIGNABLE
                        and nom not in self.injoignables):
                    self.injoignables[nom] = t
                    change = True
                    ecrites.append(self._ecrire(nom, t, "INJOIGNABLE  %s"
                                   % (e.get("staleError") or e.get("error") or "pas de réponse")))
                continue
            self.rates[nom] = 0
            if nom in self.injoignables:
                depuis = self.injoignables.pop(nom)
                change = True
                ecrites.append(self._ecrire(nom, t, "DE RETOUR  après %s sans réponse"
                                            % _duree(t - depuis)))

            # --- pause et échec, même sans code : une pause demandée à la
            # main se voit aussi, et c'est utile de la distinguer
            phase = e.get("state") or ""
            avant = self.phases.get(nom)
            if phase != avant:
                self.phases[nom] = phase
                change = True
                if phase in ("paused", "failed"):
                    ecrites.append(self._ecrire(nom, t, "%s  %s" % (
                        "PAUSE" if phase == "paused" else "ÉCHEC", _contexte(e))))
                elif avant == "paused" and phase == "printing":
                    ecrites.append(self._ecrire(nom, t, "REPRISE  %s" % _contexte(e)))

            # --- les codes
            erreurs = e.get("erreurs")
            if erreurs is None:
                continue        # message partiel : on ne sait pas, on ne touche à rien
            en_cours = self.actives.get(nom) or {}
            vues = {}
            for er in erreurs:
                vues[er["code"]] = er
                if er["code"] not in en_cours:
                    en_cours[er["code"]] = {"depuis": t, "texte": er.get("texte", ""),
                                            "gravite": er.get("gravite", "")}
                    change = True
                    if er.get("niveau", 4) < 4 and er["code"] not in SANS_ALERTE:
                        self.nouvelles.append((nom, er, e))
                    ecrites.append(self._ecrire(nom, t, "APPARUE   %s  [%s]  %s  |  %s" % (
                        er["code"], er.get("gravite", ""),
                        er.get("texte") or "(libellé inconnu)", _contexte(e))))
            for code in list(en_cours):
                if code not in vues:
                    a = en_cours.pop(code)
                    change = True
                    ecrites.append(self._ecrire(nom, t, "DISPARUE  %s  après %s  %s" % (
                        code, _duree(t - a.get("depuis", t)), a.get("texte", ""))))
            if en_cours:
                self.actives[nom] = en_cours
            else:
                self.actives.pop(nom, None)
        if change:
            self._garder()
        return ecrites
