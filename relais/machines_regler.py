# -*- coding: utf-8 -*-
"""Le parc de machines dans relais.json, sans éditeur de texte.

    python3 machines_regler.py              # liste, propose d'ajouter ou de retirer
    python3 machines_regler.py --lister      # liste seulement
    python3 machines_regler.py --parc-bambu  # le passage au parc tout Bambu
    python3 machines_regler.py --parc-alphabet  # six machines, noms d'alphabet radio
    python3 machines_regler.py --codes       # essaie chaque code LAN, corrige ceux qui sont faux
    python3 machines_regler.py --alexa       # l'Echo qui annonce les fins

Pourquoi un script : relais.json contient la clé Meross et le jeton de la
boutique. Chaque ouverture dans nano est une occasion de casser le JSON ou
d'élargir les droits du fichier. Et surtout, il interroge la machine au
lieu de supposer.

Et quand elle ne répond pas, il ne parie plus. Il a parié une fois, sur
« Moonraker », pour une H2S que le pare-feu empêchait de joindre : c'était
une Bambu, et sa fiche n'a jamais rien pu lire.

La famille décide quels fichiers vont à cette machine. Deux machines de la
même famille se partagent les gcodes, et deux machines différentes ne
doivent surtout pas : une H2S et une P1S sont toutes deux des Bambu, et
leurs gcodes n'ont rien à voir — volume, tête, plateau.
"""

import getpass

import json
import os
import socket
import sys
import urllib.error
import urllib.request

ICI = os.path.dirname(os.path.abspath(__file__))
CHEMIN = os.environ.get("RELAIS_JSON", os.path.join(ICI, "relais.json"))
DELAI = 5


def lire():
    with open(CHEMIN, encoding="utf-8-sig") as f:
        return json.load(f)


def ecrire(c):
    """Écriture atomique, et les droits d'origine."""
    provisoire = CHEMIN + ".tmp"
    with open(provisoire, "w", encoding="utf-8") as f:
        json.dump(c, f, ensure_ascii=False, indent=1)
        f.write("\n")
    try:
        os.chmod(provisoire, 0o600)
    except OSError:
        pass
    os.replace(provisoire, CHEMIN)


def famille_de(m):
    f = str(m.get("famille") or "").strip().lower()
    if f:
        return f
    return "k2" if m.get("type") == "moonraker" else "p1s"


def lister(c):
    machines = c.get("machines") or []
    if not machines:
        print("Aucune machine déclarée.")
        return
    print("Machines déclarées :")
    for i, m in enumerate(machines, 1):
        print("  %d. %-16s %-10s %-15s famille %s"
              % (i, m.get("nom") or "?", m.get("type") or "?",
                 m.get("hote") or "?", famille_de(m)))
    familles = []
    for m in machines:
        f = famille_de(m)
        if f not in familles:
            familles.append(f)
    print("")
    print("Dossiers de gcodes utilisés : %s" % ", ".join(familles))


def sonder_moonraker(hote):
    """Ce que la machine répond sur le port de Moonraker, ou None."""
    url = "http://%s:7125/printer/info" % hote
    try:
        with urllib.request.urlopen(url, timeout=DELAI) as r:
            dit = json.loads(r.read().decode("utf-8", "replace"))
        return dit.get("result") or {}
    except (urllib.error.URLError, socket.timeout, ValueError, OSError):
        return None


def sonder_port(hote, port):
    s = socket.socket()
    s.settimeout(DELAI)
    try:
        s.connect((hote, port))
        return True
    except OSError:
        return False
    finally:
        s.close()


def sonder(hote):
    """Demande à la machine ce qu'elle est. Renvoie (type, ce qu'elle dit)."""
    print("")
    print("On demande à %s..." % hote)

    info = sonder_moonraker(hote)
    if info is not None:
        quoi = info.get("hostname") or "?"
        version = info.get("software_version") or "?"
        print("  Moonraker répond : %s, Klipper %s" % (quoi, version))
        return "moonraker", info

    if sonder_port(hote, 8883):
        print("  Le port MQTT 8883 est ouvert : c'est une Bambu.")
        print("  Il faudra son numéro de série et son code d'accès LAN")
        print("  (écran de l'imprimante : Réglages → Réseau).")
        return "bambu", {}

    if sonder_port(hote, 80):
        print("  Elle répond en HTTP mais ni sur 7125 (Moonraker) ni sur 8883")
        print("  (Bambu).")
    else:
        print("  Pas de réponse. La machine est éteinte, ou un pare-feu sépare")
        print("  ce serveur de son réseau : une Bambu en 10.1.3.x a besoin que")
        print("  10.1.2.60 puisse la joindre en TCP.")
    return "", {}


