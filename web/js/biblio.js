/* ============================================================
   biblio.js — les gcodes rangés sur le Pi

   Un fichier tranché vit à un seul endroit : dans la bibliothèque du
   relais, rangé par famille de machines. Cet écran dit ce qu'elle
   contient, ce qui a déjà été imprimé et par quelle machine, et envoie
   un fichier sur une machine sans repasser par le PC.

   Ça ne répond qu'à l'atelier. Ailleurs, l'écran le dit et s'arrête là :
   mieux vaut une phrase claire qu'une roue qui tourne.
   ============================================================ */

const FAMILLES = { k2: 'Creality K2 Plus', p1s: 'Bambu Lab P1S',
                   h2s: 'Bambu Lab H2S' };

let BIB = null;          // dernier index reçu
let BIB_ERREUR = '';
let BIB_CHARGE = false;  // une requête est en cours
let BIB_FILTRE = '';     // recherche
let BIB_RESTE = false;   // n'afficher que ce qui reste à imprimer
let BIB_ENVOIS = [];     // les transferts que le relais a sur le feu
let BIB_ENVOIS_T = null; // le minuteur qui va les rechercher
let BIB_ENVOIS_DIRECT = false;
let BIB_DERIVE = 0;      // écart entre l'horloge du relais et celle du téléphone
let BIB_ENVOIS_VOL = false;

function familleLabel(f) {
  return FAMILLES[f] || String(f || '').toUpperCase();
}

function biblioCharger(silencieux) {
  if (BIB_CHARGE) return;
  BIB_CHARGE = true;
  if (!silencieux) BIB_ERREUR = '';
  Biblio.index().then(res => {
    BIB_CHARGE = false;
    if (res && res.ok) {
      BIB = res;
      BIB_ERREUR = '';
    } else {
      BIB_ERREUR = (res && res.error) || 'réponse vide du relais';
    }
    if (TAB === 'biblio' || TAB === 'orders') render();
  }).catch(e => {
    BIB_CHARGE = false;
    BIB_ERREUR = e && e.message ? e.message : String(e);
    if (TAB === 'biblio' || TAB === 'orders') render();
  });
}

function biblioRafraichir() {
  BIB = null;
  biblioCharger();
  render();
}

/* ---------- l'écran ---------- */

function renderBiblio() {
  if (!Biblio.ok()) {
    setTop('Fichiers', 'Hors de l\'application');
    return emptyState('Bibliothèque indisponible',
      'Cet écran a besoin de l\'application installée sur le téléphone.');
  }

  if (!Biblio.regle()) {
    setTop('Fichiers', 'Relais non réglé');
    return emptyState('Bibliothèque pas encore branchée',
      'Donne l\'adresse du relais de l\'atelier dans les réglages — c\'est lui qui garde les gcodes.',
      'Ouvrir les réglages', 'go(\'settings\')');
  }

  if (!BIB && !BIB_ERREUR) {
    biblioCharger();
    setTop('Fichiers', 'Lecture de la bibliothèque…');
    return '<div id="bib-envois"></div>' +
      '<div class="card"><div class="rowitem"><div class="grow">' +
      '<div class="t">Lecture de la bibliothèque…</div>' +
      '<div class="s">Le relais liste les fichiers, les plateaux et leur historique.</div>' +
      '</div></div></div>';
  }

  if (!BIB) {
    setTop('Fichiers', 'Rien à lire',
      '<button class="tb-btn" onclick="biblioRafraichir()">' + iconSync() + 'Réessayer</button>');
    /* Le texte disait « la bibliothèque ne répond que sur le réseau de
       l'atelier », ce qui est faux : le serveur la publie sur le canal et
       elle se lit de partout. Quand elle manque quand même, c'est qu'elle
       n'a pas été republiée depuis assez longtemps pour être sortie du
       canal — et ça se voyait d'autant moins que les machines, elles,
       continuaient d'arriver. */
    return '<div id="bib-envois"></div>' +
      '<div class="card"><div class="rowitem"><div class="grow">' +
      '<div class="t">' + esc(BIB_ERREUR) + '</div>' +
      '<div class="s">Sur le réseau de l\'atelier, les fichiers viennent du ' +
      'serveur en direct. Ailleurs, de ce qu\'il a publié sur le canal — et ' +
      'le canal ne garde pas longtemps. Le serveur republie toutes les six ' +
      'heures : si tu es en déplacement, réessaie plus tard. Les machines, ' +
      'elles, restent visibles de toute façon.</div>' +
      '</div></div></div>';
  }

  const tous = BIB.fichiers || [];
  const commandes = BIB.commandes || [];
  const encours = commandes.filter(c => !c.termine).length;
  const reste = tous.reduce((n, f) => n + f.reste, 0);

  setTop('Fichiers',
    (commandes.length
      ? encours + ' commande' + (encours > 1 ? 's' : '') + ' en cours'
      : tous.length + ' fichier' + (tous.length > 1 ? 's' : '')) +
      (reste ? ' · ' + reste + ' plateau' + (reste > 1 ? 'x' : '') + ' à sortir' : ' · rien à sortir'),
    '<button class="tb-btn" onclick="biblioHistorique()">' + iconClock() + 'Historique</button>' +
    '<button class="tb-btn" onclick="biblioRafraichir()">' + iconSync() + '</button>');

  /* le bandeau des envois vient avant tout le reste, et surtout avant les
     sorties anticipées plus bas : un transfert en cours doit rester visible
     même quand la bibliothèque est vide ou pas encore lue */
  const bandeau = '<div id="bib-envois"></div>';

  /* lue à distance : tout se voit et se coche, mais un gcode ne passe pas
     par le canal du relais */
  let out = bandeau + (BIB.canal
    ? '<div class="note" style="margin:0 2px 12px">Lu par le relais, à distance. ' +
      'Tout marche, y compris envoyer un fichier sur une machine — c\'est le relais ' +
      'qui s\'en charge, dans la minute.</div>'
    : '');

  /* sans jeton on peut tout voir et rien faire : le relais refuse les ordres
     non signés, et sans ce bandeau on ne l'apprend jamais */
  if (BIB.canal && !Biblio.jeton()) {
    out = '<div class="card tight" style="margin-bottom:12px;border-color:var(--bad)">' +
      '<div class="rowitem"><div class="grow">' +
      '<div class="t">Jeton manquant</div>' +
      '<div class="s">Tu peux voir la bibliothèque, mais le relais refusera tout ' +
      'envoi et tout plateau coché. Le jeton est affiché par pi-10-verif.bat.</div>' +
      '</div><button class="btn primary" onclick="go(\'settings\')">Réglages</button>' +
      '</div></div>';
  }

  if (!tous.length) {
    return out + emptyState('Bibliothèque vide',
      'Dépose tes fichiers tranchés dans le dossier partagé du relais. Un sous-dossier par commande, ' +
      'sous k2 ou p1s selon la machine.');
  }

  const q = BIB_FILTRE.trim().toLowerCase();
  out += '<div class="card tight">' +
    '<input id="bib-q" type="search" placeholder="Chercher un fichier ou une commande" ' +
      'oninput="biblioChercher(this.value)" value="' + esc(BIB_FILTRE) + '">' +
    '<div class="chips" style="margin-top:8px">' +
      '<button type="button" class="chip' + (BIB_RESTE ? '' : ' on') + '" onclick="biblioFiltreReste(false)">Tout</button>' +
      '<button type="button" class="chip' + (BIB_RESTE ? ' on' : '') + '" onclick="biblioFiltreReste(true)">À sortir</button>' +
    '</div></div>';

  const visibles = tous.filter(f => {
    if (BIB_RESTE && f.reste <= 0) return false;
    if (!q) return true;
    return (f.chemin + ' ' + f.nom + ' ' + (f.commande || '')).toLowerCase().indexOf(q) >= 0;
  });

  if (!visibles.length) {
    return out + '<div class="card"><div class="rowitem"><div class="grow"><div class="t">Rien de ce nom</div>' +
      '<div class="s">' + (BIB_RESTE ? 'Essaie sans le filtre « à sortir ».' : 'Aucun fichier ne correspond.') +
      '</div></div></div></div>';
  }

  /* une commande n'est finie que quand ses plateaux sont tous sortis, K2 et
     Bambu confondues : c'est ce que ce regroupement donne à voir */
  commandes.forEach(c => {
    const liste = visibles.filter(f => f.commande === c.nom);
    if (!liste.length) return;
    out += enteteCommande(c) +
      '<div class="stack" data-grp="' + esc(c.nom) + '">' + liste.map(ficheFichier).join('') + '</div>';
  });

  const orphelins = visibles.filter(f => !f.commande);
  if (orphelins.length) {
    out += '<div class="sec-title" data-grp="">Hors commande ' +
      '<span class="norm">— ' + orphelins.length + ' fichier' + (orphelins.length > 1 ? 's' : '') + '</span></div>' +
      '<div class="stack" data-grp="">' + orphelins.map(ficheFichier).join('') + '</div>';
  }

  return out;
}

