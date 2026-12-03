/* ============================================================
   store.js — état, persistance, modèle métier
   ============================================================ */

const KEY = 'nmt_atelier_v1';

const MATERIALS = ['PLA', 'PETG', 'ABS', 'ASA', 'TPU', 'PA-CF', 'Autre'];

const COLORS = [
  { n: 'Noir',      h: '#1b1b1d' },
  { n: 'Blanc',     h: '#f2f2f0' },
  { n: 'Gris',      h: '#8a8f96' },
  { n: 'Argent',    h: '#c7ccd2' },
  { n: 'Rouge',     h: '#c8362f' },
  { n: 'Bordeaux',  h: '#6d1f28' },
  { n: 'Orange',    h: '#e0761f' },
  { n: 'Jaune',     h: '#e3b724' },
  { n: 'Vert',      h: '#3d8a4f' },
  { n: 'Kaki',      h: '#6a6b45' },
  { n: 'Bleu',      h: '#2f5fa8' },
  { n: 'Bleu clair',h: '#6fa8dc' },
  { n: 'Violet',    h: '#6b4a9e' },
  { n: 'Rose',      h: '#d06a92' },
  { n: 'Marron',    h: '#6b4a32' },
  { n: 'Beige',     h: '#cbb994' },
  { n: 'Or',        h: '#b8913c' },
  { n: 'Transparent', h: '#9fb3bf' }
];

const DEFAULT_DB = {
  v: 1,
  machines: [],
  spools: [],
  /* niveaux des bobines detectees, par « machine:emplacement » */
  ams: {},
  /* les bobines Bambu, suivies par l'identifiant de leur puce */
  bobines: {},
  orders: [],
  weights: {},
  settings: {
    shop: '',
    token: '',
    apiVersion: '2026-04',
    notifyBefore: 0,
    lowThreshold: 15,
    /* jusqu'où les impressions annoncées par le relais ont déjà été
       retirées des bobines — le repère qui empêche de compter deux fois */
    consoJusqua: 0,
    /* machines nommées par le relais que l'app ne reconnaît pas : leur
       stock ne peut pas se mettre à jour, et il faut le dire */
    consoOrphelines: [],
    /* impressions dont on ne sait pas quel emplacement a servi : l'app
       demande plutôt que de retirer les grammes au hasard */
    consoAAttribuer: [],
    lastSync: 0,
    lastUpdateCheck: 0,
    parcSeeded: 0
  }
};

let DB = null;

/* ---------- persistance ---------- */

let memFallback = null;

function load() {
  let raw = null;
  try { raw = localStorage.getItem(KEY); } catch (e) { raw = memFallback; }
  if (!raw) { DB = JSON.parse(JSON.stringify(DEFAULT_DB)); return; }
  try {
    const parsed = JSON.parse(raw);
    DB = Object.assign(JSON.parse(JSON.stringify(DEFAULT_DB)), parsed);
    DB.settings = Object.assign({}, DEFAULT_DB.settings, parsed.settings || {});
  } catch (e) {
    DB = JSON.parse(JSON.stringify(DEFAULT_DB));
  }
  migrate();
}

/* ancien format : une fiche = une bobine ({initial, left}) */
function migrate() {
  /* poids par pièce -> un poids pour toute la commande */
  (DB.orders || []).forEach(o => {
    if (o.grams !== undefined) return;
    const lines = o.lines || [];
    o.grams = lines.reduce((t, l) => t + (l.grams || 0) * (l.qty || 1), 0);
    o.used = lines.filter(l => l.done).reduce((t, l) => t + (l.grams || 0) * (l.qty || 1), 0);
    const ref = lines.find(l => l.material) || lines[0] || {};
    o.material = o.material || ref.material || 'PLA';
    o.color = o.color || ref.color || '';
  });
  (DB.spools || []).forEach(s => {
    if (s.spoolSize === undefined) {
      s.spoolSize = s.initial || 1000;
      s.open = s.left === undefined ? s.spoolSize : s.left;
      s.sealed = 0;
      delete s.initial;
      delete s.left;
    }
  });
}