def demander(question, defaut=""):
    rep = input("%s%s : " % (question, " [%s]" % defaut if defaut else "")).strip()
    return rep or defaut


def demander_code():
    """En clair : le code s'affiche en clair sur l'écran de la machine, et
    une faute de frappe dans une saisie masquée ne se voit pas — c'est ce
    qui était arrivé à Echo et Foxtrot. --codes vérifie ensuite qu'il passe."""
    try:
        return input("Code d'accès LAN, tel qu'à l'écran : ").strip().replace(" ", "")
    except (EOFError, KeyboardInterrupt):
        return ""


def retirer(c):
    machines = c.get("machines") or []
    if not machines:
        print("Aucune machine à retirer.")
        return False
    rep = demander("Numéro de la machine à retirer (vide = annuler)")
    if not rep.isdigit() or not 1 <= int(rep) <= len(machines):
        print("Rien de changé.")
        return False
    m = machines[int(rep) - 1]
    if demander("Retirer %s (%s) ? (o/N)" % (m.get("nom"), m.get("hote"))).lower() \
            not in ("o", "oui", "y"):
        print("Rien de changé.")
        return False
    del machines[int(rep) - 1]
    ecrire(c)
    print("Fait. %s retirée." % m.get("nom"))
    return True


# Le parc de fin novembre 2026 : plus que des Bambu. Les K2 Plus sont parties,
# et la première H2S avait été déclarée en Moonraker par erreur.
PARC_BAMBU = [
    {"nom": "H2S 1", "hote": "10.1.3.24", "serie": "0938BJ620800510"},
    {"nom": "H2S 2", "hote": "10.1.3.25", "serie": "0938DJ640700233"},
]
K2_PARTIES = ("10.1.2.57", "10.1.2.59")


def parc_bambu(c):
    machines = c.setdefault("machines", [])

    print("=== Passage au parc tout Bambu ===")
    print("")
    partir = [m for m in machines
              if m.get("hote") in K2_PARTIES and m.get("type") == "moonraker"]
    for m in partir:
        print("  à retirer : %s (%s)" % (m.get("nom"), m.get("hote")))
    for d in PARC_BAMBU:
        deja = next((m for m in machines if m.get("hote") == d["hote"]), None)
        if deja is None:
            print("  à ajouter : %s (%s)" % (d["nom"], d["hote"]))
        elif deja.get("type") != "bambu":
            print("  à corriger : %s (%s), déclarée en %s"
                  % (deja.get("nom"), d["hote"], deja.get("type")))
        else:
            print("  déjà juste : %s (%s)" % (deja.get("nom"), d["hote"]))
    print("")
    if demander("On y va ? (o/N)").lower() not in ("o", "oui", "y"):
        print("Rien de changé.")
        return False

    machines[:] = [m for m in machines if m not in partir]

    for d in PARC_BAMBU:
        deja = next((m for m in machines if m.get("hote") == d["hote"]), None)
        if deja is not None and deja.get("type") == "bambu" and deja.get("code"):
            continue    # déjà juste, code compris : on ne touche à rien
        print("")
        print("%s (%s) — le code est sur son écran : Réglages, Réseau." % (d["nom"], d["hote"]))
        code = demander_code()
        neuve = {"nom": d["nom"], "type": "bambu", "hote": d["hote"],
                 "serie": d["serie"], "famille": "h2s"}
        if code:
            neuve["code"] = code
        else:
            print("  Sans code, le relais la verra mais ne pourra pas la lire.")
        if deja is not None:
            # on garde son nom s'il a été choisi, pas celui posé par erreur
            if (deja.get("nom") or "") not in ("", "H2S"):
                neuve["nom"] = deja["nom"]
            machines[machines.index(deja)] = neuve
        else:
            machines.append(neuve)

    ecrire(c)
    print("")
    print("Fait.")
    lister(c)
    for d in PARC_BAMBU:
        if not sonder_port(d["hote"], 8883):
            print("")
            print("Attention : %s ne répond pas sur 8883. Le pare-feu doit laisser"
                  % d["hote"])
            print("10.1.2.60 la joindre en TCP, sinon elle restera injoignable.")
    return True


