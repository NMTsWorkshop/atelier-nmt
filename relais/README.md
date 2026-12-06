# Relais de l'atelier

Un petit appareil resté allumé à l'atelier (Raspberry Pi) relève les imprimantes
toutes les minutes et publie leur état sur `ntfy.sh`. L'application Atelier NMT
lit ce relevé quand elle ne joint pas les machines elle-même : les infos
d'impression restent donc visibles en 4G, chez quelqu'un d'autre, partout.

## Ce que ça demande au réseau

- **Sortant uniquement**, en HTTPS (port 443), vers `ntfy.sh`.
- **Rien d'entrant** : aucun port à ouvrir sur la box, aucune redirection.
- Sur le réseau local : HTTP port 7125 vers les Creality, TLS port 8883 vers les
  Bambu. Le Pi doit être sur le même réseau que les imprimantes.

Aucune commande n'est envoyée aux machines : le relais est en lecture seule.

## Installation

```
sudo mkdir -p /opt/relais-atelier
sudo cp relais_atelier.py /opt/relais-atelier/
sudo cp relais.exemple.json /opt/relais-atelier/relais.json
sudo nano /opt/relais-atelier/relais.json     # sujet, machines, codes LAN
sudo chown -R $USER:$USER /opt/relais-atelier
sudo chmod 600 /opt/relais-atelier/relais.json

sudo cp relais-atelier.service /etc/systemd/system/relais-atelier@.service
sudo systemctl enable --now relais-atelier@$USER
```

Vérifier :

```
python3 /opt/relais-atelier/relais_atelier.py --une-fois   # un relevé, affiché
journalctl -u relais-atelier@$USER -f                      # le service en direct
```

## Réglages (`relais.json`)

| champ      | rôle                                                            |
|------------|-----------------------------------------------------------------|
| `sujet`    | nom secret du canal ntfy ; le même dans les réglages de l'app     |
| `periode`  | secondes entre deux relevés (60 par défaut, 30 minimum)           |
| `machines` | `type` = `moonraker` (Creality) ou `bambu` ; `hote` = adresse IP ; `famille` = le dossier de gcodes, facultatif |
| `marge_delai` | jours ajoutés au délai calculé (0 par défaut)                  |
| `shopify`  | `domaine`, `jeton` d'écriture, `version` de l'API Admin           |

Une machine Bambu demande en plus `serie` (numéro de série) et `code`
(code d'accès LAN, visible sur l'écran de la machine).

Le `sujet` sert de mot de passe : qui le connaît peut lire le relevé, et publier
un faux relevé. Prends une suite de lettres et de chiffres d'au moins 20
caractères, et ne la publie nulle part.

---

# Délai de fabrication publié dans la boutique

Le relais sait ce qu'il reste à imprimer : la bibliothèque lit le temps et le
poids dans chaque fichier tranché, et l'app lui publie la liste des commandes.
Il en tire un délai en jours et l'écrit dans la boutique, pour que la fiche
produit l'affiche sans que personne ait à y penser.

## Le calcul

1. Chaque fichier d'une commande donne son temps d'impression, multiplié par le
   nombre d'exemplaires qui restent à sortir.
2. Les temps s'additionnent **par famille de machines** : ce qui reste sur les
   K2 n'attend pas ce qui reste sur les Bambu.
3. Chaque total se divise par le nombre de machines de la famille — deux K2
   sortent deux fois plus vite qu'une.
4. Les deux familles travaillent en parallèle : c'est **la plus chargée** qui
   donne le délai, pas la somme. Les machines tournent jour et nuit, donc
   `jours = arrondi supérieur (heures / 24)`.
5. `marge_delai` ajoute des jours de sécurité (0 par défaut). L'app peut la
   changer depuis les réglages, elle est gardée sur le Pi.

Une commande marquée expédiée dans l'app ne compte plus. Une commande dont
aucun fichier n'est dans la bibliothèque ne compte pas non plus : elle est
nommée dans le journal pour qu'on sache ce qui manque.

## Ce qu'il écrit

Quatre metafields sur la boutique elle-même (propriétaire `Shop`), dans
l'espace de noms `nmt` :