function save() {
  const raw = JSON.stringify(DB);
  memFallback = raw;
  try { localStorage.setItem(KEY, raw); } catch (e) { /* mode privé / aperçu */ }
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/* ---------- pont natif (APK) ---------- */

const Native = {
  ok() { return typeof window.NMT !== 'undefined'; },

  scheduleTimer(id, title, text, endAt) {
    if (!this.ok()) return false;
    try { window.NMT.scheduleTimer(String(id), String(title), String(text), Number(endAt)); return true; }
    catch (e) { return false; }
  },

  cancelTimer(id) {
    if (!this.ok()) return false;
    try { window.NMT.cancelTimer(String(id)); return true; } catch (e) { return false; }
  },

  notifyNow(title, text) {
    if (!this.ok()) return false;
    try { window.NMT.notifyNow(String(title), String(text)); return true; } catch (e) { return false; }
  },

  saveFile(name, content) {
    if (!this.ok()) return null;
    try { return window.NMT.saveFile(String(name), String(content)); } catch (e) { return null; }
  },

  exactAlarmsOk() {
    if (!this.ok()) return true;
    try { return !!window.NMT.exactAlarmsAllowed(); } catch (e) { return true; }
  },

  openExactAlarmSettings() {
    if (!this.ok()) return;
    try { window.NMT.openExactAlarmSettings(); } catch (e) {}
  },

  notificationsOk() {
    if (!this.ok()) return true;
    try { return !!window.NMT.notificationsAllowed(); } catch (e) { return true; }
  },

  askNotifications() {
    if (!this.ok()) return;
    try { window.NMT.requestNotifications(); } catch (e) {}
  },

  openBatterySettings() {
    if (!this.ok()) return;
    try { window.NMT.openBatterySettings(); } catch (e) {}
  },

  version() {
    if (!this.ok() || typeof window.NMT.appVersion !== 'function') return '—';
    try { return window.NMT.appVersion(); } catch (e) { return '—'; }
  },

  openInstallPermission() {
    if (!this.ok()) return;
    try { window.NMT.openInstallPermission(); } catch (e) {}
  },

  copy(text) {
    if (!this.ok() || typeof window.NMT.copyToClipboard !== 'function') return false;
    try { return !!window.NMT.copyToClipboard(String(text)); } catch (e) { return false; }
  }
};

/* ---------- requêtes HTTP via la coque native ----------
   La WebView ne peut pas appeler l'API Shopify directement (CORS) :
   la couche Java fait la requête et rappelle window.NMTcb. */

let cbSeq = 0;
const cbMap = {};

window.NMTcb = function (id, json) {
  const fn = cbMap[id];
  delete cbMap[id];
  if (!fn) return;
  let res;
  try { res = JSON.parse(json); } catch (e) { res = { ok: false, error: 'réponse illisible' }; }
  fn(res);
};

function nativeHttp(method, url, headers, body) {
  return new Promise((resolve, reject) => {
    if (!Native.ok()) { reject(new Error('coque native absente')); return; }
    const id = 'c' + (++cbSeq);
    cbMap[id] = resolve;
    setTimeout(() => {
      if (cbMap[id]) { delete cbMap[id]; reject(new Error('délai dépassé')); }
    }, 30000);
    try {
      window.NMT.httpAsync(method, url, JSON.stringify(headers || {}), body || '', id);
    } catch (e) {
      delete cbMap[id];
      reject(new Error(String(e)));
    }
  });
}

/* ---------- appels natifs avec rappel ---------- */

/* Combien de temps on laisse au Java avant de déclarer l'appel perdu. Une
   minute suffit à tout, sauf à pousser cent mégas sur une machine depuis le
   réseau de l'atelier : là, le Java attend la fin de la copie (trois
   minutes) et rendre la main avant lui faisait annoncer « délai dépassé »
   sur des envois qui aboutissaient. */
const DELAIS_NATIFS = { biblioPush: 200000 };

function nativeCall(fn, args) {
  return new Promise((resolve, reject) => {
    if (!Native.ok() || typeof window.NMT[fn] !== 'function') {
      reject(new Error('indisponible hors de l\'application'));
      return;
    }
    const id = 'c' + (++cbSeq);
    cbMap[id] = resolve;
    setTimeout(() => {
      if (cbMap[id]) { delete cbMap[id]; reject(new Error('délai dépassé')); }
    }, DELAIS_NATIFS[fn] || 60000);
    try {
      window.NMT[fn].apply(window.NMT, (args || []).concat([id]));
    } catch (e) {
      delete cbMap[id];
      reject(new Error(String(e)));
    }
  });
}

/* ---------- ce que la bibliothèque sait d'une commande ----------

   Le rapprochement se fait par le numéro : le dossier du relais s'appelle
   « 1045 Mando » ou « 1047 », la commande Shopify « #1045 ». C'est la
   convention déjà en place dans l'atelier, et elle évite d'avoir à
   rattacher chaque fichier à la main. */

function numCommande(texte) {
  const m = String(texte || '').match(/(?:^|[^\d])(\d{3,})(?!\d)/);
  return m ? m[1] : '';
}

/* La commande de la bibliothèque qui correspond à une commande de l'app,
   ou null. BIB est l'index publié par le relais (écran Fichiers). */
function biblioDeCommande(o) {
  let index = null;
  /* BIB vit dans biblio.js, chargé après celui-ci : avant son exécution la
     simple lecture du nom lève. D'où le try. */
  try { index = BIB; } catch (e) { return null; }
  if (!index || !index.commandes) { biblioAuBesoin(); return null; }
  const n = numCommande(comptaRef(o));
  if (!n) return null;
  return index.commandes.find(c => (c.numero || numCommande(c.nom)) === n) || null;
}

/* L'écran des commandes a besoin de la bibliothèque, que seul l'écran
   Fichiers chargeait jusqu'ici. On la demande une fois, en silence. */
let BIBLIO_DEMANDEE = false;
function biblioAuBesoin() {
  if (BIBLIO_DEMANDEE) return;
  if (typeof Biblio === 'undefined' || !Biblio.regle || !Biblio.regle()) return;
  if (typeof biblioCharger !== 'function') return;
  BIBLIO_DEMANDEE = true;
  try { biblioCharger(true); } catch (e) {}
}

/* Le poids que le relais a lu dans les fichiers tranchés, pour ce qu'il
   reste à sortir. 0 quand on ne sait pas — auquel cas la saisie à la main
   reste la seule source. */
function poidsBiblio(o) {
  const c = biblioDeCommande(o);
  return c ? (c.grammes_total || 0) : 0;
}

function minutesBiblio(o) {
  const c = biblioDeCommande(o);
  return c ? (c.minutes_reste || 0) : 0;
}

/* ---------- imprimantes du réseau local ---------- */

let PSTATES = {};

const Printers = {

  ok() {
    return Native.ok() && typeof window.NMT.printerStates === 'function';
  },

  /* relit le dernier état connu, tel que la relève l'a stocké */
  refresh() {
    if (!this.ok()) return PSTATES;
    try { PSTATES = JSON.parse(window.NMT.printerStates() || '{}'); }
    catch (e) { PSTATES = {}; }
    suivreBobines();
    return PSTATES;
  },

  /* état d'une machine, ou null si injoignable ou jamais relevée */
  state(machineId) {
    const s = PSTATES[machineId];
    if (!s || !s.ok) return null;
    return s;
  },

  /* erreur de la dernière relève, pour l'afficher telle quelle */
  error(machineId) {
    const s = PSTATES[machineId];
    return (s && !s.ok) ? (s.error || 'injoignable') : '';
  },

  /* vrai quand la panne vient de la fiche, pas du réseau */
  reglage(machineId) {
    const s = PSTATES[machineId];
    return !!(s && !s.ok && s.reglage);
  },

  /* comptage après une relève : combien répondent, et qui ne répond pas */
  bilan() {
    const branchees = DB.machines.filter(m => m.printer && m.printer.kind && m.printer.host);
    const muettes = branchees.filter(m => !this.state(m.id) || (PSTATES[m.id] || {}).stale);
    return { total: branchees.length, muettes: muettes.map(m => m.name) };
  },

  /* la configuration est dérivée des machines : une seule source de vérité */
  push() {
    if (!this.ok()) return;
    const conf = DB.machines
      .filter(m => m.printer && m.printer.kind && m.printer.host)
      .map(m => Object.assign({ machineId: m.id, name: m.name }, m.printer));
    try { window.NMT.savePrinters(JSON.stringify(conf)); } catch (e) {}
  },

  sync() {
    return nativeCall('syncPrinters', []).then(res => {
      PSTATES = res && typeof res === 'object' ? res : {};
      suivreBobines();
      return PSTATES;
    });
  },

  probe(conf) {
    return nativeCall('probePrinter', [JSON.stringify(conf)]);
  },

  /* pause / resume / cancel sur la machine, à travers sa propre API */
  commande(machine, action) {
    const conf = Object.assign({ machineId: machine.id, name: machine.name },
                               machine.printer || {});
    return nativeCall('printerCommand', [JSON.stringify(conf), action]);
  },

  /* panne signalée par la machine elle-même : code HMS Bambu, message
     Klipper. Vide quand tout va bien. */
  panne(machineId) {
    const s = PSTATES[machineId];
    return (s && s.ok && s.erreur) ? s.erreur : '';
  },

  /* un relevé reste affiché 24 h : hors du wifi, c'est lui qui fait foi,
     la fin estimée continue d'avancer à partir de l'heure où il a été pris */
  fresh(machineId) {
    const s = PSTATES[machineId];
    return !!(s && s.at && Date.now() - s.at < 24 * 3600000);
  },

  /* vrai quand la machine ne répond plus et qu'on affiche l'ancien relevé */
  stale(machineId) {
    const s = PSTATES[machineId];
    return !!(s && s.ok && (s.stale || Date.now() - s.at > 40 * 60000));
  },

  /* heure de fin prévue, calculée depuis le relevé et non depuis maintenant */
  endAt(machineId) {
    const s = PSTATES[machineId];
    if (!s || !s.ok) return 0;
    if (s.endAt) return s.endAt;
    return s.remaining > 0 && s.at ? s.at + s.remaining * 60000 : 0;
  }
};

/* ---------- relais de l'atelier ---------- */

const Relais = {
  ok() { return Native.ok() && typeof window.NMT.relayTopic === 'function'; },

  sujet() {
    if (!this.ok()) return '';
    try { return window.NMT.relayTopic() || ''; } catch (e) { return ''; }
  },

  save(sujet) {
    if (!this.ok()) return false;
    try { window.NMT.saveRelay(String(sujet || '')); return true; } catch (e) { return false; }
  },

  test() { return nativeCall('testRelay', []); },

  /* lots : tableau de chaines JSON, une par message ntfy */
  publier(lots) { return nativeCall('publishCompta', [JSON.stringify(lots)]); },

  /* --- ce que la boutique annonce ---------------------------------------

     Le relais calcule le délai de fabrication et l'écrit sur la fiche
     produit. Ici on lit ce qu'il annonce, et on lui dit ce qu'on décide :
     peinture ouverte ou non, délai de peinture, marge sur le délai.

     Le jeton qui écrit dans la boutique ne passe jamais par le téléphone :
     il vit sur le Pi. L'app envoie une décision, pas une écriture. */

  /* Tout ce que le relais raconte de lui-même dans son relevé, en un seul
     appel : le délai qu'il annonce à la boutique, et l'état du Pi. */
  etat() { return nativeCall('relayEtat', []); },

  /* Remettre le Pi d'aplomb. cible : 'partage', 'relais' ou 'pi'. */
  service(cible, quandMeme) {
    return nativeCall('biblioService', [String(cible || ''), !!quandMeme]);
  },

  /* L'éclairage de chambre d'une machine. */
  lumiere(machine, hote, allumer) {
    return nativeCall('biblioLumiere',
      [String(machine || ''), String(hote || ''), !!allumer]);
  },

  reglerVitrine(peintureOuverte, peintureJours, marge) {
    return nativeCall('biblioVitrine',
      [!!peintureOuverte, Math.max(0, peintureJours | 0), Math.max(0, marge | 0)]);
  }
};

/* Le dernier état lu, pour que l'écran des réglages n'interroge le canal
   qu'une fois par visite au lieu d'à chaque redessin. */
let VITRINE_VUE = null;
let PI_VU = null;
/* L'heure du dernier relevé, et s'il y en a eu un du tout. C'est là-dessus
   que repose « le Pi est allumé » vu de loin : le relais ne peut pas dire
   qu'il est mort, seul son silence le dit. */
let RELEVE_AT = 0;
let RELEVE_RECU = null;
let VITRINE_DEMANDEE = false;
/* le dernier mot du relais sur un réglage envoyé. Il est gardé ici, et non
   écrit dans la page, parce que relire ce que le relais annonce redessine
   l'écran — et effacerait la phrase au moment où elle devient vraie. */
let VITRINE_DIT = '';

let PI_DIT = '';

function piDire(html) {
  PI_DIT = html || '';
  const o = typeof $ === 'function' ? $('#pi-out') : null;
  if (o) o.innerHTML = PI_DIT;
}

function vitrineDire(html) {
  VITRINE_DIT = html || '';
  const o = typeof $ === 'function' ? $('#vitrine-out') : null;
  if (o) o.innerHTML = VITRINE_DIT;
}

function etatRelaisAuBesoin(forcer) {
  if (forcer) {
    VITRINE_DEMANDEE = false; VITRINE_VUE = null; PI_VU = null;
    RELEVE_AT = 0; RELEVE_RECU = null;
  }
  if (VITRINE_DEMANDEE || !Relais.ok() || !Relais.sujet()) return;
  VITRINE_DEMANDEE = true;
  Relais.etat()
    .then(e => {
      const r = e && typeof e === 'object' ? e : {};
      VITRINE_VUE = r.vitrine || {};
      PI_VU = r.pi || {};
      RELEVE_AT = r.at || 0;
      RELEVE_RECU = !!r.ok;
      appliquerConsos(Array.isArray(r.consos) ? r.consos : []);
      if (typeof TAB !== 'undefined' && (TAB === 'settings' || TAB === 'machines')) render();
    })
    .catch(() => {
      VITRINE_VUE = {}; PI_VU = {};
      RELEVE_AT = 0; RELEVE_RECU = null;
    });
}

/* « 3 j », « 5 h », « 12 min » — depuis combien de temps le Pi est debout.
   Une durée ronde suffit : ce qu'on veut savoir, c'est s'il vient de
   redémarrer ou s'il traîne depuis des semaines. */
function dureeRonde(secondes) {
  const s = Math.max(0, secondes | 0);
  if (s >= 86400) return Math.floor(s / 86400) + ' j';
  if (s >= 3600) return Math.floor(s / 3600) + ' h';
  if (s >= 60) return Math.floor(s / 60) + ' min';
  return s + ' s';
}


/* ============================================================
   « Est-ce que le Pi est allumé ? »
   ============================================================

   Vu de loin, la seule preuve de vie est le relevé : le Pi parle, donc il
   est debout. Mais son silence ne prouve rien tout de suite, parce qu'il se
   tait exprès entre deux relevés de principe — un quart d'heure par défaut,
   pour ne pas vider le quota de ntfy. Juger ce silence à la minute ferait
   clignoter l'écran en rouge toute la journée.

   Alors on compare l'âge du relevé au rythme que le relais annonce
   lui-même, avec une relève de marge. Dedans : allumé. Un peu au-delà :
   silencieux, dit sans dramatiser. Trois fois au-delà : il ne répond plus.

   piStatut() renvoie null quand il n'y a rien à afficher — pas de relais
   réglé, donc pas de Pi à surveiller. */
/* ============================================================
   Le stock se tient à jour tout seul
   ============================================================

   Le relais annonce dans son relevé les dernières impressions conclues,
   avec le poids que le trancheur avait prévu pour le plateau. On retire
   ces grammes de la bobine chargée dans la machine qui l'a sortie.

   Avant, il fallait ouvrir « Impression terminée » et taper les grammes à
   la main. Personne ne le faisait, et c'était impossible pour une
   impression lancée depuis le serveur ou depuis l'écran de la machine.
   D'où un stock qui n'a jamais été juste.

   Deux choses à ne pas rater :

   - Ne compter chaque impression qu'une fois. Le relevé republie les dix
     dernières à chaque fois ; on retient jusqu'où on a compté et on ignore
     le reste. Un repère par horodatage suffit, l'historique n'étant
     qu'ajouté.

   - Une impression ratée a quand même mangé du filament. On retire au
     prorata de l'avancement : arrêtée à 40 %, 40 % du poids. */

function appliquerConsos(consos) {
  if (!Array.isArray(consos) || !consos.length) return;
  const repere = DB.settings.consoJusqua || 0;
  let dernier = repere;
  let touche = false;
  const orphelines = new Set();
  const aAttribuer = [];

  consos.slice().sort((a, b) => (a.at || 0) - (b.at || 0)).forEach(c => {
    const quand = c.at || 0;
    if (quand <= repere) return;
    if (quand > dernier) dernier = quand;

    const grammes = grammesConsommes(c);
    if (grammes <= 0) return;

    const m = DB.machines.find(x =>
      (x.name || '').trim().toLowerCase() === String(c.machine || '').trim().toLowerCase());
    if (!m) {
      /* Le relais nomme ses machines dans relais.json, l'app dans ses
         réglages. Si les deux ne portent pas le même nom, rien ne se
         déduit — et sans le dire, ça ressemble exactement au stock qui ne
         se met jamais à jour. Donc on le dit. */
      const nom = String(c.machine || '').trim();
      if (nom) orphelines.add(nom);
      return;
    }

    /* Quel emplacement a servi ? Trois réponses, de la plus sûre à la plus
       faible, et un aveu quand aucune ne tient. */
    const slot = choisirSlot(m, c);
    if (slot === null) {
      /* Ni la machine ni nous ne savons laquelle des bobines a imprimé. On
         ne tire pas au sort : on garde l'impression de côté et l'écran
         demandera. Soixante grammes retirés du mauvais emplacement, c'est
         une commande qu'on croit pouvoir sortir et qu'on ne peut pas. */
       aAttribuer.push({ at: quand, machine: m.name, machineId: m.id,
                        fichier: c.fichier || '', grammes: grammes });
      return;
    }

    const r = retirerAms(m.id, slot, grammes);
    if (r) touche = true;
  });

  if (dernier > repere) {
    DB.settings.consoJusqua = dernier;
    touche = true;
  }
  if (aAttribuer.length) {
    const file = (DB.settings.consoAAttribuer || []).slice();
    aAttribuer.forEach(x => {
      if (!file.some(y => y.at === x.at && y.machineId === x.machineId)) file.push(x);
    });
    DB.settings.consoAAttribuer = file.slice(-20);
    touche = true;
  }

  const avant = (DB.settings.consoOrphelines || []).join('|');
  const apres = Array.from(orphelines).sort();
  if (apres.join('|') !== avant) {
    DB.settings.consoOrphelines = apres;
    touche = true;
  }
  if (touche) save();
}

/* Quel emplacement a imprimé.

   1. Le relais l'a dit. Une Bambu annonce l'emplacement qu'elle est en
      train de tirer ; quand le relais a pu le lire, il voyage avec
      l'impression et il n'y a rien à deviner.
   2. Un seul emplacement de cette machine a un niveau connu. Alors c'est
      lui : les autres, on ne sait pas ce qu'il y a dessus, donc on
      n'allait pas y toucher de toute façon.
   3. Sinon, null — et l'écran demandera.

   Pas de quatrième cas. Retirer soixante grammes du mauvais emplacement,
   c'est croire qu'on peut sortir une commande qu'on ne peut pas. */
function choisirSlot(m, c) {
  const dit = c && c.slot !== undefined && c.slot !== null && String(c.slot) !== ''
    ? String(c.slot) : '';
  if (dit && niveauAms(m.id, dit) !== null) return dit;

  const connus = amsConnusDe(m.id);
  if (connus.length === 1) return connus[0].slot;
  return null;
}

/* La réponse à « quel emplacement ? », quand l'écran l'a demandée. */
function attribuerConso(at, machineId, slot) {
  const file = DB.settings.consoAAttribuer || [];
  const i = file.findIndex(x => x.at === at && x.machineId === machineId);
  if (i < 0) return null;
  const x = file[i];
  const r = retirerAms(machineId, slot, x.grammes);
  file.splice(i, 1);
  DB.settings.consoAAttribuer = file;
  save();
  return r;
}

function oublierConso(at, machineId) {
  const file = DB.settings.consoAAttribuer || [];
  DB.settings.consoAAttribuer = file.filter(x => !(x.at === at && x.machineId === machineId));
  save();
}

/* Ce qu'une impression a réellement consommé, d'après ce que le relais en
   dit. Terminée : le poids du plateau. Arrêtée en route : le prorata. */
function grammesConsommes(c) {
  const poids = Math.max(0, (c && c.grammes) || 0);
  if (!poids) return 0;
  if ((c.etat || '') === 'fini') return poids;
  const pc = typeof c.pourcent === 'number' ? c.pourcent : -1;
  if (pc < 0) return poids;        // on ne sait pas où elle s'est arrêtée
  return Math.round(poids * Math.min(100, Math.max(0, pc)) / 100);
}

/* Vrai quand ce que le relevé raconte du Pi n'est plus d'actualité : le Pi
   se tait, donc ses dernières nouvelles sont périmées. L'écran s'en sert
   pour griser ces lignes au lieu de les présenter comme vraies. */
function statutPiFige() {
  const st = piStatut();
  return !!(st && st.frais === false);
}

function piStatut() {
  if (!Relais.ok() || !Relais.sujet()) return null;
  if (RELEVE_RECU === null) {
    return { quoi: 'lecture', dit: 'lecture du relais…', couleur: 'var(--txt-3)' };
  }

  /* Le rythme vient du relais. S'il ne l'annonce pas — un Pi qui n'a pas
     encore la mise à jour — on prend le réglage par défaut plutôt que la
     période de relève, sinon on le déclarerait mort chaque minute. */
  const repos = Math.max(120, ((PI_VU && PI_VU.repos) || 900) | 0);
  const large = (repos + 120) * 1000;

  if (!RELEVE_RECU || !RELEVE_AT) {
    return { quoi: 'muet', depuis: 0, couleur: 'var(--bad)', frais: false,
             dit: 'éteint, ou coupé du réseau',
             detail: 'rien sur le canal depuis au moins 3 heures' };
  }

  /* Si l'horloge du téléphone est en retard sur celle du Pi, l'âge sort
     négatif : on le ramène à zéro plutôt que d'annoncer un relevé venu du
     futur. */
  const age = Math.max(0, Date.now() - RELEVE_AT);

  if (age <= large) {
    return { quoi: 'debout', depuis: age, couleur: 'var(--ok)', frais: true,
             dit: 'allumé',
             detail: 'relevé il y a ' + dureeRonde(age / 1000) };
  }
  if (age <= large * 3) {
    return { quoi: 'douteux', depuis: age, couleur: 'var(--warn)', frais: false,
             dit: 'silencieux depuis ' + dureeRonde(age / 1000),
             detail: 'il parle d\'habitude toutes les ' + dureeRonde(repos) };
  }
  return { quoi: 'muet', depuis: age, couleur: 'var(--bad)', frais: false,
           dit: 'plus de nouvelles depuis ' + dureeRonde(age / 1000),
           detail: 'il parle d\'habitude toutes les ' + dureeRonde(repos) };
}

/* ============================================================
   Bibliothèque — les gcodes rangés sur le Pi
   ============================================================

   Les fichiers tranchés ne vivent qu'à un seul endroit, sur le Pi,
   rangés par famille de machines. On les liste, on voit lesquels ont
   déjà été imprimés, et on les envoie à une machine sans repasser par
   le PC.

   À la différence du relevé des machines, qui passe par ntfy et marche
   de partout, ça ne répond qu'à l'atelier : les fichiers pèsent des
   dizaines de mégaoctets et n'ont rien à faire sur Internet. */

const Biblio = {
  ok() { return Native.ok() && typeof window.NMT.biblioHost === 'function'; },

  hote() {
    if (!this.ok()) return '';
    try { return window.NMT.biblioHost() || ''; } catch (e) { return ''; }
  },

  jeton() {
    if (!this.ok()) return '';
    try { return window.NMT.biblioToken() || ''; } catch (e) { return ''; }
  },

  save(hote, jeton) {
    if (!this.ok()) return false;
    try { window.NMT.setBiblio(String(hote || ''), String(jeton || '')); return true; }
    catch (e) { return false; }
  },

  regle() { return this.ok() && this.hote().length > 0; },

  index() { return nativeCall('biblioIndex', []); },
  historique(n) { return nativeCall('biblioHistory', [n || 200]); },
  exemplaires(chemin, n) { return nativeCall('biblioCopies', [chemin, n]); },
  exemplairesPlateau(chemin, plateau, n) {
    return nativeCall('biblioPlateCopies', [chemin, plateau, n]);
  },
  marquer(chemin, plateau, fait, machine) {
    return nativeCall('biblioMark', [chemin, plateau, !!fait, machine || '']);
  },
  rattacher(chemin, commande) { return nativeCall('biblioOrder', [chemin, commande || '']); },
  apercu(chemin, plateau) { return nativeCall('biblioThumb', [chemin, plateau]); },
  pousser(chemin, machine, lancer, plateau) {
    /* le relais joint sur l'adresse : un renommage sur le téléphone ne doit
       pas casser l'envoi */
    const m = DB.machines.find(x => (x.name || '') === machine);
    const hote = (m && m.printer && m.printer.host) || '';
    return nativeCall('biblioPush', [chemin, machine, hote, !!lancer, plateau || 1]);
  },
  refaire(chemin, plateau, refaire) {
    return nativeCall('biblioRedo', [chemin, plateau, !!refaire]);
  },
  envois() { return nativeCall('biblioTransfers', []); },
  annulerEnvoi(cible) { return nativeCall('biblioCancel', [cible]); },
  lancerSeul(chemin, machine, plateau) {
    const m = DB.machines.find(x => (x.name || '') === machine);
    const hote = (m && m.printer && m.printer.host) || '';
    return nativeCall('biblioStart', [chemin, machine, hote, plateau || 1]);
  },
  test() { return nativeCall('testBiblio', []); },
  accuse(id) { return nativeCall('biblioAck', [id]); },

  /* Un ordre parti par le canal n'a pas de réponse immédiate : le relais
     l'applique à sa relève suivante et joint un accusé à son index. On va le
     chercher, au lieu de laisser l'utilisateur deviner.

     Deux durées très différentes se cachent là-dedans. Cocher un plateau est
     écrit tout de suite : l'accusé arrive à la relève suivante, une minute au
     plus. Envoyer un fichier de cent méga sur une machine dure le temps du
     transfert, et le relais accuse alors deux fois — « reçu, en cours », puis
     le résultat. La première version n'attendait que deux minutes et
     concluait au silence alors que le fichier était en route : c'est la
     mention « fini » qui dit s'il faut continuer d'attendre. */
  /* séparé pour que le test de bout en bout puisse resserrer l'horloge
     sans attendre deux minutes par étape */
  cadence: { premier: 20000, ensuite: 60000, duree: 900000 },

  suivreOrdre(id, enCours) {
    if (!id) return Promise.resolve(null);
    /* un quart d'heure de patience : au-delà, un transfert qui n'a pas abouti
       n'aboutira pas. Chaque relecture retire tout l'index du canal, alors on
       serre les premières — l'ordre court est réglé là — puis on s'espace sur
       la période du relais une fois qu'on sait qu'il travaille. */
    const c = this.cadence;
    const fin = Date.now() + c.duree;
    let prevenu = false;
    const attente = () => (prevenu ? c.ensuite : c.premier);
    const prochain = () => new Promise(resolve => {
      if (Date.now() >= fin) { resolve(null); return; }
      setTimeout(() => {
        this.accuse(id).then(a => {
          if (a && a.id && a.fini !== false) { resolve(a); return; }
          if (a && a.id && !prevenu) {
            prevenu = true;
            try { if (enCours) enCours(a); } catch (e) {}
          }
          prochain().then(resolve);
        }).catch(() => prochain().then(resolve));
      }, attente());
    });
    return prochain();
  },

  /* La famille d'une machine décide quels fichiers lui vont.

     Le protocole ne suffit pas à la dire. Une H2S parle Moonraker comme
     une K2 Plus, et pourtant son gcode n'a rien à voir — volume, buses,
     plateau. Deviner d'après le protocole revenait à lui proposer les
     fichiers des K2, donc à imprimer n'importe quoi. La famille se déclare
     donc, et le protocole ne sert que de défaut pour le parc historique. */
  famille(machine) {
    const p = machine && machine.printer;
    if (!p) return '';
    if (p.famille) return String(p.famille).toLowerCase();
    /* Le défaut Bambu, c'est la P1S. Une H2S saisie sans famille recevait
       donc les gcodes des P1S, qui n'ont ni le même volume ni la même tête. */
    if (/h2s/i.test((machine.model || '') + ' ' + (machine.name || ''))) return 'h2s';
    return p.kind === 'moonraker' ? 'k2' : 'p1s';
  },

  /* les machines du parc qui peuvent recevoir ce fichier */
  destinataires(famille) {
    return DB.machines.filter(m => m.printer && this.famille(m) === famille);
  }
};

/* ============================================================
   Compta — ce que l'app envoie au tableur Argent.xlsx
   ============================================================

   L'app publie ses commandes sur le canal du relais ; un script resté
   sur le PC les reprend et ajoute les lignes manquantes au tableur.
   Rien ne revient dans l'autre sens : le tableur garde tout ce qui y
   est saisi à la main.

   ntfy limite un message à quelques kilo-octets, d'où les lots. Chaque
   envoi porte la liste complète : un seul lot récent suffit au script,
   même s'il a manqué les précédents. */

const COMPTA_STATUTS = { todo: 'not started', printing: 'started', done: 'finished', shipped: 'delivered' };
const COMPTA_TAILLE_LOT = 3000;   // octets par message, marge comprise

function comptaRef(o) {
  return o.shopifyId ? (o.name || o.shopifyId) : 'M-' + o.id;
}

function comptaLigne(o) {
  const l = { r: comptaRef(o), d: o.createdAt || Date.now(), s: COMPTA_STATUTS[o.status] || 'not started' };
  if (o.customer) l.n = o.customer;
  if (o.country) l.p = o.country;
  if (o.price) l.e = o.price;
  if (o.grams) l.g = o.grams;
  if (o.material) l.m = o.material;
  const objet = (o.lines || []).map(x => x.title + (x.qty > 1 ? ' x' + x.qty : '')).join(' + ');
  if (objet) l.o = objet.slice(0, 60);
  return l;
}

/* découpe la liste en messages qui tiennent dans une notification ntfy */
function comptaLots(commandes) {
  const lignes = commandes.map(comptaLigne);
  const paquets = [];
  let cour = [], taille = 0;
  lignes.forEach(l => {
    const n = JSON.stringify(l).length + 1;
    if (cour.length && taille + n > COMPTA_TAILLE_LOT) { paquets.push(cour); cour = []; taille = 0; }
    cour.push(l); taille += n;
  });
  if (cour.length) paquets.push(cour);

  const at = Date.now();
  return paquets.map((p, i) =>
    JSON.stringify({ t: 'compta', at: at, lot: i + 1, lots: paquets.length, c: p }));
}

let comptaEnAttente = null;

/* Envoi immédiat. Renvoie le nombre de commandes parties. */
async function comptaEnvoyer() {
  if (!Relais.ok() || !Relais.sujet()) throw new Error('aucun relais configuré');
  const commandes = DB.orders.slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  if (!commandes.length) return 0;
  const lots = comptaLots(commandes);
  const res = await Relais.publier(lots);
  if (!res || !res.ok) throw new Error((res && res.error) || 'envoi refusé');
  DB.settings.comptaSentAt = Date.now();
  save();
  return commandes.length;
}

/* Envoi discret, groupé, après une modification de commande. */
function comptaPlanifier() {
  if (!Relais.ok() || !Relais.sujet()) return;
  clearTimeout(comptaEnAttente);
  comptaEnAttente = setTimeout(() => { comptaEnvoyer().catch(() => {}); }, 5000);
}

const PRINTER_KINDS = [
  { v: 'bambu', label: 'Bambu Lab' },
  { v: 'moonraker', label: 'Creality / Klipper' }
];

function fmtRemaining(min) {
  if (min == null || min < 0) return '';
  if (min < 60) return min + ' min';
  const h = Math.floor(min / 60), m = min % 60;
  return h + ' h ' + String(m).padStart(2, '0');
}

/* ---------- parc de l'atelier, pré-rempli ----------
   Les adresses sont privées (10.x) et sans valeur hors du réseau.
   Les codes d'accès Bambu, eux, sont des mots de passe : ils ne
   figurent pas ici et se saisissent une fois sur le téléphone. */

const PARC = [
  { depuis: 1, name: 'Alpha',     model: 'Bambu Lab P1S',
    printer: { kind: 'bambu', host: '10.1.3.10', serial: '01P09C510800409', code: '' } },
  { depuis: 1, name: 'Bravo',     model: 'Bambu Lab P1S',
    printer: { kind: 'bambu', host: '10.1.3.11', serial: '01P00C462500170', code: '' } },
  { depuis: 2, name: 'Charlie',   model: 'Bambu Lab H2S',
    printer: { kind: 'bambu', host: '10.1.3.24', serial: '0938BJ620800510', code: '',
               famille: 'h2s' } },
  { depuis: 3, name: 'Delta',     model: 'Bambu Lab H2S Full Laser Combo',
    printer: { kind: 'bambu', host: '10.1.3.25', serial: '0938DJ640700233', code: '',
               famille: 'h2s' } },
  { depuis: 4, name: 'Echo',      model: 'Bambu Lab H2S',
    printer: { kind: 'bambu', host: '10.1.3.29', serial: '0938BJ630100734', code: '',
               famille: 'h2s' } },
  { depuis: 4, name: 'Foxtrot',   model: 'Bambu Lab H2S',
    printer: { kind: 'bambu', host: '10.1.3.30', serial: '0938BJ640200183', code: '',
               famille: 'h2s' } }
];

/* Ce qui a changé dans le parc d'un téléphone déjà installé, et qu'un simple
   ajout ne sait pas faire : retirer une machine partie, ou corriger une fiche
   posée de travers.

   Version 3 : les deux K2 Plus ont quitté l'atelier, et la H2S avait été
   posée comme une Creality qui parlerait Moonraker. C'est une Bambu. Sa
   fiche ne pouvait donc rien lire, ni dans l'app ni sur le serveur. */
const PARC_CHANGEMENTS = [
  { depuis: 3, retirer: { host: '10.1.2.57', modele: /k2/i } },
  { depuis: 3, retirer: { host: '10.1.2.59', modele: /k2/i } },
  { depuis: 3, corriger: { host: '10.1.3.24', siKind: 'moonraker',
      name: ['H2S', 'H2S 1'], model: 'Bambu Lab H2S',
      printer: { kind: 'bambu', serial: '0938BJ620800510', famille: 'h2s' } } },
  /* Version 4 : six machines, et des noms d'alphabet radio. On renomme par
     l'adresse, quel que soit le nom d'avant (P1S, P1C, H2S 1…) : c'est
     l'adresse qui dit quelle machine c'est, le relais fait pareil. */
  { depuis: 4, renommer: { host: '10.1.3.10', name: 'Alpha' } },
  { depuis: 4, renommer: { host: '10.1.3.11', name: 'Bravo' } },
  { depuis: 4, renommer: { host: '10.1.3.24', name: 'Charlie' } },
  { depuis: 4, renommer: { host: '10.1.3.25', name: 'Delta' } },
  { depuis: 4, renommer: { host: '10.1.3.29', name: 'Echo' } },
  { depuis: 4, renommer: { host: '10.1.3.30', name: 'Foxtrot' } }
];

/* À incrémenter en ajoutant une machine ci-dessus, avec le même numéro sur
   son `depuis`.

   Le parc n'était posé qu'une fois, à la première ouverture : une machine
   ajoutée ici n'arrivait jamais sur un téléphone déjà installé, et il
   fallait la ressaisir à la main. Maintenant un numéro plus grand
   déclenche un passage de plus — mais seulement pour les entrées apparues
   depuis, jamais pour tout le parc. Repasser tout le parc ressusciterait
   une machine supprimée exprès, ce qui est pire que de la ressaisir. */
const PARC_VERSION = 4;

/* Posé une seule fois. Complète les machines déjà créées plutôt que
   d'en ajouter en double, et ne touche jamais à un code déjà saisi. */
function seedParc() {
  const premier = !DB.settings.parcSeeded;
  /* une installation d'avant ce mécanisme a vu la version 1 */
  const dejaVu = premier ? 0 : (DB.settings.parcVersion || 1);
  if (!premier && dejaVu >= PARC_VERSION) return;
  if (premier) DB.settings.parcSeeded = Date.now();
  DB.settings.parcVersion = PARC_VERSION;

  /* Une première installation n'a rien à défaire : elle reçoit directement
     le parc juste. */
  if (!premier) appliquerChangementsParc(dejaVu);

  PARC.forEach(def => {
    /* Hors première ouverture, on n'ajoute que ce qui est apparu depuis la
       dernière fois : le reste a déjà été proposé une fois, et ce qui n'est
       plus là n'y est plus pour une raison. */
    if ((def.depuis || 1) <= dejaVu) return;
    const existing =
      DB.machines.find(m => m.printer && m.printer.host === def.printer.host) ||
      DB.machines.find(m => (m.name || '').trim().toLowerCase() === def.name.toLowerCase());

    if (existing) {
      /* Au premier semis on aligne la machine sur le parc. Aux passages
         suivants on ne touche plus à rien : une adresse corrigée à la main
         ou un code LAN saisi ne doivent pas être écrasés par l'ajout d'une
         autre machine. */
      if (!premier) {
        if (!existing.printer.famille && def.printer.famille) {
          existing.printer.famille = def.printer.famille;
        }
        return;
      }
      /* un code déjà saisi ne se perd pas — mais seulement s'il a
         encore un sens, c'est-à-dire sur une Bambu */
      const kept = (def.printer.kind === 'bambu' && existing.printer)
        ? (existing.printer.code || '') : '';
      existing.printer = Object.assign({}, def.printer);
      if (kept) existing.printer.code = kept;
      if (!existing.model) existing.model = def.model;
    } else {
      DB.machines.push({
        id: uid(), name: def.name, model: def.model,
        status: 'idle',
        timer: null, job: null,
        printer: Object.assign({}, def.printer)
      });
    }
  });

  save();
}

function appliquerChangementsParc(dejaVu) {
  PARC_CHANGEMENTS.forEach(ch => {
    if (ch.depuis <= dejaVu) return;
    if (ch.retirer) {
      const r = ch.retirer;
      /* Par l'adresse, et seulement si c'est bien le modèle attendu : une
         autre machine reprise sur la même adresse ne doit pas disparaître. */
      DB.machines
        .filter(m => m.printer && m.printer.host === r.host &&
                     r.modele.test((m.model || '') + ' ' + (m.name || '')))
        .forEach(retirerMachine);
    }
    if (ch.renommer) {
      const r = ch.renommer;
      DB.machines
        .filter(m => m.printer && m.printer.host === r.host)
        .forEach(m => { m.name = r.name; });
    }
    if (ch.corriger) {
      const c = ch.corriger;
      const m = DB.machines.find(x => x.printer && x.printer.host === c.host);
      /* Si la fiche a déjà été corrigée à la main, on n'y touche plus. */
      if (!m || m.printer.kind !== c.siKind) return;
      Object.assign(m.printer, c.printer);
      delete m.printer.port;
      if (!m.model || /creality/i.test(m.model)) m.model = c.model;
      if (m.name === c.name[0]) m.name = c.name[1];
    }
  });
}

/* Retirer une machine du parc, et ce qui ne vivait que par elle.

   Ses emplacements d'AMS surtout : ils restaient comptés dans le stock
   « chargé » alors que la machine n'existait plus, et le stock annonçait
   des kilos qui n'étaient nulle part. */
function retirerMachine(m) {
  if (!m) return;
  if (typeof Native !== 'undefined' && Native.cancelTimer) Native.cancelTimer(m.id);
  const prefixe = String(m.id) + ':';
  Object.keys(DB.ams || {}).forEach(cle => {
    if (cle.indexOf(prefixe) === 0) delete DB.ams[cle];
  });
  DB.settings.consoAAttribuer = (DB.settings.consoAAttribuer || [])
    .filter(x => x.machineId !== m.id);
  Object.values(DB.bobines || {}).forEach(b => {
    if (b.machineId === m.id) { delete b.machineId; delete b.slot; }
  });
  if (DB.settings.inventaireBobines) delete DB.settings.inventaireBobines[m.id];
  DB.machines = DB.machines.filter(x => x.id !== m.id);
}

/* ---------- helpers modèle ---------- */

function machineById(id) { return DB.machines.find(m => m.id === id) || null; }
function spoolById(id) { return DB.spools.find(s => s.id === id) || null; }
function orderById(id) { return DB.orders.find(o => o.id === id) || null; }

function activeSpools() { return DB.spools.filter(s => !s.archived); }

/* Une entrée de stock = une référence de filament, pas une bobine physique :
   - sealed : le nombre de bobines encore sous vide
   - open   : ce qui reste, en grammes, sur celle qui est entamée
   C'est ce qui permet d'enregistrer « 10 kg de noir » d'un coup. */

/* ============================================================
   Les bobines que les machines détectent
   ============================================================

   Une machine dit ce qu'elle a dans son AMS : type, couleur, emplacement.
   Ce qu'elle ne dit pas, c'est combien il en reste — aucune ne pèse ses
   bobines. C'est donc nous qui le tenons, emplacement par emplacement.

   La clé est « machine:emplacement ». Pas la machine seule : il y a quatre
   bobines par AMS et elles se vident chacune à son rythme. Pas la
   référence du stock non plus : deux emplacements peuvent porter le même
   noir et n'avoir rien à voir.

   Une machine qui ne rapporte aucun AMS a un seul emplacement, noté « — ».

   `restant` absent veut dire « on ne sait pas » : ni zéro, ni un kilo. La
   nuance compte, parce qu'afficher « 0 g » sur une bobine pleine ferait
   racheter pour rien, et retirer des grammes d'un niveau inventé ferait
   dériver le stock pour de bon. */

const SLOT_SEUL = '—';

function cleAms(machineId, slot) {
  return String(machineId || '') + ':' + String(slot === undefined || slot === null || slot === ''
                                                ? SLOT_SEUL : slot);
}

function amsFiche(machineId, slot) {
  return (DB.ams || {})[cleAms(machineId, slot)] || null;
}

/* Les grammes restants sur cet emplacement, ou null s'il ne l'a jamais dit. */
function niveauAms(machineId, slot) {
  const f = amsFiche(machineId, slot);
  return f && typeof f.restant === 'number' ? Math.max(0, f.restant) : null;
}

function tailleAms(machineId, slot) {
  const f = amsFiche(machineId, slot);
  if (f && f.taille) return f.taille;
  const sp = spoolById(f && f.refId);
  return (sp && sp.spoolSize) || 1000;
}

/* Poser un niveau, ou l'effacer avec null. */
function poserAms(machineId, slot, grammes, refId) {
  DB.ams = DB.ams || {};
  const cle = cleAms(machineId, slot);
  const f = DB.ams[cle] || {};
  if (grammes === null) delete f.restant;
  else f.restant = Math.max(0, Math.round(grammes));
  if (refId !== undefined) {
    if (refId) f.refId = refId;
    else delete f.refId;
  }
  f.at = Date.now();
  DB.ams[cle] = f;
  save();
  return f;
}

/* « Celle-là est neuve. » Elle repart à son poids nominal, et si on sait de
   quelle référence il s'agit, une bobine neuve sort de la réserve puisqu'elle
   est allée dans la machine. */
function amsNeuve(machineId, slot, refId) {
  const sp = spoolById(refId || (amsFiche(machineId, slot) || {}).refId);
  const taille = (sp && sp.spoolSize) || 1000;
  const prise = sp && (sp.sealed || 0) > 0;
  if (prise) sp.sealed = Math.max(0, (sp.sealed || 0) - 1);
  poserAms(machineId, slot, taille, sp ? sp.id : undefined);
  return { grammes: taille, prise: !!prise, ref: sp };
}

/* Retirer des grammes d'un emplacement. Renvoie ce qui manquait, s'il a
   fallu s'arrêter à zéro. */
function retirerAms(machineId, slot, grammes) {
  const avant = niveauAms(machineId, slot);
  if (avant === null) return null;        // niveau inconnu : on n'invente pas
  const pris = Math.min(avant, Math.max(0, grammes));
  poserAms(machineId, slot, avant - pris);
  return { pris: pris, manque: Math.max(0, grammes - pris) };
}

/* Une référence qu'on supprime ne doit pas rester accrochée à des
   emplacements : le niveau reste, la référence s'efface. */
function oublierRefAms(refId) {
  Object.keys(DB.ams || {}).forEach(cle => {
    if (DB.ams[cle].refId === refId) delete DB.ams[cle].refId;
  });
}

/* La référence du stock qu'une machine porte, d'après ses emplacements.
   Pour l'affichage et les libellés : s'il y en a plusieurs, la première
   suffit, l'écran détaille emplacement par emplacement juste en dessous. */
function refMachine(m) {
  if (!m) return null;
  const e = amsConnusDe(m.id).find(x => x.fiche.refId);
  if (e) return spoolById(e.fiche.refId);
  const seul = amsFiche(m.id, SLOT_SEUL);
  return spoolById(seul && seul.refId);
}

/* Tous les emplacements d'une machine dont on connaît le niveau. */
function amsConnusDe(machineId) {
  const out = [];
  Object.keys(DB.ams || {}).forEach(cle => {
    const i = cle.lastIndexOf(':');
    if (i < 0 || cle.slice(0, i) !== String(machineId)) return;
    if (typeof DB.ams[cle].restant !== 'number') return;
    out.push({ slot: cle.slice(i + 1), fiche: DB.ams[cle] });
  });
  return out;
}

/* ============================================================
   Les bobines Bambu, suivies par leur puce
   ============================================================

   Une bobine Bambu porte une puce RFID que l'AMS lit : un identifiant propre
   à la bobine physique, et un niveau qu'il estime. Ça change tout pour le
   stock. Nathan saisit ce qu'il achète ; dès qu'une bobine jamais vue entre
   dans un AMS, c'est qu'elle sort de la réserve, et on la décompte. Et comme
   l'identifiant la suit, une bobine déplacée d'une machine à l'autre reste
   la même : elle ne sort pas deux fois du stock, et son niveau la suit.

   Deux garde-fous :
   - la première fois qu'on lit une machine, ce qu'elle porte déjà est
     inventorié sans rien décompter : ces bobines-là sont sorties du stock
     bien avant ce mécanisme ;
   - si on ne sait pas à quelle référence du stock rattacher une bobine
     neuve, on ne devine pas : elle attend dans « À rattacher ».

   Une bobine sans puce (une Sunlu) n'a pas d'identifiant et reste gérée
   comme avant, à la main. */

function cleLienBambu(t) {
  return String(t.idx || t.produit || t.type || '') + '|' +
         String(t.color || '').toLowerCase();
}

function distanceCouleur(a, b) {
  const v = h => {
    const x = String(h || '').replace('#', '');
    if (x.length < 6) return null;
    return [0, 2, 4].map(i => parseInt(x.substr(i, 2), 16));
  };
  const p = v(a), q = v(b);
  if (!p || !q) return 999;
  return Math.sqrt(p.reduce((t, c, i) => t + (c - q[i]) * (c - q[i]), 0));
}

/* La référence du stock d'où sort cette bobine, ou null si on ne sait pas.
   Un lien déjà fait par Nathan l'emporte. Sinon, même matière, une bobine
   en réserve, et une couleur nettement plus proche que les autres. */
function refPourBobine(t) {
  const liens = DB.settings.liensBambu || {};
  const lie = spoolById(liens[cleLienBambu(t)]);
  if (lie && !lie.archived) return lie;
  const mat = String(t.type || '').toUpperCase();
  const cands = activeSpools()
    .filter(sp => (sp.sealed || 0) > 0 && String(sp.material || '').toUpperCase() === mat)
    .map(sp => ({ sp: sp, d: distanceCouleur(sp.colorHex, t.color) }))
    .sort((x, y) => x.d - y.d);
  if (!cands.length || cands[0].d > 80) return null;
  if (cands.length > 1 && cands[1].d - cands[0].d < 30) return null;
  return cands[0].sp;
}

function grammesBobine(b) {
  return (typeof b.remain === 'number' && b.poids)
    ? Math.round(b.remain * b.poids / 100) : null;
}

/* Appelé après chaque relève. Renvoie les événements du passage, pour les
   tests et les messages. */
function suivreBobines() {
  DB.bobines = DB.bobines || {};
  DB.settings.inventaireBobines = DB.settings.inventaireBobines || {};
  const evts = [];
  let change = false;

  DB.machines.forEach(m => {
    const st = PSTATES[m.id];
    if (!st || !st.ok || st.stale || !Array.isArray(st.ams)) return;
    const premiere = !DB.settings.inventaireBobines[m.id];

    st.ams.forEach(t => {
      if (!t || !t.uuid) return;
      let b = DB.bobines[t.uuid];
      if (!b) {
        b = { uuid: t.uuid, entreeA: Date.now() };
        DB.bobines[t.uuid] = b;
        change = true;
        if (premiere) {
          b.origine = 'inventaire';
        } else {
          const ref = refPourBobine(t);
          if (ref) {
            ref.sealed = Math.max(0, (ref.sealed || 0) - 1);
            b.refId = ref.id;
            b.origine = 'stock';
            evts.push({ quoi: 'sortie', uuid: t.uuid, refId: ref.id, machine: m.name });
          } else {
            b.origine = 'a_rattacher';
            evts.push({ quoi: 'a_rattacher', uuid: t.uuid, machine: m.name });
          }
        }
      }
      if (b.machineId && (b.machineId !== m.id || String(b.slot) !== String(t.slot))) {
        evts.push({ quoi: 'deplacee', uuid: t.uuid, de: b.machineId, vers: m.id });
      }
      const avant = JSON.stringify(b);
      Object.assign(b, {
        machineId: m.id, slot: String(t.slot), type: t.type, color: t.color,
        produit: t.produit || b.produit, idx: t.idx || b.idx,
        poids: t.poids || b.poids, vueA: b.vueA
      });
      if (typeof t.remain === 'number') b.remain = t.remain;
      if (b.remain === 0 && !b.finie) {
        b.finie = Date.now();
        evts.push({ quoi: 'finie', uuid: t.uuid, machine: m.name });
      }
      if (JSON.stringify(b) !== avant) change = true;

      /* L'emplacement affiche ce que dit la puce : c'est une mesure, nos
         déductions à chaque impression n'étaient qu'une estimation. */
      const g = grammesBobine(b);
      const f = amsFiche(m.id, t.slot) || {};
      if ((g !== null && f.restant !== g) || f.uuid !== t.uuid ||
          (b.refId && f.refId !== b.refId)) {
        DB.ams = DB.ams || {};
        const nf = Object.assign({}, f, { uuid: t.uuid, at: Date.now() });
        if (g !== null) nf.restant = g;
        if (b.refId) nf.refId = b.refId;
        if (b.poids) nf.taille = b.poids;
        DB.ams[cleAms(m.id, t.slot)] = nf;
        change = true;
      }
    });

    if (premiere) { DB.settings.inventaireBobines[m.id] = Date.now(); change = true; }
  });

  /* une bobine qui a quitté son emplacement ne doit plus y laisser son niveau */
  Object.keys(DB.ams || {}).forEach(cle => {
    const f = DB.ams[cle];
    const b = f.uuid && DB.bobines[f.uuid];
    if (b && cleAms(b.machineId, b.slot) !== cle) { delete DB.ams[cle]; change = true; }
  });

  if (change) save();
  evts.forEach(e => {
    if (typeof toast !== 'function') return;
    const ref = spoolById(e.refId);
    if (e.quoi === 'sortie' && ref) {
      toast(spoolLabel(ref) + ' sortie du stock (' + (ref.sealed || 0) + ' en réserve)', 'ok');
    } else if (e.quoi === 'a_rattacher') {
      toast('Nouvelle bobine sur ' + e.machine + ' : à rattacher au stock');
    }
  });
  return evts;
}

function bobinesARattacher() {
  return Object.values(DB.bobines || {}).filter(b => b.origine === 'a_rattacher');
}

/* Nathan dit de quelle référence vient la bobine. La réserve se décompte, et
   le lien est retenu : la prochaine bobine du même produit et de la même
   couleur se rattachera seule. */
function rattacherBobine(uuid, refId) {
  const b = (DB.bobines || {})[uuid];
  const ref = spoolById(refId);
  if (!b || !ref) return false;
  ref.sealed = Math.max(0, (ref.sealed || 0) - 1);
  b.refId = ref.id;
  b.origine = 'stock';
  DB.settings.liensBambu = DB.settings.liensBambu || {};
  DB.settings.liensBambu[cleLienBambu(b)] = ref.id;
  const f = amsFiche(b.machineId, b.slot);
  if (f) f.refId = ref.id;
  save();
  return true;
}

/* « Elle ne vient pas du stock » : offerte, entamée ailleurs. On la suit
   quand même, sans rien décompter. */
function bobineHorsStock(uuid) {
  const b = (DB.bobines || {})[uuid];
  if (!b) return;
  b.origine = 'hors_stock';
  save();
}

/* Ce que les machines portent d'une référence donnée : le stock doit le
   montrer, sinon il annonce un placard vide alors qu'il y a quatre kilos
   dans les AMS. */
function totalChargeDe(refId) {
  if (!refId) return 0;
  return Object.keys(DB.ams || {}).reduce((t, cle) => {
    const f = DB.ams[cle];
    return t + (f.refId === refId && typeof f.restant === 'number'
                ? Math.max(0, f.restant) : 0);
  }, 0);
}


/* La réserve seule : ce qui dort dans le placard. */
function spoolTotal(s) {
  return Math.max(0, s.sealed || 0) * (s.spoolSize || 1000) + Math.max(0, s.open || 0);
}

/* Tout ce qu'on a de cette référence, machines comprises. C'est ce chiffre
   qui répond à « est-ce que j'en ai assez ? » et à « faut-il en racheter ? » :
   quatre cents grammes sur un plateau sont quatre cents grammes qu'on a. */
function spoolAvecMachines(s) {
  return s ? spoolTotal(s) + totalChargeDe(s.id) : 0;
}

function spoolCount(s) {
  return (s.sealed || 0) + ((s.open || 0) > 0 ? 1 : 0);
}

/* niveau de la bobine entamée : on raisonne en paliers, pas au gramme près */
function spoolLevel(s) {
  const size = s.spoolSize || 1000;
  const open = s.open || 0;
  const sealed = s.sealed || 0;

  if (spoolAvecMachines(s) <= 0) return { key: 'empty', label: 'Vide', cls: 'bad', pct: 0 };
  if (open <= 0) return { key: 'sealed', label: 'Neuve', cls: 'ok', pct: 100 };

  const pct = (open / size) * 100;
  /* avec des bobines d'avance, une fin de bobine n'a rien d'alarmant */
  const soft = sealed > 0;
  if (pct < DB.settings.lowThreshold)
    return { key: 'low', label: 'Bientôt vide', cls: soft ? 'warn' : 'bad', pct };
  if (pct < 40) return { key: 'quarter', label: 'Faible', cls: soft ? 'ok' : 'warn', pct };
  if (pct < 75) return { key: 'half', label: 'Entamée', cls: 'ok', pct };
  return { key: 'full', label: 'Pleine', cls: 'ok', pct };
}

/* à racheter : plus de bobine d'avance et l'entamée touche à sa fin */
/* « À racheter » quand il ne reste plus de bobine neuve en réserve et que
   tout ce qui traîne, entamé en placard comme chargé sur les machines,
   descend sous le seuil. Sans les machines, l'alerte partait alors qu'il y
   avait quatre kilos sur les plateaux. */
function needsRestock(s) {
  return (s.sealed || 0) === 0 &&
         (s.open || 0) + totalChargeDe(s.id)
           < (s.spoolSize || 1000) * (DB.settings.lowThreshold / 100);
}

/* ouvre une bobine neuve si besoin, puis retire les grammes demandés.
   Renvoie ce qu'on n'a pas pu couvrir et le nombre de bobines ouvertes. */
function consumeSpool(s, grams) {
  const size = s.spoolSize || 1000;
  let left = grams, opened = 0;

  while (left > 0) {
    if ((s.open || 0) <= 0) {
      if ((s.sealed || 0) <= 0) break;
      s.sealed--;
      s.open = size;
      opened++;
    }
    const take = Math.min(s.open, left);
    s.open -= take;
    left -= take;
  }
  if (s.open < 0) s.open = 0;
  return { missing: left, opened: opened };
}

function spoolLabel(s) {
  if (!s) return 'Aucun filament';
  return [s.brand, s.material, s.color].filter(Boolean).join(' · ');
}

function colorHexOf(name) {
  const c = COLORS.find(c => c.n.toLowerCase() === String(name || '').toLowerCase());
  return c ? c.h : '#8a8f96';
}

/* stock disponible pour un couple matière + couleur (en g, approximatif) */
function stockFor(material, color) {
  return activeSpools()
    .filter(s => s.material === material && (!color || s.color === color))
    .reduce((t, s) => t + spoolAvecMachines(s), 0);
}

/* mémorisation du poids d'une commande : même contenu = même poids.
   La signature, c'est la liste des pièces et de leurs quantités. */
function orderSignature(o) {
  return (o.lines || [])
    .map(l => (l.title || '') + '||' + (l.variant || '') + '×' + (l.qty || 1))
    .sort().join('##');
}

function rememberedOrderWeight(o) {
  const w = DB.weights['cmd:' + orderSignature(o)];
  if (typeof w === 'number') return w;
  /* ancien mémo, par pièce : on additionne s'il couvre toutes les pièces */
  const lines = o.lines || [];
  if (!lines.length) return null;
  let t = 0;
  for (const l of lines) {
    const x = rememberedWeight(l);
    if (x == null) return null;
    t += x * (l.qty || 1);
  }
  return t;
}

function rememberOrderWeight(o) {
  if (o.grams > 0 && (o.lines || []).length) DB.weights['cmd:' + orderSignature(o)] = o.grams;
}

/* ce qui reste à imprimer d'une commande, en grammes */
/* Le poids de référence d'une commande : celui que le relais a lu dans les
   fichiers tranchés s'il le connaît, sinon celui saisi à la main. Le
   calcul est exact et ne dépend plus d'une estimation de tête. */
function orderGrams(o) {
  return poidsBiblio(o) || (o.grams || 0);
}

function orderRemaining(o) {
  if (o.status === 'done' || o.status === 'shipped') return 0;
  return Math.max(0, orderGrams(o) - (o.used || 0));
}

/* clé de mémorisation des poids : produit + variante */
function weightKey(line) {
  return (line.title || '') + '||' + (line.variant || '');
}

function rememberedWeight(line) {
  const w = DB.weights[weightKey(line)];
  return typeof w === 'number' ? w : null;
}

function rememberWeight(line, grams) {
  if (grams > 0) { DB.weights[weightKey(line)] = grams; }
}

/* besoins matière d'une commande, regroupés par matière + couleur */
function orderNeeds(order) {
  const g = orderRemaining(order);
  if (!g) return [];
  return [{ material: order.material || '?', color: order.color || '', grams: g }];
}

/* verdict stock d'une commande */
function orderStockVerdict(order) {
  const needs = orderNeeds(order);
  if (!needs.length) return { cls: '', label: 'Poids à saisir', short: 'Poids ?' };
  let worst = 'ok', missing = 0;
  needs.forEach(n => {
    const have = stockFor(n.material, n.color);
    if (have < n.grams) { worst = 'bad'; missing += n.grams - have; }
    else if (have < n.grams * 1.25 && worst !== 'bad') { worst = 'warn'; }
  });
  if (worst === 'bad') return { cls: 'bad', label: 'Manque ~' + fmtG(missing), short: 'Manque ' + fmtG(missing) };
  if (worst === 'warn') return { cls: 'warn', label: 'Stock juste', short: 'Juste' };
  return { cls: 'ok', label: 'Stock OK', short: 'OK' };
}

/* besoins de TOUTES les commandes à produire */
function globalNeeds() {
  const map = {};
  DB.orders.forEach(o => {
    if (o.status === 'done' || o.status === 'shipped') return;
    orderNeeds(o).forEach(n => {
      const k = n.material + '|' + n.color;
      if (!map[k]) map[k] = { material: n.material, color: n.color, grams: 0 };
      map[k].grams += n.grams;
    });
  });
  return Object.values(map).sort((a, b) => b.grams - a.grams);
}

/* ---------- formats ---------- */

function fmtG(g) {
  g = Math.round(g);
  if (g >= 1000) {
    const kg = g / 1000;
    return (kg >= 10 ? kg.toFixed(1) : kg.toFixed(2))
      .replace(/\.?0+$/, '')
      .replace('.', ',') + ' kg';
  }
  return g + ' g';
}

function fmtDur(ms) {
  if (ms < 0) ms = 0;
  const t = Math.floor(ms / 1000);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  if (h > 0) return h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  return m + ':' + String(s).padStart(2, '0');
}

function fmtDurShort(ms) {
  const t = Math.floor(ms / 60000);
  const h = Math.floor(t / 60), m = t % 60;
  if (h > 0) return h + ' h ' + (m ? String(m).padStart(2, '0') : '00');
  return m + ' min';
}

function fmtClock(ts) {
  const d = new Date(ts);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function fmtDate(ts) {
  const d = new Date(ts);
  return d.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' });
}

function fmtDayClock(ts) {
  const d = new Date(ts), now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const tomorrow = new Date(now.getTime() + 86400000).toDateString() === d.toDateString();
  if (sameDay) return fmtClock(ts);
  if (tomorrow) return 'demain ' + fmtClock(ts);
  return fmtDate(ts) + ' ' + fmtClock(ts);
}

/* détecte la matière dans un titre de variante Shopify
   ex. "Covert / Without Visor / PLA" · "DC-15s / PETG / Yes" */
function materialFromVariant(variantTitle) {
  const parts = String(variantTitle || '').split('/').map(p => p.trim());
  for (const p of parts) {
    const up = p.toUpperCase().replace(/\s+/g, '');
    const hit = MATERIALS.find(m => m !== 'Autre' && m.replace('-', '') === up.replace('-', ''));
    if (hit) return hit;
  }
  return '';
}
