/* ============================================================
   historique.js — l'onglet Historique : ce que chaque machine a imprimé

   Tout vient du relais, avec la bibliothèque (BIB.histo) : un compte par
   jour et par machine, et les dernières impressions une par une. Les
   totaux sur 7 jours, 30 jours ou depuis le début se font ici, pour que
   le message publié ne change pas tout seul avec les jours.
   ============================================================ */

let HISTO_PERIODE = '30';   // '7', '30' ou 'tout'
let HISTO_MACHINE = '';     // filtre de la liste, '' = toutes

const HISTO_PERIODES = { '7': '7 jours', '30': '30 jours', tout: 'Depuis le début' };

const HISTO_ISSUES = {
  fini: { cls: 'ok', mot: 'Fini' },
  'échec': { cls: 'bad', mot: 'Échec' },
  interrompu: { cls: 'warn', mot: 'Interrompu' }
};

function histoVide() { return { n: 0, ok: 0, ko: 0, min: 0, g: 0 }; }

function histoAjouter(a, b) {
  a.n += b.n || 0; a.ok += b.ok || 0; a.ko += b.ko || 0;
  a.min += b.min || 0; a.g += b.g || 0;
}

/* « AAAA-MM-JJ » dans la période ? On compare des jours, pas des heures :
   « 7 jours » = aujourd'hui et les six jours d'avant. */
function histoDansPeriode(jour, periode, maintenant) {
  if (periode === 'tout') return true;
  const n = parseInt(periode, 10);
  const d = new Date(maintenant || Date.now());
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - (n - 1));
  const debut = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
  return jour >= debut;
}

/* {machines: {nom: compte}, total: compte} pour la période */
function histoComptes(h, periode, maintenant) {
  const machines = {};
  const total = histoVide();
  Object.keys((h && h.jours) || {}).forEach(jour => {
    if (!histoDansPeriode(jour, periode, maintenant)) return;
    const parMachine = h.jours[jour];
    Object.keys(parMachine).forEach(nom => {
      histoAjouter(machines[nom] = machines[nom] || histoVide(), parMachine[nom]);
      histoAjouter(total, parMachine[nom]);
    });
  });
  return { machines, total };
}

/* Les machines du parc d'abord, dans leur ordre ; puis celles qui ne sont
   plus là (les K2 Plus), marquées comme retirées. */
function histoOrdre(h, comptes) {
  const parc = (DB.machines || []).map(m => m.name);
  const connues = Object.keys(comptes.machines).concat(Object.keys((h && h.dernier) || {}));
  const autres = connues.filter((n, i) => parc.indexOf(n) < 0 && connues.indexOf(n) === i).sort();
  return parc.map(n => ({ nom: n, retiree: false }))
    .concat(autres.map(n => ({ nom: n, retiree: true })));
}

function histoHeures(min) {
  if (!min) return '0 h';
  const h = min / 60;
  return (h >= 100 ? Math.round(h) : Math.round(h * 10) / 10).toString().replace('.', ',') + ' h';
}

function histoPoids(g) {
  if (!g) return '';
  return g >= 1000 ? (Math.round(g / 100) / 10).toString().replace('.', ',') + ' kg' : g + ' g';
}

function histoTaux(c) {
  return c.n ? Math.round(c.ok * 100 / c.n) + ' %' : '—';
}