| clé                       | type             | contenu                        |
|---------------------------|------------------|--------------------------------|
| `lead_time_days`          | `number_integer` | le délai calculé, en jours     |
| `lead_time_updated_at`    | `date_time`      | quand il a été écrit (UTC)     |
| `painting_open`           | `boolean`        | la peinture est-elle ouverte   |
| `painting_lead_time_days` | `number_integer` | le délai de peinture, en jours |

**Une fois par heure, et seulement si une valeur a changé.** Réécrire un
metafield à l'identique ne sert à rien et consomme du quota ; l'horodatage, lui,
ne compte pas comme un changement, sinon il provoquerait l'envoi qu'il est censé
seulement dater.

Les définitions de ces quatre metafields existent déjà côté boutique, avec ces
types exacts. Le relais n'y touche pas, et ne touche pas au thème.

## Le jeton d'écriture

Il vit sur le Pi, dans `relais.json`, et nulle part ailleurs. Celui de l'app ne
sait que lire les commandes : un téléphone perdu ne doit pas emporter le droit
d'écrire dans la boutique.

Pour le créer, dans l'admin Shopify :

1. **Paramètres → Applications et canaux de vente → Développer des
   applications → Créer une application**. L'appeler par exemple
   `Relais de l'atelier`.
2. **Configurer les champs d'application de l'API Admin**. Cocher
   `write_content` : c'est lui qui ouvre les metafields de la boutique. Rien
   d'autre n'est nécessaire — le relais n'a besoin ni de lire les commandes
   (l'app le lui dit), ni de toucher aux produits.
3. **Installer l'application**, puis **Identifiants de l'API → Jeton d'accès
   de l'API Admin → Révéler**. Il ne s'affiche qu'une fois.
4. Le poser sur le Pi, et nulle part ailleurs :

   ```
   nano /opt/relais-atelier/relais.json
   ```

   ```json
   "shopify": {
     "domaine": "xxxxxx.myshopify.com",
     "jeton": "shpat_...",
     "version": "2026-04"
   }
   ```

   Le `domaine` est l'adresse `.myshopify.com` de la boutique, pas le nom de
   domaine du site.

5. Essayer :

   ```
   python3 /opt/relais-atelier/relais_atelier.py --une-fois
   ```

   La ligne `boutique prévenue : délai N j` dit que c'est passé. Si Shopify
   refuse, son message est rendu tel quel — il nomme lui-même le droit qui
   manque, et il suffit de le cocher puis de relancer.

Tant que `shopify.jeton` est resté à `A-REMPLIR`, le relais calcule le délai et
le note dans son journal sans rien envoyer. Rien ne casse, rien ne part.

---

# Tableur de compta

`compta_xlsx.py` fait le trajet inverse : l'application publie ses commandes sur
le même canal, ce script les reprend et ajoute les lignes manquantes en bas de
la feuille **Compta** d'`Argent.xlsx`.

Il tourne sur le PC où vit le tableur — pas sur le Pi.

## Installation

```
python compta_xlsx.py            # crée compta.json puis s'arrête
```

Ouvrir `compta.json` :

```json
{
  "sujet": "le-même-sujet-que-le-relais",
  "tableur": "C:\\Users\\natha\\Documents\\Argent.xlsx",
  "feuille": "Compta"
}
```

Puis, dans l'app : Réglages → Tableur de compta → **Envoyer maintenant**, et sur
le PC :

```
python compta_xlsx.py --essai     # montre ce qui serait ajouté, n'écrit rien
python compta_xlsx.py             # ajoute pour de bon
```

Aucune bibliothèque à installer : Python seul suffit.

## Ce qu'il écrit, ce qu'il ne touche pas

| colonne | valeur |
|---------|--------|
| Date, Nom, Pays, Prix, Poids, Avancement, Objet | ce que dit l'app |
| Reçu | le prix pour une commande Shopify (payée d'avance), 0 pour une commande manuelle |
| Coup mat, Benef, Marge, Marge tot, Prix/kilo, A recevoir | la formule de la dernière ligne, recopiée |
| Réf (colonne X) | la référence de la commande — c'est elle qui évite les doublons |
| Platforme, Autre, Region | laissées vides, à toi de les remplir |

Une ligne déjà présente n'est **jamais** modifiée : si tu corriges un prix à la
main dans le tableur, ta correction reste. Relancer le script deux fois de suite
n'ajoute rien la seconde fois.

Le classeur contient des graphiques et des tableaux croisés dynamiques. Les
bibliothèques Excel habituelles les effacent en enregistrant, donc le script
écrit directement dans le XML du fichier : tout ce qu'il ne modifie pas ressort
octet pour octet identique. Une copie de l'état d'avant est déposée à côté, sous
le nom `Argent.xlsx.avant-compta`.

## Le canal n'est pas une mémoire

ntfy garde les messages une douzaine d'heures. L'app renvoie la liste complète à
chaque changement, donc un seul message récent suffit — mais si le PC reste
éteint plusieurs jours, il faut retoucher **Envoyer maintenant** dans l'app avant
de lancer le script.

## La lumière de chambre des machines

Sur une Bambu, c'est une commande du firmware (`ledctrl`) en MQTT local. Sur
une Creality, c'est une broche de sortie Klipper — et son nom change d'une
machine et d'une configuration à l'autre. Le relais ne le devine pas : il
demande à Klipper la liste de ses objets et prend celui qui ressemble à un
éclairage (`output_pin caselight` et compagnie). Une machine dont la
configuration n'en déclare aucun le dit, au lieu d'avoir l'air de marcher.

À l'atelier l'ordre passe en direct et la lumière s'allume quand on appuie ;
ailleurs il passe par le canal et s'applique à la relève suivante.

Les ordres partent **une machine après l'autre**, jamais les quatre d'un
coup. Chaque ordre Bambu ouvre une session MQTT, et une P1S n'en accepte
qu'un petit nombre à la fois : quatre connexions simultanées et elle
décroche.

## Le parc (décembre 2026)

Six Bambu, nommées par l'alphabet radio. Le nom suit l'adresse.

| Nom     | Machine | Adresse   |
|---------|---------|-----------|
| Alpha   | P1S     | 10.1.3.10 |
| Bravo   | P1S     | 10.1.3.11 |
| Charlie | H2S     | 10.1.3.24 |
| Delta   | H2S Full Laser Combo | 10.1.3.25 |
| Echo    | H2S     | 10.1.3.29 |
| Foxtrot | H2S     | 10.1.3.30 |

`machines_regler.py --parc-alphabet` (ou `pi-25-alphabet.bat` depuis le PC)
renomme les quatre premières, ajoute Echo et Foxtrot en demandant leur code
d'accès, et garde les codes déjà saisis. Le pare-feu doit laisser 10.1.2.60
joindre chacune en TCP.

## Les erreurs des machines

Le relais lit, à chaque relevé, ce que les Bambu signalent : les alertes
HMS (`hms`) et le code d'arrêt (`print_error`) — ce que Bambu Handy
transforme en notification. Les libellés viennent de la table officielle de
Bambu, en français, téléchargée une fois par semaine dans
`gcodes/.bambu-erreurs.json` ; sans elle, le code s'affiche et se cherche sur
wiki.bambulab.com.

**Le journal, un fichier par machine** : `gcodes/erreurs/<machine>.txt`,
donc visible depuis le partage réseau (`\\<pi>\gcodes\erreurs`). Une ligne
par événement :

    2026-12-02 08:39:34  PAUSE  paused, « 1064_plate_2 », 40 %, couche 120/400, buse 220°, plateau 55°, bobine 3
    2026-12-02 08:39:34  APPARUE   0700_2000_0002_0001  [grave]  Le filament de l'AMS A … (texte Bambu)  |  …
    2026-12-02 08:56:33  DISPARUE  0700_2000_0002_0001  après 17 min
    2026-12-02 08:56:33  REPRISE  printing, …
    2026-12-02 09:10:00  INJOIGNABLE  pas de réponse de 10.1.3.25
    2026-12-02 18:29:25  DE RETOUR  après 9 h 19 sans réponse

**Les alertes, tout de suite** : chaque fin, chaque échec et chaque nouvelle
erreur part aussi, à l'instant où le relais la voit, sur le canal ntfy
`<sujet>-alertes`, en vraie notification. L'app de l'atelier ne relit
l'atelier qu'au quart d'heure ; l'app **ntfy** (Play Store) abonnée à ce
canal sonne dans la minute, comme Bambu Handy. `"alertes": false` dans
`relais.json` les coupe ; `"alertes": "autre-canal"` change de canal.

## Lancer sur une Bambu depuis la bibliothèque

Le relais lit dans le `.3mf` quels filaments le plateau demande, regarde ce
qui est chargé dans la machine, et choisit la bobine : même matière, puis
même profil Bambu, puis couleur la plus proche. Si la matière n'est chargée
nulle part, il ne lance pas et le dit. Les H2 reçoivent en plus la table
`ams_mapping2` et le md5 du plateau, sans lesquels elles écartent l'ordre
en silence. Une machine qui imprime déjà n'est pas relancée.

Si la machine ne démarre pas sans rien répondre, c'est presque toujours le
**mode développeur** : les firmwares récents refusent les ordres
d'impression venus du réseau local tant qu'il n'est pas activé (écran :
Réglages → Réseau → Mode LAN uniquement → Mode développeur). En mode LAN
uniquement, Bambu Handy et le cloud ne voient plus la machine.

## Le « cloud » de l'atelier : chaque fichier sur chaque machine

Depuis 2025, le firmware Bambu refuse l'ordre d'impression venu du réseau
local (alerte `0500_0500_0001_0007`, « la vérification de la commande MQTT a
échoué ») sauf en mode développeur, qui coupe Bambu Handy et le cloud. On ne
lance donc plus les Bambu depuis l'app : on leur **copie** les fichiers, et on
lance depuis l'écran.

`synchro.py` passe toutes les deux minutes. Chaque fichier de
`gcodes/<famille>/…` est copié, sous son nom, à la racine de la clé USB (H2S)
ou de la carte microSD (P1S) de chaque machine de cette famille.

- Une machine qui imprime n'est pas touchée : la copie attend la fin.
- Un fichier retiré de la bibliothèque est retiré des machines. Le relais
  ne supprime que ce qu'il a lui-même déposé (noté dans
  `gcodes/.synchro.json`), jamais le reste de la clé.
