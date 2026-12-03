/* Atelier NMT — le skill Alexa.

   Alexa ne parle à aucune machine, ni au serveur directement : elle lit le
   dernier relevé que le relais publie sur ntfy, le même que lit l'app hors
   de l'atelier. Donc rien à ouvrir sur ton réseau, et rien d'exposé.

   La seule chose à régler est SUJET : le nom du canal ntfy, celui du champ
   « sujet » de relais.json. Il ne figure pas dans ce dépôt, qui est public.
   Tu le saisis toi-même dans la console Amazon, et nulle part ailleurs. */

const SUJET = 'REMPLACER_PAR_LE_SUJET_NTFY';

const https = require('https');
const zlib = require('zlib');

/* ---------- lire le relevé ---------- */

function telecharger(url) {
  return new Promise((ok, ko) => {
    const req = https.get(url, { timeout: 6000 }, res => {
      let corps = '';
      res.setEncoding('utf8');
      res.on('data', d => { corps += d; });
      res.on('end', () => ok(corps));
    });
    req.on('timeout', () => req.destroy(new Error('délai dépassé')));
    req.on('error', ko);
  });
}

/* Un relevé trop gros pour ntfy arrive compressé dans le champ « z ». */
function deballer(charge) {
  if (!charge || !charge.z) return charge;
  try {
    return JSON.parse(zlib.inflateSync(Buffer.from(charge.z, 'base64')).toString('utf8'));
  } catch (e) {
    return null;
  }
}

/* ntfy renvoie un message par ligne, du plus ancien au plus récent : on
   garde le dernier qui porte bien un relevé de machines. */
function releveDepuis(corps) {
  let dernier = null;
  String(corps || '').split('\n').forEach(ligne => {
    ligne = ligne.trim();
    if (!ligne) return;
    try {
      const l = JSON.parse(ligne);
      if (l.event !== 'message') return;
      const c = deballer(JSON.parse(l.message || '{}'));
      if (c && c.machines) dernier = c;
    } catch (e) { /* une ligne illisible ne gâche pas les autres */ }
  });
  return dernier;
}

async function dernierReleve() {
  if (!SUJET || SUJET.indexOf('REMPLACER') === 0) return { erreur: 'sujet' };
  const url = 'https://ntfy.sh/' + encodeURIComponent(SUJET) + '/json?poll=1&since=3h';
  try {
    return { releve: releveDepuis(await telecharger(url)) };
  } catch (e) {
    return { erreur: 'reseau' };
  }
}

/* ---------- les dire ---------- */

const HEURE = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris', hour: 'numeric', minute: 'numeric', hour12: false
});
const JOUR = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', day: 'numeric' });

function direHeure(ms, maintenant) {
  const [h, m] = HEURE.format(new Date(ms)).split(':').map(Number);
  let t;
  const mm = m ? ' ' + String(m).padStart(2, '0') : '';
  if (h === 0) t = 'minuit' + mm;
  else if (h === 12) t = 'midi' + mm;
  else t = h + (h > 1 ? ' heures' : ' heure') + mm;
  const demain = JOUR.format(new Date(ms)) !== JOUR.format(new Date(maintenant));
  return (demain ? 'demain à ' : 'à ') + t;
}

function direDuree(min) {
  if (min < 1) return 'moins d\'une minute';
  if (min < 60) return min + (min > 1 ? ' minutes' : ' minute');
  const h = Math.floor(min / 60), m = min % 60;
  return h + (h > 1 ? ' heures' : ' heure') + (m ? ' ' + m : '');
}

/* « Mandalorian_casque_v3_plaque2.gcode.3mf » se dit « Mandalorian casque v3 plaque2 ». */
function direFichier(f) {
  const nu = String(f || '').split('/').pop()
    .replace(/\.gcode\.3mf$|\.3mf$|\.gcode$/i, '')
    .replace(/[_\-.]+/g, ' ').trim();
  return nu.split(/\s+/).slice(0, 6).join(' ');
}

/* Ce qui reste, et quand ça finit. null si la machine ne le sait pas. */
function fin(m) {
  if (typeof m.remaining !== 'number' || m.remaining < 0) return null;
  return { reste: m.remaining, a: (m.at || Date.now()) + m.remaining * 60000 };
}

function imprime(m) { return m.ok && !m.stale && m.state === 'printing'; }

function etatCourt(m, maintenant) {
  if (!m.ok) return m.nom + ' ne répond pas';
  if (m.stale) return m.nom + ' n\'a pas été lue récemment';
  const f = fin(m);
  switch (m.state) {
    case 'printing':
      return m.nom + (f ? ' finit dans ' + direDuree(f.reste) + ', ' + direHeure(f.a, maintenant)
                        : ' imprime');
    case 'paused': return m.nom + ' est en pause';
    case 'finished': return m.nom + ' a terminé';
    case 'failed': return m.nom + ' est en échec';
    case 'preparing': return m.nom + ' se prépare';
    case 'idle': return m.nom + ' est libre';
    default: return m.nom + ' est dans un état que je ne connais pas';
  }
}