# Décembre 2026 : six Bambu, nommées par l'alphabet radio. Le nom suit
# l'adresse : c'est elle qui dit quelle machine c'est.
PARC_ALPHABET = [
    {"nom": "Alpha",   "hote": "10.1.3.10", "serie": "01P09C510800409", "famille": "p1s"},
    {"nom": "Bravo",   "hote": "10.1.3.11", "serie": "01P00C462500170", "famille": "p1s"},
    {"nom": "Charlie", "hote": "10.1.3.24", "serie": "0938BJ620800510", "famille": "h2s"},
    {"nom": "Delta",   "hote": "10.1.3.25", "serie": "0938DJ640700233", "famille": "h2s"},
    {"nom": "Echo",    "hote": "10.1.3.29", "serie": "0938BJ630100734", "famille": "h2s"},
    {"nom": "Foxtrot", "hote": "10.1.3.30", "serie": "0938BJ640200183", "famille": "h2s"},
]


def parc_alphabet(c):
    machines = c.setdefault("machines", [])
    print("=== Six machines, noms d'alphabet ===")
    print("")
    for d in PARC_ALPHABET:
        deja = next((m for m in machines if m.get("hote") == d["hote"]), None)
        if deja is None:
            print("  à ajouter  : %-8s %s" % (d["nom"], d["hote"]))
        elif deja.get("nom") != d["nom"]:
            print("  à renommer : %-8s %s  (était %s)" % (d["nom"], d["hote"], deja.get("nom")))
        else:
            print("  déjà juste : %-8s %s" % (d["nom"], d["hote"]))
    print("")
    if demander("On y va ? (o/N)").lower() not in ("o", "oui", "y"):
        print("Rien de changé.")
        return False

    for d in PARC_ALPHABET:
        deja = next((m for m in machines if m.get("hote") == d["hote"]), None)
        if deja is not None:
            deja["nom"] = d["nom"]
            deja["type"] = "bambu"
            deja.setdefault("serie", d["serie"])
            if d["famille"] == "h2s":
                deja.setdefault("famille", "h2s")
            if deja.get("code"):
                continue           # le code saisi reste, on n'y touche pas
        print("")
        print("%s (%s) — le code d'accès est sur son écran : Réglages, Réseau,"
              % (d["nom"], d["hote"]))
        print("LAN uniquement (pas besoin d'activer le mode).")
        code = demander_code()
        if deja is None:
            deja = {"nom": d["nom"], "type": "bambu", "hote": d["hote"], "serie": d["serie"]}
            if d["famille"] == "h2s":
                deja["famille"] = "h2s"
            machines.append(deja)
        if code:
            deja["code"] = code
        else:
            print("  Sans code, le relais la verra mais ne pourra pas la lire.")

    # dans l'ordre de l'alphabet, comme dans l'app
    ordre = {d["hote"]: i for i, d in enumerate(PARC_ALPHABET)}
    machines.sort(key=lambda m: ordre.get(m.get("hote"), 99))
    ecrire(c)
    print("")
    print("Fait.")
    lister(c)
    muettes = [d for d in PARC_ALPHABET if not sonder_port(d["hote"], 8883)]
    for d in muettes:
        print("")
        print("Attention : %s (%s) ne répond pas sur 8883. Le pare-feu doit laisser"
              % (d["nom"], d["hote"]))
        print("10.1.2.60 la joindre en TCP, sinon elle restera injoignable.")
    return True