- Un envoi coupé est refait au tour suivant ; un fichier modifié repart.
- Deux fichiers du même nom dans deux commandes : la machine n'a qu'un
  dossier, le plus récent gagne et l'app le signale.
- Sans clé ni carte, la machine répond `553` : l'app affiche « Sans clé ».

Quand une machine imprime un de ces fichiers, elle annonce
`1064.gcode_plate_5` : le relais y reconnaît le fichier `1064` et le
plateau 5, le note dans l'historique et coche le plateau (fait, ou à
refaire si l'impression échoue). Dans l'app, la liste des fichiers dit sur
quelles machines chacun se trouve, et « Lancer » montre, machine par
machine, s'il y est déjà.

Pour couper la copie : `"synchro": false` dans `relais.json`.

### Qui a fait quoi

Chaque plateau garde ses sorties : quelle machine, à quelle heure, et si
c'est la machine qui l'a annoncé (« vu par la machine ») ou un geste dans
l'app (« coché à la main »). Un plateau raté garde où il s'est arrêté :
machine, heure, couche et hauteur Z lue dans le gcode — de quoi recouper la
pièce dans Bambu Studio et ne réimprimer que la fin.

Ce qui tourne est écrit dans `gcodes/.en_cours.json`. Une coupure qui
emporte le Pi avec les machines ne fait donc plus rien perdre : au
redémarrage, le relais retrouve ce qui imprimait, constate que la machine
est à l'arrêt, et marque le plateau à refaire avec la dernière couche vue.

