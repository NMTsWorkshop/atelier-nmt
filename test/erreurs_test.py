# -*- coding: utf-8 -*-
"""python3 test/erreurs_test.py — les erreurs des machines, et l'ordre
d'impression envoyé aux Bambu, sans machine."""
import io
import json
import os
import sys
import tempfile
import time
import zipfile

ICI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(ICI, "..", "relais"))
os.environ["TZ"] = "Europe/Paris"
time.tzset()

import erreurs as E  # noqa: E402
import biblio as B   # noqa: E402

faits = 0


def verifie(cond, quoi, detail=""):
    global faits
    if not cond:
        print("ÉCHEC :", quoi, detail)
        sys.exit(1)
    faits += 1
    print("  ok  ", quoi)


print("--- décoder ---")
E.regler_table(hms={"0700200000020001": "Le filament de l'AMS A emplacement 1 est épuisé."},
               erreur={"0300400C": "La tâche a été annulée.",
                       "07008011": "Le filament de l'AMS est épuisé."})
p = {"gcode_state": "PAUSE",
     "hms": [{"attr": 0x07002000, "code": 0x00020001},
             {"attr": 0x03000D00, "code": 0x00040001}],
     "print_error": 0x07008011}
er = E.decoder(p)
verifie(len(er) == 3, "deux alertes HMS et un code d'arrêt", er)
verifie(er[0]["code"] == "0700_2000_0002_0001" and er[0]["gravite"] == "grave"
        and "épuisé" in er[0]["texte"], "un code HMS s'écrit comme sur le wiki, avec son texte", er[0])
verifie(er[1]["niveau"] == 4 and er[1]["texte"] == "", "une info sans libellé reste lisible")
verifie(er[2]["code"] == "0700_8011", "print_error en hexadécimal", er[2])
verifie(E.principale(er).startswith("Le filament de l'AMS A") and "0700_2000_0002_0001" in E.principale(er),
        "la plus grave est celle qu'on notifie", E.principale(er))
verifie(E.decoder({"gcode_state": "RUNNING", "mc_percent": 4}) is None,
        "un message partiel ne dit rien des erreurs (None, pas [])")
verifie(E.decoder({"hms": [], "print_error": 0}) == [], "un message complet sans erreur : liste vide")
verifie(E.principale(E.decoder({"hms": [], "print_error": 0x0300400C})) == "",
        "une annulation à la main n'est pas une alerte")
verifie(E.decoder({"hms": [{"attr": "117448704", "code": "131073"}]})[0]["code"] == "0700_2000_0002_0001",
        "les nombres arrivent parfois en texte")
verifie("wiki" in E.phrase({"code": "0300_0D00_0002_0001", "niveau": 2, "texte": ""}),
        "sans libellé, on dit où chercher")

print("\n--- la table de Bambu ---")
d = tempfile.mkdtemp()
with open(os.path.join(d, ".bambu-erreurs.json"), "w", encoding="utf-8") as f:
    json.dump({"data": {"device_hms": {"fr": [{"ecode": "0300100000010001", "intro": "Buse  trop\nchaude."}]},
                        "device_error": {"fr": [{"ecode": "0300400c", "intro": "Annulée."}]}}}, f)
n = E.charger_table(d, telecharger=False)
verifie(n == 2, "la table gardée se relit sans réseau", n)
verifie(E.decoder({"hms": [{"attr": 0x03001000, "code": 0x00010001}]})[0]["texte"] == "Buse trop chaude.",
        "et ses libellés servent, espaces remis d'aplomb")
verifie(E.decoder({"print_error": 0x0300400C})[0]["texte"] == "Annulée.", "les codes en minuscules aussi")
with open(os.path.join(d, ".bambu-erreurs-01P.json"), "w", encoding="utf-8") as f:
    json.dump({"data": {"device_hms": {"fr": [{"ecode": "0300310000010001",
               "intro": "La vitesse du ventilateur de pièce est trop lente."}]}}}, f)
E.charger_table(d, telecharger=False, modeles=["01P00C462500170"])
verifie("ventilateur" in E.principale(E.decoder({"hms": [{"attr": 0x03003100, "code": 0x00010001}]})),
        "la table du modèle (P1S) complète la générale")
verifie(E.decoder({"print_error": 0x0300400C})[0]["texte"] == "Annulée.", "et la générale sert encore")
E.regler_table(hms={"0700200000020001": "Le filament de l'AMS A emplacement 1 est épuisé."})

print("\n--- le journal ---")
racine = tempfile.mkdtemp()
J = E.Journal(racine)
t0 = time.mktime((2026, 12, 2, 8, 39, 0, 0, 0, -1))
base = {"nom": "P1S 2", "ok": True, "state": "printing", "file": "1064_plate_2",
        "percent": 40, "nozzle": 219.7, "bed": 55.0, "slot": "3",
        "brut": {"layer_num": 120, "total_layer_num": 400}, "erreurs": []}
