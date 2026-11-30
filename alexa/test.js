/* Ce que dit le skill, sur un relevé fabriqué. node test.js */
const zlib = require('zlib');
const S = require('./lambda/index.js').interne;

let rates = 0, faits = 0;
function dire(ok, quoi, eu) {
  faits++;
  if (ok) console.log('  ok   ' + quoi);
  else { rates++; console.log('  RATE ' + quoi + (eu ? '\n         « ' + eu + ' »' : '')); }
}
const contient = (t, bout, quoi) => dire(t.indexOf(bout) >= 0, quoi, t);

// lundi 30 novembre 2026, 15 h 00 à Lyon (14 h 00 UTC)
const MAINTENANT = Date.UTC(2026, 10, 30, 14, 0, 0);
const M = (nom, extra) => Object.assign({ ok: true, kind: 'bambu', nom: nom, at: MAINTENANT,
                                          state: 'idle', remaining: 0, percent: 0, file: '' }, extra);
const releve = {
  v: 1, at: MAINTENANT,
  machines: {
    a: M('P1S 1', { state: 'printing', remaining: 42, percent: 81, file: 'Mandalorian_casque_v3.gcode.3mf' }),
    b: M('P1S 2'),
    c: M('H2S 1', { state: 'printing', remaining: 190, percent: 12, file: 'plastron.3mf' }),
    d: M('H2S 2', { state: 'printing', remaining: 600, percent: 3 }),
    e: M('H2S 3', { ok: false, error: 'injoignable' }),
    f: M('H2S 4', { state: 'failed', erreur: 'buse bouchée' })
  }
};
const ligne = c => JSON.stringify({ event: 'message', message: JSON.stringify(c) });

console.log('\n--- lire ce que ntfy renvoie ---');
const vieux = Object.assign({}, releve, { at: MAINTENANT - 999999, machines: {} });
dire(S.releveDepuis([ligne(vieux), ligne(releve), '{"event":"keepalive"}'].join('\n')).machines.a,
     'le dernier relevé est retenu, les autres lignes ignorées');
const z = { v: 1, at: MAINTENANT, z: zlib.deflateSync(Buffer.from(JSON.stringify(releve))).toString('base64') };
dire(S.releveDepuis(ligne(z)).machines.f.erreur === 'buse bouchée', 'un relevé compressé se relit');
dire(S.releveDepuis('pas du json\n') === null, 'rien de lisible, pas de relevé inventé');

console.log('\n--- toutes les machines ---');
const t = S.repondre('EtatToutesIntent', releve, '', MAINTENANT);
contient(t, '3 machines impriment', 'le compte de celles qui tournent');
contient(t, 'P1S 1 finit dans 42 minutes, à 15 heures 42', 'durée et heure de fin');
contient(t, 'P1S 2 est libre', 'une machine libre');
contient(t, 'H2S 3 ne répond pas', 'une machine injoignable');
contient(t, 'H2S 4 est en échec', 'une machine en échec');
dire(t.indexOf('H2S 1') < t.indexOf('H2S 2') && t.indexOf('H2S 4') < t.indexOf('P1S 1'),
     'dans l\'ordre de leur nom, toujours le même', t);

console.log('\n--- la prochaine, et la dernière ---');
contient(S.repondre('ProchaineFinIntent', releve, '', MAINTENANT),
         'La prochaine à finir, c\'est P1S 1, dans 42 minutes, à 15 heures 42', 'la prochaine');
contient(S.repondre('ToutFiniIntent', releve, '', MAINTENANT),
         'Tout sera fini demain à 1 heure, avec H2S 2 en dernier', 'la dernière, passé minuit');
const tard = Object.assign({}, releve, { machines: { d: M('H2S 2', { state: 'printing', remaining: 600, at: MAINTENANT + 8 * 3600000 }) } });
contient(S.repondre('ToutFiniIntent', tard, '', MAINTENANT + 8 * 3600000), 'demain à',
         'une fin le lendemain le dit');

console.log('\n--- une machine précise ---');
contient(S.repondre('EtatMachineIntent', releve, 'H2S 1', MAINTENANT),
         'H2S 1 finit dans 3 heures 10, à 18 heures 10. Elle imprime plastron, à 12 pour cent',
         'état détaillé');
