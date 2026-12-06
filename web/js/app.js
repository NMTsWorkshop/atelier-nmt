/* ============================================================
   app.js — navigation, horloges, démarrage
   ============================================================ */

let TAB = 'machines';

const VIEWS = {
  machines: renderMachines,
  stock: renderStock,
  biblio: renderBiblio,
  historique: renderHistorique,
  orders: renderOrders,
  settings: renderSettings
};

function setTop(title, sub, actions) {
  $('#tb-title').textContent = title;
  $('#tb-sub').textContent = sub || '';
  $('#tb-actions').innerHTML = actions || '';
}

function go(tab) {
  TAB = tab;
  closeSheet();
  /* en quittant les fichiers on coupe le suivi des envois : sans ça il
     continuait d'interroger le relais indéfiniment, app en arrière-plan
     comprise — de la 4G et du quota ntfy dépensés pour un écran que
     personne ne regarde */
  if (tab !== 'biblio' && typeof biblioArreterSuivi === 'function') {
    biblioArreterSuivi();
  }
  render();
  window.scrollTo(0, 0);
  /* en arrivant sur les fichiers on demande une fois où en sont les envois :
     un transfert lancé avant, ou depuis un autre téléphone, se voit quand
     même. Le suivi s'arrête de lui-même s'il n'y a rien. */
  if (tab === 'biblio' && typeof biblioSuivreEnvois === 'function') {
    biblioSuivreEnvois(false);
  }
}

function render() {
  $('#view').innerHTML = (VIEWS[TAB] || renderMachines)();
  $$('#tabbar .tab').forEach(b => b.classList.toggle('on', b.getAttribute('data-tab') === TAB));
  paintTabBadges();
  /* le bandeau des envois vit hors du cycle de rendu : il se repeint seul
     toutes les quelques secondes et serait effacé par chaque render() */
  if (TAB === 'biblio' && typeof peindreEnvois === 'function') peindreEnvois();
}

function paintTabBadges() {
  const done = DB.machines.filter(m => m.status === 'done').length;
  const tab = $('#tabbar .tab[data-tab=machines]');
  const old = $('.badge-n', tab);
  if (old) old.remove();
  if (done > 0 && TAB !== 'machines') {
    const b = document.createElement('span');
    b.className = 'badge-n';
    b.textContent = done;
    tab.appendChild(b);
  }
}

/* ---------- horloges ---------- */

function tick() {
  const now = Date.now();
  let needsRender = false;

  /* l'état des machines branchées est réécrit par la relève de fond :
     on le relit régulièrement plutôt que d'interroger le réseau ici */
  if (Printers.ok() && ++pollTicks >= 20) {
    pollTicks = 0;
    const before = JSON.stringify(PSTATES);
    Printers.refresh();
    if (JSON.stringify(PSTATES) !== before && TAB === 'machines') needsRender = true;
    /* temps restant calculé depuis la fin prévue : on le rafraîchit */
    if (TAB === 'machines' && DB.machines.some(m => {
      const s = Printers.state(m.id);
      return s && s.state === 'printing';
    })) needsRender = true;
  }

  DB.machines.forEach(m => {
    if (m.status !== 'running' || !m.timer) return;
    const left = m.timer.endAt - now;
    if (left <= 0) {
      m.status = 'done';
      needsRender = true;
      save();
    } else if (TAB === 'machines') {
      const el = document.getElementById('clk-' + m.id);
      if (el) el.textContent = fmtDur(left);
    }
  });

  if (needsRender) render();
}

/* replanifie les alarmes natives d'après l'état courant
   (après une restauration de sauvegarde par exemple) */
function rescheduleAll() {
  DB.machines.forEach(m => {
    if (m.status === 'running' && m.timer && m.timer.endAt > Date.now()) scheduleFor(m);
  });
}

/* ---------- retour Android ---------- */

window.NMTonBack = function () {
  if (sheetCloser) { closeSheet(); return 1; }
  if (TAB !== 'machines') { go('machines'); return 1; }
  return 0;
};

/* ---------- démarrage ---------- */

let pollTicks = 0;

function boot() {
  load();
  seedParc();
  Printers.refresh();
  Printers.push();

  $$('#tabbar .tab').forEach(b => {
    b.addEventListener('click', () => go(b.getAttribute('data-tab')));
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      // app en arrière-plan : rien à afficher, donc rien à aller chercher
      if (typeof biblioArreterSuivi === 'function') biblioArreterSuivi();
      return;
    }
    load(); Printers.refresh(); render();
    if (TAB === 'biblio' && typeof biblioSuivreEnvois === 'function') {
      biblioSuivreEnvois(false);
    }
  });

  render();
  setInterval(tick, 1000);
  setTimeout(autoCheckUpdate, 2500);

  if (Native.ok() && !Native.notificationsOk()) {
    setTimeout(() => Native.askNotifications(), 600);
  }
}

document.addEventListener('DOMContentLoaded', boot);
