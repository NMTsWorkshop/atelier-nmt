# Atelier NMT sur Alexa

« Alexa, demande à mon atelier où en sont les machines. »

Le skill lit le dernier relevé que le relais publie sur ntfy, le même que
l'app lit hors de l'atelier. Il ne parle ni aux machines ni au serveur : rien
à ouvrir sur le réseau.

## Ce qu'on peut lui demander

Une fois lancé (« Alexa, ouvre mon atelier »), on enchaîne sans répéter son nom :

- **toutes les machines** : « où en sont les machines », « fais le point »
- **une machine** : « où en est la H2S 1 », « que fait la P1S 2 »
- **la fin d'une machine** : « quand finit la H2S 2 »
- **la prochaine** : « quand finit la prochaine machine »
- **la dernière** : « quand tout sera fini »
- **les soucis** : « est-ce qu'il y a un problème »

En une phrase : « Alexa, demande à mon atelier quand finit la prochaine machine ».

Un relevé de plus de vingt minutes est annoncé comme tel. Une machine dont la
lecture date n'a pas d'heure de fin : le skill dit qu'il ne sait pas, plutôt
que d'annoncer une heure périmée.

## Mise en place, une fois

Avec **le même compte Amazon que tes enceintes**, sinon le skill n'apparaît
nulle part.

1. Sur developer.amazon.com, console Alexa : **Créer une compétence**.
   Nom « Atelier NMT », langue **Français (FR)**, type **Personnalisé**,
   hébergement **Alexa-hosted (Node.js)**, région **UE**. Modèle : partir de zéro.
2. **Build → Interaction Model → JSON Editor** : remplace tout par le contenu
   de `modele-fr-FR.json`. **Save**, puis **Build skill**.
3. **Code → lambda/index.js** : remplace tout par le contenu de
   `lambda/index.js`. À la ligne `const SUJET = ...`, mets le nom de ton
   canal ntfy — le champ « sujet » de `relais.json`. **Save**, puis **Deploy**.
4. **Test** : passe le menu en haut sur **Développement**, et écris
   « demande à mon atelier où en sont les machines ».

Le skill reste en mode développement : seul ton compte le voit, pas besoin
de le faire valider par Amazon.

## Le nom du canal

C'est le seul secret du relais, et il vit en trois endroits : `relais.json`
sur le Pi, les réglages de l'app, et ce skill. Si tu le changes un jour, les
trois doivent suivre.

## Tester sans Alexa

    node test.js