J.noter({"a": dict(base)}, t0)
pause = dict(base, state="paused", erreurs=E.decoder(p))
lignes = J.noter({"a": pause}, t0 + 60)
verifie(any(l.split("  ", 1)[1].startswith("PAUSE") for l in lignes), "la pause s'écrit", lignes)
verifie(sum("APPARUE" in l for l in lignes) == 3, "chaque erreur apparue s'écrit", lignes)
verifie(len(J.nouvelles) == 2, "l'info n'est pas à notifier", [x[1]["code"] for x in J.nouvelles])
une = E.a_notifier(J.nouvelles)
verifie(len(une) == 1 and une[0][1]["code"] == "0700_2000_0002_0001",
        "une seule notification par pause : la grave qui a un texte", une)
fichier = open(os.path.join(racine, "erreurs", "P1S 2.txt"), encoding="utf-8").read()
verifie("couche 120/400" in fichier and "buse 220°" in fichier and "« 1064_plate_2 »" in fichier,
        "avec ce que faisait la machine", fichier.splitlines()[1])
verifie(J.noter({"a": dict(pause, erreurs=None)}, t0 + 120) == [],
        "un message partiel ne fait rien disparaître")
J2 = E.Journal(racine)              # le Pi redémarre
verifie(J2.noter({"a": pause}, t0 + 180) == [], "un redémarrage ne réécrit pas ce qui dure")
fin = J2.noter({"a": dict(base, erreurs=[])}, t0 + 60 + 25 * 60)
verifie(any("REPRISE" in l for l in fin) and sum("DISPARUE" in l for l in fin) == 3
        and any("après 25 min" in l for l in fin), "la reprise et la durée de chaque erreur", fin)
for i in range(3):
    out = J2.noter({"a": {"nom": "H2S 2", "ok": False, "error": "pas de réponse de 10.1.3.25"}}, t0 + 4000 + i * 60)
verifie(any("INJOIGNABLE" in l for l in out), "trois relevés ratés : injoignable", out)
out = J2.noter({"a": dict(base, nom="H2S 2")}, t0 + 4000 + 3600)
verifie(any("DE RETOUR" in l and "58 min" in l for l in out), "et son retour, avec la durée", out)
verifie(os.path.exists(os.path.join(racine, "erreurs", "H2S 2.txt")), "un fichier par machine")

print("\n--- quelle bobine pour quel filament ---")
bobines = [{"slot": "0", "type": "PLA", "color": "#FFFFFF", "tray": 0, "idx": "GFA00"},
           {"slot": "1", "type": "PLA", "color": "#000000", "tray": 1, "idx": "GFA01"},
           {"slot": "3", "type": "PETG", "color": "#000000", "tray": 3, "idx": "GFG03"},
           {"slot": "ext", "type": "TPU", "color": "#FF0000", "tray": 254}]
m, dit = B.correspondance([{"id": 1, "type": "PLA", "color": "#101010", "idx": "GFA01"}], bobines)
verifie(m == [1], "le PLA noir va sur la bobine noire", (m, dit))
m, _ = B.correspondance([{"id": 2, "type": "PETG", "color": "#000000", "idx": ""}], bobines)
verifie(m == [-1, 3], "un filament que le plateau n'utilise pas reste à -1", m)
m, _ = B.correspondance([{"id": 1, "type": "TPU", "color": "#FF0000", "idx": ""}], bobines)
verifie(m == [254], "la bobine extérieure quand c'est elle qui a la matière", m)
try:
    B.correspondance([{"id": 1, "type": "ABS", "color": "#000000", "idx": ""}], bobines)
    verifie(False, "une matière absente arrête tout")
except B.BobineManquante as e:
    verifie("ABS" in str(e) and "PETG" in str(e), "une matière absente arrête tout, et dit ce qui est chargé", e)
verifie(B.mapping2([1, -1, 254, 6, 128]) == [{"ams_id": 0, "slot_id": 1}, {"ams_id": 255, "slot_id": 255},
                                             {"ams_id": 254, "slot_id": 254}, {"ams_id": 1, "slot_id": 2},
                                             {"ams_id": 128, "slot_id": 0}], "la forme des H2")
verifie(B.est_h2({"serie": "0938BJ620800510"}) and B.est_h2({"famille": "h2s"})
        and not B.est_h2({"serie": "01P09C510800409", "famille": "p1s"}), "une H2S se reconnaît")

print("\n--- l'ordre complet ---")
d3 = tempfile.mkdtemp()
fichier3mf = os.path.join(d3, "casque.gcode.3mf")
with zipfile.ZipFile(fichier3mf, "w") as z:
    z.writestr("Metadata/plate_2.gcode", "G28\nG1 X1\n")
    z.writestr("Metadata/slice_info.config", """<config><plate>
 <metadata key="index" value="2"/><metadata key="prediction" value="3600"/>
 <filament id="1" tray_info_idx="GFA01" type="PLA" color="#000000FF" used_m="2" used_g="40"/>
</plate></config>""")
verifie(B.filaments_plateau(fichier3mf, 2) == [{"id": 1, "type": "PLA", "color": "#000000", "idx": "GFA01"}],
        "les filaments du plateau se lisent dans le 3mf")