contient(S.repondre('EtatMachineIntent', releve, 'h deux s un', MAINTENANT), 'H2S 1',
         'dit en toutes lettres');
contient(S.repondre('FinMachineIntent', releve, 'la p1s 1', MAINTENANT),
         'P1S 1 finit dans 42 minutes', 'avec « la » devant');
contient(S.repondre('EtatMachineIntent', releve, 'H2S 4', MAINTENANT), 'buse bouchée',
         'l\'erreur d\'une machine en échec est dite');
const deux = S.repondre('EtatMachineIntent', releve, 'p1s', MAINTENANT);
dire(deux.indexOf('P1S 1') >= 0 && deux.indexOf('P1S 2') >= 0, '« la P1S » quand il y en a deux : les deux', deux);
contient(S.repondre('EtatMachineIntent', releve, 'K2 Plus', MAINTENANT),
         'Je ne connais pas de machine', 'une machine inconnue est dite comme telle');

console.log('\n--- les problèmes ---');
const p = S.repondre('ProblemeIntent', releve, '', MAINTENANT);
dire(p.indexOf('H2S 3') >= 0 && p.indexOf('H2S 4') >= 0 && p.indexOf('P1S 1') < 0,
     'seules les machines en souci', p);
const sain = { at: MAINTENANT, machines: { a: M('P1S 1') } };
contient(S.repondre('ProblemeIntent', sain, '', MAINTENANT), 'Aucun problème', 'rien à signaler');

console.log('\n--- l\'honnêteté ---');
const ancien = Object.assign({}, releve, { at: MAINTENANT - 45 * 60000 });
contient(S.repondre('ProchaineFinIntent', ancien, '', MAINTENANT),
         'D\'après le dernier relevé, qui date de 45 minutes', 'un relevé ancien le dit');
contient(S.repondre('ProchaineFinIntent', null, '', MAINTENANT), 'aucun relevé',
         'pas de relevé : on ne répond pas au hasard');
const date = { at: MAINTENANT, machines: { a: M('P1S 1', { state: 'printing', remaining: 30, stale: true }) } };
contient(S.repondre('ProchaineFinIntent', date, '', MAINTENANT), 'Aucune machine n\'imprime',
         'une lecture datée ne donne pas d\'heure de fin');
contient(S.repondre('EtatMachineIntent', date, 'P1S 1', MAINTENANT), 'pas été lue récemment',
         'et elle le dit');

console.log('\n--- la langue ---');
dire(S.direHeure(Date.UTC(2026, 10, 30, 23, 52), MAINTENANT) === 'demain à minuit 52',
     'minuit passé se dit « minuit 52 »', S.direHeure(Date.UTC(2026, 10, 30, 23, 52), MAINTENANT));
dire(S.direHeure(Date.UTC(2026, 10, 30, 11, 5), MAINTENANT) === 'à midi 05', 'et midi aussi',
     S.direHeure(Date.UTC(2026, 10, 30, 11, 5), MAINTENANT));
dire(S.direDuree(60) === '1 heure' && S.direDuree(61) === '1 heure 1' && S.direDuree(1) === '1 minute',
     'singuliers et pluriels');
dire(S.direFichier('Bob/Armure_Halo-casque.v2.gcode.3mf') === 'Armure Halo casque v2', 'un nom de fichier se dit',
     S.direFichier('Bob/Armure_Halo-casque.v2.gcode.3mf'));

console.log('\n--- la session ---');
dire(!S.garderOuvert({ requestEnvelope: { session: { new: true } } }),
     'une question d\'une traite ferme la session');
dire(S.garderOuvert({ requestEnvelope: { session: { new: false } } }),
     'après « ouvre mon atelier », elle reste ouverte');
dire(!S.garderOuvert({ requestEnvelope: {} }), 'sans session (routine), elle se ferme');

console.log('\n' + (rates ? rates + ' raté(s) sur ' + faits : 'Tout est passé (' + faits + ' vérifications).'));
process.exit(rates ? 1 : 0);