function enteteCommande(c) {
  const machines = c.familles.map(familleCourte).join(' + ');
  return '<div class="cmd-head" data-grp="' + esc(c.nom) + '">' +
    '<div class="grow"><div class="cmd-nom">' + esc(c.nom) + '</div>' +
    '<div class="cmd-sub">' + c.faits + ' plateau' + (c.faits > 1 ? 'x' : '') + ' sur ' + c.plateaux +
      ' · ' + esc(machines) +
      (c.minutes ? ' · ' + fmtDurShort(c.minutes * 60000) + ' de machine' : '') + '</div></div>' +
    badge(c.refaire ? 'bad' : c.encours ? 'info' : c.termine ? 'ok' : c.faits ? 'warn' : 'acc',
          c.refaire ? 'À refaire' : c.encours ? 'Sur machine' :
          c.termine ? 'Terminée' : c.faits ? 'Entamée' : 'À faire') +
    '</div>' + gauge(c.plateaux ? (c.faits / c.plateaux) * 100 : 0, c.termine ? 'ok' : 'warn');
}

function familleCourte(f) {
  return { k2: 'K2', p1s: 'P1S', h2s: 'H2S' }[f] || String(f).toUpperCase();
}

function biblioFiltreReste(v) {
  BIB_RESTE = !!v;
  render();
}

/* On masque les cartes au lieu de redessiner l'écran : sinon le champ de
   recherche perd le curseur à chaque lettre tapée. */
function biblioChercher(valeur) {
  BIB_FILTRE = String(valeur || '');
  const q = BIB_FILTRE.trim().toLowerCase();
  $$('#view [data-bib]').forEach(carte => {
    const va = !q || carte.getAttribute('data-bib').indexOf(q) >= 0;
    carte.style.display = va ? '' : 'none';
  });
  $$('#view .stack[data-grp]').forEach(pile => {
    const grp = pile.getAttribute('data-grp');
    const reste = $$('[data-bib]', pile).some(c => c.style.display !== 'none');
    pile.style.display = reste ? '' : 'none';
    $$('#view [data-grp]').forEach(tete => {
      if (tete !== pile && tete.getAttribute('data-grp') === grp) {
        tete.style.display = reste ? '' : 'none';
      }
    });
  });
}

/* ---------- une ligne de fichier ---------- */

/* l'état d'un plateau, tel que le relais le voit : ce qui tourne, ce qui
   est sorti, ce qui s'est mal terminé, ce qui reste */
const ETATS_PLATEAU = {
  encours: { cls: 'info', mot: 'En cours' },
  fait:    { cls: 'ok',   mot: 'Sorti' },
  refaire: { cls: 'bad',  mot: 'À refaire' },
  attente: { cls: 'acc',  mot: 'À faire' }
};

function etatFichier(f) {
  if (f.encours) return { cls: 'info', mot: 'En cours' };
  if (f.refaire) return { cls: 'bad', mot: 'À refaire' };
  if (f.reste <= 0 && f.faits > 0) {
    return { cls: 'ok', mot: f.multi ? 'Tous sortis' : (f.faits > 1 ? 'Fait ×' + f.faits : 'Fait') };
  }
  if (f.faits === 0) {
    return { cls: 'acc', mot: f.exemplaires > 1 ? 'À faire ×' + f.exemplaires : 'Jamais imprimé' };
  }
  return { cls: 'warn', mot: 'Reste ' + f.reste + ' sur ' + f.exemplaires };
}

