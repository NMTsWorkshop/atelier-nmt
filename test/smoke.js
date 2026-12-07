const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const http = require('http');

/* L'interface est servie en HTTP, pas ouverte en file://.
   Chromium ne garde pas le stockage local d'une page file:// d'un
   chargement a l'autre : l'etape « rechargement de la page » tombait donc
   au hasard, et le reste du test avec elle. Un serveur de trois lignes
   suffit a donner une vraie origine au stockage. */
const RACINE = path.resolve(__dirname, '../web');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript',
                '.css': 'text/css', '.png': 'image/png',
                '.svg': 'image/svg+xml', '.json': 'application/json' };

const serveur = http.createServer((req, rep) => {
  const rel = decodeURIComponent(req.url.split('?')[0]);
  const fichier = path.join(RACINE, rel === '/' ? '/index.html' : rel);
  if (!fichier.startsWith(RACINE)) { rep.writeHead(403); rep.end(); return; }
  fs.readFile(fichier, (err, data) => {
    if (err) { rep.writeHead(404); rep.end('non trouve'); return; }
    rep.writeHead(200, { 'Content-Type': TYPES[path.extname(fichier)] || 'text/plain' });
    rep.end(data);
  });
});

const OUT = path.resolve(__dirname, '../test/shots');

const errors = [];