def essayer(m):
    """Le code marche-t-il vraiment ? On le présente à la machine par ses
    deux portes : la lecture (MQTT, 8883) et l'envoi de fichiers (FTPS,
    990), et sur celle-ci on ouvre aussi un canal de données — c'est lui
    que le pare-feu coupe quand « la connexion s'établit mais les données
    ne passent pas ». Renvoie (lecture, envoi, donnees), chacun "ok" ou
    la raison."""
    sys.path.insert(0, ICI)
    import relais_atelier
    import biblio
    try:
        relais_atelier.lire_bambu(m, duree=6)
        lecture = "ok"
    except Exception as e:
        lecture = str(e)[:120]
    envoi = donnees = "pas essayé"
    ftp = None
    try:
        ftp = biblio._ouvrir_bambu(m)
        envoi = "ok"
        try:
            ftp.sock.settimeout(12)
            ftp.nlst()
            donnees = "ok"
        except Exception as e:
            donnees = "bloquées (%s)" % str(e)[:80]
    except Exception as e:
        envoi = str(e)[:160]
    finally:
        try:
            if ftp:
                ftp.close()
        except Exception:
            pass
    return lecture, envoi, donnees


def _code_refuse(texte):
    t = texte.lower()
    return "refusé par la machine" in t or "530" in t or "identification" in t


def codes(c):
    """Chaque Bambu, son code essayé pour de vrai. Un code refusé se retape,
    en clair — il s'affiche en clair sur l'écran de la machine, et une faute
    de frappe dans une saisie masquée ne se voit pas — puis s'essaie avant
    d'être gardé."""
    bambu = [m for m in c.get("machines") or [] if m.get("type") == "bambu"]
    voulues = [a for a in sys.argv[2:] if not a.startswith("-")]
    if voulues:
        bambu = [m for m in bambu if m.get("nom") in voulues]
    change = False
    pare_feu = []
    for m in bambu:
        print("")
        print("%s (%s)" % (m.get("nom"), m.get("hote")))
        for essai in range(3):
            lecture, envoi, donnees = essayer(m)
            print("  lecture (8883) : %s" % lecture)
            print("  envoi   (990)  : %s" % envoi)
            if envoi == "ok":
                print("  données        : %s" % donnees)
            refus = _code_refuse(lecture) or _code_refuse(envoi)
            if not refus:
                if donnees.startswith("bloquées") or "timed out" in lecture or "timed out" in envoi:
                    pare_feu.append(m.get("nom"))
                break
            print("  → le code est refusé. Il est sur l'écran de %s : Réglages, Réseau,"
                  % m.get("nom"))
            print("    LAN uniquement, ligne « Code d'Accès » (pas besoin d'activer le mode).")
            neuf = demander("  Code, tel qu'à l'écran (vide = passer)").replace(" ", "")
            if not neuf:
                break
            m["code"] = neuf
            change = True
        else:
            print("  Trois refus : vérifie que l'écran est bien celui de %s (%s)."
                  % (m.get("nom"), m.get("hote")))
    if change:
        ecrire(c)
        print("")
        print("Codes enregistrés. Redémarre le relais (pi-6-maj.bat) pour qu'il les prenne.")
    if pare_feu:
        print("")
        print("Code bon, mais le réseau bloque : %s." % ", ".join(pare_feu))
        print("Le pare-feu doit laisser 10.1.2.60 joindre ces machines sur TOUS les")
        print("ports TCP : le 990 ouvre la session, mais chaque fichier passe par un")
        print("autre port, choisi par la machine à chaque transfert.")
    return change


