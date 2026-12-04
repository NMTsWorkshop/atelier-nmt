# -*- coding: utf-8 -*-
"""python3 test/synchro_test.py — le « cloud » de l'atelier, sans machine."""
import os
import sys
import tempfile

ICI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(ICI, "..", "relais"))
import biblio as B   # noqa: E402
import synchro as S  # noqa: E402

faits = 0


def verifie(cond, quoi, detail=""):
    global faits
    if not cond:
        print("ÉCHEC :", quoi, detail)
        sys.exit(1)
    faits += 1
    print("  ok  ", quoi)


class FauxFtp(object):
    """Le support d'une machine : un dict nom -> octets."""
    def __init__(self, disque, sans_support=False, casse_apres=None):
        self.disque = disque
        self.sans_support = sans_support
        self.casse_apres = casse_apres

    def nlst(self):
        return list(self.disque)

    def storbinary(self, cmd, f, blocksize=8192):
        nom = cmd[5:]
        if self.sans_support:
            raise Exception("553 Could not create file.")
        donnees = f.read()
        if self.casse_apres is not None:
            self.disque[nom] = donnees[: self.casse_apres]
            raise OSError("connexion coupée")
        self.disque[nom] = donnees

    def delete(self, nom):
        del self.disque[nom]

    def close(self):
        pass


racine = tempfile.mkdtemp()


def poser(rel, contenu):
    chemin = os.path.join(racine, rel)
    os.makedirs(os.path.dirname(chemin), exist_ok=True)
    with open(chemin, "wb") as f:
        f.write(contenu)


poser("h2s/1064/1064.gcode.3mf", b"A" * 1000)
poser("h2s/1059/casque.gcode.3mf", b"B" * 500)
poser("p1s/socle.gcode.3mf", b"C" * 300)
poser("h2s/1064/notes.txt", b"pas un fichier d'impression")

delta = {}
delta["photos.pdf"] = b"a toi"                 # un fichier qui n'est pas au relais
charlie = {}
alpha = {}
supports = {"Delta": delta, "Charlie": charlie, "Alpha": alpha}
pannes = {}

machines = [{"nom": "Alpha", "type": "bambu", "hote": "a"},
            {"nom": "Charlie", "type": "bambu", "hote": "c", "famille": "h2s"},
            {"nom": "Delta", "type": "bambu", "hote": "d", "famille": "h2s"}]