capture = []
vrai = B._mqtt_dialogue
B._mqtt_dialogue = lambda machine, charge, ecoute=4.0: capture.append(json.loads(charge)) or []
try:
    h2 = {"nom": "H2S 1", "hote": "x", "serie": "0938BJ620800510", "famille": "h2s", "code": "x"}
    forme, jrn = B.lancer_bambu(h2, "casque.gcode.3mf", 2, verifier=lambda: (True, "printing"),
                                chemin=fichier3mf, etat={"state": "idle", "ams": bobines, "slot": "0"})
    pr = capture[-1]["print"]
    verifie(pr["ams_mapping"] == [1] and pr["ams_mapping2"] == [{"ams_id": 0, "slot_id": 1}]
            and pr["use_ams"] is True, "H2S : la bonne bobine, sous les deux formes", pr)
    verifie(pr["md5"] == __import__("hashlib").md5(b"G28\nG1 X1\n").hexdigest(),
            "et le md5 du plateau", pr["md5"])
    verifie(any("AMS emplacement 2" in l for l in jrn), "le journal dit quelle bobine", jrn)
    p1 = {"nom": "P1S 1", "hote": "x", "serie": "01P09C510800409", "code": "x"}
    B.lancer_bambu(p1, "casque.gcode.3mf", 2, verifier=lambda: (True, "printing"),
                   chemin=fichier3mf, etat={"state": "idle", "ams": bobines})
    verifie("ams_mapping2" not in capture[-1]["print"] and capture[-1]["print"]["ams_mapping"] == [1],
            "P1S : pas de seconde table", capture[-1]["print"])
    try:
        B.lancer_bambu(p1, "casque.gcode.3mf", 2, verifier=lambda: (True, "x"),
                       chemin=fichier3mf, etat={"state": "printing", "file": "autre", "ams": bobines})
        verifie(False, "on ne lance pas sur une machine qui imprime")
    except ValueError as e:
        verifie("imprime déjà" in str(e), "on ne lance pas sur une machine qui imprime", e)
    n = len(capture)
    forme, jrn = B.lancer_bambu(p1, "casque.gcode.3mf", 2, verifier=lambda: (False, "idle"),
                                chemin=fichier3mf, etat={"state": "idle", "ams": bobines})
    verifie(forme is None and any("mode développeur" in l for l in jrn),
            "une machine qui ne répond rien : on parle du mode développeur", jrn[-1][:80])
    B.lancer_bambu(p1, "x.gcode.3mf", 1, verifier=lambda: (True, "p"), chemin=None,
                   etat={"state": "idle", "ams": bobines, "slot": "3"})
    verifie(capture[-1]["print"]["ams_mapping"] == [3], "sans filaments connus : la bobine engagée")
finally:
    B._mqtt_dialogue = vrai

print("\n--- un envoi raté dit si c'est le pare-feu ---")
import socket as _s
ecoute = _s.socket(); ecoute.bind(("127.0.0.1", 0)); ecoute.listen(1)
ouvert = ecoute.getsockname()[1]
ferme_s = _s.socket(); ferme_s.bind(("127.0.0.1", 0)); ferme = ferme_s.getsockname()[1]; ferme_s.close()


class FauxFtp(object):
    def __init__(self, port):
        self.port = port

    def sendcmd(self, c):
        return "227 Entering Passive Mode (127,0,0,1,%d,%d)." % (self.port // 256, self.port % 256)

    def close(self):
        pass


vrai_ouvrir = B._ouvrir_bambu
try:
    B._ouvrir_bambu = lambda m: FauxFtp(ferme)
    dit = B._dit_bambu({"nom": "Foxtrot", "hote": "127.0.0.1"}, "transfert", TimeoutError("timed out"))
    verifie("bloqué" in dit and "pare-feu" in dit and "timed out" in dit,
            "port fermé : pare-feu, et la cause brute est gardée", dit)
    B._ouvrir_bambu = lambda m: FauxFtp(ouvert)
    dit = B._dit_bambu({"nom": "Foxtrot", "hote": "127.0.0.1"}, "transfert", OSError("522 SSL"))
    verifie("ouvert" in dit and "pas le pare-feu" in dit and "522" in dit,
            "port ouvert : c'est la machine", dit)
    dit = B._dit_bambu({"nom": "Charlie", "hote": "127.0.0.1"}, "transfert",
                       Exception("553 Could not create file."))
    verifie("clé USB" in dit and "553" in dit, "553 : il manque la clé USB", dit)
finally:
    B._ouvrir_bambu = vrai_ouvrir
    ecoute.close()

print("\nTout est passé (%d vérifications)." % faits)