function ficheFichier(f) {
  const e = etatFichier(f);
  const parts = [];
  if (f.multi) parts.push(f.plateaux.length + ' plateaux');
  if (f.dossier && !f.commande) parts.push(f.dossier);
  parts.push(fmtOctets(f.taille));
  if (f.minutes) parts.push(fmtDurShort(f.minutes * 60000) +
    (f.reste > 0 && !f.multi ? ' → ' + finSiLance(f.minutes) : ''));
  /* les machines où le relais l'a copié : prêt à lancer depuis l'écran */
  if ((f.sur || []).length) parts.push('sur ' + f.sur.join(', '));
  if (f.faits > 0 && f.dernier) {
    parts.push('dernière le ' + fmtDate(f.dernier) +
      (f.machines.length ? ' · ' + f.machines.join(', ') : ''));
  }
  return '<div class="card click" data-bib="' +
    esc((f.chemin + ' ' + f.nom + ' ' + (f.commande || '')).toLowerCase()) + '"' +
    ' onclick="ficheFichierSheet(' + JSON.stringify(f.chemin).replace(/"/g, '&quot;') + ')">' +
    '<div class="rowitem"><div class="grow">' +
      '<div class="t">' + esc(nomCourt(f.nom)) + ' ' + badge('info', familleCourte(f.famille)) + '</div>' +
      '<div class="s">' + esc(parts.join(' · ')) + '</div>' +
    '</div>' + badge(e.cls, e.mot) + '</div></div>';
}

/* le « _x3 » du nom dit le nombre d'exemplaires : le badge le porte déjà,
   autant ne pas l'afficher deux fois */
function nomCourt(nom) {
  return String(nom || '')
    .replace(/\.(gcode\.3mf|gcode|3mf|gco|g)$/i, '')
    .replace(/[ _(\[-]x\s*\d{1,3}\)?\]?$/i, '')
    .trim() || String(nom || '');
}

function fmtOctets(o) {
  o = Number(o) || 0;
  if (o >= 1048576) return (o / 1048576).toFixed(o >= 10485760 ? 0 : 1).replace('.', ',') + ' Mo';
  if (o >= 1024) return Math.round(o / 1024) + ' Ko';
  return o + ' o';
}

/* ---------- où en est un envoi ----------

   Le fichier va du relais à la machine : le téléphone ne transfère rien et
   ne peut rien mesurer. Ce qu'on affiche est donc le compte d'octets que le
   relais joint à son relevé — immédiat sur le réseau de l'atelier, vieux
   d'une minute au plus quand on est dehors. D'où une barre qui avance par
   paliers, et qui le dit. */

function envoiActif(e) { return e && e.etat === 'en cours'; }

function fmtDebit(octets, ms) {
  if (!ms || ms < 1500 || !octets) return '';
  const parSec = octets / (ms / 1000);
  return parSec >= 1048576 ? (parSec / 1048576).toFixed(1).replace('.', ',') + ' Mo/s'
                           : Math.round(parSec / 1024) + ' Ko/s';
}

function ligneEnvoi(e) {
  const total = Number(e.total) || 0;
  const faits = Math.min(Number(e.octets) || 0, total || Number(e.octets) || 0);
  const pct = total ? Math.max(0, Math.min(100, Math.round(faits * 100 / total))) : 0;
  const ETATS_FINIS = ['fait', 'echoue', 'annule'];
  /* un état inconnu — message tronqué, relais plus ancien — ne doit pas
     tomber du côté « terminé » : il ferait disparaître le bouton Arrêter et
     annoncerait un dépôt qui n'a pas eu lieu */
  const fini = ETATS_FINIS.indexOf(e.etat) >= 0;
  const encours = e.etat === 'en cours';
  const rate = e.etat === 'echoue';
  const arrete = e.etat === 'annule';

  let detail;
  if (arrete) detail = (e.dit || 'arrêté') + ' · ' + fmtOctets(faits) +
    ' étaient partis, la machine n\'en garde rien';
  else if (rate) detail = e.dit || 'envoi raté';
  else if (!encours && !fini) detail = 'état inconnu — le relais ne dit pas où il en est';
  else if (fini) {
    const d = fmtDebit(faits || total, Number(e.ecoule) || 0);
    detail = (e.dit === 'lancé' ? 'lancé sur la machine' : 'déposé sur la machine')
      + ' · ' + fmtOctets(faits || total)
      + (Number(e.ecoule) ? ' en ' + fmtDurShort(Number(e.ecoule)) : '')
      + (d ? ' · ' + d : '');
  }
  else {
    /* le temps écoulé vient du relais, jamais d'une soustraction entre son
       horloge et celle du téléphone : un Pi n'a pas de pile, et deux
       minutes de dérive suffisaient à afficher des débits inventés */
    const ecoule = Number(e.ecoule) || 0;
    const debit = fmtDebit(faits, ecoule);
    const attendu = (debit && faits > 0 && total > faits)
      ? Math.round((total - faits) * ecoule / faits) : 0;
    /* au-delà de deux heures l'estimation ne veut plus rien dire : mieux
       vaut ne rien annoncer qu'annoncer « 277 millions d'heures » */
    const reste = (attendu > 0 && attendu < 7200000)
      ? ' · ' + fmtDurShort(attendu) + ' restantes' : '';
    detail = fmtOctets(faits) + (total ? ' sur ' + fmtOctets(total) : '')
      + (debit ? ' · ' + debit : '') + reste;
  }

  const cle = JSON.stringify(String(e.id || '')).replace(/"/g, '&quot;');
  const droite = fini
    ? '<div class="t">' + (rate ? '' : pct + '%') + '</div>'
    : '<div class="t">' + pct + '%</div>' +
      '<button class="btn ghost" onclick="biblioArreterEnvoi(' + cle + ')">Arrêter</button>';
  const classe = rate ? ' echoue' : arrete ? ' arrete' : fini ? ' fait' : '';

  return '<div class="card tight envoi' + classe + '">' +
    '<div class="rowitem"><div class="grow">' +
      '<div class="t">' + esc(nomCourt(e.fichier || '')) + ' \u2192 ' + esc(e.machine || '') + '</div>' +
      '<div class="s">' + esc(detail) + '</div>' +
    '</div>' + droite + '</div>' +
    '<div class="jauge"><i style="width:' + (rate ? 100 : pct) + '%"></i></div>' +
  '</div>';
}

/* Un Raspberry Pi n'a pas de pile : son heure vient du réseau, et sur un
   VLAN qui ne laisse pas sortir le NTP elle part à la dérive. Ça fausse les
   durées d'impression autant que les débits, et ça ne se voit nulle part
   tant qu'on ne le dit pas. */
function alerteDerive() {
  const ecart = Math.abs(BIB_DERIVE);
  if (ecart < 120000) return '';
  return '<div class="card tight" style="border-color:var(--bad)">' +
    '<div class="t">L\'horloge du relais a ' + fmtDurShort(ecart) +
      ' d\'écart</div>' +
    '<div class="s">Le serveur est ' + (BIB_DERIVE < 0 ? 'en retard' : 'en avance') +
      ' sur le téléphone. Les durées et les débits qu\'il annonce s\'en ' +
      'ressentent. Sur le serveur : <code>sudo timedatectl set-ntp true</code>, ' +
      'et vérifie que le réseau des machines laisse sortir le NTP.</div></div>';
}

function peindreEnvois() {
  const hote = document.getElementById('bib-envois');
  if (!hote) return;
  if (!BIB_ENVOIS.length) { hote.innerHTML = ''; return; }
  const encore = BIB_ENVOIS.some(envoiActif);
  hote.innerHTML = '<div class="sec-title">' +
      (encore ? 'Envoi en cours' : 'Dernier envoi') + '</div>' +
    BIB_ENVOIS.map(ligneEnvoi).join('') +
    alerteDerive() +
    (encore && !BIB_ENVOIS_DIRECT
      ? '<div class="note">Compté par le relais, et relevé chaque minute : ' +
        'la barre avance par paliers, elle ne ment pas pour autant.</div>'
      : '');
}

/* On ne questionne le relais que tant qu'il se passe quelque chose : une
   relecture de trop, c'est de la 4G pour rien. */
function biblioArreterSuivi() {
  if (BIB_ENVOIS_T) { clearTimeout(BIB_ENVOIS_T); BIB_ENVOIS_T = null; }
  BIB_ENVOIS_VOL = false;
}

function biblioSuivreEnvois(insiste) {
  if (BIB_ENVOIS_T) { clearTimeout(BIB_ENVOIS_T); BIB_ENVOIS_T = null; }
  if (typeof Biblio === 'undefined' || !Biblio.regle()) return;
  /* une requête à la fois : lancer un envoi, en arrêter un et revenir sur
     l'écran programment chacun leur suivi, et sans ce garde-fou les chaînes
     se superposaient — jusqu'à huit interrogations simultanées du relais */
  if (BIB_ENVOIS_VOL) return;
  BIB_ENVOIS_VOL = true;
  Biblio.envois().then(res => {
    BIB_ENVOIS_VOL = false;
    const liste = (res && res.ok && res.envois) || [];
    BIB_ENVOIS = liste;
    BIB_ENVOIS_DIRECT = !!(res && res.direct);
    /* Seulement en direct : par le canal, « at » est l'heure de PUBLICATION
       du relevé, pas l'heure qu'il est sur le Pi. L'écart mesuré serait
       l'âge du relevé autant que la dérive, et un relevé de trois minutes
       accusait une horloge parfaitement juste. */
    BIB_DERIVE = (res && res.direct && res.at && res.ici) ? (res.at - res.ici) : 0;
    peindreEnvois();
    const encore = liste.some(envoiActif);
    if (encore || insiste) {
      BIB_ENVOIS_T = setTimeout(() => biblioSuivreEnvois(false),
                                BIB_ENVOIS_DIRECT ? 2000 : 12000);
    }
  }).catch(() => {
    BIB_ENVOIS_VOL = false;
    if (insiste) BIB_ENVOIS_T = setTimeout(() => biblioSuivreEnvois(false), 15000);
  });
}

/* Démarrer un fichier qui est déjà sur la machine. Le dépôt et le
   démarrage sont deux choses distinctes, et quand la première a marché il
   n'y a aucune raison de la refaire pour réessayer la seconde. */
function biblioLancerSeul(chemin, machine, plateau) {
  const f = fichierDe(chemin);
  const nom = f ? nomCourt(f.nom) : chemin;
  if (f && f.multi && !plateau) {
    choisirPlateau(f, machine, 'biblioLancerSeul(' +
      JSON.stringify(chemin).replace(/"/g, '&quot;') + ',' +
      JSON.stringify(machine).replace(/"/g, '&quot;') + ',');
    return;
  }
  const suite = (plateau) => {
    toast('Démarrage de ' + nom + ' sur ' + machine + '…');
    Biblio.lancerSeul(chemin, machine, plateau).then(res => {
      if (!res || !res.ok) {
        toast((res && (res.dit || res.error)) || 'la machine n\'a pas démarré', 'bad');
        return;
      }
      closeSheet();
      if (res.differe) {
        toast('Demandé au relais — il s\'en occupe à sa relève', 'ok');
        attendreAccuse(res.id, 'le démarrage de ' + nom);
      } else {
        toast(res.dit || (nom + ' démarré sur ' + machine), 'ok');
        biblioCharger(true);
      }
    }).catch(e => toast(e.message || 'démarrage impossible', 'bad'));
  };
  suite(plateau || (f && f.plateaux && f.plateaux[0] ? (f.plateaux[0].idx || 1) : 1));
}

function biblioArreterEnvoi(cible) {
  const e = BIB_ENVOIS.find(x => String(x.id) === String(cible));
  const nom = e ? nomCourt(e.fichier || '') : 'cet envoi';
  confirmSheet('Arrêter l\'envoi de ' + nom + ' ?',
    'Le relais s\'arrête au bloc suivant et retire de la machine le fichier ' +
    'incomplet. Rien ne restera à moitié.',
    'Arrêter', () => {
      Biblio.annulerEnvoi(cible).then(res => {
        if (!res || !res.ok) {
          toast((res && (res.dit || res.error)) || 'le relais a refusé', 'bad');
          biblioSuivreEnvois(true);
          return;
        }
        toast(res.differe ? 'Arrêt demandé — le relais s\'y met à sa relève'
                          : (res.dit || 'Envoi arrêté'), 'ok');
        if (res.differe) attendreAccuse(res.id, 'l\'arrêt de ' + nom);
        biblioSuivreEnvois(true);
      }).catch(err => toast(err.message || 'arrêt impossible', 'bad'));
    }, true);
}

/* ---------- la fiche détaillée ---------- */

function fichierDe(chemin) {
  return (BIB && BIB.fichiers || []).find(x => x.chemin === chemin);
}

function ficheFichierSheet(chemin) {
  const f = fichierDe(chemin);
  if (!f) return;
  const dest = Biblio.destinataires(f.famille);
  const cle = JSON.stringify(chemin).replace(/"/g, '&quot;');

  let html = '<h2>' + esc(nomCourt(f.nom)) + '</h2>' +
    '<div class="sub">' + esc(f.chemin) + '</div>';

  html += '<div class="card tight">' +
    ligneInfo('Machines', familleLabel(f.famille)) +
    ligneInfo('Commande', f.commande || 'aucune') +
    ligneInfo('Taille', fmtOctets(f.taille)) +
    (f.minutes ? ligneInfo('Durée prévue', fmtDurShort(f.minutes * 60000)) : '') +
    ligneInfo('Déposé le', fmtDate(f.modifie)) +
    '</div>' +
    '<div class="btn-row"><button class="btn ghost" onclick="biblioRattacher(' + cle + ')">' +
      (f.commande ? 'Changer de commande' : 'Rattacher à une commande') + '</button></div>';

  /* ---- les plateaux ---- */
  if (f.multi) {
    html += '<div class="sec-title">Plateaux</div><div class="stack">' +
      f.plateaux.map(p => ligneplateau(chemin, p)).join('') + '</div>';
  } else {
    const p = f.plateaux[0];
    html += '<div class="sec-title">Exemplaires voulus</div>' +
      '<div class="card tight"><div class="rowitem">' +
        '<button class="btn ghost" onclick="biblioExemplaires(' + cle + ',-1)">−</button>' +
        '<div class="grow" style="text-align:center"><div class="t" id="bib-ex">' + p.exemplaires + '</div>' +
        '<div class="s">' + (p.faits ? p.faits + ' sorti' + (p.faits > 1 ? 's' : '') : 'aucun sorti') + '</div></div>' +
        '<button class="btn ghost" onclick="biblioExemplaires(' + cle + ',1)">+</button>' +
      '</div></div>';
    /* Un fichier a un seul plateau se suivait tout seul, par ce que les
       machines racontaient — sauf qu'un tirage lance depuis l'ecran de la
       machine, ou fait avant que le relais existe, n'etait notable nulle
       part. Les memes gestes que pour un multi-plateaux. */
    html += '<div class="sec-title">À imprimer</div><div class="stack">' +
      ligneplateau(chemin, p) + '</div>';
  }

  if (!dest.length) {
    html += '<div class="note">Aucune machine de cette famille dans le parc : ' +
      'rien à lancer d\'ici.</div>';
  }

  sheet(html, () => { if (f.multi && !BIB.canal) chargerApercus(f); });
}

/* Qui a sorti ce plateau, ou où il s'est arrêté : de quoi vérifier ce que
   le relais a compté tout seul. « vu par la machine » : le relais l'a vu
   finir ; « coché » : c'est un geste fait dans l'app. */
function quandDit(ts) {
  return (new Date(ts).toDateString() === new Date().toDateString() ? ' à ' : ' le ') + fmtDayClock(ts);
}

function tracePlateau(p) {
  if (p.etat === 'refaire' && p.rate) {
    const r = p.rate;
    const morceaux = ['Arrêté' + (r.m ? ' sur ' + r.m : '') + (r.at ? quandDit(r.at) : '') +
                      (r.issue === 'échec' ? ' (échec)' : r.issue === 'interrompu' ? ' (interrompu)' : '')];
    if (r.couche) morceaux.push('couche ' + r.couche + (r.couches ? '/' + r.couches : ''));
    if (r.z) morceaux.push('Z ' + String(r.z).replace('.', ',') + ' mm');
    return morceaux.join(' · ');
  }
  const par = p.par || [];
  if (p.etat === 'fait' && par.length) {
    const d = par[par.length - 1];
    return 'Fait' + (d.m ? ' par ' + d.m : '') + (d.at ? quandDit(d.at) : '') +
      (d.auto ? ' · vu par la machine' : ' · coché à la main') +
      (par.length > 1 && p.exemplaires > 1 ? ' (' + par.length + ' sorties)' : '');
  }
  if (p.etat === 'fait' && (p.machines || []).length) {
    return 'Fait par ' + p.machines.join(', ');
  }
  return '';
}

function ligneplateau(chemin, p) {
  const cle = JSON.stringify(chemin).replace(/"/g, '&quot;');
  const e = ETATS_PLATEAU[p.etat] || ETATS_PLATEAU.attente;
  const infos = [];
  if (p.minutes) infos.push(fmtDurShort(p.minutes * 60000) +
    (p.etat !== 'encours' ? ' → ' + finSiLance(p.minutes) : ''));
  if (p.grammes) infos.push(p.grammes + ' g');
  if (p.exemplaires > 1) infos.push(p.faits + ' sur ' + p.exemplaires);
  if (p.etat === 'encours' && p.machine_en_cours) infos.push('sur ' + p.machine_en_cours);
  const objets = (p.objets || []).join(', ');
  const trace = tracePlateau(p);

  /* pendant l'impression on ne propose rien : le relais conclura tout seul,
     et un geste de trop ne ferait qu'embrouiller le compte */
  const lancer = '<button class="btn primary" onclick="biblioChoisirMachine(' + cle + ',' +
    p.idx + ')">Lancer</button>';
  let action = '';
  if (p.etat === 'encours') action = '';
  else if (p.etat === 'fait') action = lancer + (p.manuel > 0
    ? '<button class="btn ghost" onclick="biblioMarquer(' + cle + ',' + p.idx + ',false)">Annuler</button>'
    : '');
  else if (p.etat === 'refaire') action = lancer +
    '<button class="btn ghost" onclick="biblioMarquer(' + cle + ',' + p.idx + ',true)">Fait</button>' +
    '<button class="btn ghost" onclick="biblioRefaire(' + cle + ',' + p.idx + ',false)">Plus à refaire</button>';
  else action = lancer +
    '<button class="btn ghost" onclick="biblioMarquer(' + cle + ',' + p.idx + ',true)">Fait</button>' +
    '<button class="btn ghost" onclick="biblioRefaire(' + cle + ',' + p.idx + ',true)">Raté</button>';

  return '<div class="card tight plateau' + (p.etat === 'fait' ? ' fini' : '') +
    '" data-plateau="' + p.idx + '">' +
    '<div class="rowitem">' +
      '<img class="vignette" id="vg-' + p.idx + '" alt="" style="display:none">' +
      '<div class="grow">' +
        '<div class="t">Plateau ' + p.idx + ' ' + badge(e.cls, e.mot) + '</div>' +
        '<div class="s">' + esc(objets || infos.join(' · ')) + '</div>' +
        (objets && infos.length ? '<div class="s">' + esc(infos.join(' · ')) + '</div>' : '') +
        (trace ? '<div class="s trace">' + esc(trace) + '</div>' : '') +
      '</div>' + action +
    '</div></div>';
}

/* les aperçus arrivent du relais un par un : la feuille s'affiche tout de
   suite et les images se posent après */
function chargerApercus(f) {
  f.plateaux.forEach(p => {
    Biblio.apercu(f.chemin, p.idx).then(res => {
      if (!res || !res.ok || !res.png) return;
      const img = document.getElementById('vg-' + p.idx);
      if (!img) return;
      img.src = 'data:image/png;base64,' + res.png;
      img.style.display = '';
    }).catch(() => {});
  });
}

function ligneInfo(cle, valeur) {
  return '<div class="rowitem"><div class="grow"><div class="s">' + esc(cle) + '</div></div>' +
    '<div class="t">' + esc(valeur) + '</div></div>';
}

/* ---------- actions ---------- */

/* Un ordre passé par le canal n'a pas de réponse immédiate. Plutôt que de
   laisser un « demandé » sans suite, on attend l'accusé que le relais joint
   à son index et on dit ce qui s'est réellement passé. */
function attendreAccuse(id, quoi) {
  if (!id) { setTimeout(() => biblioCharger(true), 70000); return; }
  /* le relais dit d'abord qu'il a pris l'ordre, puis ce qu'il en a fait :
     entre les deux il n'y a rien à annoncer de nouveau, mais il y a tout à
     dire sur le fait que ça avance */
  let pris = false;
  Biblio.suivreOrdre(id, a => {
    pris = true;
    toast(a.dit || 'Le relais a pris la demande', 'ok');
  }).then(a => {
    biblioCharger(true);
    if (!a) {
      toast(pris
        ? 'Le relais a pris la demande mais n\'a pas dit comment ça s\'est '
          + 'terminé pour ' + quoi + ' — regarde l\'écran de la machine'
        : 'Aucune réponse du relais pour ' + quoi + ' — vérifie qu\'il tourne '
          + '(pi-14-pourquoi.bat)', 'bad');
      return;
    }
    if (a.arrete) { toast(a.dit || 'Envoi arrêté', 'ok'); return; }
    toast(a.ok ? (a.dit || quoi) : 'Refusé — ' + (a.dit || 'sans raison'),
          a.ok ? 'ok' : 'bad');
  }).catch(() => biblioCharger(true));
}

function biblioExemplaires(chemin, delta) {
  const f = fichierDe(chemin);
  if (!f || !f.plateaux.length) return;
  const p = f.plateaux[0];
  const voulu = Math.max(1, Math.min(999, p.exemplaires + delta));
  if (voulu === p.exemplaires) return;
  p.exemplaires = voulu;
  p.reste = Math.max(0, voulu - p.faits);
  f.exemplaires = voulu;
  f.reste = p.reste;
  const el = $('#bib-ex');
  if (el) el.textContent = voulu;
  Biblio.exemplaires(chemin, voulu).then(res => {
    if (!res || !res.ok) toast((res && res.error) || 'réglage refusé', 'bad');
    else biblioCharger(true);
  }).catch(e => toast(e.message || 'réglage refusé', 'bad'));
}

function biblioMarquer(chemin, plateau, fait) {
  const f = fichierDe(chemin);
  const nom = f ? nomCourt(f.nom) : chemin;
  Biblio.marquer(chemin, plateau, fait, '').then(res => {
    if (!res || !res.ok) {
      toast((res && res.error) || 'refusé par le relais', 'bad');
      return;
    }
    const mot = fait ? 'Plateau ' + plateau + ' de ' + nom + ' marqué fait'
                     : 'Plateau ' + plateau + ' remis à faire';
    toast(mot, 'ok');
    closeSheet();
    if (res.differe) attendreAccuse(res.id, mot);
    else biblioCharger();
  }).catch(e => toast(e.message || 'refusé', 'bad'));
}

function biblioRefaire(chemin, plateau, refaire) {
  const f = fichierDe(chemin);
  const nom = f ? nomCourt(f.nom) : chemin;
  Biblio.refaire(chemin, plateau, refaire).then(res => {
    if (!res || !res.ok) {
      toast((res && res.error) || 'refusé par le relais', 'bad');
      return;
    }
    const mot = refaire ? 'Plateau ' + plateau + ' de ' + nom + ' à refaire'
                        : 'Plateau ' + plateau + ' n\'est plus à refaire';
    toast(mot, 'ok');
    closeSheet();
    if (res.differe) attendreAccuse(res.id, mot);
    else biblioCharger();
  }).catch(e => toast(e.message || 'refusé', 'bad'));
}

/* Le dossier fait la commande par défaut. Ce rattachement-là sert aux
   fichiers rangés ailleurs, ou quand une commande déborde sur un autre
   dossier. */
function biblioRattacher(chemin) {
  const f = fichierDe(chemin);
  if (!f) return;
  const connues = (BIB.commandes || []).map(c => c.nom);
  const ouvertes = DB.orders
    .filter(o => o.status !== 'shipped')
    .map(o => comptaRef(o).replace(/^#/, '') + (o.customer ? ' ' + o.customer : ''));
  ouvertes.forEach(n => { if (connues.indexOf(n) < 0) connues.push(n); });

  sheet('<h2>Rattacher à une commande</h2>' +
    '<div class="sub">' + esc(nomCourt(f.nom)) + '</div>' +
    '<label class="field"><span>Commande</span>' +
      '<input type="text" name="cmd" value="' + esc(f.commande || '') + '" placeholder="1045 Mando">' +
      '<div class="hint">Vide pour la détacher. Par défaut c\'est le nom du sous-dossier.</div>' +
    '</label>' +
    (connues.length
      ? '<div class="chips">' + connues.slice(0, 12).map(n =>
          '<button type="button" class="chip" data-v="' + esc(n) + '">' + esc(n) + '</button>').join('') +
        '</div>'
      : '') +
    '<div class="sheet-actions">' +
      '<button class="btn ghost" data-x="no">Annuler</button>' +
      '<button class="btn primary" data-x="ok">Enregistrer</button>' +
    '</div>',
    root => {
      $$('.chip', root).forEach(c => {
        c.onclick = () => { $('[name=cmd]', root).value = c.getAttribute('data-v'); };
      });
      $('[data-x=no]', root).onclick = closeSheet;
      $('[data-x=ok]', root).onclick = () => {
        const v = $('[name=cmd]', root).value.trim();
        closeSheet();
        Biblio.rattacher(chemin, v).then(res => {
          if (!res || !res.ok) { toast((res && res.error) || 'refusé', 'bad'); return; }
          toast(v ? 'Rattaché à ' + v : 'Détaché', 'ok');
          if (res.differe) attendreAccuse(res.id, v ? 'rattachement à ' + v : 'détachement');
          else biblioCharger();
        }).catch(e => toast(e.message || 'refusé', 'bad'));
      };
    });
}

/* « Si je le lance maintenant, ça finit quand ? » — pour choisir entre deux
   plateaux, celui qui tombera à une heure où quelqu'un est là. */
function finSiLance(minutes) {
  return 'fin ' + fmtDayClock(Date.now() + minutes * 60000);
}

/* Une machine peut-elle prendre un travail tout de suite ? Libre veut dire
   lue récemment et ni en train d'imprimer, ni en pause, ni en préparation. */
const OCCUPEE = ['printing', 'paused', 'preparing', 'prepare', 'running'];

function disponibilite(m) {
  const s = Printers.state(m.id);
  if (!s) return { libre: false, ordre: 3, mot: Printers.error(m.id) || 'ne répond pas' };
  if (Printers.stale(m.id)) return { libre: false, ordre: 3, mot: 'pas relue récemment' };
  if (OCCUPEE.indexOf(String(s.state || '').toLowerCase()) >= 0) {
    const fin = Printers.endAt(m.id);
    return { libre: false, ordre: 2, fin: fin,
             mot: (s.state === 'paused' ? 'en pause' : 'imprime') +
                  (fin ? ', libre ' + fmtDayClock(fin) : '') };
  }
  const panne = Printers.panne(m.id);
  if (panne) return { libre: true, ordre: 1, mot: 'libre, mais signale : ' + panne };
  return { libre: true, ordre: 0,
           mot: s.state === 'finished' ? 'libre — plateau vidé ?' : 'libre' };
}

/* Où en est la copie d'un fichier sur une machine. « sur » et « synchro »
   viennent du relais ; un relais plus ancien ne les envoie pas. */
function copieSur(f, nom) {
  const bas = s => String(s || '').toLowerCase();
  if ((f.sur || []).some(m => bas(m) === bas(nom))) {
    return { ton: 'ok', court: 'Sur la clé', mot: 'le fichier y est' };
  }
  const sy = (BIB && BIB.synchro) || {};
  const cle = Object.keys(sy).find(k => bas(k) === bas(nom));
  const e = cle ? sy[cle] : null;
  if (!e) return { ton: 'warn', court: 'Pas encore', mot: 'pas encore copié' };
  if (e.etat === 'sans_support') return { ton: 'bad', court: 'Sans clé', mot: 'pas de clé USB ni de carte' };
  if (e.etat === 'plein') return { ton: 'bad', court: 'Pleine', mot: 'le support est plein' };
  if (e.etat === 'attend') return { ton: 'warn', court: 'Après', mot: 'copié à la fin de l\'impression' };
  if (e.etat === 'injoignable' || e.etat === 'erreur') {
    return { ton: 'bad', court: 'Copie ratée', mot: e.dit || 'copie impossible' };
  }
  return { ton: 'warn', court: 'Pas encore', mot: 'copié au prochain passage' };
}

function biblioChoisirMachine(chemin, plateau) {
  const f = fichierDe(chemin);
  if (!f) return;
  const p = (f.plateaux || []).find(x => x.idx === plateau) || f.plateaux[0] || {};
  const minutes = p.minutes || (!f.multi ? f.minutes : 0);
  const machines = Biblio.destinataires(f.famille)
    .map(m => ({ m: m, d: disponibilite(m) }))
    .sort((a, b) => a.d.ordre - b.d.ordre || (a.d.fin || 0) - (b.d.fin || 0) ||
                    a.m.name.localeCompare(b.m.name));
  const cle = JSON.stringify(chemin).replace(/"/g, '&quot;');

  let html = '<h2>Lancer sur…</h2>' +
    '<div class="sub">' + esc(nomCourt(f.nom)) + (f.multi ? ', plateau ' + p.idx : '') +
    (minutes ? ' · ' + fmtDurShort(minutes * 60000) + ' → ' + finSiLance(minutes) : '') +
    '</div>';
  if (!machines.length) {
    html += '<div class="card tight"><div class="s">Aucune machine ' +
      esc(familleLabel(f.famille)) + ' dans le parc.</div></div>';
    sheet(html);
    return;
  }
  html += '<div class="stack">' + machines.map(x => {
    const n = JSON.stringify(x.m.name).replace(/"/g, '&quot;');
    /* Une Bambu refuse l'ordre d'impression venu du réseau (firmware signé,
       alerte 0500_0500_0001_0007). Le relais copie donc chaque fichier sur
       sa clé ou sa carte, et on le lance depuis l'écran : ici, on dit
       seulement s'il y est déjà. */
    if (x.m.printer && x.m.printer.kind === 'bambu') {
      const c = copieSur(f, x.m.name);
      return '<div class="card tight"' + (x.d.libre ? '' : ' style="opacity:.75"') + '>' +
        '<div class="rowitem"><div class="grow">' +
          '<div class="t">' + esc(x.m.name) + '</div>' +
          '<div class="s">' + esc(x.d.mot) + ' · ' + esc(c.mot) + '</div>' +
        '</div>' + badge(c.ton, c.court) +
        '</div></div>';
    }
    /* une machine occupée reste dans la liste, grisée, avec l'heure où
       elle se libère : c'est souvent ce qu'on veut savoir */
    return '<div class="card tight' + (x.d.libre ? ' click' : '') + '"' +
      (x.d.libre ? ' onclick="biblioPousser(' + cle + ',' + n + ',true,' + (p.idx || 1) + ')"'
                 : ' style="opacity:.55"') + '>' +
      '<div class="rowitem"><div class="grow">' +
        '<div class="t">' + esc(x.m.name) + '</div>' +
        '<div class="s">' + esc(x.d.mot) + '</div>' +
      '</div>' + badge(x.d.libre ? 'ok' : (x.d.ordre === 2 ? 'warn' : 'bad'),
                       x.d.libre ? 'Lancer' : (x.d.ordre === 2 ? 'Occupée' : 'Muette')) +
      '</div></div>';
  }).join('') + '</div>';
  if (machines.some(x => x.m.printer && x.m.printer.kind === 'bambu')) {
    html += '<div class="note">Sur les Bambu, lance-le depuis l\'écran de la machine ' +
      '(ou Bambu Handy)' + (f.multi ? ', plateau ' + p.idx : '') + ' : le firmware refuse ' +
      'l\'ordre venu du relais. Le relais reconnaît l\'impression et coche le plateau ' +
      'à la fin.</div>';
  }
  if (BIB.canal && machines.some(x => !(x.m.printer && x.m.printer.kind === 'bambu'))) {
    html += '<div class="note">Sur les autres, le relais envoie le fichier et lance ' +
      'l\'impression : compte une minute avant qu\'il s\'y mette.</div>';
  }
  sheet(html);
}

/* Un fichier à plusieurs plateaux ne dit pas lequel lancer : on demande,
   plutôt que d'en choisir un à sa place. « appel » est le début d'un appel
   auquel on ajoute l'index du plateau et la parenthèse. */
function choisirPlateau(f, machine, appel) {
  sheet('<h2>Quel plateau lancer ?</h2>' +
    '<div class="sub">' + esc(nomCourt(f.nom)) + ' sur ' + esc(machine) + '</div>' +
    '<div class="stack">' + f.plateaux.map(p =>
      '<div class="card tight click" onclick="' + appel + p.idx + ')">' +
      '<div class="rowitem"><div class="grow">' +
        '<div class="t">Plateau ' + p.idx + (p.reste <= 0 ? ' — déjà sorti' : '') + '</div>' +
        '<div class="s">' + esc((p.objets || []).join(', ') ||
          [p.minutes ? fmtDurShort(p.minutes * 60000) : '', p.grammes ? p.grammes + ' g' : '']
            .filter(Boolean).join(' · ')) + '</div>' +
      '</div></div></div>').join('') + '</div>');
}

function biblioPousser(chemin, machine, lancer, plateau) {
  const f = fichierDe(chemin);
  const nom = f ? nomCourt(f.nom) : chemin;

  /* un fichier à plusieurs plateaux ne dit pas lequel lancer : on demande,
     plutôt que d'en choisir un à sa place */
  if (lancer && f && f.multi && !plateau) {
    choisirPlateau(f, machine, 'biblioPousser(' +
      JSON.stringify(chemin).replace(/"/g, '&quot;') + ',' +
      JSON.stringify(machine).replace(/"/g, '&quot;') + ',true,');
    return;
  }

  const faire = () => {
    closeSheet();
    toast('Envoi de ' + nom + ' vers ' + machine + '…');
    /* on commence à guetter sans attendre : c'est la barre qui répond à
       « est-ce que ça marche », bien avant l'accusé de fin */
    setTimeout(() => biblioSuivreEnvois(true), 1500);
    Biblio.pousser(chemin, machine, lancer, plateau || 1).then(res => {
      if (res && res.differe) {
        toast('Demandé au relais — ' + nom + ' part vers ' + machine, 'ok');
        attendreAccuse(res.id, nom + ' vers ' + machine);
      } else if (res && res.ok) {
        toast(res.lance ? nom + ' lancé sur ' + machine : nom + ' déposé sur ' + machine, 'ok');
        biblioCharger(true);
      } else {
        toast((res && res.error) || 'envoi refusé', 'bad');
      }
    }).catch(e => toast(e.message || 'envoi refusé', 'bad'));
  };

  if (lancer) {
    confirmSheet('Lancer sur ' + machine + ' ?',
      nom + (plateau && f && f.multi ? ', plateau ' + plateau : '') +
      ' part sur la machine et l\'impression démarre' +
      (BIB.canal ? ' dès que le relais aura relayé, dans la minute.' : ' tout de suite.') +
      ' Vérifie que le plateau est vide.', 'Lancer', faire);
    return;
  }
  faire();
}

/* ---------- l'historique de la farm ----------

   Toutes machines confondues, dans l'ordre : ce que le relais a vu
   partir et arriver au bout. C'est ce qui alimente le « déjà imprimé »
   de chaque fichier. */

const ISSUES = {
  fini: { cls: 'ok', mot: 'fini' },
  'échec': { cls: 'bad', mot: 'échec' },
  interrompu: { cls: 'warn', mot: 'interrompu' },
  'envoyé': { cls: 'info', mot: 'envoyé' },
  'refusé': { cls: 'bad', mot: 'refusé' }
};

function biblioHistorique() {
  sheet('<h2>Historique de la farm</h2>' +
    '<div class="sub">Lecture du relais…</div>');
  Biblio.historique(80)
    .then(res => {
      if (!res || !res.ok) {
        sheet('<h2>Historique de la farm</h2><div class="sub">' +
          esc((res && res.error) || 'sans réponse') + '</div>');
        return;
      }
      const lignes = res.lignes || [];
      if (!lignes.length) {
        sheet('<h2>Historique de la farm</h2>' +
          '<div class="sub">Rien encore. Le relais note chaque impression qu\'il voit ' +
          'commencer et finir, donc l\'historique part de son installation.</div>');
        return;
      }
      let html = '<h2>Historique de la farm</h2>' +
        '<div class="sub">' + lignes.length + ' dernières impressions, toutes machines</div>' +
        '<div class="card tight">';
      lignes.forEach(l => {
        const i = ISSUES[l.etat] || { cls: 'info', mot: l.etat || '?' };
        const quand = l.fin || l.at || 0;
        const duree = l.minutes ? ' · ' + fmtDurShort(l.minutes * 60000) : '';
        html += '<div class="rowitem"><div class="grow">' +
          '<div class="t">' + esc(nomCourt(l.fichier)) + '</div>' +
          '<div class="s">' + esc(l.machine || '') + ' · ' + (quand ? fmtDate(quand) : '') + duree + '</div>' +
          (l.pourquoi ? '<div class="s" style="color:var(--bad)">' + esc(l.pourquoi) + '</div>' : '') +
          '</div>' + badge(i.cls, i.mot) + '</div>';
      });
      html += '</div>';
      sheet(html);
    })
    .catch(e => sheet('<h2>Historique de la farm</h2><div class="sub">' +
      esc(e.message || String(e)) + '</div>'));
}