function etatDetaille(m, maintenant) {
  let t = etatCourt(m, maintenant);
  if (m.ok && !m.stale && (m.state === 'printing' || m.state === 'paused')) {
    const fichier = direFichier(m.file);
    if (fichier) t += '. Elle imprime ' + fichier;
    if (typeof m.percent === 'number' && m.percent >= 0) t += ', à ' + m.percent + ' pour cent';
  }
  const err = m.erreur || (!m.ok && m.error);
  if (m.state === 'failed' && err) t += '. Elle signale : ' + err;
  return t + '.';
}

function joindre(liste) {
  if (liste.length <= 1) return liste.join('');
  return liste.slice(0, -1).join(', ') + ' et ' + liste[liste.length - 1];
}

/* Les machines dans l'ordre de leur nom : Alpha, Bravo, Charlie… */
function machines(releve) {
  return Object.values(releve.machines || {})
    .map(m => Object.assign({ nom: '?' }, m))
    .sort((a, b) => String(a.nom).localeCompare(String(b.nom), 'fr', { numeric: true }));
}

/* Une réponse vieille se dit comme telle : un moniteur qui annonce une
   heure de fin périmée comme si elle était fraîche ne vaut rien. */
function prefixeFraicheur(releve, maintenant) {
  const age = Math.round((maintenant - (releve.at || 0)) / 60000);
  if (age <= 20) return '';
  return 'D\'après le dernier relevé, qui date de ' + direDuree(age) + ' : ';
}

/* ---------- trouver une machine par son nom dit à voix haute ---------- */

const CHIFFRES = { un: '1', une: '1', deux: '2', trois: '3', quatre: '4', cinq: '5',
                   six: '6', premiere: '1', deuxieme: '2', troisieme: '3', quatrieme: '4' };

/* Les anciens noms, le temps de s'habituer : « la H2S 1 », c'est Charlie. */
const ANCIENS = { p1s1: 'alpha', p1s2: 'bravo', p1c: 'bravo', h2s1: 'charlie',
                  h2s2: 'delta', h2s3: 'echo', h2s4: 'foxtrot' };

