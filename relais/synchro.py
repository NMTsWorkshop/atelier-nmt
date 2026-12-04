# -*- coding: utf-8 -*-
"""Le « cloud » de l'atelier : chaque fichier de la bibliothèque, copié sur
le support de chaque machine de sa famille.

Un fichier posé dans gcodes/h2s/ part sur la clé USB de chaque H2S, un
fichier de gcodes/p1s/ sur la carte microSD de chaque P1S. On le lance
ensuite depuis l'écran de la machine : depuis début 2025, le firmware Bambu
refuse l'ordre d'impression venu du réseau local (alerte 0500_0500_0001_0007),
mais il laisse toujours déposer un fichier.

Le nom sur la machine est celui de la bibliothèque : c'est ce qui permet au
relais de reconnaître l'impression quand elle tourne, et de marquer le
plateau fait ou à refaire, d'où qu'on l'ait lancée.

Le relais ne touche qu'à ce qu'il a lui-même déposé : il retire de la
machine un fichier qui a quitté la bibliothèque, mais jamais un fichier
qu'il n'a pas mis (les photos de la clé, les fichiers envoyés par Bambu
Studio…). Ce qu'il a déposé est noté dans gcodes/.synchro.json.

Une passe toutes les deux minutes, une machine après l'autre, un fichier
après l'autre : un envoi de 200 Mo prend quelques minutes, et le relevé
des machines continue pendant ce temps dans l'autre fil.
"""

import json
import os
import threading
import time

import biblio as B

PERIODE = 120
ETAT = {"machines": {}, "fichiers": {}, "at": 0}
# Les machines qui impriment, tenu à jour par la boucle du relais. On
# n'écrit pas sur le support d'où une machine lit son impression : une P1S
# lit le gcode sur sa carte au fil de l'eau, et un envoi de 200 Mo en même
# temps, c'est courir après un à-coup. On attend la fin.
OCCUPEES = set()
VERROU = threading.Lock()


def _attendus(racine, famille):
    """{nom sur la machine: (chemin relatif, chemin entier, taille)} pour une
    famille. Deux fichiers du même nom dans deux commandes : le plus récent
    part, l'autre est signalé — la machine n'a qu'un dossier."""
    out = {}
    doublons = []
    dossier = os.path.join(racine, famille)
    if not os.path.isdir(dossier):
        return out, doublons
    for base, _dirs, noms in os.walk(dossier):
        for nom in noms:
            if nom.startswith(".") or not nom.lower().endswith(B.EXTENSIONS):
                continue
            entier = os.path.join(base, nom)
            try:
                st = os.stat(entier)
            except OSError:
                continue
            rel = os.path.relpath(entier, racine).replace(os.sep, "/")
            deja = out.get(nom)
            if deja is not None:
                doublons.append(nom)
                if deja[3] >= int(st.st_mtime):
                    continue
            out[nom] = (rel, entier, st.st_size, int(st.st_mtime))
    return out, doublons


