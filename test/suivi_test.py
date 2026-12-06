# -*- coding: utf-8 -*-
"""python3 test/suivi_test.py — un plateau en cours devient fait (par quelle
machine), ou à refaire (où elle s'est arrêtée), même si le Pi a été coupé."""
import os
import sys
import tempfile
import zipfile

ICI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(ICI, "..", "relais"))
import biblio as B  # noqa: E402

faits = 0


def verifie(cond, quoi, detail=""):
    global faits
    if not cond:
        print("ÉCHEC :", quoi, detail)
        sys.exit(1)
    faits += 1
    print("  ok  ", quoi)


def gcode(couches):
    lignes = ["; HEADER_BLOCK_START", "; total layer number: %d" % couches]
    for i in range(1, couches + 1):
        lignes += ["; CHANGE_LAYER", "; Z_HEIGHT: %.2f" % (i * 0.2), "; LAYER_HEIGHT: 0.2",
                   "G1 X10 Y10 E1"]
    return ("\n".join(lignes) + "\n").encode()


racine = tempfile.mkdtemp()
os.makedirs(os.path.join(racine, "h2s", "1070"))
chemin = "h2s/1070/paz.gcode.3mf"
with zipfile.ZipFile(os.path.join(racine, chemin), "w") as z:
    z.writestr("Metadata/plate_1.gcode", gcode(50))
    z.writestr("Metadata/plate_2.gcode", gcode(1032))
b = B.Bibliotheque(racine, ["h2s"])


def etat(state, fichier="paz.gcode_plate_2", at=0, couche=0, pourcent=40):
    return {"charlie": {"ok": True, "nom": "Charlie", "state": state, "file": fichier,
                        "percent": pourcent, "at": at,
                        "brut": {"subtask_name": fichier, "layer_num": couche,
                                 "total_layer_num": 1032}}}


def plateau(n):
    f = next(x for x in b.index()["fichiers"] if x["chemin"] == chemin)
    return next(p for p in f["plateaux"] if p["idx"] == n)


print("--- lancé de l'écran, puis fini")
B.suivre(b, etat("printing", at=1000, couche=10))
verifie(plateau(2)["etat"] == "encours" and plateau(2)["machine_en_cours"] == "Charlie",
        "reconnu en cours sur Charlie", plateau(2))
B.suivre(b, etat("finished", at=5000, couche=1032, pourcent=100))
p = plateau(2)
verifie(p["etat"] == "fait", "fait à la fin", p["etat"])
verifie(p["par"] and p["par"][-1]["m"] == "Charlie" and p["par"][-1]["auto"],
        "par Charlie, vu par la machine", p["par"])
verifie(p["par"][-1]["at"] == 5000, "à l'heure de la fin")
verifie(p["manuel"] == 0, "pas d'« Annuler » pour ce que la machine a dit", p["manuel"])

print("--- coché à la main, puis annulé")
b.marquer(chemin, 1, True, "")
verifie(plateau(1)["par"][-1]["auto"] is False and plateau(1)["manuel"] == 1, "coché à la main, dit comme tel")
b.marquer(chemin, 1, False)
verifie(plateau(1)["etat"] == "attente" and not plateau(1).get("par"), "annulé proprement")

print("--- coupure : le Pi tombe avec la machine")
b.marquer(chemin, 2, False)    # on repart d'un plateau 2 à faire
b.marquer_refaire(chemin, 2, False)
B.suivre(b, etat("printing", at=10000, couche=100))
B.suivre(b, etat("printing", at=70000, couche=108))
verifie(os.path.exists(os.path.join(racine, ".en_cours.json")), "ce qui tourne est écrit sur le disque")
# le Pi redémarre : la mémoire est vide
B.EN_COURS.clear()
B._EN_COURS_DISQUE.update(lu=False, ecrit=None)
B.suivre(b, {"charlie": {"ok": True, "nom": "Charlie", "state": "idle", "file": "",
                         "percent": 0, "at": 900000, "brut": {}}})
p = plateau(2)
verifie(p["etat"] == "refaire", "à refaire après la coupure", p["etat"])
r = p.get("rate") or {}
verifie(r.get("m") == "Charlie" and r.get("issue") == "interrompu", "sur Charlie, interrompu", r)
verifie(r.get("couche") == 108 and r.get("couches") == 1032, "arrêtée à la couche 108/1032", r)
verifie(r.get("z") == 21.6, "soit 21,6 mm", r)
verifie(r.get("at") == 70000, "à l'heure du dernier relevé, pas du redémarrage", r)
h = [e for e in b.historique() if e.get("etat") == "interrompu"]
verifie(h and h[-1]["fin"] == 70000, "l'historique le dit aussi")

print("--- refait ensuite : le raté s'efface")
B.suivre(b, etat("printing", at=1000000, couche=5))
B.suivre(b, etat("finished", at=2000000, couche=1032, pourcent=100))
p = plateau(2)
verifie(p["etat"] == "fait" and not p.get("rate"), "fait, plus de raté affiché", p)

print("--- hauteur : cas limites")
entier = os.path.join(racine, chemin)
verifie(B.hauteur_couche(entier, 1, 50) == 10.0, "dernière couche du plateau 1")
verifie(B.hauteur_couche(entier, 1, 51) is None, "hors du fichier : rien d'inventé")
verifie(B.hauteur_couche(entier, 2, 0) is None, "couche 0 : rien")

print("--- l'historique pour l'onglet")
h = B.bilan_historique([
    {"machine": "P1S 1", "etat": "fini", "fichier": "a", "fin": 1796560000000, "minutes": 60, "grammes": 100},
    {"machine": "Alpha", "etat": "interrompu", "fichier": "b", "fin": 1796570000000, "minutes": 5,
     "brut": {"layer_num": 108, "total_layer_num": 1032}, "pourcent": 40},
    {"machine": "P1S 1", "etat": "envoyé", "at": 1796570000001},
    {"machine": "P1S 2", "etat": "fini", "fichier": "auto_cali_for_user_param.gcode", "fin": 1796570000002},
    {"machine": "K2 Plus 1", "etat": "fini", "fichier": "c", "fin": 1790000000000, "minutes": 10},
])
jour = h["jours"]["2026-12-06"]
verifie(list(jour) == ["Alpha"] and jour["Alpha"]["n"] == 2, "l'ancien nom compte pour Alpha", jour)
verifie(jour["Alpha"] == {"n": 2, "ok": 1, "ko": 1, "min": 65, "g": 100}, "finies, ratées, minutes, grammes", jour)
verifie("Bravo" not in h["dernier"], "ni envoi ni calibration", h["dernier"])
verifie("K2 Plus 1" in h["dernier"], "une machine partie garde son historique")
verifie(h["lignes"][0]["c"] == 108 and h["lignes"][0]["m"] == "Alpha", "la couche d'arrêt suit", h["lignes"][0])
verifie("histo" in B.resume(b.index()), "publié avec la bibliothèque")

print("\nTout est passé (%d vérifications)." % faits)