function normaliser(t) {
  const mots = String(t || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .split(/[\s\-_.'’]+/).filter(Boolean);
  /* « la Charlie », « l'Echo » : l'article ne fait pas partie du nom */
  if (mots.length > 1 && ['la', 'le', 'l'].indexOf(mots[0]) >= 0) mots.shift();
  const n = mots.map(w => CHIFFRES[w] || w).join('')
    .replace(/pe1esse|p1esse|pun?s/g, 'p1s')
    .replace(/ache?2esse|h2esse|hdeuxs|ache2s/g, 'h2s')
    .replace(/[^a-z0-9]/g, '');
  return ANCIENS[n] || n;
}

function trouver(releve, dit) {
  const cible = normaliser(dit);
  if (!cible) return [];
  const toutes = machines(releve);
  const exactes = toutes.filter(m => normaliser(m.nom) === cible);
  if (exactes.length) return exactes;
  /* « la H2S » quand il y en a plusieurs : on les rend toutes, et on le dit */
  return toutes.filter(m => normaliser(m.nom).indexOf(cible) === 0);
}

/* ---------- les réponses ---------- */

function repondre(intention, releve, dit, maintenant) {
  maintenant = maintenant || Date.now();
  if (!releve) {
    return 'Je n\'ai aucun relevé du serveur depuis plus de trois heures. ' +
           'Il est peut-être éteint, ou sans réseau.';
  }
  const pre = prefixeFraicheur(releve, maintenant);
  const toutes = machines(releve);
  const enCours = toutes.filter(imprime)
    .map(m => ({ m: m, f: fin(m) })).filter(x => x.f)
    .sort((a, b) => a.f.a - b.f.a);

  switch (intention) {
    case 'EtatToutesIntent': {
      if (!toutes.length) return pre + 'Le serveur ne suit aucune machine.';
      const tournent = toutes.filter(imprime).length;
      const tete = tournent === 0 ? 'Aucune machine n\'imprime. '
        : tournent === 1 ? 'Une machine imprime. '
        : tournent + ' machines impriment. ';
      return pre + tete + joindre(toutes.map(m => etatCourt(m, maintenant))) + '.';
    }
    case 'ProchaineFinIntent': {
      if (!enCours.length) return pre + 'Aucune machine n\'imprime en ce moment.';
      const p = enCours[0];
      return pre + 'La prochaine à finir, c\'est ' + p.m.nom + ', dans ' +
             direDuree(p.f.reste) + ', ' + direHeure(p.f.a, maintenant) + '.';
    }
    case 'ToutFiniIntent': {
      if (!enCours.length) return pre + 'Aucune machine n\'imprime en ce moment.';
      const d = enCours[enCours.length - 1];
      if (enCours.length === 1) {
        return pre + 'Une seule machine imprime : ' + d.m.nom + ', qui finit ' +
               direHeure(d.f.a, maintenant) + '.';
      }
      return pre + 'Tout sera fini ' + direHeure(d.f.a, maintenant) + ', avec ' +
             d.m.nom + ' en dernier.';
    }
    case 'ProblemeIntent': {
      const soucis = toutes.filter(m => !m.ok || m.stale ||
                                        m.state === 'failed' || m.state === 'paused');
      if (!soucis.length) return pre + 'Aucun problème signalé.';
      return pre + joindre(soucis.map(m => etatCourt(m, maintenant))) + '.';
    }
    case 'EtatMachineIntent':
    case 'FinMachineIntent': {
      if (!dit) return 'Quelle machine ? Dis par exemple : où en est Charlie.';
      const vues = trouver(releve, dit);
      if (!vues.length) {
        return 'Je ne connais pas de machine qui s\'appelle ' + dit + '. Celles que je ' +
               'connais sont ' + joindre(toutes.map(m => m.nom)) + '.';
      }
      const dire = intention === 'FinMachineIntent' ? etatCourt : etatDetaille;
      return pre + vues.map(m => {
        const t = dire(m, maintenant);
        return /\.$/.test(t) ? t : t + '.';
      }).join(' ');
    }
    default:
      return AIDE;
  }
}

const AIDE = 'Tu peux me demander : où en sont les machines, quand finit la prochaine, ' +
             'quand tout sera fini, où en est Charlie, ou s\'il y a un problème.';

/* ---------- branchement Alexa ---------- */

let Alexa = null;
try { Alexa = require('ask-sdk-core'); } catch (e) { /* pour les tests, hors Lambda */ }

function nomDit(handlerInput) {
  const slot = (((handlerInput.requestEnvelope.request || {}).intent || {}).slots || {}).machine;
  if (!slot) return '';
  const r = (((slot.resolutions || {}).resolutionsPerAuthority || [])[0] || {});
  if (r.status && r.status.code === 'ER_SUCCESS_MATCH') return r.values[0].value.name;
  return slot.value || '';
}

const QUESTIONS = ['EtatToutesIntent', 'ProchaineFinIntent', 'ToutFiniIntent',
                   'ProblemeIntent', 'EtatMachineIntent', 'FinMachineIntent'];

const Lancement = {
  canHandle: h => Alexa.getRequestType(h.requestEnvelope) === 'LaunchRequest',
  handle: h => h.responseBuilder
    .speak('Atelier. ' + AIDE).reprompt('Que veux-tu savoir ?').getResponse()
};

const Question = {
  canHandle: h => Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest' &&
                  QUESTIONS.indexOf(Alexa.getIntentName(h.requestEnvelope)) >= 0,
  async handle(h) {
    const r = await dernierReleve();
    let texte;
    if (r.erreur === 'sujet') {
      texte = 'Le skill n\'est pas encore réglé : il manque le nom du canal ntfy dans son code.';
    } else if (r.erreur) {
      texte = 'Je n\'arrive pas à joindre ntfy en ce moment. Réessaie dans un instant.';
    } else {
      texte = repondre(Alexa.getIntentName(h.requestEnvelope), r.releve, nomDit(h));
    }
    return garderOuvert(h)
      ? h.responseBuilder.speak(texte).reprompt('Autre chose ?')
          .withShouldEndSession(false).getResponse()
      : h.responseBuilder.speak(texte).withShouldEndSession(true).getResponse();
  }
};

// « Alexa, demande à mon atelier quand finit la prochaine », ou une routine :
// la question arrive d'une traite, elle ouvre la session. On répond et on se
// tait — sinon l'Echo garde le micro ouvert sur « Autre chose ? ».
// Si on a d'abord dit « ouvre mon atelier », la session existait déjà : on
// reste là pour la question suivante.
function garderOuvert(h) {
  const session = h.requestEnvelope.session;
  return !!(session && session.new === false);
}

const Aide = {
  canHandle: h => Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest' &&
                  ['AMAZON.HelpIntent', 'AMAZON.FallbackIntent']
                    .indexOf(Alexa.getIntentName(h.requestEnvelope)) >= 0,
  handle: h => h.responseBuilder.speak(AIDE).reprompt('Que veux-tu savoir ?').getResponse()
};

const Fin = {
  canHandle: h => Alexa.getRequestType(h.requestEnvelope) === 'SessionEndedRequest' ||
                  (Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest' &&
                   ['AMAZON.StopIntent', 'AMAZON.CancelIntent', 'AMAZON.NoIntent']
                     .indexOf(Alexa.getIntentName(h.requestEnvelope)) >= 0),
  handle: h => h.responseBuilder.speak('À plus.').withShouldEndSession(true).getResponse()
};

const Erreur = {
  canHandle: () => true,
  handle: (h, e) => {
    console.log('Erreur : ' + (e && e.stack));
    return h.responseBuilder.speak('Quelque chose s\'est mal passé. Réessaie.').getResponse();
  }
};

if (Alexa) {
  exports.handler = Alexa.SkillBuilders.custom()
    .addRequestHandlers(Lancement, Question, Aide, Fin)
    .addErrorHandlers(Erreur)
    .lambda();
}

exports.interne = { releveDepuis, repondre, trouver, normaliser, direHeure, direDuree,
                    direFichier, deballer, garderOuvert };