function renderHistorique() {
  if (!Biblio.ok() || !Biblio.regle()) {
    setTop('Historique', 'Relais non réglé');
    return emptyState('Historique indisponible',
      'L\'historique vient du relais de l\'atelier : règle son adresse dans les réglages.',
      'Ouvrir les réglages', 'go(\'settings\')');
  }
  if (!BIB && !BIB_ERREUR) {
    biblioCharger();
    setTop('Historique', 'Lecture du relais…');
    return '<div class="card"><div class="s">Lecture du relais…</div></div>';
  }
  const h = BIB && BIB.histo;
  if (!h || !h.jours) {
    setTop('Historique', 'Rien à lire',
      '<button class="tb-btn" onclick="biblioRafraichir()">' + iconSync() + 'Réessayer</button>');
    return emptyState('Pas d\'historique',
      BIB_ERREUR || 'Le relais n\'a pas encore publié d\'historique : il le fait avec la bibliothèque, à sa prochaine publication.');
  }

  const c = histoComptes(h, HISTO_PERIODE);
  const ordre = histoOrdre(h, c);
  setTop('Historique',
    c.total.n + ' impression' + (c.total.n > 1 ? 's' : '') + ' · ' + HISTO_PERIODES[HISTO_PERIODE].toLowerCase(),
    '<button class="tb-btn" onclick="biblioRafraichir()">' + iconSync() + '</button>');

  let out = '<div class="chips" style="margin-bottom:12px">' +
    Object.keys(HISTO_PERIODES).map(k =>
      '<button type="button" class="chip' + (HISTO_PERIODE === k ? ' on' : '') +
      '" onclick="histoPeriode(\'' + k + '\')">' + HISTO_PERIODES[k] + '</button>').join('') +
    '</div>';

  /* le total de l'atelier */
  out += '<div class="card"><div class="t">Tout l\'atelier</div>' +
    histoChiffres(c.total) + '</div>';

  /* puis chaque machine */
  const maxMin = Math.max(1, ...ordre.map(o => (c.machines[o.nom] || histoVide()).min));
  out += '<div class="stack">' + ordre.map(o => {
    const m = c.machines[o.nom] || histoVide();
    const dernier = (h.dernier || {})[o.nom];
    if (o.retiree && !m.n) return '';
    const n = JSON.stringify(o.nom).replace(/"/g, '&quot;');
    return '<div class="card tight click" data-histo-machine="' + esc(o.nom) + '" onclick="histoMachine(' + n + ')">' +
      '<div class="rowitem"><div class="grow">' +
        '<div class="t">' + esc(o.nom) + (o.retiree ? ' <span class="s">· retirée</span>' : '') + '</div>' +
        '<div class="s">' + (m.n
          ? m.n + ' impression' + (m.n > 1 ? 's' : '') + ' · ' + histoHeures(m.min) +
            (m.g ? ' · ' + histoPoids(m.g) : '') + ' · ' + histoTaux(m) + ' réussies'
          : 'Rien sur la période') +
          (dernier ? ' · dernière ' + quandDit(dernier).trim() : '') + '</div>' +
        gauge(m.min * 100 / maxMin, 'ok') +
      '</div>' + (m.ko ? badge('bad', m.ko + ' ratée' + (m.ko > 1 ? 's' : '')) : '') +
      '</div></div>';
  }).join('') + '</div>';

  /* les dernières impressions, filtrables par machine */
  const lignes = (h.lignes || []).filter(l => !HISTO_MACHINE || l.m === HISTO_MACHINE);
  out += '<div class="sec-title">Dernières impressions</div>' +
    '<div class="chips" style="margin-bottom:8px">' +
      ['', ...ordre.filter(o => !o.retiree).map(o => o.nom)].map(nom =>
        '<button type="button" class="chip' + (HISTO_MACHINE === nom ? ' on' : '') +
        '" onclick="histoFiltre(' + JSON.stringify(nom).replace(/"/g, '&quot;') + ')">' +
        (nom ? esc(nom) : 'Toutes') + '</button>').join('') +
    '</div>' +
    (lignes.length
      ? '<div class="card tight">' + lignes.slice(0, 60).map(histoLigne).join('') + '</div>'
      : '<div class="card tight"><div class="s">Rien pour ' + esc(HISTO_MACHINE || 'l\'atelier') + '.</div></div>');
  return out;
}

function histoChiffres(t) {
  const case_ = (v, l) => '<div class="grow"><div class="t">' + v + '</div><div class="s">' + l + '</div></div>';
  return '<div class="rowitem" style="margin-top:8px">' +
    case_(t.n, 'impressions') +
    case_(histoTaux(t), 'réussies') +
    case_(histoHeures(t.min), 'machine') +
    case_(histoPoids(t.g) || '—', 'filament') +
    '</div>';
}

function histoLigne(l) {
  const i = HISTO_ISSUES[l.e] || { cls: 'info', mot: l.e || '?' };
  const infos = [l.m, l.fin ? quandDit(l.fin).trim() : ''];
  if (l.min) infos.push(fmtDurShort(l.min * 60000));
  if (l.g) infos.push(l.g + ' g');
  if (l.e !== 'fini' && l.c) infos.push('couche ' + l.c + (l.cs ? '/' + l.cs : ''));
  else if (l.e !== 'fini' && l.pc >= 0) infos.push(l.pc + ' %');
  return '<div class="rowitem"><div class="grow">' +
    '<div class="t">' + esc(nomCourt(l.f)) + (l.p ? ' · plateau ' + l.p : '') + '</div>' +
    '<div class="s">' + esc(infos.filter(Boolean).join(' · ')) + '</div>' +
    '</div>' + badge(i.cls, i.mot) + '</div>';
}

/* le détail d'une machine : ses chiffres sur les trois périodes, et ses
   dernières impressions */
function histoMachine(nom) {
  const h = BIB && BIB.histo;
  if (!h) return;
  let html = '<h2>' + esc(nom) + '</h2>';
  html += '<div class="stack">' + Object.keys(HISTO_PERIODES).map(k => {
    const m = histoComptes(h, k).machines[nom] || histoVide();
    return '<div class="card tight"><div class="t">' + HISTO_PERIODES[k] + '</div>' + histoChiffres(m) + '</div>';
  }).join('') + '</div>';
  const lignes = (h.lignes || []).filter(l => l.m === nom);
  html += '<div class="sec-title">Dernières impressions</div>' +
    (lignes.length ? '<div class="card tight">' + lignes.slice(0, 40).map(histoLigne).join('') + '</div>'
                   : '<div class="s">Aucune dans ce que le relais garde.</div>');
  sheet(html);
}

function histoPeriode(k) { HISTO_PERIODE = k; render(); }
function histoFiltre(nom) { HISTO_MACHINE = nom; render(); }