class Synchro(object):
    def __init__(self, racine, machines, journal=None):
        self.racine = racine
        self.machines = [m for m in machines if m.get("type") == "bambu" and m.get("hote")]
        self.dire = journal or (lambda t: None)
        self.chemin = os.path.join(racine, ".synchro.json")
        self.deposes = self._lire()
        self.arret = threading.Event()

    # --- ce que le relais a déposé, machine par machine -----------------
    def _lire(self):
        try:
            with open(self.chemin, encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return {}

    def _garder(self):
        try:
            provisoire = self.chemin + ".tmp"
            with open(provisoire, "w", encoding="utf-8") as f:
                json.dump(self.deposes, f, ensure_ascii=False)
            os.replace(provisoire, self.chemin)
        except OSError:
            pass

    # --- une machine -------------------------------------------------------
    def machine(self, m, ouvrir=None, envoyer=None):
        """Met une machine à jour. Renvoie son état pour l'app."""
        ouvrir = ouvrir or B._ouvrir_bambu
        nom = m.get("nom") or m.get("hote")
        famille = B.famille_de(m)
        attendus, doublons = _attendus(self.racine, famille)
        siens = self.deposes.setdefault(nom, {})
        etat = {"famille": famille, "attendus": len(attendus), "presents": 0,
                "etat": "ok", "dit": "", "at": int(time.time() * 1000)}
        if doublons:
            etat["dit"] = "même nom dans deux dossiers : %s" % ", ".join(sorted(set(doublons))[:3])
        try:
            ftp = ouvrir(m)
        except Exception as e:
            etat.update(etat="injoignable", dit=str(e)[:120])
            return etat, set()
        presents = set()
        try:
            try:
                sur_place = set(os.path.basename(n) for n in ftp.nlst())
            except Exception as e:
                if "550" in str(e) or "No files" in str(e):
                    sur_place = set()
                else:
                    raise
            # ce qui n'est plus dans la bibliothèque : on retire, mais
            # seulement ce qu'on a mis
            for n in list(siens):
                if n not in attendus:
                    try:
                        if n in sur_place:
                            ftp.delete(n)
                        self.dire("synchro : %s retiré de %s" % (n, nom))
                    except Exception as e:
                        self.dire("synchro : %s non retiré de %s (%s)" % (n, nom, str(e)[:60]))
                        continue
                    siens.pop(n, None)
                    self._garder()
            for n, (rel, entier, taille, modifie) in sorted(attendus.items()):
                if self.arret.is_set():
                    break
                note = siens.get(n)
                deja = n in sur_place and (note is None or (
                    note.get("complet") and note.get("taille") == taille
                    and note.get("modifie", modifie) == modifie))
                if deja:
                    presents.add(rel)
                    continue
                # noté avant l'envoi : une coupure en plein transfert laisse
                # un fichier tronqué qu'on saura refaire au tour suivant
                siens[n] = {"chemin": rel, "taille": taille, "modifie": modifie,
                            "complet": False}
                self._garder()
                debut = time.time()
                try:
                    with open(entier, "rb") as f:
                        (envoyer or ftp.storbinary)("STOR %s" % n, f, blocksize=B.BLOC)
                except Exception as e:
                    texte = str(e)
                    if "553" in texte:
                        etat.update(etat="sans_support",
                                    dit="pas de clé USB ni de carte dans la machine")
                        siens.pop(n, None)
                        self._garder()
                        break
                    if "552" in texte or "452" in texte or "No space" in texte:
                        etat.update(etat="plein", dit="le support de la machine est plein")
                        siens.pop(n, None)
                        self._garder()
                        break
                    raise
                siens[n]["complet"] = True
                siens[n]["at"] = int(time.time() * 1000)
                self._garder()
                presents.add(rel)
                self.dire("synchro : %s → %s (%.0f Mo en %d s)"
                          % (n, nom, taille / 1e6, time.time() - debut))
        except Exception as e:
            etat.update(etat="erreur", dit=str(e)[:120])
        finally:
            try:
                ftp.close()
            except Exception:
                pass
        etat["presents"] = len(presents)
        return etat, presents

    # --- toutes les machines ------------------------------------------------
    def passe(self):
        machines = {}
        fichiers = {}
        with VERROU:
            avant_m = dict(ETAT["machines"])
            avant_f = {k: list(v) for k, v in ETAT["fichiers"].items()}
        for m in self.machines:
            if self.arret.is_set():
                break
            nom = m.get("nom") or m.get("hote")
            if nom in OCCUPEES:
                # on garde ce qu'on savait d'elle, et on repassera
                etat = dict(avant_m.get(nom) or {"famille": B.famille_de(m),
                                                 "attendus": 0, "presents": 0})
                etat.update(etat="attend", dit="en impression : copie après la fin")
                presents = [rel for rel, ms in avant_f.items() if nom in ms]
            else:
                etat, presents = self.machine(m)
            machines[nom] = etat
            for rel in presents:
                fichiers.setdefault(rel, []).append(nom)
        with VERROU:
            ETAT["machines"] = machines
            ETAT["fichiers"] = {k: sorted(v) for k, v in fichiers.items()}
            ETAT["at"] = int(time.time() * 1000)
        return machines

    def demarrer(self):
        def boucle():
            time.sleep(20)          # laisser le relais publier son premier relevé
            while not self.arret.is_set():
                try:
                    self.passe()
                except Exception as e:
                    self.dire("synchro : passe interrompue (%s)" % str(e)[:80])
                self.arret.wait(PERIODE)
        threading.Thread(target=boucle, daemon=True, name="synchro").start()


def pour_publication():
    """Ce que l'app voit : l'état de chaque machine, et sur quelles machines
    est chaque fichier. Changé seulement en fin de passe, pour ne pas
    republier la bibliothèque à chaque fichier copié."""
    with VERROU:
        machines = {n: {k: v for k, v in e.items() if k != "at"}
                    for n, e in ETAT["machines"].items()}
        return {"machines": machines, "fichiers": dict(ETAT["fichiers"])}