dits = []
sy = S.Synchro(racine, machines, journal=dits.append)
vrai = B._ouvrir_bambu
B._ouvrir_bambu = lambda m: pannes.get(m["nom"]) or FauxFtp(supports[m["nom"]])
try:
    print("--- première passe")
    pannes["Charlie"] = FauxFtp(charlie, sans_support=True)
    etat = sy.passe()
    verifie(sorted(delta) == ["1064.gcode.3mf", "casque.gcode.3mf", "photos.pdf"],
            "chaque fichier h2s part sur la clé de la H2S, sous son nom", sorted(delta))
    verifie(sorted(alpha) == ["socle.gcode.3mf"], "le fichier p1s sur la P1S, et rien d'autre", sorted(alpha))
    verifie(delta["1064.gcode.3mf"] == b"A" * 1000, "le contenu entier")
    verifie(etat["Charlie"]["etat"] == "sans_support" and "clé USB" in etat["Charlie"]["dit"],
            "sans clé : dit tel quel", etat["Charlie"])
    verifie(etat["Delta"]["presents"] == 2 and etat["Delta"]["attendus"] == 2, "Delta : 2 sur 2", etat["Delta"])
    pub = S.pour_publication()
    verifie(pub["fichiers"]["h2s/1064/1064.gcode.3mf"] == ["Delta"], "on sait où est chaque fichier", pub["fichiers"])
    verifie("at" not in pub["machines"]["Delta"],
            "rien qui change à chaque passe dans ce qui se publie (sinon on republierait sans cesse)")

    print("--- deuxième passe : rien à refaire")
    dits.clear()
    sy.passe()
    verifie(not [d for d in dits if "→" in d], "rien n'est renvoyé", dits)

    print("--- un fichier retiré de la bibliothèque")
    os.remove(os.path.join(racine, "h2s/1059/casque.gcode.3mf"))
    sy.passe()
    verifie("casque.gcode.3mf" not in delta, "retiré de la machine aussi")
    verifie("photos.pdf" in delta, "mais pas ce que le relais n'a pas mis")

    print("--- une coupure en plein envoi")
    poser("h2s/1070/grenade.gcode.3mf", b"G" * 800)
    pannes["Delta"] = FauxFtp(delta, casse_apres=100)
    sy.passe()
    verifie(len(delta.get("grenade.gcode.3mf", b"")) == 100, "le fichier tronqué est là…")
    pannes.pop("Delta")
    sy.passe()
    verifie(delta["grenade.gcode.3mf"] == b"G" * 800, "… et refait entier au tour suivant")

    print("--- une machine qui revient avec une clé")
    pannes.pop("Charlie")
    sy.passe()
    verifie(sorted(charlie) == ["1064.gcode.3mf", "grenade.gcode.3mf"], "Charlie se remplit", sorted(charlie))

    print("--- ce que voit l'app")
    s = B.Bibliotheque(racine, ["p1s", "h2s"]) if hasattr(B, "Bibliotheque") else None
    res = B.resume(s.index())
    f = next(x for x in res["fichiers"] if x["chemin"] == "h2s/1064/1064.gcode.3mf")
    verifie(f["sur"] == ["Charlie", "Delta"], "chaque fichier dit sur quelles machines il est", f["sur"])
    verifie(res["synchro"]["Charlie"]["etat"] == "ok", "et chaque machine son état", res["synchro"])

    print("--- un fichier modifié repart")
    poser("h2s/1064/1064.gcode.3mf", b"A2" * 700)
    sy.passe()
    verifie(delta["1064.gcode.3mf"] == b"A2" * 700, "nouvelle version copiée")

    print("--- une machine qui imprime")
    poser("h2s/1080/visiere.gcode.3mf", b"V" * 200)
    S.OCCUPEES.add("Delta")
    etat = sy.passe()
    verifie("visiere.gcode.3mf" not in delta, "rien n'est écrit sur la clé pendant l'impression")
    verifie(etat["Delta"]["etat"] == "attend", "elle attend, et le dit", etat["Delta"])
    verifie("Delta" in S.pour_publication()["fichiers"]["h2s/1064/1064.gcode.3mf"],
            "ce qu'elle avait reste connu")
    verifie("visiere.gcode.3mf" in charlie, "les autres continuent")
    S.OCCUPEES.clear()
    sy.passe()
    verifie("visiere.gcode.3mf" in delta, "copié après la fin")

    print("--- lancé depuis l'écran : reconnu")
    par_nom = {"1064": ["h2s/1064/1064.gcode.3mf"]}
    verifie(B._chemins_annonces(par_nom, "1064.gcode_plate_5", {}) == ["h2s/1064/1064.gcode.3mf"],
            "« 1064.gcode_plate_5 » est bien le fichier 1064")
    verifie(B._plateau_annonce({"subtask_name": "1064.gcode_plate_5"}) == 5, "et son plateau 5")
    verifie(B._chemins_annonces(par_nom, "x", {"gcode_file": "/mnt/udisk/1064.gcode.3mf"}),
            "le chemin sur la clé suffit aussi")
    b = B.Bibliotheque(racine, ["p1s", "h2s"])
    b.noter({"machine": "Delta", "fichier": "socle.gcode_plate_1", "etat": "fini", "fin": 1})
    verifie(b.comptes().get("socle", {}).get("faits") == 1,
            "un fichier à un plateau lancé de l'écran compte comme sorti", b.comptes())
finally:
    B._ouvrir_bambu = vrai

print("\nTout est passé (%d vérifications)." % faits)