def ajouter(c):
    machines = c.setdefault("machines", [])

    hote = demander("Adresse IP de la machine")
    if not hote:
        print("Rien de changé.")
        return False

    deja = [m for m in machines if (m.get("hote") or "") == hote]
    if deja:
        print("")
        print("Cette adresse est déjà déclarée : %s." % (deja[0].get("nom") or "?"))
        if demander("La remplacer ? (o/N)").lower() not in ("o", "oui", "y"):
            return False
        machines[:] = [m for m in machines if (m.get("hote") or "") != hote]

    type_, _info = sonder(hote)
    if not type_:
        print("")
        print("On ne devine pas : c'est en devinant qu'une H2S a été déclarée")
        print("en Moonraker. Elle sera lue dès que le réseau la laissera passer.")
        rep = demander("Quel type ? b = Bambu, m = Moonraker, vide = annuler").lower()
        if rep.startswith("b"):
            type_ = "bambu"
        elif rep.startswith("m"):
            type_ = "moonraker"
        else:
            print("Rien de changé.")
            return False

    print("")
    nom = demander("Nom de la machine, tel qu'il apparaîtra dans l'app")
    if not nom:
        print("Rien de changé.")
        return False

    familles = sorted({famille_de(m) for m in machines})
    print("")
    print("La famille décide quels fichiers vont à cette machine.")
    print("Familles existantes : %s" % (", ".join(familles) or "aucune"))
    print("Mets la même qu'une autre machine seulement si leurs gcodes sont")
    print("vraiment interchangeables. Sinon, un nom à toi : il deviendra un")
    print("dossier de la bibliothèque.")
    famille = demander("Famille", nom.split()[0].lower()).strip().lower()

    neuve = {"nom": nom, "type": type_, "hote": hote, "famille": famille}
    if type_ == "bambu":
        serie = demander("Numéro de série")
        code = demander_code()
        if serie:
            neuve["serie"] = serie
        if code:
            neuve["code"] = code

    machines.append(neuve)
    ecrire(c)

    print("")
    print("Fait. %s ajoutée, famille « %s »." % (nom, famille))
    print("")
    print("À prendre en compte au prochain démarrage du relais :")
    print("  sudo systemctl restart relais-atelier@nmtsworkshop")
    print("")
    print("Le dossier de la bibliothèque se crée tout seul au démarrage.")
    print("Pense à déclarer la même machine dans l'app, avec la même")
    print("famille — sinon elle ne saura pas à qui envoyer les fichiers.")
    return True


def alexa(c):
    """Le jeton Voice Monkey se tape ici, masqué, et ne quitte pas le Pi."""
    a = dict(c.get("alexa") or {})
    print("Echo des fins : %s" % ("configuré, enceinte « %s »" % a.get("appareil")
                                  if a.get("jeton") and "REMPLIR" not in
                                  str(a.get("jeton")).upper() else "pas encore"))
    try:
        jeton = getpass.getpass("Jeton Voice Monkey (masqué, vide = garder) : ").strip()
    except (EOFError, KeyboardInterrupt):
        jeton = ""
    if jeton:
        a["jeton"] = jeton
    a["appareil"] = demander("Identifiant de l'enceinte Voice Monkey",
                             a.get("appareil") or "chambre")
    a.setdefault("silence", {"semaine": [22, 7], "week-end": [23, 9]})
    if not a.get("jeton"):
        print("Sans jeton, rien n'est changé.")
        return
    c["alexa"] = a
    ecrire(c)
    print("Enregistré. Redémarre le relais pour qu'il le prenne.")
    if demander("Faire parler l'Echo maintenant pour essayer ? (o/n)", "o").lower().startswith("o"):
        sys.path.insert(0, ICI)
        import annonces
        try:
            annonces.Annonces(a, os.devnull)._poster(
                "Bonjour. C'est l'atelier : je te dirai ici quand une machine a fini.")
            print("Envoyé. Si l'Echo n'a rien dit, vérifie la routine Voice Monkey "
                  "dans l'app Alexa.")
        except urllib.error.HTTPError as e:
            print("Refusé par Voice Monkey (HTTP %s) : %s"
                  % (e.code, {401: "jeton faux", 404: "enceinte inconnue",
                              429: "quota ou verrou"}.get(e.code, "voir leur console")))
        except Exception as e:
            print("Voice Monkey injoignable : %s" % e)


def main():
    if not os.path.exists(CHEMIN):
        print("relais.json introuvable (%s)." % CHEMIN, file=sys.stderr)
        return 2
    c = lire()
    lister(c)
    if "--lister" in sys.argv:
        return 0
    print("")
    if "--alexa" in sys.argv:
        alexa(c)
        return 0
    if "--codes" in sys.argv:
        codes(c)
        return 0
    if "--parc-alphabet" in sys.argv:
        parc_alphabet(c)
        return 0
    if "--parc-bambu" in sys.argv:
        parc_bambu(c)
        return 0
    rep = demander("a = ajouter, r = retirer, vide = rien").lower()
    if rep.startswith("a"):
        ajouter(c)
    elif rep.startswith("r"):
        retirer(c)
    else:
        print("Rien de changé.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