(async () => {
  await new Promise(r => serveur.listen(0, '127.0.0.1', r));
  const WEB = 'http://127.0.0.1:' + serveur.address().port + '/index.html';

  const browser = await chromium.launch();
  const ctx = await browser.newContext({
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true
  });
  const page = await ctx.newPage();

  page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));

  /* le parc pré-rempli est testé à part : ici on part d'une base neutre
     pour que les comptages portent sur ce que le test crée lui-même */
  await page.addInitScript(() => {
    try {
      /* uniquement au tout premier chargement : ce script est rejoué
         à chaque navigation, et il ne doit pas effacer les données
         que le test vient d'écrire quand il recharge la page */
      if (!localStorage.getItem('nmt_atelier_v1')) {
        localStorage.setItem('nmt_atelier_v1', JSON.stringify({
          machines: [], spools: [], orders: [], weights: {}, ams: {},
          settings: { parcSeeded: 1, parcVersion: 4 }
        }));
      }
    } catch (e) {}
  });

  await page.goto(WEB);
  await page.waitForTimeout(300);

  const step = async (name, fn) => {
    try { await fn(); console.log('  ok   ' + name); }
    catch (e) { console.log('  FAIL ' + name + ' → ' + e.message); errors.push('STEP ' + name + ': ' + e.message); }
  };

  console.log('\n— navigation —');
  for (const t of ['stock', 'biblio', 'orders', 'settings', 'machines']) {
    await step('onglet ' + t, async () => {
      await page.click(`#tabbar .tab[data-tab=${t}]`);
      await page.waitForTimeout(120);
      if (!(await page.$('#view'))) throw new Error('vue vide');
    });
  }

  console.log('\n— création machine —');
  await step('ouvrir la feuille machine', async () => {
    await page.click('#tb-actions .tb-btn.accent');
    await page.waitForSelector('.sheet');
  });
  await step('remplir et enregistrer', async () => {
    await page.fill('.sheet [name=name]', 'K2 Plus');
    await page.fill('.sheet [name=model]', 'Creality K2 Plus');
    await page.click('.sheet [data-x=ok]');
    await page.waitForTimeout(200);
    const txt = await page.textContent('#view');
    if (!txt.includes('K2 Plus')) throw new Error('machine absente de la liste');
  });

  console.log('\n— stock —');
  await step('achat en gros : 10 bobines d\'un coup', async () => {
    await page.click('#tabbar .tab[data-tab=stock]');
    await page.click('#tb-actions .tb-btn.accent');
    await page.waitForSelector('.sheet');
    await page.click('.sheet [data-chips=brand] .chip[data-v=Sunlu]');
    await page.click('.sheet [data-chips=material] .chip[data-v=PLA]');
    await page.click('.sheet [data-chips=color] .chip[data-v=Noir]');
    await page.fill('.sheet [name=sealed]', '9');
    await page.fill('.sheet [name=open]', '640');
    await page.click('.sheet [data-x=ok]');
    await page.waitForTimeout(250);
    const txt = await page.textContent('#view');
    if (!txt.includes('Sunlu')) throw new Error('référence absente');
    if (!txt.includes('9,64 kg')) throw new Error('total faux : ' + txt.slice(0, 160));
    if (!txt.includes('×10')) throw new Error('nombre de bobines absent');
  });
  await step('deuxième référence, presque épuisée', async () => {
    await page.click('#tb-actions .tb-btn.accent');
    await page.waitForSelector('.sheet');
    await page.click('.sheet [data-chips=brand] .chip[data-v=Creality]');
    await page.click('.sheet [data-chips=material] .chip[data-v=PETG]');
    await page.click('.sheet [data-chips=color] .chip[data-v=Rouge]');
    await page.fill('.sheet [name=sealed]', '0');
    await page.fill('.sheet [name=open]', '120');
    await page.click('.sheet [data-x=ok]');
    await page.waitForTimeout(250);
    const txt = await page.textContent('#view');
    if (!txt.includes('Bientôt vide')) throw new Error('niveau bas non signalé');
    if (!txt.includes('À racheter')) throw new Error('alerte rachat absente');
  });
  await step('ajouter 5 bobines depuis Ajuster', async () => {
    await page.click('#view .card:has-text("Rouge") .btn:has-text("Ajuster")');
    await page.waitForSelector('.sheet');
    await page.click('.sheet .chip[data-sealed="5"]');
    await page.waitForTimeout(150);
    await page.click('.sheet [data-x=no]');
    await page.waitForTimeout(250);
    const t = await page.evaluate(() => DB.spools.find(s => s.color === 'Rouge').sealed);
    if (t !== 5) throw new Error('réserve non incrémentée : ' + t);
  });

  console.log('\n— commande manuelle —');
  await step('créer une commande', async () => {
    await page.click('#tabbar .tab[data-tab=orders]');
    await page.click('#tb-actions .tb-btn:not(.accent)');
    await page.waitForSelector('.sheet');
    await page.fill('.sheet [name=name]', 'Commission Rémi');
    await page.fill('.sheet [name=customer]', 'Rémi Morand');
    await page.fill('.sheet [name=title]', 'Casque Mando');
    await page.fill('.sheet [name=grams]', '480');
    await page.click('.sheet [data-chips=color] .chip[data-v=Noir]');
    await page.click('.sheet [data-x=ok]');
    await page.waitForTimeout(200);
    const txt = await page.textContent('#view');
    if (!txt.includes('Commission Rémi')) throw new Error('commande absente');
  });
  await step('ouvrir le détail', async () => {
    await page.click('#view .card.click');
    await page.waitForSelector('.sheet');
    const txt = await page.textContent('.sheet');
    if (!txt.includes('Casque Mando')) throw new Error('ligne absente');
    await page.click('.sheet .btn.ghost:has-text("Fermer")');
    await page.waitForTimeout(150);
  });

  console.log('\n— besoins stock —');
  await step('la commande apparaît dans le stock', async () => {
    await page.click('#tabbar .tab[data-tab=stock]');
    await page.waitForTimeout(150);
    const txt = await page.textContent('#view');
    if (!txt.includes('Ce qu\'il faut pour les commandes')) throw new Error('bloc besoins absent');
    if (!txt.includes('480 g')) throw new Error('besoin non calculé');
  });

  await step('l\'onglet Profils n\'existe plus', async () => {
    const n = await page.evaluate(() =>
      document.querySelectorAll('#tabbar .tab[data-tab=profiles]').length);
    if (n !== 0) throw new Error('l\'onglet Profils est encore là');
    if (typeof await page.evaluate(() => typeof renderProfiles) !== 'string'
        || await page.evaluate(() => typeof renderProfiles) !== 'undefined')
      throw new Error('renderProfiles traîne encore');
  });

  console.log('\n— timer —');
  await step('renseigner la bobine en tapant dessus', async () => {
    await page.click('#tabbar .tab[data-tab=machines]');
    await page.waitForTimeout(100);
    await page.click('#view .chip:has-text("niveau ?")');
    await page.waitForSelector('.sheet [name=refId]');
    await page.selectOption('.sheet [name=refId]', { index: 1 });
    await page.fill('.sheet [name=restant]', '700');
    await page.click('.sheet [data-x=ok]');
    await page.waitForTimeout(250);
    const txt = await page.textContent('#view');
    if (!/700 g/.test(txt)) throw new Error('niveau non affiché : ' + txt.slice(0, 300));
    const vu = await page.evaluate(() => niveauAms(DB.machines[0].id, SLOT_SEUL));
    if (vu !== 700) throw new Error('niveau non enregistré : ' + vu);
  });
  await step('lancer un timer', async () => {
    await page.click('#view .btn:has-text("Lancer une impression")');
    await page.waitForSelector('.sheet');
    await page.click('.sheet .chip[data-v="120"]');
    await page.fill('.sheet [name=label]', 'Coque casque');
    const sel = await page.$('.sheet [name=lineRef]');
    if (sel) await page.selectOption('.sheet [name=lineRef]', { index: 1 });
    await page.click('.sheet [data-x=ok]');
    await page.waitForTimeout(400);
    const txt = await page.textContent('#view');
    if (!/[12]:\d\d:\d\d/.test(txt)) throw new Error('compte à rebours absent : ' + txt.slice(0, 200));
  });
  await step('le compteur descend', async () => {
    const a = await page.textContent('#clk-' + (await page.evaluate(() => DB.machines[0].id)));
    await page.waitForTimeout(2300);
    const b = await page.textContent('#clk-' + (await page.evaluate(() => DB.machines[0].id)));
    if (a === b) throw new Error('horloge figée (a=' + a + ' b=' + b + ')');
  });
  await step('ajouter 15 min', async () => {
    await page.click('#view .btn:has-text("+15 min")');
    await page.waitForTimeout(200);
    if (!/2:14:\d\d/.test(await page.textContent('#view'))) throw new Error('+15 min sans effet');
  });

  console.log('\n— fin d\'impression —');
  await step('taper sur la bobine détectée pour dire qu\'elle est neuve', async () => {
    const avant = await page.evaluate(() => DB.spools[0].sealed);
    await page.click('#view .chip:has-text("g")');
    await page.waitForSelector('.sheet [data-x=neuve]');
    await page.click('.sheet [data-x=neuve]');
    await page.waitForTimeout(250);
    const vu = await page.evaluate(() => ({
      niveau: niveauAms(DB.machines[0].id, SLOT_SEUL),
      sealed: DB.spools[0].sealed
    }));
    if (vu.niveau !== 1000) throw new Error('l\'emplacement ne repart pas à 1 kg : ' + vu.niveau);
    if (vu.sealed !== avant - 1)
      throw new Error('la réserve n\'a pas bougé : ' + avant + ' → ' + vu.sealed);
  });

  await step('terminer retire les grammes de l\'emplacement renseigné', async () => {
    const avant = await page.evaluate(() => niveauAms(DB.machines[0].id, SLOT_SEUL));
    await page.click('#view .btn:has-text("Terminer")');
    await page.waitForSelector('.sheet');
    const val = await page.inputValue('.sheet [name=grams]');
    if (val !== '480') throw new Error('poids non pré-rempli (reçu "' + val + '")');
    await page.click('.sheet [data-x=ok]');
    await page.waitForTimeout(250);
    const reste = await page.evaluate(() => niveauAms(DB.machines[0].id, SLOT_SEUL));
    if (reste !== avant - 480)
      throw new Error('déduction incorrecte : ' + avant + ' → ' + reste);
    const done = await page.evaluate(() => DB.orders[0].lines[0].done);
    if (!done) throw new Error('ligne de commande non soldée');
    const st = await page.evaluate(() => DB.orders[0].status);
    if (st !== 'done') throw new Error('commande non clôturée : ' + st);
  });

  await step('et le stock compte ce qui est dans les machines', async () => {
    await page.click('#tabbar .tab[data-tab=stock]');
    await page.waitForFunction(() => /Dans les machines/.test(
      (document.getElementById('view') || {}).textContent || ''), null, { timeout: 5000 });
    const txt = await page.textContent('#view');
    if (!/520 g/.test(txt))
      throw new Error('les grammes de la machine ne sont pas affichés : ' + txt.slice(0, 400));
    const vu = await page.evaluate(() => ({
      reserve: spoolTotal(DB.spools[0]),
      tout: spoolAvecMachines(DB.spools[0])
    }));
    if (vu.tout !== vu.reserve + 520)
      throw new Error('le total n\'inclut pas la machine : ' + JSON.stringify(vu));
    await page.click('#tabbar .tab[data-tab=machines]');
  });

  console.log('\n— persistance —');
  await step('rechargement de la page', async () => {
    /* save() est synchrone mais l'action qui le declenche ne l'est pas
       toujours : on attend que le stockage porte bien l'etat courant,
       sinon le rechargement part trop tot et le test ment */
    await page.waitForFunction(() => {
      try {
        const brut = localStorage.getItem('nmt_atelier_v1');
        if (!brut) return false;
        const d = JSON.parse(brut);
        return (d.machines || []).length === 1 && (d.spools || []).length === 2
            && (d.orders || []).length === 1;
      } catch (e) { return false; }
    }, null, { timeout: 5000 });
    await page.reload();
    /* attendre que l'app ait fini de relire son stockage, et pas un delai
       fixe : sur une machine chargee le rechargement prend plus de 300 ms
       et le test concluait a des donnees perdues alors qu'elles arrivaient */
    await page.waitForFunction(
      () => typeof DB !== 'undefined' && DB && (DB.machines || []).length === 1
            && (DB.spools || []).length === 2 && (DB.orders || []).length === 1,
      null, { timeout: 8000 });
    const n = await page.evaluate(() => DB.machines.length + '/' + DB.spools.length + '/' + DB.orders.length);
    if (n !== '1/2/1') throw new Error('données perdues : ' + n);
    const vu = await page.evaluate(() => ({
      reserve: spoolTotal(DB.spools[0]),
      machine: niveauAms(DB.machines[0].id, SLOT_SEUL)
    }));
    if (vu.reserve !== 8640 || vu.machine !== 520)
      throw new Error('stock mal relu : ' + JSON.stringify(vu));
  });

  console.log('\n— captures —');
  await page.evaluate(() => {
    DB.machines[0].status = 'running';
    DB.machines[0].job = { label: 'Casque Bo-Katan — coque', grams: 420 };
    DB.machines[0].timer = { startedAt: Date.now(), endAt: Date.now() + 7400000, dur: 7400000 };
    DB.machines.push({ id: 'm2', name: 'P1S', model: 'Bambu Lab P1S',
      profileId: '', status: 'done', timer: { endAt: Date.now() - 600000 }, job: { label: 'Pauldrons ×2' } });
    DB.machines.push({ id: 'm3', name: 'Ender 3', model: 'Creality Ender 3 V3',
      profileId: '', status: 'idle', timer: null, job: null });
    DB.orders[0].status = 'todo'; DB.orders[0].lines[0].done = false;
    save(); render();
  });
  await page.waitForTimeout(300);

  /* La bibliotheque vit sur le Pi : en navigateur on bouchonne le pont
     Android pour que l'ecran se dessine quand meme, avec une commande qui
     s'etale sur les deux familles et un 3mf a trois plateaux. */
  console.log('\n— bibliothèque —');
  await page.evaluate(() => {
    const plat = (idx, min, g, objets, faits, etat) => ({
      idx: idx, minutes: min, grammes: g, objets: objets, vignette: 'Metadata/plate_' + idx + '.png',
      exemplaires: 1, faits: faits, reste: faits ? 0 : 1,
      dernier: faits ? Date.now() - 7200000 : 0, machines: faits ? ['P1S 1'] : [],
      refaire: etat === 'refaire', etat: etat || (faits ? 'fait' : 'attente'),
      machine_en_cours: etat === 'encours' ? 'P1S 2' : ''
    });
    const casque = {
      chemin: 'p1s/1045 Mando/casque_jetpack.gcode.3mf', famille: 'p1s',
      nom: 'casque_jetpack.gcode.3mf', dossier: '1045 Mando', commande: '1045 Mando',
      taille: 48234567, modifie: Date.now() - 86400000, multi: true,
      plateaux: [plat(1, 307, 186, ['casque_coque', 'casque_visiere'], 1, 'fait'),
                 plat(2, 121, 74, ['jetpack_gauche'], 0, 'attente'),
                 plat(3, 121, 74, ['jetpack_droit'], 0, 'encours')],
      encours: true,
      exemplaires: 3, faits: 1, reste: 2, dernier: Date.now() - 7200000,
      machines: ['P1S 1'], minutes: 549
    };
    const socle = {
      chemin: 'k2/1045 Mando/socle.gcode', famille: 'k2', nom: 'socle.gcode',
      dossier: '1045 Mando', commande: '1045 Mando', taille: 2411000,
      modifie: Date.now() - 3600000, multi: false,
      plateaux: [{ idx: 0, minutes: 0, grammes: 0, objets: [], vignette: '',
                   exemplaires: 1, faits: 0, reste: 1, dernier: 0, machines: [],
                   refaire: true, etat: 'refaire', machine_en_cours: '' }],
      refaire: true,
      exemplaires: 1, faits: 0, reste: 1, dernier: 0, machines: [], minutes: 0
    };
    const blaster = {
      chemin: 'p1s/blaster.gcode.3mf', famille: 'p1s', nom: 'blaster.gcode.3mf',
      dossier: '', commande: '', taille: 9123000, modifie: Date.now() - 172800000,
      multi: false,
      plateaux: [{ idx: 1, minutes: 190, grammes: 95, objets: ['blaster'], vignette: '',
                   exemplaires: 1, faits: 2, reste: 0, dernier: Date.now() - 90000000,
                   machines: ['P1S 1', 'P1S 2'], refaire: false, etat: 'fait',
                   manuel: 0, machine_en_cours: '' }],
      exemplaires: 1, faits: 2, reste: 0, dernier: Date.now() - 90000000,
      machines: ['P1S 1', 'P1S 2'], minutes: 190
    };
    const index = {
      ok: true, racine: '/opt/relais-atelier/gcodes', familles: ['k2', 'p1s'],
      fichiers: [socle, casque, blaster],
      commandes: [{ nom: '1045 Mando', fichiers: 2, familles: ['k2', 'p1s'],
                    plateaux: 4, faits: 1, reste: 3, minutes: 549,
                    dernier: Date.now() - 7200000, chemins: [socle.chemin, casque.chemin],
                    encours: 1, refaire: 1, termine: false }]
    };
    const historique = { ok: true, lignes: [
      { machine: 'P1S 1', fichier: 'casque_jetpack.gcode.3mf', etat: 'fini',
        fin: Date.now() - 7200000, minutes: 307 },
      { machine: 'P1S 2', fichier: 'blaster.gcode.3mf', etat: 'échec',
        fin: Date.now() - 86400000, minutes: 41 }
    ] };
    window.NMT = Object.assign(window.NMT || {}, {
      biblioHost: () => '10.1.2.60',
      biblioToken: () => 'secret',
      setBiblio: () => {},
      biblioIndex: id => setTimeout(() => window.NMTcb(id, JSON.stringify(index)), 10),
      biblioHistory: (n, id) => setTimeout(() => window.NMTcb(id, JSON.stringify(historique)), 10),
      biblioCopies: (c, n, id) => setTimeout(() => window.NMTcb(id, '{"ok":true}'), 10),
      biblioPlateCopies: (c, p, n, id) => setTimeout(() => window.NMTcb(id, '{"ok":true}'), 10),
      biblioMark: (c, p, f, m, id) => setTimeout(() => window.NMTcb(id, '{"ok":true}'), 10),
      biblioOrder: (c, n, id) => setTimeout(() => window.NMTcb(id, '{"ok":true}'), 10),
      biblioThumb: (c, p, id) => setTimeout(() => window.NMTcb(id, '{"ok":false}'), 10),
      biblioPush: (c, m, h, l, p, id) => { window.__push = [c, m, h, l, p];
        setTimeout(() => window.NMTcb(id, '{"ok":true,"lance":true}'), 10); },
      biblioRedo: (c, p, r, id) => { window.__redo = [c, p, r];
        setTimeout(() => window.NMTcb(id, '{"ok":true}'), 10); },
      biblioStart: (c, m, h, p, id) => { window.__demarre = [c, m, h, p];
        setTimeout(() => window.NMTcb(id,
          '{"ok":true,"dit":"P1S 1 a démarré casque_jetpack.gcode.3mf"}'), 10); },
      biblioCancel: (cible, id) => { window.__annule = cible;
        setTimeout(() => window.NMTcb(id, '{"ok":true,"dit":"arrêt demandé"}'), 10); },
      biblioTransfers: (id) => { window.__sondes = (window.__sondes || 0) + 1;
        setTimeout(() => window.NMTcb(id,
        JSON.stringify({ ok: true, direct: !!window.__direct,
                         envois: window.__envois || [],
                         at: Date.now() + (window.__derive || 0), ici: Date.now() })), 10); },
      biblioAck: (ident, id) => setTimeout(() => window.NMTcb(id,
        JSON.stringify({ id: ident, ok: true, dit: 'casque lancé sur P1S 1' })), 10),
      testBiblio: id => setTimeout(() => window.NMTcb(id, '{"ok":true,"fichiers":3}'), 10)
    });
    /* des machines branchees : sans elles, aucune n'est proposee comme
       destination et les boutons d'envoi n'ont rien a afficher */
    DB.machines.push({ id: 'mk2', name: 'K2 Plus 1', model: 'Creality K2 Plus',
      status: 'idle', timer: null, job: null,
      printer: { kind: 'moonraker', host: '10.1.2.57' } });
    DB.machines.push({ id: 'mp1s', name: 'P1S 1', model: 'Bambu Lab P1S',
      status: 'idle', timer: null, job: null,
      printer: { kind: 'bambu', host: '10.1.3.10', serial: 'X', code: '' } });
    save();
    BIB = null; BIB_ERREUR = '';
  });

  await step('la bibliothèque se remplit', async () => {
    await page.click('#tabbar .tab[data-tab=biblio]');
    await page.waitForTimeout(400);
    const n = await page.$$eval('#view [data-bib]', e => e.length);
    if (n !== 3) throw new Error('3 fichiers attendus, ' + n + ' affichés');
  });

  await step('la commande regroupe les deux familles', async () => {
    const tete = await page.textContent('#view .cmd-head');
    if (!/1045 Mando/.test(tete)) throw new Error('commande absente : ' + tete);
    if (!/1 plateau sur 4/.test(tete)) throw new Error('avancement faux : ' + tete);
    if (!/K2 \+ P1S/.test(tete)) throw new Error('familles absentes : ' + tete);
  });

  await step('ce qui n\'a pas de commande est à part', async () => {
    const titres = await page.$$eval('#view .sec-title', e => e.map(x => x.textContent));
    if (!titres.some(t => /Hors commande/.test(t))) throw new Error('section manquante');
  });

  await step('la recherche filtre sans perdre le curseur', async () => {
    await page.fill('#bib-q', 'blaster');
    await page.waitForTimeout(150);
    const vus = await page.$$eval('#view [data-bib]', e => e.filter(x => x.style.display !== 'none').length);
    if (vus !== 1) throw new Error('1 résultat attendu, ' + vus);
    const actif = await page.evaluate(() => document.activeElement && document.activeElement.id);
    if (actif !== 'bib-q') throw new Error('le champ a perdu le curseur');
    await page.fill('#bib-q', '');
    await page.waitForTimeout(120);
  });

  await step('chercher par commande marche aussi', async () => {
    await page.fill('#bib-q', '1045');
    await page.waitForTimeout(150);
    const vus = await page.$$eval('#view [data-bib]', e => e.filter(x => x.style.display !== 'none').length);
    if (vus !== 2) throw new Error('2 fichiers attendus pour 1045, ' + vus);
    await page.fill('#bib-q', '');
    await page.waitForTimeout(120);
  });

  await step('le filtre « à sortir » écarte ce qui est fait', async () => {
    await page.click('#view .chip:nth-child(2)');
    await page.waitForTimeout(200);
    const n = await page.$$eval('#view [data-bib]', e => e.length);
    if (n !== 2) throw new Error('2 fichiers attendus, ' + n);
    await page.click('#view .chip:nth-child(1)');
    await page.waitForTimeout(200);
  });

  await step('les plateaux d\'un 3mf sont listés un par un', async () => {
    await page.click('#view [data-bib*="casque_jetpack"]');
    await page.waitForTimeout(300);
    const n = await page.$$eval('.sheet .plateau', e => e.length);
    if (n !== 3) throw new Error('3 plateaux attendus, ' + n);
    const fini = await page.$$eval('.sheet .plateau.fini', e => e.length);
    if (fini !== 1) throw new Error('1 plateau déjà sorti attendu, ' + fini);
    const t = await page.textContent('.sheet .plateau .s');
    if (!/casque_coque/.test(t)) throw new Error('objets du plateau absents : ' + t);
    await page.screenshot({ path: OUT + '/biblio-plateaux.png' });
  });

  await step('cocher un plateau le signale au relais', async () => {
    let vu = null;
    await page.evaluate(() => { window.__mark = null; });
    await page.evaluate(() => {
      const vrai = window.NMT.biblioMark;
      window.NMT.biblioMark = (c, p, f, m, id) => { window.__mark = [c, p, f]; vrai(c, p, f, m, id); };
    });
    await page.click('.sheet .plateau:nth-of-type(2) .btn >> text=Fait');
    await page.waitForTimeout(400);
    vu = await page.evaluate(() => window.__mark);
    if (!vu) throw new Error('rien envoyé au relais');
    if (vu[1] !== 2 || vu[2] !== true) throw new Error('mauvais plateau : ' + JSON.stringify(vu));
    await page.evaluate(() => closeSheet());
    await page.waitForTimeout(150);
  });

  await step('Lancer ouvre la liste des machines, libres d\'abord', async () => {
    const vu = await page.evaluate(() => {
      /* deux P1S à soi, pour ne dépendre ni du parc ni de ses états */
      window.__avant = DB.machines.slice();
      const fab = (id, name, host) => ({ id, name, model: 'Bambu Lab P1S', status: 'idle',
        timer: null, job: null, printer: { kind: 'bambu', host, code: 'x', famille: 'p1s' } });
      const a = fab('tA', 'Occupee', '10.9.9.1'), b = fab('tB', 'Libre', '10.9.9.2');
      DB.machines = DB.machines.filter(m => Biblio.famille(m) !== 'p1s').concat([a, b]);
      PSTATES[a.id] = { ok: true, state: 'printing', at: Date.now(), remaining: 95 };
      PSTATES[b.id] = { ok: true, state: 'idle', at: Date.now() };
      BIB.canal = true;
      biblioChoisirMachine('p1s/1045 Mando/casque_jetpack.gcode.3mf', 2);
      const cartes = [...document.querySelectorAll('.sheet .card')].map(c =>
        ({ t: c.textContent, clic: c.classList.contains('click') }));
      return { noms: [a.name, b.name], cartes, sub: document.querySelector('.sheet .sub').textContent,
               note: (document.querySelector('.sheet .note') || {}).textContent || '' };
    });
    if (vu.cartes.length !== 2) throw new Error('deux P1S attendues : ' + JSON.stringify(vu.cartes));
    if (vu.cartes[0].t.indexOf(vu.noms[1]) < 0)
      throw new Error('la libre en premier : ' + JSON.stringify(vu.cartes));
    /* le firmware Bambu refuse l'ordre venu du réseau : rien à cliquer */
    if (vu.cartes.some(c => c.clic))
      throw new Error('une Bambu ne se lance plus depuis l\'app : ' + JSON.stringify(vu.cartes));
    if (!/libre \d\d:\d\d|libre demain/.test(vu.cartes[1].t))
      throw new Error('l\'occupée, avec l\'heure où elle se libère : ' + vu.cartes[1].t);
    if (!/Pas encore/.test(vu.cartes[0].t))
      throw new Error('la copie pas encore faite est dite : ' + vu.cartes[0].t);
    if (!/2 h 01 → fin (demain )?\d\d:\d\d/.test(vu.sub))
      throw new Error('durée et heure de fin si on lance maintenant : ' + vu.sub);
    if (!/écran/.test(vu.note) || !/plateau 2/.test(vu.note))
      throw new Error('il faut dire de lancer depuis l\'écran, et quel plateau : ' + vu.note);
    await page.screenshot({ path: OUT + '/biblio-lancer.png' });
    await page.evaluate(() => { closeSheet(); BIB.canal = false; render(); });
    /* les deux P1S restent pour l'envoi d'un plateau, plus bas */
    await page.waitForTimeout(150);
  });

  await step('un plateau dit qui l\'a sorti, ou où il s\'est arrêté', async () => {
    const vu = await page.evaluate(() => {
      const t = Date.now();
      const p = { idx: 2, etat: 'fait', exemplaires: 1, faits: 1,
                  par: [{ m: 'Charlie', at: t, auto: true }] };
      const q = { idx: 3, etat: 'refaire', exemplaires: 1, faits: 0,
                  rate: { m: 'Foxtrot', at: t, issue: 'interrompu', couche: 108, couches: 1032, z: 21.6 } };
      const r = { idx: 4, etat: 'fait', exemplaires: 1, faits: 1, par: [{ m: '', at: t, auto: false }] };
      return [tracePlateau(p), tracePlateau(q), tracePlateau(r),
              ligneplateau('x', Object.assign({ minutes: 60 }, q))];
    });
    if (!/^Fait par Charlie à \d\d:\d\d · vu par la machine$/.test(vu[0]))
      throw new Error('machine et heure de la sortie : ' + vu[0]);
    if (!/Arrêté sur Foxtrot à \d\d:\d\d \(interrompu\) · couche 108\/1032 · Z 21,6 mm/.test(vu[1]))
      throw new Error('où recouper : ' + vu[1]);
    if (!/coché à la main/.test(vu[2])) throw new Error('le geste à la main se distingue : ' + vu[2]);
    if (!/Z 21,6 mm/.test(vu[3])) throw new Error('affiché dans la ligne du plateau');
  });

  await step('l\'onglet Historique : total, par machine, et la liste', async () => {
    const vu = await page.evaluate(() => { try { return (() => {
      const j = d => { const x = new Date(); x.setDate(x.getDate() - d);
        return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
      const nom0 = DB.machines[0].name, nom1 = DB.machines[1].name;
      BIB.histo = {
        jours: {
          [j(0)]: { [nom0]: { n: 2, ok: 1, ko: 1, min: 300, g: 450 } },
          [j(10)]: { [nom1]: { n: 1, ok: 1, ko: 0, min: 120, g: 0 } },
          [j(60)]: { 'Vieille K2': { n: 3, ok: 3, ko: 0, min: 600, g: 0 } }
        },
        dernier: { [nom0]: Date.now(), [nom1]: Date.now() - 10 * 86400000, 'Vieille K2': Date.now() - 60 * 86400000 },
        lignes: [{ m: nom0, f: 'paz.gcode.3mf', e: 'interrompu', fin: Date.now(), min: 200, c: 108, cs: 1032, p: 2 },
                 { m: nom1, f: 'casque.gcode.3mf', e: 'fini', fin: Date.now() - 10 * 86400000, min: 120 }]
      };
      HISTO_PERIODE = '7'; HISTO_MACHINE = '';
      go('historique');
      const sept = document.querySelector('#view').textContent;
      histoPeriode('tout');
      const tout = document.querySelector('#view').textContent;
      histoFiltre(nom1);
      const filtre = [...document.querySelectorAll('#view .card.tight .rowitem .t')].map(e => e.textContent);
      histoMachine(nom0);
      const fiche = document.querySelector('.sheet').textContent;
      closeSheet(); HISTO_MACHINE = ''; HISTO_PERIODE = '30'; delete BIB.histo;
      return { sept, tout, filtre, fiche, nom0, nom1, sub: document.querySelector('#tb-sub').textContent };
    })(); } finally { closeSheet(); go('biblio'); } });
    if (!/Tout l.atelier/.test(vu.sept) || !/2\s*impressions/.test(vu.sept))
      throw new Error('le total sur 7 jours : ' + vu.sept.slice(0, 300));
    if (!/Vieille K2/.test(vu.tout) || !/retirée/.test(vu.tout))
      throw new Error('les machines parties restent, marquées retirées');
    if (/Vieille K2/.test(vu.sept)) throw new Error('une machine retirée sans rien sur la période ne s\'affiche pas');
    if (!/6\s*impressions/.test(vu.tout)) throw new Error('depuis le début : 6 impressions');
    if (!/couche 108\/1032/.test(vu.tout)) throw new Error('une impression interrompue dit sa couche');
    if (vu.filtre.some(t => /paz/.test(t))) throw new Error('le filtre par machine : ' + vu.filtre);
    if (!/Depuis le début/.test(vu.fiche) || !/paz/.test(vu.fiche)) throw new Error('le détail d\'une machine');
    await page.evaluate(() => go('biblio'));
    await page.waitForTimeout(150);
  });

  await step('plus de Déposer dans la fiche', async () => {
    await page.click('#view [data-bib*="casque_jetpack"]');
    await page.waitForTimeout(300);
    const txt = await page.textContent('.sheet');
    if (/Déposer|Démarrer sans renvoyer/.test(txt)) throw new Error('les anciens boutons sont restés');
    await page.evaluate(() => closeSheet());
    await page.waitForTimeout(150);
  });

  await step('chaque plateau montre où il en est', async () => {
    await page.click('#view [data-bib*="casque_jetpack"]');
    await page.waitForTimeout(300);
    const lignes = await page.$$eval('.sheet .plateau', e => e.map(x => x.textContent));
    if (!/Sorti/.test(lignes[0])) throw new Error('plateau 1 pas sorti : ' + lignes[0]);
    if (!/À faire/.test(lignes[1])) throw new Error('plateau 2 pas à faire : ' + lignes[1]);
    if (!/En cours/.test(lignes[2])) throw new Error('plateau 3 pas en cours : ' + lignes[2]);
    if (!/P1S 2/.test(lignes[2])) throw new Error('machine absente : ' + lignes[2]);
    if (!/→ fin/.test(lignes[1])) throw new Error('heure de fin si lancé maintenant : ' + lignes[1]);
    if (/→ fin/.test(lignes[2])) throw new Error('pas d\'heure « si lancé » pour celui qui tourne');
    const parLigne = await page.$$eval('.sheet .plateau', e => e.map(x => x.querySelectorAll('.btn').length));
    if (parLigne.join() !== '1,3,0')
      throw new Error('Lancer / Lancer+Fait+Raté / rien pendant l\'impression, vu ' + parLigne);
    await page.screenshot({ path: OUT + '/biblio-plateaux.png' });
    await page.evaluate(() => closeSheet());
    await page.waitForTimeout(150);
  });

  await step('la commande signale ce qui est à refaire', async () => {
    const tete = await page.textContent('#view .cmd-head');
    if (!/À refaire/.test(tete)) throw new Error('en-tête : ' + tete);
  });

  await step('un fichier a un seul plateau se coche aussi', async () => {
    await page.click('#view [data-bib*="socle"]');
    await page.waitForTimeout(300);
    const feuille = await page.textContent('.sheet');
    if (!/Exemplaires voulus/.test(feuille)) throw new Error('fiche inattendue : ' + feuille);
    const boutons = await page.$$eval('.sheet .btn', e => e.map(x => x.textContent));
    if (!boutons.includes('Fait'))
      throw new Error('rien pour le cocher à la main : ' + boutons.join(','));
    await page.evaluate(() => { window.__marks = [];
      const v = window.NMT.biblioMark;
      window.NMT.biblioMark = (c, p, f, m, id) => { window.__marks.push([c, p, f]); v(c, p, f, m, id); }; });
    await page.evaluate(() => biblioMarquer('k2/1045 Mando/socle.gcode', 0, true));
    await page.waitForTimeout(300);
    const vu = await page.evaluate(() => window.__marks);
    if (!vu.length || vu[0][2] !== true)
      throw new Error('le relais n\'a rien reçu : ' + JSON.stringify(vu));
  });

  await step('un plateau raté se signale à refaire', async () => {
    await page.click('#view [data-bib*="socle"]');
    await page.waitForTimeout(300);
    const boutons = await page.$$eval('.sheet .btn', e => e.map(x => x.textContent));
    if (!boutons.some(b => /refaire/i.test(b)))
      throw new Error('rien pour le signaler raté : ' + boutons.join(','));
    await page.evaluate(() => biblioRefaire('k2/1045 Mando/socle.gcode', 0, false));
    await page.waitForTimeout(300);
    const vu = await page.evaluate(() => window.__redo);
    if (!vu || vu[2] !== false) throw new Error('mauvais ordre : ' + JSON.stringify(vu));
  });

  await step('ce qui est sorti tout seul ne propose pas d\'annuler', async () => {
    await page.click('#view [data-bib*="blaster"]');
    await page.waitForTimeout(300);
    const boutons = await page.$$eval('.sheet .btn', e => e.map(x => x.textContent));
    if (boutons.includes('Annuler'))
      throw new Error('bouton sans effet proposé : ' + boutons.join(','));
    await page.evaluate(() => closeSheet());
    await page.waitForTimeout(150);
  });

  await step('un fichier déjà déposé se démarre encore sans le renvoyer', async () => {
    /* plus de bouton pour ça dans la fiche, mais la fonction reste : le
       relais s'en sert, et un jour un bouton « relancer » peut revenir */
    await page.evaluate(() => { window.__demarre = null; window.__push = null; });
    await page.evaluate(() => biblioLancerSeul('p1s/1045 Mando/casque_jetpack.gcode.3mf', 'Libre', 2));
    await page.waitForTimeout(400);
    const vu = await page.evaluate(() => window.__demarre);
    if (!vu || vu[3] !== 2) throw new Error('mauvais ordre : ' + JSON.stringify(vu));
    if (await page.evaluate(() => window.__push)) throw new Error('le fichier a été renvoyé pour rien');
    await page.evaluate(() => closeSheet());
    await page.waitForTimeout(150);
  });

  await step('Lancer un plateau : dit sur quelles machines le fichier attend', async () => {
    const vu = await page.evaluate(() => {
      const f = BIB.fichiers.find(x => /casque_jetpack/.test(x.chemin));
      f.sur = ['Libre'];
      BIB.synchro = { Occupee: { etat: 'attend', dit: 'en impression' } };
      render();
      return null;
    });
    await page.click('#view [data-bib*="casque_jetpack"]');
    await page.waitForTimeout(300);
    const fiche = await page.textContent('.sheet');
    await page.click('.sheet .plateau:nth-of-type(2) .btn >> text=Lancer');
    await page.waitForTimeout(250);
    const titre = await page.textContent('.sheet h2');
    if (!/Lancer sur/.test(titre)) throw new Error('pas de choix de machine : ' + titre);
    const cartes = await page.$$eval('.sheet .card', e => e.map(x => x.textContent));
    const libre = cartes.find(t => /Libre/.test(t)) || '';
    const occ = cartes.find(t => /Occupee/.test(t)) || '';
    if (!/Sur la clé/.test(libre)) throw new Error('le fichier copié est dit présent : ' + libre);
    if (!/fin de l.impression/.test(occ)) throw new Error('la copie qui attend est dite : ' + occ);
    await page.evaluate(() => {
      const f = BIB.fichiers.find(x => /casque_jetpack/.test(x.chemin));
      delete f.sur; delete BIB.synchro;
      closeSheet(); DB.machines = window.__avant; render();
    });
    await page.waitForTimeout(150);
  });

  await step('sans jeton, l\'écran prévient au lieu de laisser faire', async () => {
    await page.evaluate(() => {
      window.NMT.biblioToken = () => '';
      BIB.canal = true; render();
    });
    await page.waitForTimeout(200);
    const vu = await page.textContent('#view');
    if (!/Jeton manquant/.test(vu)) throw new Error('aucun avertissement');
    if (!/refusera/.test(vu)) throw new Error('conséquence pas dite');
    await page.evaluate(() => {
      window.NMT.biblioToken = () => 'secret';
      BIB.canal = false; render();
    });
    await page.waitForTimeout(150);
  });

  await step('un ordre différé rend compte de son sort', async () => {
    await page.evaluate(() => {
      const vrai = window.NMT.biblioPush;
      window.NMT.biblioPush = (c, m, h, l, p, id) => setTimeout(() => window.NMTcb(id,
        JSON.stringify({ ok: true, differe: true, id: 'ord-1' })), 10);
      window.__toasts = [];
      const vraiToast = window.toast;
      window.toast = (m, k) => { window.__toasts.push(m); vraiToast(m, k); };
    });
    await page.evaluate(() => biblioPousser('p1s/blaster.gcode.3mf', 'P1S 1', false));
    await page.waitForTimeout(300);
    const premier = await page.evaluate(() => window.__toasts.join(' | '));
    if (!/Demandé au relais/.test(premier)) throw new Error('pas d\'accusé immédiat : ' + premier);
    /* l'accusé arrive après le premier essai, à 20 s : on force le temps */
    await page.waitForFunction(() => window.__toasts.some(t => /lancé sur P1S 1/.test(t)),
                               null, { timeout: 40000 });
  });

  await step('un envoi long dit qu\'il est en cours avant de conclure', async () => {
    await page.evaluate(() => {
      /* le relais accuse deux fois : « reçu, en cours », puis le résultat */
      let appels = 0;
      window.NMT.biblioAck = (ident, id) => { appels++;
        const a = appels < 2
          ? { id: ident, ok: true, fini: false, dit: 'reçu — blaster part vers P1S 1' }
          : { id: ident, ok: true, fini: true, dit: 'blaster déposé sur P1S 1' };
        setTimeout(() => window.NMTcb(id, JSON.stringify(a)), 10); };
      window.NMT.biblioPush = (c, m, h, l, p, id) => setTimeout(() => window.NMTcb(id,
        JSON.stringify({ ok: true, differe: true, id: 'ord-2' })), 10);
      Biblio.cadence = { premier: 300, ensuite: 300, duree: 20000 };
      window.__toasts = [];
    });
    await page.evaluate(() => biblioPousser('p1s/blaster.gcode.3mf', 'P1S 1', false));
    await page.waitForFunction(() => window.__toasts.some(t => /part vers P1S 1/.test(t)),
                               null, { timeout: 8000 });
    await page.waitForFunction(() => window.__toasts.some(t => /déposé sur P1S 1/.test(t)),
                               null, { timeout: 8000 });
    const tout = await page.evaluate(() => window.__toasts.join(' | '));
    if (/Aucune réponse/.test(tout))
      throw new Error('conclut au silence alors que le relais répond : ' + tout);
  });

  await step('un envoi qui ne revient jamais le dit sans mentir', async () => {
    await page.evaluate(() => {
      window.NMT.biblioAck = (ident, id) => setTimeout(() => window.NMTcb(id,
        JSON.stringify({ id: ident, ok: true, fini: false, dit: 'reçu — en cours' })), 10);
      Biblio.cadence = { premier: 200, ensuite: 200, duree: 1200 };
      window.__toasts = [];
    });
    await page.evaluate(() => biblioPousser('p1s/blaster.gcode.3mf', 'P1S 1', false));
    await page.waitForFunction(() => window.__toasts.some(t => /pas dit comment/.test(t)),
                               null, { timeout: 8000 });
    const tout = await page.evaluate(() => window.__toasts.join(' | '));
    if (/Aucune réponse du relais/.test(tout))
      throw new Error('dit le relais muet alors qu\'il avait répondu : ' + tout);
    await page.evaluate(() => { Biblio.cadence = { premier: 20000, ensuite: 60000, duree: 900000 }; });
  });

  await step('un envoi montre où il en est', async () => {
    await page.evaluate(() => {
      window.__envois = [{ id: 'e1', fichier: 'casque_jetpack.gcode.3mf', machine: 'P1S 1',
                           octets: 30000000, total: 91000000,
                           debut: Date.now() - 20000, ecoule: 20000,
                           fin: 0, etat: 'en cours' }];
      biblioSuivreEnvois(false);
    });
    await page.waitForFunction(() => /%/.test(
      (document.getElementById('bib-envois') || {}).innerHTML || ''), null, { timeout: 5000 });
    const vu = await page.$eval('#bib-envois', e => e.innerHTML);
    if (!/Envoi en cours/.test(vu)) throw new Error('pas de titre : ' + vu.slice(0, 120));
    if (!/33%/.test(vu)) throw new Error('pourcentage faux : ' + vu.slice(0, 200));
    if (!/P1S 1/.test(vu)) throw new Error('machine absente');
    const large = await page.$eval('#bib-envois .jauge > i', e => e.style.width);
    if (large !== '33%') throw new Error('jauge à ' + large);
    /* à distance la barre ne bouge qu'à chaque relevé : il faut le dire */
    if (!/paliers/.test(vu)) throw new Error('la latence n\'est pas annoncée');
  });

  await step('un envoi fini se voit jusqu\'au bout, puis s\'arrête', async () => {
    await page.evaluate(() => {
      window.__envois = [{ id: 'e1', fichier: 'casque_jetpack.gcode.3mf', machine: 'P1S 1',
                           octets: 91000000, total: 91000000,
                           debut: Date.now() - 90000, fin: Date.now(), etat: 'fait',
                           dit: 'déposé' }];
      biblioSuivreEnvois(false);
    });
    await page.waitForFunction(() => /100%/.test(
      (document.getElementById('bib-envois') || {}).innerHTML || ''), null, { timeout: 5000 });
    const vu = await page.$eval('#bib-envois', e => e.innerHTML);
    if (!/Dernier envoi/.test(vu)) throw new Error('encore annoncé en cours : ' + vu.slice(0, 120));
    if (!/envoi fait/.test(vu) && !/class="card tight envoi fait"/.test(vu))
      throw new Error('pas marqué fini : ' + vu.slice(0, 200));
    /* plus rien en cours : le suivi doit finir par s'arrêter de lui-même.
       Les envois lancés aux étapes précédentes ont chacun programmé une
       relecture de politesse ; elles s'éteignent après leur tour. */
    await page.waitForFunction(() => BIB_ENVOIS_T === null, null, { timeout: 30000 });
  });

  await step('le débit ne dépend pas de l\'horloge du téléphone', async () => {
    /* le relais dit « 20 s pour 30 Mo » : 1,5 Mo/s, quelle que soit l'heure
       que croit le Pi. C'est le mélange des deux horloges qui affichait des
       débits inventés. */
    await page.evaluate(() => {
      window.__derive = 0;
      window.__envois = [{ id: 'e3', fichier: 'casque.3mf', machine: 'P1S 1',
                           octets: 31457280, total: 94371840, ecoule: 20000,
                           debut: Date.now() - 999999999, fin: 0, etat: 'en cours' }];
      biblioSuivreEnvois(false);
    });
    await page.waitForFunction(() => /Mo\/s/.test(
      (document.getElementById('bib-envois') || {}).innerHTML || ''), null, { timeout: 5000 });
    const vu = await page.$eval('#bib-envois', e => e.innerHTML);
    if (!/1,5 Mo\/s/.test(vu)) throw new Error('débit faux : ' + vu.slice(0, 260));
  });

  await step('une horloge de relais à la dérive se signale', async () => {
    await page.evaluate(() => {
      /* sur place seulement : par le canal, « at » est l'heure de publication
         du relevé et l'écart mesuré serait son âge, pas une dérive */
      window.__direct = true;
      window.__derive = -20 * 60 * 1000;      // le Pi retarde de 20 minutes
      biblioSuivreEnvois(false);
    });
    await page.waitForFunction(() => /écart/.test(
      (document.getElementById('bib-envois') || {}).innerHTML || ''), null, { timeout: 5000 });
    const vu = await page.$eval('#bib-envois', e => e.innerHTML);
    if (!/en retard/.test(vu)) throw new Error('sens de la dérive faux : ' + vu.slice(0, 200));
    if (!/set-ntp/.test(vu)) throw new Error('aucune marche à suivre');
    /* un petit écart ne doit alarmer personne */
    await page.evaluate(() => { window.__derive = 30000; biblioSuivreEnvois(false); });
    await page.waitForTimeout(600);
    const calme = await page.$eval('#bib-envois', e => e.innerHTML);
    if (/écart/.test(calme)) throw new Error('alarme pour 30 secondes d\'écart');
    /* et à distance on ne mesure rien du tout : l'âge du relevé n'est pas
       une dérive d'horloge, et l'annoncer comme telle était un faux procès */
    await page.evaluate(() => {
      window.__direct = false; window.__derive = -20 * 60 * 1000;
      biblioSuivreEnvois(false);
    });
    await page.waitForTimeout(600);
    const loin = await page.$eval('#bib-envois', e => e.innerHTML);
    if (/écart/.test(loin)) throw new Error('accuse l\'horloge sur un relevé vieux');
    await page.evaluate(() => { window.__derive = 0; window.__direct = false; });
  });

  await step('un envoi en cours peut être arrêté', async () => {
    await page.evaluate(() => {
      window.__annule = null;
      window.__envois = [{ id: 'e9', fichier: 'casque.3mf', machine: 'P1S 1',
                           octets: 20000000, total: 94371840, ecoule: 15000,
                           fin: 0, etat: 'en cours' }];
      biblioSuivreEnvois(false);
    });
    await page.waitForFunction(() => /Arrêter/.test(
      (document.getElementById('bib-envois') || {}).innerHTML || ''), null, { timeout: 5000 });
    await page.click('#bib-envois .btn.ghost');
    await page.waitForTimeout(250);
    const feuille = await page.textContent('.sheet');
    if (!/Arrêter l'envoi/.test(feuille)) throw new Error('pas de confirmation : ' + feuille);
    if (!/incomplet/.test(feuille)) throw new Error('la conséquence n\'est pas dite');
    await page.click('.sheet .btn.danger');
    await page.waitForFunction(() => window.__annule === 'e9', null, { timeout: 5000 });
  });

  await step('un envoi fini ne propose plus de l\'arrêter', async () => {
    await page.evaluate(() => {
      window.__envois = [{ id: 'e9', fichier: 'casque.3mf', machine: 'P1S 1',
                           octets: 94371840, total: 94371840, ecoule: 60000,
                           fin: Date.now(), etat: 'fait', dit: 'déposé' }];
      biblioSuivreEnvois(false);
    });
    await page.waitForFunction(() => /100%/.test(
      (document.getElementById('bib-envois') || {}).innerHTML || ''), null, { timeout: 5000 });
    const vu = await page.$eval('#bib-envois', e => e.innerHTML);
    if (/Arrêter/.test(vu)) throw new Error('bouton sans objet : ' + vu.slice(0, 200));
  });

  await step('un envoi arrêté ne se fait pas passer pour une panne', async () => {
    await page.evaluate(() => {
      window.__envois = [{ id: 'e9', fichier: 'casque.3mf', machine: 'P1S 1',
                           octets: 20000000, total: 94371840, ecoule: 15000,
                           fin: Date.now(), etat: 'annule',
                           dit: 'arrêté en cours d\'envoi' }];
      biblioSuivreEnvois(false);
    });
    await page.waitForFunction(() => /arrêté/.test(
      (document.getElementById('bib-envois') || {}).innerHTML || ''), null, { timeout: 5000 });
    const vu = await page.$eval('#bib-envois', e => e.innerHTML);
    if (!/n'en garde rien/.test(vu)) throw new Error('le sort du fichier n\'est pas dit');
    if (/Arrêter/.test(vu)) throw new Error('encore un bouton d\'arrêt');
  });

  await step('un envoi raté le dit en rouge', async () => {
    await page.evaluate(() => {
      window.__envois = [{ id: 'e2', fichier: 'socle.gcode', machine: 'K2 Plus 1',
                           octets: 0, total: 2411000, debut: Date.now() - 5000,
                           fin: Date.now(), etat: 'echoue',
                           dit: 'K2 Plus 1 ne répond pas sur 10.1.2.57' }];
      biblioSuivreEnvois(false);
    });
    await page.waitForFunction(() => /ne répond pas/.test(
      (document.getElementById('bib-envois') || {}).innerHTML || ''), null, { timeout: 5000 });
    const vu = await page.$eval('#bib-envois', e => e.innerHTML);
    if (!/envoi echoue/.test(vu)) throw new Error('pas marqué raté : ' + vu.slice(0, 200));
    await page.evaluate(() => { window.__envois = []; biblioSuivreEnvois(false); });
    await page.waitForTimeout(300);
  });

  await step('quitter l\'écran coupe le suivi des envois', async () => {
    await page.evaluate(() => {
      window.__envois = [{ id: 'e7', fichier: 'casque.3mf', machine: 'P1S 1',
                           octets: 1000, total: 10000, ecoule: 5000,
                           fin: 0, etat: 'en cours' }];
      Biblio.cadence = { premier: 200, ensuite: 200, duree: 20000 };
      biblioSuivreEnvois(false);
    });
    await page.waitForFunction(() => BIB_ENVOIS_T !== null, null, { timeout: 5000 });
    await page.evaluate(() => { go('machines'); });
    await page.waitForTimeout(200);
    const coupe = await page.evaluate(() => BIB_ENVOIS_T === null);
    if (!coupe) throw new Error('le suivi tourne encore hors de l\'écran');
    /* et il ne doit pas repartir tout seul */
    await page.evaluate(() => { window.__sondes = 0; });
    await page.waitForTimeout(1200);
    const n = await page.evaluate(() => window.__sondes);
    if (n > 0) throw new Error(n + ' interrogations du relais écran quitté');
    await page.evaluate(() => { go('biblio'); });
    await page.waitForTimeout(300);
  });

  await step('une seule interrogation à la fois', async () => {
    /* lancer un envoi, en arrêter un et revenir sur l'écran programmaient
       chacun leur suivi : les chaînes se superposaient jusqu'à huit
       interrogations simultanées du relais */
    await page.evaluate(() => {
      window.__sondes = 0;
      window.__envois = [{ id: 'e8', fichier: 'casque.3mf', machine: 'P1S 1',
                           octets: 1000, total: 10000, ecoule: 5000,
                           fin: 0, etat: 'en cours' }];
      for (let i = 0; i < 8; i++) biblioSuivreEnvois(false);
    });
    await page.waitForTimeout(150);
    const n = await page.evaluate(() => window.__sondes);
    if (n > 1) throw new Error(n + ' interrogations lancées d\'un coup');
    await page.evaluate(() => {
      window.__envois = []; biblioArreterSuivi();
      Biblio.cadence = { premier: 20000, ensuite: 60000, duree: 900000 };
    });
    await page.waitForTimeout(200);
  });

  await step('un état d\'envoi inconnu n\'est pas pris pour un succès', async () => {
    await page.evaluate(() => {
      window.__envois = [{ id: 'e6', fichier: 'casque.3mf', machine: 'P1S 1',
                           octets: 12000000, total: 60000000, ecoule: 9000,
                           fin: 0, etat: 'bizarre' }];
      biblioSuivreEnvois(false);
    });
    await page.waitForFunction(() => /casque/.test(
      (document.getElementById('bib-envois') || {}).innerHTML || ''), null, { timeout: 5000 });
    const vu = await page.$eval('#bib-envois', e => e.innerHTML);
    if (/déposé sur la machine/.test(vu))
      throw new Error('annonce un dépôt qui n\'a pas eu lieu : ' + vu.slice(0, 200));
    if (!/Arrêter/.test(vu)) throw new Error('plus moyen de l\'arrêter');
    await page.evaluate(() => { window.__envois = []; biblioArreterSuivi(); });
  });

  await step('les machines se trient : ordre du parc ou fin la plus proche', async () => {
    const vu = await page.evaluate(() => {
      const avant = DB.machines, tri = DB.settings.triMachines;
      const t = Date.now();
      DB.machines = [
        { id: 'a', name: 'Alpha', status: 'idle' },
        { id: 'b', name: 'Bravo', status: 'running', timer: { endAt: t + 3 * 3600000 } },
        { id: 'c', name: 'Charlie', status: 'running', timer: { endAt: t + 3600000 } },
        { id: 'd', name: 'Delta', status: 'paused' },
        { id: 'e', name: 'Echo', status: 'done', timer: { endAt: t - 60000 } }
      ];
      const parc = machinesTriees('parc').map(m => m.name).join(',');
      const fin = machinesTriees('fin').map(m => m.name).join(',');
      const ordreIntact = DB.machines.map(m => m.name).join(',');
      DB.machines = avant;
      go('machines');
      const puces = [...document.querySelectorAll('#view .chips .chip')].map(b => b.textContent + (b.classList.contains('on') ? '*' : ''));
      trierMachines('fin');
      const garde = DB.settings.triMachines;
      trierMachines(tri === 'fin' ? 'fin' : 'parc');
      return { parc, fin, ordreIntact, puces, garde };
    });
    if (vu.parc !== 'Alpha,Bravo,Charlie,Delta,Echo') throw new Error('ordre du parc : ' + vu.parc);
    if (vu.fin !== 'Echo,Charlie,Bravo,Delta,Alpha') throw new Error('fin la plus proche : ' + vu.fin);
    if (vu.ordreIntact !== 'Alpha,Bravo,Charlie,Delta,Echo') throw new Error('trier ne doit pas changer le parc');
    if (vu.puces.join('|').indexOf('Ordre du parc') < 0 || vu.puces.join('|').indexOf('Fin la plus proche') < 0)
      throw new Error('les deux choix sont affichés : ' + vu.puces);
    if (vu.garde !== 'fin') throw new Error('le choix est retenu');
    await page.evaluate(() => go('biblio'));
  });

  await step('l\'historique a son onglet', async () => {
    await page.click('#tabbar .tab[data-tab=historique]');
    await page.waitForTimeout(400);
    const titre = await page.textContent('#tb-title');
    if (titre !== 'Historique') throw new Error('onglet absent : ' + titre);
    const vu = await page.textContent('#view');
    if (!vu.trim()) throw new Error('onglet vide');
    await page.click('#tabbar .tab[data-tab=biblio]');
    await page.waitForTimeout(200);
  });

  console.log('\n— délai annoncé dans la boutique —');

  await page.evaluate(() => {
    window.NMT = Object.assign(window.NMT || {}, {
      relayTopic: () => 'nmt-test',
      saveRelay: () => {},
      relayEtat: (id) => setTimeout(() => window.NMTcb(id, JSON.stringify({
        ok: true, at: Date.now(),
        vitrine: {
          jours: 3, heures: 60, par_famille: { k2: 48, p1s: 12 },
          machines: { k2: 2, p1s: 2 }, marge: 1, commandes: 4,
          sans_fichier: ['#1051'],
          peinture: { ouverte: false, jours: 5 },
          envoye_at: Date.now() - 600000, boutique: ''
        },
        pi: { partage: 'arrêté', debout: 259200, repos: 900 }
      })), 10),
      biblioService: (cible, quandMeme, id) => {
        window.__service = [cible, quandMeme];
        setTimeout(() => window.NMTcb(id,
          '{"ok":true,"differe":true,"id":"s1"}'), 10);
      },
      biblioVitrine: (ouverte, jours, marge, id) => {
        window.__vitrine = [ouverte, jours, marge];
        setTimeout(() => window.NMTcb(id,
          '{"ok":true,"differe":true,"id":"v1"}'), 10);
      },
      /* une étape plus haut l'a laissé sur « jamais fini » : ici le relais
         répond, c'est justement ce qu'on vérifie */
      biblioAck: (ident, id) => setTimeout(() => window.NMTcb(id, JSON.stringify({
        id: ident, ok: true,
        dit: 'peinture ouverte, délai peinture 7 j, marge 2 j'
      })), 10)
    });
    VITRINE_VUE = null; PI_VU = null; VITRINE_DEMANDEE = false;
    Biblio.cadence = { premier: 200, ensuite: 200, duree: 4000 };
  });

  await step('l\'écran montre le délai que le relais annonce', async () => {
    await page.click('#tabbar .tab[data-tab=settings]');
    await page.waitForFunction(() => /Délai calculé/.test(
      (document.getElementById('view') || {}).textContent || ''), null, { timeout: 5000 });
    const txt = await page.textContent('#view');
    if (!/3 jours/.test(txt)) throw new Error('délai absent : ' + txt.slice(0, 200));
    if (!/dont 1 de marge/.test(txt)) throw new Error('marge non dite');
    if (!/Creality K2 Plus 48 h/.test(txt)) throw new Error('détail par famille absent');
    if (!/1051/.test(txt)) throw new Error('commande sans fichier non signalée');
  });

  await step('et le réglage part au relais tel qu\'il est saisi', async () => {
    await page.selectOption('[name=paintingOpen]', '1');
    await page.fill('[name=paintingDays]', '7');
    await page.fill('[name=leadMargin]', '2');
    await page.click('button[onclick="envoyerVitrine()"]');
    await page.waitForFunction(() => !!window.__vitrine, null, { timeout: 5000 });
    const vu = await page.evaluate(() => window.__vitrine);
    if (vu[0] !== true || vu[1] !== 7 || vu[2] !== 2)
      throw new Error('réglage envoyé faux : ' + JSON.stringify(vu));
  });

  await step('il attend l\'accusé du relais avant de dire que c\'est fait', async () => {
    await page.waitForFunction(() => /Pris en compte/.test(
      (document.getElementById('vitrine-out') || {}).textContent || ''), null, { timeout: 6000 });
    const dit = await page.textContent('#vitrine-out');
    if (!/marge 2 j/.test(dit)) throw new Error('le relais dit autre chose : ' + dit);
  });

  await step('sans jeton de boutique, le relais le dit sur l\'écran', async () => {
    await page.evaluate(() => {
      window.NMT.relayEtat = (id) => setTimeout(() => window.NMTcb(id, JSON.stringify({
        ok: true, at: Date.now(),
        vitrine: {
          jours: 2, par_famille: {}, marge: 0, commandes: 1, sans_fichier: [],
          peinture: { ouverte: true, jours: 0 }, envoye_at: 0,
          boutique: 'shopify.jeton est resté à A-REMPLIR dans relais.json'
        },
        pi: { partage: 'actif', debout: 120, repos: 900 }
      })), 10);
      etatRelaisAuBesoin(true);
    });
    await page.waitForFunction(() => /A-REMPLIR/.test(
      (document.getElementById('view') || {}).textContent || ''), null, { timeout: 5000 });
    const txt = await page.textContent('#view');
    if (!/pas envoyé/.test(txt)) throw new Error('la cause n\'est pas dite : ' + txt.slice(0, 200));
    if (!/jamais/.test(txt)) throw new Error('« dernière écriture » devrait dire jamais');
  });

  await page.evaluate(() => {
    Biblio.cadence = { premier: 20000, ensuite: 60000, duree: 900000 };
  });

  console.log('\n— commandes expédiées —');

  await page.evaluate(() => {
    DB.orders = [
      { id: 'o1', shopifyId: 'gid://shopify/Order/1', name: '#1045', status: 'done',
        source: 'shopify', createdAt: Date.now() - 86400000, grams: 0, used: 0,
        lines: [{ id: 'l1', title: 'Casque', qty: 1, done: false }] },
      { id: 'o2', shopifyId: 'gid://shopify/Order/2', name: '#1046', status: 'todo',
        source: 'shopify', createdAt: Date.now(), grams: 0, used: 0,
        lines: [{ id: 'l2', title: 'Socle', qty: 1, done: false }] },
      { id: 'o3', name: 'M-o3', status: 'todo', source: 'manuel',
        createdAt: Date.now(), grams: 0, used: 0, lines: [] }
    ];
    DB.settings.shop = 'x.myshopify.com';
    DB.settings.token = 'shpat_x';
    DB.settings.apiVersion = '2026-04';
    save();
    window.__requetes = [];
    window.NMT.httpAsync = (method, url, entetes, corps, id) => {
      const q = JSON.parse(corps).query;
      window.__requetes.push(q);
      /* la commande #1045 est traitée dans la boutique ; la seconde revient
         vide, comme Shopify le fait au-delà de soixante jours sans
         l'autorisation read_all_orders : on ne doit rien en conclure */
      const rep = /nodes\(ids/.test(q)
        ? { data: { nodes: [
            { id: 'gid://shopify/Order/1', displayFulfillmentStatus: 'FULFILLED' },
            null] } }
        : { data: { orders: { edges: [] } } };
      setTimeout(() => window.NMTcb(id, JSON.stringify({
        ok: true, status: 200, body: JSON.stringify(rep) })), 10);
    };
  });

  await step('une commande traitée dans la boutique passe en expédiée', async () => {
    await page.evaluate(() => syncShopify());
    await page.waitForFunction(() => (DB.orders.find(o => o.id === 'o1') || {}).status
      === 'shipped', null, { timeout: 8000 });
    const o = await page.evaluate(() => DB.orders.find(x => x.id === 'o1'));
    if (!(o.lines || []).every(l => l.done))
      throw new Error('ses lignes ne sont pas toutes faites');
  });

  await step('une commande dont la boutique ne dit rien reste intacte', async () => {
    const o = await page.evaluate(() => DB.orders.find(x => x.id === 'o2'));
    if (o.status !== 'todo') throw new Error('conclut sans réponse : ' + o.status);
  });

  await step('les commandes à la main ne sont pas interrogées', async () => {
    const qs = await page.evaluate(() => window.__requetes.join(' | '));
    const ids = await page.evaluate(() => window.__requetes
      .filter(q => /nodes\(ids/.test(q)).length);
    if (!ids) throw new Error('aucune vérification d\'expédition : ' + qs);
    const envoyes = await page.evaluate(() => DB.orders.length);
    if (envoyes !== 3) throw new Error('la liste a changé de taille');
  });

  console.log('\n— remettre le Pi d\'aplomb —');

  await page.evaluate(() => {
    window.NMT.biblioAck = (ident, id) => setTimeout(() => window.NMTcb(id,
      JSON.stringify({ id: ident, ok: true,
        dit: 'partage relancé — les fichiers redeviennent visibles' })), 10);
    window.NMT.relayEtat = (id) => setTimeout(() => window.NMTcb(id, JSON.stringify({
      ok: true, vitrine: { jours: 2, par_famille: {}, marge: 0, commandes: 0,
                           sans_fichier: [], peinture: { ouverte: true, jours: 0 },
                           envoye_at: 0, boutique: '' },
      at: Date.now(),
      pi: { partage: 'arrêté', debout: 259200, repos: 900 }
    })), 10);
    window.__service = null;
    /* l'etape precedente a remis l'horloge des accuses a sa valeur reelle :
       ici on la resserre, sinon chaque geste attendrait vingt secondes */
    Biblio.cadence = { premier: 150, ensuite: 150, duree: 5000 };
    etatRelaisAuBesoin(true);
  });

  await step('un partage arrêté se voit sur l\'écran', async () => {
    await page.click('#tabbar .tab[data-tab=settings]');
    await page.waitForFunction(() => /Debout depuis/.test(
      (document.getElementById('view') || {}).textContent || ''), null, { timeout: 5000 });
    const txt = await page.textContent('#view');
    if (!/arrêté/.test(txt)) throw new Error('l\'état du partage n\'est pas dit');
    if (!/3 j/.test(txt)) throw new Error('durée depuis le démarrage absente : ' + txt.slice(0, 300));
  });

  await step('relancer le partage ne demande pas de confirmation', async () => {
    await page.click('button[onclick="piGeste(\'partage\')"]');
    await page.waitForFunction(() => !!window.__service, null, { timeout: 5000 });
    const vu = await page.evaluate(() => window.__service);
    if (vu[0] !== 'partage' || vu[1] !== false)
      throw new Error('geste envoyé faux : ' + JSON.stringify(vu));
    await page.waitForFunction(() => /redeviennent visibles/.test(
      (document.getElementById('pi-out') || {}).textContent || ''), null, { timeout: 6000 });
  });

  await step('un transfert en cours fait refuser le redémarrage', async () => {
    await page.evaluate(() => {
      window.__service = null;
      window.__confirme = [];
      window.confirm = (m) => { window.__confirme.push(m); return false; };
      window.NMT.biblioAck = (ident, id) => setTimeout(() => window.NMTcb(id,
        JSON.stringify({ id: ident, ok: false,
          dit: 'un transfert est en cours — redémarrer le Pi le couperait.' })), 10);
      piGeste('pi', true);          // on saute la confirmation d'ouverture
    });
    await page.waitForFunction(() => /transfert est en cours/.test(
      (document.getElementById('pi-out') || {}).textContent || ''), null, { timeout: 6000 });
    const demandes = await page.evaluate(() => window.__confirme);
    if (!demandes.some(m => /Forcer quand même/.test(m)))
      throw new Error('il n\'a pas propose de forcer : ' + JSON.stringify(demandes));
  });

  await step('un relais parti sans répondre n\'est pas annoncé en panne', async () => {
    await page.evaluate(() => {
      window.confirm = () => true;
      /* le relais redémarre : il ne republiera jamais d'accusé */
      window.NMT.biblioAck = (ident, id) => setTimeout(() => window.NMTcb(id,
        JSON.stringify({ id: ident, ok: true, fini: false, dit: 'reçu' })), 10);
      Biblio.cadence = { premier: 100, ensuite: 100, duree: 600 };
      piGeste('relais');
    });
    await page.waitForFunction(() => /en train de repartir/.test(
      (document.getElementById('pi-out') || {}).textContent || ''), null, { timeout: 8000 });
    await page.evaluate(() => {
      Biblio.cadence = { premier: 20000, ensuite: 60000, duree: 900000 };
    });
  });

  console.log('\n— pourquoi la liaison a échoué —');

  /* « Machine injoignable » envoyait chercher un pare-feu alors que le
     telephone etait simplement en 4G. L'adresse source du message le disait,
     mais personne ne la lit. */
  await step('un téléphone en 4G est reconnu comme tel', async () => {
    const vu = await page.evaluate(() => pourquoiEchec(
      'failed to connect to /10.1.3.24 (port 7125) from /192.0.0.8 (port 46140) after 6000ms'));
    if (!/données mobiles/.test(vu))
      throw new Error('la 4G n\'est pas reconnue : ' + vu);
  });

  await step('un wifi non établi aussi', async () => {
    const vu = await page.evaluate(() => pourquoiEchec(
      'failed to connect to /10.1.3.24 (port 7125) from /169.254.3.1 (port 1) after 6000ms'));
    if (!/aucun wifi/.test(vu)) throw new Error('pas reconnu : ' + vu);
  });

  await step('et un vrai échec réseau reste un échec sans explication inventée', async () => {
    const vu = await page.evaluate(() => pourquoiEchec(
      'failed to connect to /10.1.3.24 (port 7125) from /10.1.2.40 (port 46140) after 6000ms'));
    if (vu !== '') throw new Error('une explication a été inventée : ' + vu);
  });

  console.log('\n— les familles de fichiers —');

  /* Une H2S parle Moonraker comme une K2 Plus, et son gcode n'a rien a
     voir. L'app deduisait la famille du protocole : elle lui proposait donc
     les fichiers des K2. */
  await step('la famille déclarée l\'emporte sur le protocole', async () => {
    const vu = await page.evaluate(() => [
      Biblio.famille({ printer: { kind: 'moonraker', host: 'x', famille: 'h2s' } }),
      Biblio.famille({ printer: { kind: 'moonraker', host: 'x' } }),
      Biblio.famille({ printer: { kind: 'bambu', host: 'x' } })
    ]);
    if (vu[0] !== 'h2s' || vu[1] !== 'k2' || vu[2] !== 'p1s')
      throw new Error('familles fausses : ' + JSON.stringify(vu));
  });

  await step('un fichier h2s ne part pas vers une K2', async () => {
    const vu = await page.evaluate(() => {
      DB.machines.push(
        { id: 'mk2', name: 'K2 test', printer: { kind: 'moonraker', host: '1.1.1.1' } },
        { id: 'mh2', name: 'H2S test',
          printer: { kind: 'moonraker', host: '1.1.1.2', famille: 'h2s' } });
      const pour = n => Biblio.destinataires(n).map(m => m.name);
      const out = { h2s: pour('h2s'), k2: pour('k2') };
      DB.machines = DB.machines.filter(m => m.id !== 'mk2' && m.id !== 'mh2');
      return out;
    });
    if (vu.h2s.indexOf('H2S test') < 0)
      throw new Error('la H2S ne reçoit pas ses propres fichiers : ' + JSON.stringify(vu));
    if (vu.k2.indexOf('H2S test') >= 0)
      throw new Error('la H2S reçoit les fichiers des K2 : ' + JSON.stringify(vu));
    if (vu.h2s.indexOf('K2 test') >= 0)
      throw new Error('une K2 reçoit les fichiers de la H2S : ' + JSON.stringify(vu));
  });

  await step('un parc déjà posé ne ressuscite pas une machine supprimée', async () => {
    const vu = await page.evaluate(() => {
      const avant = JSON.parse(JSON.stringify(DB));
      DB.machines = [{ id: 'seul', name: 'La seule', status: 'idle', timer: null,
                       job: null, printer: { kind: 'moonraker', host: '9.9.9.9' } }];
      DB.settings.parcSeeded = 1;
      DB.settings.parcVersion = 4;          /* a déjà tout vu */
      seedParc();
      const apres = DB.machines.map(m => m.name);
      DB.machines = avant.machines;
      DB.settings = avant.settings;
      return apres;
    });
    if (vu.length !== 1 || vu[0] !== 'La seule')
      throw new Error('le parc a été repassé en entier : ' + JSON.stringify(vu));
  });

  await step('mais une machine neuve du parc arrive quand même', async () => {
    const vu = await page.evaluate(() => {
      const avant = JSON.parse(JSON.stringify(DB));
      DB.machines = [{ id: 'seul', name: 'La seule', status: 'idle', timer: null,
                       job: null, printer: { kind: 'moonraker', host: '9.9.9.9' } }];
      DB.settings.parcSeeded = 1;
      delete DB.settings.parcVersion;       /* installation d'avant */
      seedParc();
      const apres = DB.machines.map(m => m.name);
      DB.machines = avant.machines;
      DB.settings = avant.settings;
      return apres;
    });
    if (['Charlie', 'Delta', 'Echo', 'Foxtrot'].some(n => vu.indexOf(n) < 0))
      throw new Error('les H2S ne sont pas arrivées : ' + JSON.stringify(vu));
    if (vu.indexOf('K2 Plus 1') >= 0)
      throw new Error('les anciennes sont revenues : ' + JSON.stringify(vu));
  });

  console.log('\n— le parc change : les K2 partent, la H2S est une Bambu —');

  /* Le téléphone de Nathan, tel qu'il était : deux K2 avec des bobines
     comptées dans leurs AMS, la H2S posée en Moonraker, et une P1S dont le
     code LAN a été saisi à la main. */
  const passerEnV3 = (extra) => page.evaluate((extra) => {
    const avant = JSON.parse(JSON.stringify(DB));
    DB.machines = [
      { id: 'k1', name: 'K2 Plus 1', model: 'Creality K2 Plus', status: 'idle',
        timer: null, job: null, printer: { kind: 'moonraker', host: '10.1.2.57' } },
      { id: 'k2', name: 'K2 Plus 2', model: 'Creality K2 Plus', status: 'idle',
        timer: null, job: null, printer: { kind: 'moonraker', host: '10.1.2.59' } },
      { id: 'p1', name: 'P1S 1', model: 'Bambu Lab P1S', status: 'idle', timer: null,
        job: null, printer: { kind: 'bambu', host: '10.1.3.10',
                              serial: '01P09C510800409', code: 'secret01' } },
      { id: 'h1', name: 'H2S', model: 'Creality H2S', status: 'idle', timer: null,
        job: null, printer: { kind: 'moonraker', host: '10.1.3.24', famille: 'h2s' } }
    ].concat(extra || []);
    DB.ams = { 'k1:0': { restant: 640, refId: 'x' }, 'k1:1': { restant: 200 },
               'p1:0': { restant: 900 } };
    DB.settings.consoAAttribuer = [{ at: 1, machineId: 'k2', grammes: 12 }];
    DB.settings.parcSeeded = 1;
    DB.settings.parcVersion = 2;
    seedParc();
    const out = {
      machines: DB.machines.map(m => ({ name: m.name, model: m.model,
                                        p: Object.assign({}, m.printer) })),
      ams: Object.keys(DB.ams).sort(),
      conso: DB.settings.consoAAttribuer.length,
      version: DB.settings.parcVersion,
      famille: DB.machines.filter(m => m.printer.host === '10.1.3.24')
                          .map(m => Biblio.famille(m))[0]
    };
    DB.machines = avant.machines; DB.ams = avant.ams; DB.settings = avant.settings;
    return out;
  }, extra);

  await step('les deux K2 Plus quittent le parc', async () => {
    const vu = await passerEnV3();
    const noms = vu.machines.map(m => m.name);
    if (noms.some(n => /K2/.test(n)))
      throw new Error('une K2 est restée : ' + JSON.stringify(noms));
    if (vu.version !== 4) throw new Error('version non posée : ' + vu.version);
  });

  await step('et leurs bobines ne restent pas comptées dans le stock', async () => {
    const vu = await passerEnV3();
    if (vu.ams.some(c => c.indexOf('k1:') === 0))
      throw new Error('les emplacements des K2 sont restés : ' + JSON.stringify(vu.ams));
    if (vu.ams.indexOf('p1:0') < 0)
      throw new Error('une P1S a perdu sa bobine au passage : ' + JSON.stringify(vu.ams));
    if (vu.conso !== 0)
      throw new Error('une consommation à attribuer pointe vers une K2 disparue');
  });

  await step('la H2S devient une Bambu, avec son numéro de série', async () => {
    const vu = await passerEnV3();
    const h = vu.machines.find(m => m.p.host === '10.1.3.24');
    if (!h) throw new Error('la H2S a disparu');
    if (h.p.kind !== 'bambu') throw new Error('toujours en ' + h.p.kind);
    if (h.p.serial !== '0938BJ620800510') throw new Error('série : ' + h.p.serial);
    if (h.name !== 'Charlie') throw new Error('nom : ' + h.name);
    if (!/Bambu/.test(h.model)) throw new Error('modèle : ' + h.model);
    if (vu.famille !== 'h2s') throw new Error('famille : ' + vu.famille);
  });

  await step('la deuxième H2S arrive, et la P1S garde son code', async () => {
    const vu = await passerEnV3();
    const h2 = vu.machines.find(m => m.name === 'Delta');
    if (!h2 || h2.p.host !== '10.1.3.25' || h2.p.serial !== '0938DJ640700233')
      throw new Error('H2S 2 absente ou fausse : ' + JSON.stringify(h2));
    const p = vu.machines.find(m => m.name === 'Alpha');
    if (!p || p.p.code !== 'secret01') throw new Error('le code de la P1S a été perdu');
    /* Cinq et pas six : ce téléphone n'avait pas de seconde P1S, et le parc
       ne ressuscite pas une machine qu'on a retirée. */
    if (vu.machines.length !== 5)
      throw new Error('parc attendu de 5 : ' + JSON.stringify(vu.machines.map(m => m.name)));
  });

  await step('une autre machine reprise sur l\'adresse d\'une K2 reste', async () => {
    const vu = await page.evaluate(() => {
      const avant = JSON.parse(JSON.stringify(DB));
      DB.machines = [{ id: 'n', name: 'Nouvelle', model: 'Bambu Lab A1', status: 'idle',
                       timer: null, job: null, printer: { kind: 'bambu', host: '10.1.2.57' } }];
      DB.settings.parcSeeded = 1; DB.settings.parcVersion = 2;
      seedParc();
      const noms = DB.machines.map(m => m.name);
      DB.machines = avant.machines; DB.settings = avant.settings;
      return noms;
    });
    if (vu.indexOf('Nouvelle') < 0)
      throw new Error('une machine qui n\'est pas une K2 a été retirée');
  });

  await step('une H2S déjà corrigée à la main n\'est pas retouchée', async () => {
    const vu = await page.evaluate(() => {
      const avant = JSON.parse(JSON.stringify(DB));
      DB.machines = [{ id: 'h', name: 'Ma H2S', model: 'H2S', status: 'idle', timer: null,
        job: null, printer: { kind: 'bambu', host: '10.1.3.24', serial: 'AUTRE',
                              code: 'abcd1234', famille: 'h2s' } }];
      DB.settings.parcSeeded = 1; DB.settings.parcVersion = 2;
      seedParc();
      const m = DB.machines.find(x => x.printer.host === '10.1.3.24');
      const out = { name: m.name, serial: m.printer.serial, code: m.printer.code };
      DB.machines = avant.machines; DB.settings = avant.settings;
      return out;
    });
    /* le nom suit le passage aux noms d'alphabet ; le reste de la fiche
       corrigée à la main ne bouge pas */
    if (vu.name !== 'Charlie' || vu.serial !== 'AUTRE' || vu.code !== 'abcd1234')
      throw new Error('fiche écrasée : ' + JSON.stringify(vu));
  });

  await step('version 4 : six machines aux noms d\'alphabet, codes gardés', async () => {
    const vu = await page.evaluate(() => {
      const avant = JSON.parse(JSON.stringify(DB));
      const B = (id, name, host, code) => ({ id, name, status: 'idle', timer: null, job: null,
        printer: { kind: 'bambu', host, code } });
      DB.machines = [B('a', 'P1S', '10.1.3.10', 'c1'), B('b', 'P1C', '10.1.3.11', 'c2'),
                     B('c', 'H2S 1', '10.1.3.24', 'c3'), B('d', 'H2S 2', '10.1.3.25', '')];
      DB.settings.parcSeeded = 1; DB.settings.parcVersion = 3;
      seedParc();
      const out = DB.machines.map(m => [m.name, m.printer.host, m.printer.code || '',
                                        m.printer.famille || '', m.id]);
      DB.machines = avant.machines; DB.settings = avant.settings;
      return out;
    });
    const attendu = [['Alpha', '10.1.3.10', 'c1'], ['Bravo', '10.1.3.11', 'c2'],
                     ['Charlie', '10.1.3.24', 'c3'], ['Delta', '10.1.3.25', ''],
                     ['Echo', '10.1.3.29', ''], ['Foxtrot', '10.1.3.30', '']];
    attendu.forEach(([n, h, c]) => {
      const m = vu.find(x => x[1] === h);
      if (!m || m[0] !== n || m[2] !== c) throw new Error(n + ' : ' + JSON.stringify(vu));
    });
    if (vu.length !== 6) throw new Error('parc de ' + vu.length);
    if (vu[0][4] !== 'a') throw new Error('Alpha a changé d\'identifiant : son historique se perdrait');
    if (vu.find(x => x[0] === 'Echo')[3] !== 'h2s') throw new Error('Echo sans famille h2s');
  });

  await step('une H2S saisie sans famille ne reçoit pas les fichiers des P1S', async () => {
    const f = await page.evaluate(() =>
      Biblio.famille({ name: 'H2S 3', model: 'Bambu Lab H2S',
                       printer: { kind: 'bambu', host: 'x' } }));
    if (f !== 'h2s') throw new Error('famille : ' + f);
  });

  await step('supprimer une machine efface ses emplacements d\'AMS', async () => {
    const vu = await page.evaluate(() => {
      const avant = JSON.parse(JSON.stringify(DB));
      DB.machines = [{ id: 'z', name: 'Z', printer: { kind: 'bambu', host: '1.2.3.4' } },
                     { id: 'y', name: 'Y', printer: { kind: 'bambu', host: '1.2.3.5' } }];
      DB.ams = { 'z:0': { restant: 500 }, 'y:0': { restant: 300 } };
      retirerMachine(DB.machines[0]);
      const out = { m: DB.machines.map(m => m.id), ams: Object.keys(DB.ams) };
      DB.machines = avant.machines; DB.ams = avant.ams;
      return out;
    });
    if (vu.m.join() !== 'y' || vu.ams.join() !== 'y:0')
      throw new Error('reste : ' + JSON.stringify(vu));
  });

  console.log('\n— les bobines Bambu, suivies par leur puce —');

  /* Le cas de Nathan : il saisit ce qu'il achète, une bobine qui entre dans
     un AMS sort de la réserve, et elle est suivie d'une machine à l'autre. */
  const bobines = (scenario) => page.evaluate((scenario) => {
    const avant = JSON.parse(JSON.stringify(DB));
    const avantP = PSTATES;
    DB.machines = [
      { id: 'pa', name: 'P1S 1', printer: { kind: 'bambu', host: '10.0.0.1' } },
      { id: 'hb', name: 'H2S 1', printer: { kind: 'bambu', host: '10.0.0.2' } }
    ];
    DB.spools = [
      { id: 'noir', brand: 'Bambu Lab', material: 'PLA', color: 'Noir', colorHex: '#1a1a1a',
        spoolSize: 1000, sealed: 3, open: 0 },
      { id: 'rouge', brand: 'Bambu Lab', material: 'PLA', color: 'Rouge', colorHex: '#d12a2a',
        spoolSize: 1000, sealed: 2, open: 0 },
      { id: 'gris1', brand: 'Bambu Lab', material: 'PETG', color: 'Gris', colorHex: '#8a8f96',
        spoolSize: 1000, sealed: 1, open: 0 },
      { id: 'gris2', brand: 'Sunlu', material: 'PETG', color: 'Gris', colorHex: '#8a8f96',
        spoolSize: 1000, sealed: 1, open: 0 }
    ];
    DB.ams = {}; DB.bobines = {};
    DB.settings.inventaireBobines = {}; DB.settings.liensBambu = {};
    const lire = (etats) => { PSTATES = etats; return suivreBobines(); };
    const tray = (slot, uuid, type, color, remain, extra) =>
      Object.assign({ slot: String(slot), type: type, color: color, uuid: uuid,
                      remain: remain, poids: 1000, produit: type + ' Basic',
                      idx: 'GF' + type }, extra || {});
    const out = { log: [] };
    const photo = (nom) => out.log.push({ nom: nom,
      reserve: Object.fromEntries(DB.spools.map(sp => [sp.id, sp.sealed])),
      ams: JSON.parse(JSON.stringify(DB.ams)),
      bobines: JSON.parse(JSON.stringify(DB.bobines)) });
    try { scenario.split(',').forEach(etape => {
      if (etape === 'inventaire') {
        lire({ pa: { ok: true, ams: [tray(0, 'U-DEJA', 'PLA', '#000000', 40),
                                     { slot: '1', type: 'PLA', color: '#ffffff' }] },
               hb: { ok: true, ams: [] } });
      } else if (etape === 'neuve') {
        lire({ pa: { ok: true, ams: [tray(0, 'U-DEJA', 'PLA', '#000000', 38),
                                     tray(2, 'U-NEUVE', 'PLA', '#050505', 100)] },
               hb: { ok: true, ams: [] } });
      } else if (etape === 'deplacee') {
        lire({ pa: { ok: true, ams: [tray(0, 'U-DEJA', 'PLA', '#000000', 38)] },
               hb: { ok: true, ams: [tray(3, 'U-NEUVE', 'PLA', '#050505', 92)] } });
      } else if (etape === 'ambigue') {
        lire({ pa: { ok: true, ams: [] },
               hb: { ok: true, ams: [tray(0, 'U-GRIS', 'PETG', '#8a8f96', 100)] } });
      } else if (etape === 'rattacher') {
        rattacherBobine('U-GRIS', 'gris1');
      } else if (etape === 'grisbis') {
        lire({ pa: { ok: true, ams: [] },
               hb: { ok: true, ams: [tray(0, 'U-GRIS', 'PETG', '#8a8f96', 60),
                                     tray(1, 'U-GRIS2', 'PETG', '#8a8f96', 100)] } });
      } else if (etape === 'vide') {
        lire({ pa: { ok: true, ams: [tray(0, 'U-DEJA', 'PLA', '#000000', 0)] },
               hb: { ok: true, ams: [] } });
      } else if (etape === 'perime') {
        lire({ pa: { ok: true, stale: true, ams: [tray(1, 'U-FANTOME', 'PLA', '#000000', 100)] },
               hb: { ok: true, ams: [] } });
      }
      photo(etape);
    }); } finally {
      DB.machines = avant.machines; DB.spools = avant.spools; DB.ams = avant.ams;
      DB.bobines = avant.bobines || {}; DB.settings = avant.settings; PSTATES = avantP;
    }
    return out.log;
  }, scenario);

  await step('ce qui est déjà dans les AMS est inventorié sans rien décompter', async () => {
    const [i] = await bobines('inventaire');
    if (i.reserve.noir !== 3) throw new Error('réserve touchée : ' + JSON.stringify(i.reserve));
    if (!i.bobines['U-DEJA'] || i.bobines['U-DEJA'].origine !== 'inventaire')
      throw new Error('bobine non inventoriée : ' + JSON.stringify(i.bobines));
    if (i.ams['pa:0'].restant !== 400) throw new Error('niveau : ' + i.ams['pa:0'].restant);
  });

  await step('une bobine sans puce est laissée à la gestion manuelle', async () => {
    const [i] = await bobines('inventaire');
    if (Object.keys(i.bobines).length !== 1)
      throw new Error('une bobine sans puce a été suivie : ' + Object.keys(i.bobines));
    if (i.ams['pa:1']) throw new Error('un niveau inventé pour la bobine sans puce');
  });

  await step('une bobine qui entre dans un AMS sort de la réserve', async () => {
    const [, n] = await bobines('inventaire,neuve');
    if (n.reserve.noir !== 2) throw new Error('réserve du noir : ' + n.reserve.noir);
    if (n.reserve.rouge !== 2) throw new Error('le rouge a été décompté');
    const b = n.bobines['U-NEUVE'];
    if (!b || b.refId !== 'noir' || b.origine !== 'stock')
      throw new Error('bobine mal rattachée : ' + JSON.stringify(b));
    if (n.ams['pa:2'].restant !== 1000 || n.ams['pa:2'].refId !== 'noir')
      throw new Error('emplacement : ' + JSON.stringify(n.ams['pa:2']));
  });

  await step('déplacée sur une autre machine, elle ne ressort pas du stock', async () => {
    const [, , d] = await bobines('inventaire,neuve,deplacee');
    if (d.reserve.noir !== 2) throw new Error('décomptée deux fois : ' + d.reserve.noir);
    if (d.ams['pa:2']) throw new Error('elle est restée sur son ancien emplacement');
    if (!d.ams['hb:3'] || d.ams['hb:3'].restant !== 920 || d.ams['hb:3'].refId !== 'noir')
      throw new Error('nouvel emplacement : ' + JSON.stringify(d.ams['hb:3']));
    if (d.bobines['U-NEUVE'].machineId !== 'hb') throw new Error('machine non suivie');
  });

  await step('deux références possibles : on ne devine pas', async () => {
    const [, a] = await bobines('inventaire,ambigue');
    if (a.reserve.gris1 !== 1 || a.reserve.gris2 !== 1)
      throw new Error('une réserve a été décomptée au hasard : ' + JSON.stringify(a.reserve));
    if (a.bobines['U-GRIS'].origine !== 'a_rattacher') throw new Error('pas mise en attente');
  });

  await step('rattachée une fois, la suivante du même produit se range seule', async () => {
    const [, , r, g] = await bobines('inventaire,ambigue,rattacher,grisbis');
    if (r.reserve.gris1 !== 0 || r.reserve.gris2 !== 1)
      throw new Error('rattachement : ' + JSON.stringify(r.reserve));
    if (g.bobines['U-GRIS2'].origine !== 'stock' || g.bobines['U-GRIS2'].refId !== 'gris1')
      throw new Error('le lien n\'a pas été retenu : ' + JSON.stringify(g.bobines['U-GRIS2']));
  });

  await step('une bobine à 0 % est marquée finie', async () => {
    const [, v] = await bobines('inventaire,vide');
    if (!v.bobines['U-DEJA'].finie) throw new Error('pas marquée finie');
  });

  await step('une lecture périmée ne fait rien sortir du stock', async () => {
    const [, p] = await bobines('inventaire,perime');
    if (p.bobines['U-FANTOME']) throw new Error('une lecture périmée a créé une bobine');
  });

  console.log('\n— le serveur est-il là ? —');

  /* La question que Nathan posait à voix haute chaque fois que quelque chose
     ne répondait plus. Vu de loin, la seule preuve de vie est le relevé : on
     juge son âge contre le rythme que le relais annonce, et surtout on ne
     présente pas de vieilles nouvelles comme si elles étaient d'instant. */
  const direLeReleve = (at, repos) => page.evaluate(([at, repos]) => {
    window.NMT.relayEtat = (id) => setTimeout(() => window.NMTcb(id, JSON.stringify({
      ok: at !== null, at: at || 0,
      vitrine: { jours: 2, par_famille: {}, marge: 0, commandes: 0,
                 sans_fichier: [], peinture: { ouverte: true, jours: 0 },
                 envoye_at: 0, boutique: '' },
      pi: { partage: 'actif', debout: 7200, repos: repos }
    })), 10);
    etatRelaisAuBesoin(true);
  }, [at, repos]);

  /* le bandeau du serveur vit sur l'écran des machines : les réglages en
     affichent une version avec majuscule, et on ne teste pas la casse */
  const direEtVoir = async (at, repos) => {
    await direLeReleve(at, repos);
    await page.click('#tabbar .tab[data-tab=machines]');
  };

  const texteVue = () => page.textContent('#view');

  await step('un relevé frais dit que le serveur est allumé', async () => {
    await direLeReleve(Date.now() - 60000, 900);
    await page.click('#tabbar .tab[data-tab=machines]');
    await page.waitForFunction(() => /Serveur/.test(
      (document.getElementById('view') || {}).textContent || ''), null, { timeout: 5000 });
    await page.waitForFunction(() => /allumé/.test(
      (document.getElementById('view') || {}).textContent || ''), null, { timeout: 5000 });
    const txt = await texteVue();
    if (!/relevé il y a/.test(txt))
      throw new Error('la réponse ne dit pas de quand elle date : ' + txt.slice(0, 300));
    if (!/Les lumières/.test(txt))
      throw new Error('la carte des lumières a disparu');
  });

  await step('plus de bouton « répond-il ? », ni ici ni dans les réglages', async () => {
    const n = await page.evaluate(() => document.querySelectorAll(
      '[onclick*="piVerifier"]').length);
    if (n !== 0) throw new Error(n + ' bouton(s) « répond-il » subsistent');
    await page.click('#tabbar .tab[data-tab=settings]');
    await page.waitForTimeout(250);
    const m = await page.evaluate(() => document.querySelectorAll(
      '[onclick*="piVerifier"]').length);
    if (m !== 0) throw new Error('bouton « répond-il » encore dans les réglages');
    const txt = await page.textContent('#view');
    if (!/Serveur/.test(txt)) throw new Error('la section Serveur est absente des réglages');
    if (/Redémarrer le Pi/.test(txt)) throw new Error('il reste un « Redémarrer le Pi »');
  });

  await step('un silence plus long que son rythme ne passe pas inaperçu', async () => {
    await direEtVoir(Date.now() - 40 * 60000, 900);
    await page.waitForFunction(() => /silencieux depuis/.test(
      (document.getElementById('view') || {}).textContent || ''), null, { timeout: 5000 });
  });

  await step('et un silence qui dure est dit pour ce qu\'il est', async () => {
    await direEtVoir(Date.now() - 6 * 3600000, 900);
    await page.waitForFunction(() => /plus de nouvelles depuis/.test(
      (document.getElementById('view') || {}).textContent || ''), null, { timeout: 5000 });
  });

  await step('rien du tout sur le canal : éteint, ou coupé du réseau', async () => {
    await direEtVoir(null, 900);
    await page.waitForFunction(() => /éteint, ou coupé du réseau/.test(
      (document.getElementById('view') || {}).textContent || ''), null, { timeout: 5000 });
  });

  console.log('\n— les lumières —');

  await page.evaluate(() => {
    window.NMT = Object.assign(window.NMT || {}, {
      relayTopic: () => 'nmt-test',
      relayEtat: (id) => setTimeout(() => window.NMTcb(id, JSON.stringify({
        ok: true, at: Date.now(),
        vitrine: {}, pi: { partage: 'actif', debout: 3600, repos: 900 }
      })), 10),
      biblioLumiere: (machine, hote, allumer, id) => {
        window.__lum = [machine, hote, allumer];
        setTimeout(() => window.NMTcb(id, '{"ok":true,"dit":"lumière allumée"}'), 10);
      },
      biblioAck: (ident, id) => setTimeout(() => window.NMTcb(id, JSON.stringify({
        id: ident, ok: true, dit: 'lumière allumée' })), 10)
    });
    VITRINE_DEMANDEE = false;
    Biblio.cadence = { premier: 150, ensuite: 150, duree: 5000 };
    DB.settings.lights = {};
    save();
    etatRelaisAuBesoin(true);
  });

  await step('allumer la lumière d\'une machine', async () => {
    await page.click('#tabbar .tab[data-tab=machines]');
    await page.waitForFunction(() => /Allumer la lumière/.test(
      (document.getElementById('view') || {}).textContent || ''), null, { timeout: 5000 });
    await page.evaluate(() => { window.__lum = null; });
    await page.click('[onclick^="lumiereMachine"]');
    await page.waitForFunction(() => !!window.__lum, null, { timeout: 5000 });
    const vu = await page.evaluate(() => window.__lum);
    if (vu[2] !== true) throw new Error('la lumière part éteinte : ' + JSON.stringify(vu));
  });

  await step('le bouton dit ce que l\'appui va faire, pas l\'inverse', async () => {
    await page.waitForFunction(() => /Éteindre la lumière/.test(
      (document.getElementById('view') || {}).textContent || ''), null, { timeout: 5000 });
  });

  await step('plus un seul bouton de courant nulle part', async () => {
    const txt = await page.textContent('#view');
    if (/Couper le courant|Tout couper|Tout rallumer|sous tension/.test(txt))
      throw new Error('un reste de pilotage du courant : ' + txt.slice(0, 300));
    const n = await page.evaluate(() => document.querySelectorAll(
      '[onclick*="courant"], [onclick*="validerCoupure"]').length);
    if (n !== 0) throw new Error(n + ' bouton(s) de courant subsistent');
  });

  console.log('\n— le stock se tient a jour tout seul —');

  /* Le relais annonce les impressions conclues avec leur poids ; l'app les
     retire de la bobine qui est dans la machine. Avant, il fallait taper les
     grammes a la main, et le stock n'a jamais ete juste. */
  const direConsos = (consos) => page.evaluate((consos) => {
    window.NMT.relayEtat = (id) => setTimeout(() => window.NMTcb(id, JSON.stringify({
      ok: true, at: Date.now(),
      vitrine: {}, pi: { partage: 'actif', debout: 3600, repos: 900 },
      consos: consos
    })), 10);
    etatRelaisAuBesoin(true);
  }, consos);

  await step('une impression terminée se retire toute seule', async () => {
    await page.evaluate(() => {
      poserAms(DB.machines[0].id, SLOT_SEUL, 800);
      DB.settings.consoJusqua = 0;
      DB.settings.consoAAttribuer = [];
      save();
    });
    const nom = await page.evaluate(() => DB.machines[0].name);
    await direConsos([{ at: 1000, machine: nom, fichier: 'casque.3mf',
                        plateau: 1, grammes: 120, etat: 'fini', pourcent: 100 }]);
    await page.waitForFunction(() => niveauAms(DB.machines[0].id, SLOT_SEUL) === 680,
      null, { timeout: 5000 });
  });

  await step('et pas une seconde fois quand le relais la republie', async () => {
    const nom = await page.evaluate(() => DB.machines[0].name);
    await direConsos([{ at: 1000, machine: nom, fichier: 'casque.3mf',
                        plateau: 1, grammes: 120, etat: 'fini', pourcent: 100 }]);
    await page.waitForTimeout(400);
    const reste = await page.evaluate(() => niveauAms(DB.machines[0].id, SLOT_SEUL));
    if (reste !== 680) throw new Error('comptée deux fois : ' + reste);
  });

  await step('une impression arrêtée en route compte au prorata', async () => {
    const nom = await page.evaluate(() => DB.machines[0].name);
    await direConsos([{ at: 2000, machine: nom, fichier: 'casque.3mf',
                        plateau: 1, grammes: 200, etat: 'échec', pourcent: 40 }]);
    await page.waitForFunction(() => niveauAms(DB.machines[0].id, SLOT_SEUL) === 600,
      null, { timeout: 5000 });
  });

  await step('une bobine dont on ignore le niveau n\'est pas devinée', async () => {
    await page.evaluate(() => { poserAms(DB.machines[0].id, SLOT_SEUL, null); save(); });
    const nom = await page.evaluate(() => DB.machines[0].name);
    await direConsos([{ at: 3000, machine: nom, fichier: 'casque.3mf',
                        plateau: 1, grammes: 150, etat: 'fini', pourcent: 100 }]);
    await page.waitForTimeout(400);
    const vu = await page.evaluate(() => niveauAms(DB.machines[0].id, SLOT_SEUL));
    if (vu !== null) throw new Error('un niveau a été inventé : ' + vu);
  });

  await step('une machine que le relais ne connaît pas ne casse rien', async () => {
    await page.evaluate(() => { poserAms(DB.machines[0].id, SLOT_SEUL, 500); save(); });
    await direConsos([{ at: 4000, machine: 'Machine fantôme', fichier: 'x.3mf',
                        plateau: 1, grammes: 90, etat: 'fini', pourcent: 100 }]);
    await page.waitForTimeout(400);
    const reste = await page.evaluate(() => niveauAms(DB.machines[0].id, SLOT_SEUL));
    if (reste !== 500) throw new Error('une autre bobine a été entamée : ' + reste);
  });

  await step('mais le stock le dit, au lieu de se taire', async () => {
    await page.click('#tabbar .tab[data-tab=stock]');
    await page.waitForFunction(() => /Machine fantôme/.test(
      (document.getElementById('view') || {}).textContent || ''), null, { timeout: 5000 });
    const txt = await page.textContent('#view');
    if (!/relais\.json/.test(txt))
      throw new Error('l\'écran ne dit pas quoi faire : ' + txt.slice(0, 400));
    await page.click('#tabbar .tab[data-tab=machines]');
  });

  await step('deux bobines renseignées et pas de slot : l\'app demande', async () => {
    await page.evaluate(() => {
      DB.ams = {};
      poserAms(DB.machines[0].id, '0', 900);
      poserAms(DB.machines[0].id, '1', 900);
      DB.settings.consoJusqua = 0;
      DB.settings.consoAAttribuer = [];
      save();
    });
    const nom = await page.evaluate(() => DB.machines[0].name);
    await direConsos([{ at: 9000, machine: nom, fichier: 'casque.3mf',
                        plateau: 1, grammes: 70, etat: 'fini', pourcent: 100 }]);
    await page.waitForFunction(() => (DB.settings.consoAAttribuer || []).length === 1,
      null, { timeout: 5000 });
    const vu = await page.evaluate(() => [niveauAms(DB.machines[0].id, '0'),
                                          niveauAms(DB.machines[0].id, '1')]);
    if (vu[0] !== 900 || vu[1] !== 900)
      throw new Error('une bobine a été entamée au hasard : ' + JSON.stringify(vu));
  });

  await step('et un appui la range sur le bon emplacement', async () => {
    await page.click('#tabbar .tab[data-tab=stock]');
    await page.waitForFunction(() => /À attribuer/.test(
      (document.getElementById('view') || {}).textContent || ''), null, { timeout: 5000 });
    await page.click('#view .chip:has-text("1")');
    await page.waitForFunction(() => (DB.settings.consoAAttribuer || []).length === 0,
      null, { timeout: 5000 });
    const vu = await page.evaluate(() => [niveauAms(DB.machines[0].id, '0'),
                                          niveauAms(DB.machines[0].id, '1')]);
    if (vu[0] + vu[1] !== 1730)
      throw new Error('les 70 g n\'ont pas été retirés une seule fois : ' + JSON.stringify(vu));
    await page.click('#tabbar .tab[data-tab=machines]');
  });

  await page.evaluate(() => {
    Biblio.cadence = { premier: 20000, ensuite: 60000, duree: 900000 };
  });

  for (const t of ['machines', 'stock', 'biblio', 'orders']) {
    await page.click(`#tabbar .tab[data-tab=${t}]`);
    await page.waitForTimeout(250);
    await page.screenshot({ path: OUT + '/' + t + '.png' });
  }

  await browser.close();
  serveur.close();

  console.log('\n══════════════════════════════');
  if (errors.length) {
    console.log(errors.length + ' problème(s) :');
    errors.forEach(e => console.log('  · ' + e));
    process.exit(1);
  }
  console.log('Tout est passé.');
})();
