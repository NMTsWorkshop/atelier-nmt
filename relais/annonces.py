# -*- coding: utf-8 -*-
"""L'Echo de la chambre dit quand une machine a fini.

Par Voice Monkey : une skill Alexa tierce qui expose une adresse web, et
une « enceinte » qu'on crée chez eux pour viser un Echo précis. Le jeton
Voice Monkey ouvre la parole sur cet Echo à quiconque le possède : il vit
dans relais.json, sur le Pi, comme le jeton d'écriture de la boutique.

    "alexa": { "jeton": "…", "appareil": "chambre" }

La chambre se tait la nuit : de 22 h à 7 h en semaine, de 23 h à 9 h le
week-end. Ce qui finit pendant ce temps est dit d'un coup au réveil. Le
téléphone, lui, garde sa notification à toute heure — rien ici n'y touche.

Le soir dépend du jour où il tombe (vendredi et samedi : 23 h), le matin
du jour où il se lève (samedi et dimanche : 9 h). Le dimanche soir est donc
un soir de semaine, puisque lundi on se lève à 7 h.
"""

import json
import os
import time
import urllib.error
import urllib.request

ADRESSE = "https://api-v3.voicemonkey.io/announce"
GARDE = 24 * 3600          # une fin de plus d'un jour ne s'annonce plus
ESSAIS = 5                 # puis on renonce plutôt que de réessayer sans fin

# (heure du soir, heure du matin) ; lundi = 0
SOIR = {0: 22, 1: 22, 2: 22, 3: 22, 4: 23, 5: 23, 6: 22}
MATIN = {0: 7, 1: 7, 2: 7, 3: 7, 4: 7, 5: 9, 6: 9}

# un départ qu'on a interrompu soi-même n'a pas besoin d'être annoncé
A_DIRE = ("fini", "échec")


def en_silence(t=None, soir=None, matin=None):
    soir = soir or SOIR
    matin = matin or MATIN
    lt = time.localtime(t if t is not None else time.time())
    h = lt.tm_hour + lt.tm_min / 60.0
    return h >= soir[lt.tm_wday] or h < matin[lt.tm_wday]


def _reglage_heures(c):
    """« silence » : {"semaine": [22, 7], "week-end": [23, 9]}, facultatif."""
    s = (c or {}).get("silence") or {}
    soir, matin = dict(SOIR), dict(MATIN)
    try:
        if s.get("semaine"):
            a, b = s["semaine"]
            for j in (0, 1, 2, 3, 6):
                soir[j] = float(a)
            for j in (0, 1, 2, 3, 4):
                matin[j] = float(b)
        if s.get("week-end"):
            a, b = s["week-end"]
            for j in (4, 5):
                soir[j] = float(a)
            for j in (5, 6):
                matin[j] = float(b)
    except (TypeError, ValueError):
        return dict(SOIR), dict(MATIN)
    return soir, matin


def _liste(noms):
    """« La H2S 1, la P1S 2 et la H2S 2 » — une machine, c'est « la »."""
    noms = ["La " + noms[0]] + ["la " + n for n in noms[1:]]
    if len(noms) == 1:
        return noms[0]
    return ", ".join(noms[:-1]) + " et " + noms[-1]


def phrase(attente, rattrapage=False):
    """Ce que dit l'Echo. Les noms de fichiers restent hors de la phrase :
    « plate_1.gcode.3mf », dit par Alexa, n'aide personne."""
    finis, echecs = [], []
    for a in attente:
        cible = finis if a["etat"] == "fini" else echecs
        if a["machine"] not in cible:
            cible.append(a["machine"])
    morceaux = []
    if finis:
        morceaux.append("%s %s terminé." % (_liste(finis),
                                           "ont" if len(finis) > 1 else "a"))
    if echecs:
        morceaux.append("%s %s arrêtée%s en erreur."
                        % (_liste(echecs),
                           "se sont" if len(echecs) > 1 else "s'est",
                           "s" if len(echecs) > 1 else ""))
    if not morceaux:
        return ""
    texte = " ".join(morceaux)
    if rattrapage:
        texte = "Pendant la nuit : " + texte[0].lower() + texte[1:]
    return texte


class Annonces:
    def __init__(self, reglage, chemin, envoyer=None):
        r = reglage or {}
        self.jeton = str(r.get("jeton") or "").strip()
        self.appareil = str(r.get("appareil") or "").strip()
        self.langue = str(r.get("langue") or "fr-FR")
        self.soir, self.matin = _reglage_heures(r)
        self.chemin = chemin
        self.envoyer = envoyer or self._poster
        self.attente = self._charger()
        self.essais = 0

    def pret(self):
        return bool(self.jeton and self.appareil
                    and "REMPLIR" not in self.jeton.upper())

    # --- la file, gardée sur disque pour survivre à un redémarrage nocturne
    def _charger(self):
        try:
            with open(self.chemin, encoding="utf-8") as f:
                d = json.load(f)
            return [a for a in d if isinstance(a, dict) and a.get("machine")]
        except (OSError, ValueError):
            return []

    def _garder(self):
        try:
            provisoire = self.chemin + ".tmp"
            with open(provisoire, "w", encoding="utf-8") as f:
                json.dump(self.attente, f, ensure_ascii=False)
            os.replace(provisoire, self.chemin)
        except OSError:
            pass

    def noter(self, lignes, maintenant=None):
        """Les lignes que renvoie bibliotheque.suivre() à ce tour."""
        if not self.pret():
            return
        t = maintenant if maintenant is not None else time.time()
        neuves = [{"machine": l.get("machine") or "?", "etat": l.get("etat"),
                   "at": t, "nuit": en_silence(t, self.soir, self.matin)}
                  for l in lignes or [] if l.get("etat") in A_DIRE]
        if neuves:
            self.attente.extend(neuves)
            self._garder()

    def parler(self, maintenant=None):
        """Renvoie la phrase dite, ou None. À appeler à chaque tour."""
        if not self.pret() or not self.attente:
            return None
        t = maintenant if maintenant is not None else time.time()
        avant = len(self.attente)
        self.attente = [a for a in self.attente if t - a.get("at", t) < GARDE]
        if len(self.attente) != avant:
            self._garder()
        if not self.attente or en_silence(t, self.soir, self.matin):
            return None
        texte = phrase(self.attente,
                       rattrapage=any(a.get("nuit") for a in self.attente))
        if not texte:
            self.attente = []
            self._garder()
            return None
        try:
            self.envoyer(texte)
        except urllib.error.HTTPError as e:
            # 401/404 : jeton ou enceinte faux, réessayer n'y changera rien ;
            # 429 : quota du mois ou verrou de sécurité chez Voice Monkey
            if e.code in (400, 401, 404, 429):
                self.attente = []
                self._garder()
            raise
        except Exception:
            self.essais += 1
            if self.essais >= ESSAIS:
                self.attente = []
                self.essais = 0
                self._garder()
            raise
        self.attente = []
        self.essais = 0
        self._garder()
        return texte

    def _poster(self, texte):
        corps = json.dumps({"token": self.jeton, "device": self.appareil,
                            "speech": texte, "language": self.langue}).encode()
        req = urllib.request.Request(ADRESSE, data=corps, method="POST",
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=10) as r:
            r.read()