## L'historique des impressions

L'onglet Historique de l'app montre, pour l'atelier et pour chaque
machine : le nombre d'impressions, la part réussie, les heures machine et
le filament (quand le fichier venait de la bibliothèque), sur 7 jours,
30 jours ou depuis le début ; puis les dernières impressions une à une.

Le relais publie un compte par jour et par machine, et les 120 dernières
impressions, avec la bibliothèque. Les totaux se font dans l'app : des
totaux glissants changeraient le message chaque jour et le feraient
republier pour rien. Les envois de fichier et les calibrations ne comptent
pas. Les lignes d'avant le changement de noms (« P1S 1 », « P1S 2 »,
« H2S 1 », « H2S 2 ») sont rangées sous Alpha, Bravo, Charlie et Delta ;
les K2 Plus gardent leur nom, comme machines retirées.

## L'Echo de la chambre annonce les fins

Quand une machine termine (ou s'arrête en erreur), l'Echo de la chambre le
dit : « Charlie a terminé. » Une impression qu'on interrompt soi-même
n'est pas annoncée. Les noms de fichiers restent hors de la phrase.

Ça passe par **Voice Monkey**, une skill Alexa tierce : l'API officielle
d'Amazon ne sait faire qu'un carillon et un anneau jaune sur tous les Echo,
pas une phrase sur un seul. Une fois :

1. App Alexa → Skills → activer **Voice Monkey**, lier le compte.
2. console.voicemonkey.io → *Devices* → créer une enceinte (*Speaker*),
   noter son identifiant.
3. App Alexa → Routines : Voice Monkey en crée une par enceinte ; son
   action doit être « annoncer » sur l'**Echo de la chambre**.
4. console Voice Monkey → *API credentials* → copier le jeton.
5. `pi-23-alexa.bat` : tape le jeton (masqué) et l'identifiant ; il fait
   parler l'Echo une fois pour vérifier. Puis `pi-6-maj.bat`.

Le jeton fait parler cet Echo à quiconque le possède : il reste dans
`relais.json`, sur le Pi, jamais dans le dépôt ni l'app.

**La nuit, la chambre se tait** : de 22 h à 7 h en semaine, de 23 h à 9 h
le week-end (vendredi et samedi soir ; dimanche soir est un soir de
semaine). Ce qui finit pendant ce temps est dit d'un coup à l'heure du
réveil — « Pendant la nuit : Bravo a terminé. » La file est gardée dans
`annonces.json`, un redémarrage nocturne du Pi ne la perd pas. Le
téléphone reçoit toujours sa notification, à toute heure. Les heures se
changent dans `relais.json` (`"silence": {"semaine": [22, 7], "week-end":
[23, 9]}`). Le Pi doit être à l'heure de Paris (`timedatectl`).

## Ajouter une machine au parc

`machines_regler.py` liste le parc et en ajoute une, sans ouvrir
relais.json dans un éditeur — le fichier contient la clé Meross et le jeton
de la boutique, et chaque passage dans nano est une occasion de casser le
JSON ou d'élargir ses droits. Depuis le PC : `pi-20-machine.bat`.

Il **interroge la machine** plutôt que de supposer ce qu'elle est : une
réponse sur le port 7125 veut dire Moonraker et donne au passage la version
de Klipper ; le port 8883 ouvert veut dire Bambu, et il faudra alors son
numéro de série et son code d'accès LAN.

La **famille** décide quels fichiers vont à cette machine, et c'est le
réglage à ne pas rater. Deux machines de la même famille se partagent les
gcodes, et deux machines différentes ne doivent surtout pas : une H2S parle
Moonraker exactement comme une K2 Plus, et son gcode n'a rien à voir —
volume, buses, plateau. Absente, la famille vaut `k2` pour une Moonraker et
`p1s` pour une Bambu, ce qui ne convient qu'au parc historique.

Le dossier de la bibliothèque se crée tout seul au démarrage suivant. La
même machine doit aussi être déclarée dans l'app, avec la même famille,
sinon elle ne saura pas à qui proposer les fichiers.

## Reconnaître une impression lancée sur la machine

Une impression lancée depuis l'écran de la machine, sur un fichier copié
dessus, n'a été demandée par personne : le relais ne dispose que de ce que
la machine raconte. Il s'en sert pour retrouver le plateau dans la
bibliothèque, et le compter comme sorti quand il finit — sans quoi tout ce
qui est lancé en local échappe au décompte et la commande paraît inachevée.

Trois indices, du plus sûr au moins sûr :

1. **Une intention.** Si l'ordre vient du Pi, on sait déjà de quoi il
   s'agit. Elle vaut pour l'impression qu'elle a lancée, pas pour la
   suivante.
2. **Le nom.** Réduit à ce qui l'identifie d'une machine à l'autre : sans
   dossier, sans extension, sans la casse. Une K2 annonce
   `casque_x3.gcode`, une Bambu `casque_x3`.
3. **La durée prévue et le poids.** C'est ce qui départage, quand le nom ne
   suffit pas : plusieurs plateaux dans le même `.3mf` et la machine qui ne
   dit pas lequel, ou deux fichiers homonymes dans deux familles.

Côté bibliothèque, la durée et le poids de chaque plateau viennent du
`slice_info.config` du `.3mf`, ou des commentaires d'en-tête du gcode.
Côté machine, Moonraker donne les deux dans ses métadonnées ; une Bambu
n'annonce que le temps restant, d'où une durée totale extrapolée sur
l'avancement.

Les tolérances sont larges — 15 %, avec un plancher de 8 minutes et de 4
grammes. Ce qu'on cherche est de distinguer deux plateaux d'un même
fichier, pas de vérifier une horloge.

Deux refus délibérés, parce que cocher le mauvais plateau ferait expédier
une commande incomplète :

- **Rien d'annoncé, rien de coché.** Si la machine ne donne ni durée ni
  poids exploitables, le relais ne conclut pas.
- **Deux fichiers homonymes qui concordent tous les deux : aucun choix.**
  À l'intérieur d'un même fichier, en revanche, deux plateaux de même
  poids et de même durée sont interchangeables pour le décompte, et c'est
  le plus petit numéro qui est compté.

La reconnaissance est réessayée à chaque relève tant que la machine
imprime. Une première lecture est souvent muette — le pourcentage manque,
donc la durée totale est inconnue — et renoncer là-dessus perdrait
l'impression.

## Le courant des machines : abandonné, et pourquoi

Le relais a piloté le courant des machines par multiprises Meross, en local.
Ça n'existe plus — ni dans le relais, ni dans l'app.

Ces multiprises lâchent leurs relais sous l'appel de courant d'un plateau
chauffant qui démarre. Une seule machine suffit : au nivelage, la protection
déclenche, on entend les relais claquer, le symbole d'alimentation clignote,
et la machine s'arrête. Parfois c'est toute la multiprise qui tombe, et les
quatre machines avec. Rien à voir avec le logiciel : la même impression
passe sans broncher dès que la machine est branchée ailleurs.

Les imprimantes sont donc sur une alimentation sans électronique. Les
multiprises Meross restent en service pour le Pi, le switch et la borne
Wi-Fi — quelques watts, aucun appel de courant, c'est ce pour quoi elles
sont faites.

Le code qui les commandait est dans l'historique git, à `4.9` : le protocole
local Meross, la récupération de la clé du compte, le verrou par défaut, la
validation par notification. Si le besoin revient, il faudra le reprendre là
— mais la bonne réponse sera plutôt un redémarrage **logiciel**, par
Moonraker pour les Creality et MQTT pour les Bambu, sans toucher au courant.

Ce qu'on en garde, et qui vaut pour tout le reste :

- **Un ordre déjà exécuté ne se rejoue pas.** La liste vit sur le disque, pas
  seulement en mémoire. Un soir de mises à jour, elle ne vivait qu'en
  mémoire, et chaque redémarrage du relais rejouait les coupures de courant
  sur des machines en train d'imprimer.
- **Aucun ordre physique n'est exécuté pendant le rattrapage de démarrage.**
  Le relais relit deux heures d'ordres en démarrant, pour ne pas perdre un
  plateau coché ou un fichier envoyé. Les ordres qui agissent sur le
  matériel — l'éclairage, le lancement d'une impression, les gestes sur le
  Pi — sont écartés et refusés à voix haute, pour que l'app le dise.


## Remettre le Pi d'aplomb depuis l'app

Le symptôme le plus courant n'est pas une panne : le Pi est allumé, il répond,
mais le partage de fichiers ne montre plus rien depuis Windows. Couper le
courant réglerait ça — c'est aussi le seul geste qu'on ne peut pas annuler à
distance, et il tombe à l'aveugle sur un disque qui écrit peut-être.

Réglages → **Le Pi** montre l'état du partage et depuis combien de temps la
machine est debout, et propose trois gestes, du plus doux au plus brutal :

| geste | ce qu'il fait | quand |
|---|---|---|
| Relancer le partage | `systemctl restart smbd` | les fichiers ne sont plus visibles depuis Windows |
| Relancer le relais | le service sort, systemd le relance | le relevé est figé ou la bibliothèque ne répond plus |
| Redémarrer le Pi | `systemctl reboot` | plus rien ne répond |

Les deux derniers coupent le relais, et c'est lui qui répond à l'app :
l'accusé de réception part donc **avant** le geste. Sans ça l'app conclurait
au silence et annoncerait que l'ordre n'est pas passé, alors qu'il l'est.

Un transfert en cours fait refuser les deux gestes lourds — l'app propose
alors de forcer. Le relais n'a besoin d'aucun droit particulier pour se
relancer lui-même (son service est en `Restart=always`) ; les deux autres
gestes passent par `sudo`, sur la règle posée par `pi-13-sans-mdp.bat`, qui
n'autorise que ces commandes-là.

Ces gestes voyagent par le canal, signés comme les autres ordres. Qui connaît
à la fois le sujet et le jeton peut donc redémarrer le Pi — c'est le même
niveau d'accès que celui qui permet déjà d'envoyer un fichier sur une machine
et de lancer une impression.

## Un ordre exécuté le reste

Le relais relit deux heures d'ordres au démarrage : sans ça, un plateau coché
pendant qu'il redémarrait serait perdu. Mais la liste de ce qu'il avait déjà
fait ne vivait qu'en mémoire — vide après un redémarrage. Un soir de mises à
jour, il a rejoué des coupures de courant sur des machines en train
d'imprimer, à chaque relance.

Cette liste est maintenant sur le disque, à côté de la bibliothèque
(`ordres_vus.json`). Et les ordres qui agissent sur le monde physique — le
courant, le redémarrage du Pi, l'éclairage, le démarrage d'une impression —
ont une fenêtre de dix minutes au lieu de deux heures : passé ce délai,
personne ne les attend plus, et les exécuter serait une surprise. Cocher un
plateau garde sa fenêtre large, puisque rien n'y est dangereux.

## Vérifier le relais sans y toucher

Trois tests tournent sans Pi ni imprimante, et à chaque envoi sur GitHub :

```
python3 test/demarrage.py      # le relais démarre et publie
python3 test/bout_en_bout.py   # la chaîne entière, contre de fausses machines
node test/smoke.js             # l'interface, dans un navigateur
```

Le deuxième monte un faux ntfy, un faux Moonraker, un faux Bambu (FTP et MQTT)
et une fausse boutique Shopify, puis fait tourner la vraie boucle du relais
contre eux.

## Quand une Bambu refuse un fichier

`bambu_diag.py`, installé à côté du relais, teste chaque Bambu étape par
étape et sépare les causes que « The read operation timed out » confond :

    python3 /opt/relais-atelier/bambu_diag.py

1. le port 990 répond-il (sinon : mode LAN à activer sur l'écran)
2. le code d'accès LAN est-il renseigné dans `relais.json`
3. la poignée de main TLS passe-t-elle, en strict puis en assoupli
4. l'identification est-elle acceptée
5. quel port de données la machine annonce-t-elle
6. ce port est-il joignable depuis le Pi — **s'il ne l'est pas, c'est le
   pare-feu** : le canal de contrôle FTPS étant chiffré, l'assistant FTP
   du pare-feu ne peut pas lire la réponse PASV et ne sait donc pas quel
   port ouvrir
7. la carte se lit-elle vraiment
