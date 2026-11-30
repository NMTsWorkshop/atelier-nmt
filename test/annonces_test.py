# -*- coding: utf-8 -*-
"""python3 test/annonces_test.py — l'Echo de la chambre, sans Echo."""
import os, sys, tempfile, time, urllib.error
os.environ["TZ"] = "Europe/Paris"; time.tzset()
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "relais"))
import annonces as A

ok = 0
def verifie(cond, quoi):
    global ok
    if not cond:
        print("ÉCHEC :", quoi); sys.exit(1)
    ok += 1

def t(j, h, m=0):   # 30 nov. 2026 = lundi
    return time.mktime((2026, 11, 30 + j, h, m, 0, 0, 0, -1))

# heures de silence
verifie(not A.en_silence(t(0, 21, 59)), "lundi 21h59 parle")
verifie(A.en_silence(t(0, 22, 0)), "lundi 22h se tait")
verifie(A.en_silence(t(1, 6, 59)), "mardi 6h59 se tait")
verifie(not A.en_silence(t(1, 7, 0)), "mardi 7h parle")
verifie(not A.en_silence(t(4, 22, 30)), "vendredi 22h30 parle")
verifie(A.en_silence(t(4, 23, 0)), "vendredi 23h se tait")
verifie(A.en_silence(t(5, 8, 30)), "samedi 8h30 se tait")
verifie(not A.en_silence(t(5, 9, 0)), "samedi 9h parle")
verifie(not A.en_silence(t(5, 22, 30)), "samedi 22h30 parle")
verifie(A.en_silence(t(6, 8, 59)), "dimanche 8h59 se tait")
verifie(A.en_silence(t(6, 22, 0)), "dimanche 22h se tait (lundi on se lève à 7h)")
verifie(not A.en_silence(t(7, 7, 0)), "lundi suivant 7h parle")

# phrases
verifie(A.phrase([{"machine": "H2S 1", "etat": "fini"}]) == "La H2S 1 a terminé.", "une fin")
p = A.phrase([{"machine": "H2S 1", "etat": "fini"}, {"machine": "P1S 2", "etat": "fini"},
              {"machine": "H2S 2", "etat": "fini"}, {"machine": "P1S 1", "etat": "échec"}],
             rattrapage=True)
verifie(p == "Pendant la nuit : la H2S 1, la P1S 2 et la H2S 2 ont terminé. "
             "La P1S 1 s'est arrêtée en erreur.", p)

dits = []
def faux(texte): dits.append(texte)
dossier = tempfile.mkdtemp()
chemin = os.path.join(dossier, "annonces.json")
R = {"jeton": "abc", "appareil": "chambre"}

# le jour : dit tout de suite ; un arrêt volontaire n'est pas dit
a = A.Annonces(R, chemin, faux)
a.noter([{"machine": "H2S 1", "etat": "fini"}, {"machine": "P1S 1", "etat": "interrompu"}], t(0, 15))
verifie(a.parler(t(0, 15)) == "La H2S 1 a terminé.", "jour : tout de suite")
verifie(a.parler(t(0, 15, 1)) is None, "jour : une seule fois")

# la nuit : rien, puis tout au réveil, même après un redémarrage du Pi
dits.clear()
a.noter([{"machine": "P1S 2", "etat": "fini"}], t(0, 23, 40))
verifie(a.parler(t(0, 23, 40)) is None and not dits, "nuit : se tait")
a = A.Annonces(R, chemin, faux)                 # le Pi redémarre à 3 h
a.noter([{"machine": "H2S 2", "etat": "échec"}], t(1, 3))
verifie(a.parler(t(1, 6, 59)) is None, "toujours la nuit")
verifie(a.parler(t(1, 7, 0)) == "Pendant la nuit : la P1S 2 a terminé. "
        "La H2S 2 s'est arrêtée en erreur.", dits)
verifie(a.parler(t(1, 7, 1)) is None, "rattrapage dit une fois")

# une fin de plus d'un jour ne s'annonce plus
a.noter([{"machine": "H2S 1", "etat": "fini"}], t(1, 23))
verifie(a.parler(t(3, 8)) is None, "trop vieux")

# jeton faux : on vide la file ; réseau en panne : on réessaie, puis on renonce
def refuse(texte): raise urllib.error.HTTPError(A.ADRESSE, 401, "x", {}, None)
a = A.Annonces(R, chemin, refuse)
a.noter([{"machine": "H2S 1", "etat": "fini"}], t(1, 12))
try: a.parler(t(1, 12)); verifie(False, "401 doit remonter")
except urllib.error.HTTPError: pass
verifie(a.attente == [], "401 vide la file")
def panne(texte): raise OSError("réseau")
a = A.Annonces(R, chemin, panne)
a.noter([{"machine": "H2S 1", "etat": "fini"}], t(1, 12))
for i in range(A.ESSAIS):
    try: a.parler(t(1, 12, i))
    except OSError: pass
    verifie(bool(a.attente) == (i < A.ESSAIS - 1), "essai %d" % i)

# pas de jeton : rien n'est noté, rien n'est dit
a = A.Annonces({"jeton": "A-REMPLIR", "appareil": "chambre"}, chemin, faux)
a.noter([{"machine": "H2S 1", "etat": "fini"}], t(1, 12))
verifie(not a.pret() and a.parler(t(1, 12)) is None, "non configuré")

# heures réglables
a = A.Annonces(dict(R, silence={"semaine": [21, 8], "week-end": [0, 10]}), chemin, faux)
verifie(A.en_silence(t(0, 21, 30), a.soir, a.matin) and A.en_silence(t(1, 7, 30), a.soir, a.matin),
        "semaine réglée")
print("annonces : %d vérifications passées" % ok)
