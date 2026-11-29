// node --test vscode/claude-usage-bar
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { lireJeton, analyser, delaiRetryAfter, demander, Suivi, ErreurUsage, ANCIEN, PERIME } = require('./usage');

const JETON = 'sk-ant-oat01-SECRET-DE-TEST';
const dossier = (expiresAt = Date.now() + 3600e3) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cub-usage-'));
  fs.writeFileSync(path.join(d, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: JETON, expiresAt } }));
  return d;
};
const corps = (h5 = 48, sem = 66) => ({
  five_hour: { utilization: h5, resets_at: new Date(Date.now() + 5 * 3600e3).toISOString() },
  seven_day: { utilization: sem, resets_at: new Date(Date.now() + 3 * 86400e3).toISOString() },
});

test('analyser : pourcentages arrondis et fins en secondes epoch', () => {
  const c = corps(48.4, 65.6);
  const r = analyser(c);
  assert.deepStrictEqual(r.h5, { pct: 48, fin: Math.floor(Date.parse(c.five_hour.resets_at) / 1000) });
  assert.strictEqual(r.sem.pct, 66);
});

test('analyser : une fenêtre absente ou mal formée ne casse rien', () => {
  assert.strictEqual(analyser(null), null);
  assert.strictEqual(analyser({}), null);
  assert.strictEqual(analyser({ five_hour: null, seven_day: { utilization: 'x' } }), null);
  const r = analyser({ five_hour: null, seven_day: { utilization: 10, resets_at: 'pas une date' } });
  assert.strictEqual(r.h5, null);
  assert.deepStrictEqual(r.sem, { pct: 10, fin: null });
  assert.strictEqual(analyser({ five_hour: { utilization: -5 } }).h5.pct, 0);
});

test('lireJeton : rend le jeton, refuse un jeton absent ou expiré sans le divulguer', () => {
  assert.strictEqual(lireJeton(dossier()), JETON);
  for (const d of [fs.mkdtempSync(path.join(os.tmpdir(), 'cub-vide-')), dossier(Date.now() - 1000)]) {
    assert.throws(() => lireJeton(d), (e) => e instanceof ErreurUsage && e.code === 'jeton' && !e.message.includes(JETON));
  }
});

test('demander : envoie le jeton en en-tête, lit la réponse', async () => {
  let vu;
  const transport = { request(opts, cb) {
    vu = opts;
    const req = new EventEmitter(); req.end = () => {}; req.destroy = () => {};
    const res = new EventEmitter(); res.statusCode = 200; res.setEncoding = () => {};
    setImmediate(() => { cb(res); res.emit('data', JSON.stringify(corps())); res.emit('end'); });
    return req;
  } };
  const r = await demander(JETON, { transport });
  assert.strictEqual(vu.hostname, 'api.anthropic.com');
  assert.strictEqual(vu.path, '/api/oauth/usage');
  assert.strictEqual(vu.headers.Authorization, `Bearer ${JETON}`);
  assert.strictEqual(r.five_hour.utilization, 48);
});

test('demander : classe les échecs (401, 429, autre, réseau) sans jamais mettre le jeton dans le message', async () => {
  const faux = (statut) => ({ request(opts, cb) {
    const req = new EventEmitter(); req.end = () => {}; req.destroy = () => {};
    const res = new EventEmitter(); res.statusCode = statut; res.setEncoding = () => {};
    setImmediate(() => { cb(res); res.emit('data', `{"jeton":"${JETON}"}`); res.emit('end'); });
    return req;
  } });
  for (const [statut, code] of [[401, 'jeton'], [403, 'jeton'], [429, 'limite'], [500, 'http']]) {
    await assert.rejects(demander(JETON, { transport: faux(statut) }), (e) => e.code === code && !e.message.includes(JETON));
  }
  const panne = { request() { const req = new EventEmitter(); req.end = () => req.emit('error', new Error(`ECONNREFUSED ${JETON}`)); req.destroy = () => {}; return req; } };
  await assert.rejects(demander(JETON, { transport: panne }), (e) => e.code === 'reseau' && !e.message.includes(JETON));
});

function suivi(options = {}) {
  let t = 1_794_000_000_000; // 2026-11-07 environ
  const appels = [];
  const s = new Suivi({
    dossierClaude: options.dossier || dossier(t + 7200e3), maintenant: () => t, intervalleMs: options.intervalleMs,
    appel: options.appel || (async (j) => { appels.push(j); return corps(); }),
  });
  return { s, appels, avancer: (ms) => { t += ms; }, maintenant: () => t };
}

test('Suivi : lit les limites et les rend, le jeton est transmis à l’appel', async () => {
  const { s, appels } = suivi();
  assert.strictEqual(s.etat(), null); // rien avant la première lecture
  await s.rafraichir();
  assert.deepStrictEqual(appels, [JETON]);
  const e = s.etat();
  assert.strictEqual(e.h5, 48);
  assert.strictEqual(e.sem, 66);
  assert.strictEqual(e.ancien, false);
  assert.strictEqual(e.erreur, null);
});

test('Suivi : au plus un appel par intervalle (2 min), même si l’affichage se rafraîchit toutes les 30 s', async () => {
  const { s, appels, avancer } = suivi();
  await s.rafraichir();
  for (let i = 0; i < 3; i++) { avancer(30e3); await s.rafraichir(); }
  assert.strictEqual(appels.length, 1);
  avancer(31e3);
  await s.rafraichir();
  assert.strictEqual(appels.length, 2);
});

test('Suivi : l’intervalle ne descend jamais sous une minute', async () => {
  const { s, appels, avancer } = suivi({ intervalleMs: 1000 });
  await s.rafraichir();
  avancer(10e3);
  await s.rafraichir();
  assert.strictEqual(appels.length, 1);
});

test('Suivi : appels simultanés = un seul appel', async () => {
  const { s, appels } = suivi();
  await Promise.all([s.rafraichir(), s.rafraichir(), s.rafraichir()]);
  assert.strictEqual(appels.length, 1);
});

test('Suivi : en cas de panne, garde la dernière valeur, la dit ancienne puis ne l’affiche plus', async () => {
  let panne = false;
  const { s, avancer } = suivi({ appel: async () => { if (panne) throw new ErreurUsage('reseau', 'réseau indisponible'); return corps(); } });
  await s.rafraichir();
  panne = true;
  avancer(121e3);
  await s.rafraichir();
  assert.strictEqual(s.etat().h5, 48);            // dernière valeur connue
  assert.strictEqual(s.etat().erreur.code, 'reseau');
  assert.strictEqual(s.etat().ancien, false);
  avancer((ANCIEN + 1) * 1000);
  assert.strictEqual(s.etat().ancien, true);       // signalée comme ancienne
  avancer(PERIME * 1000);
  assert.strictEqual(s.etat(), null);              // plus du tout présentée
});

test('Suivi : recule de 10 minutes après un 429 et de 5 minutes après un jeton refusé', async () => {
  for (const [code, minutes] of [['limite', 10], ['jeton', 5]]) {
    let n = 0;
    const { s, avancer } = suivi({ appel: async () => { n++; throw new ErreurUsage(code, 'x'); } });
    await s.rafraichir();
    avancer((minutes * 60 - 5) * 1000);
    await s.rafraichir();
    assert.strictEqual(n, 1, `${code} : encore en recul`);
    avancer(10e3);
    await s.rafraichir();
    assert.strictEqual(n, 2, `${code} : on réessaie`);
  }
});

test('Suivi : une fenêtre terminée repart de zéro au lieu d’afficher l’ancien pourcentage', async () => {
  const { s, avancer, maintenant } = suivi({ appel: async () => ({ five_hour: { utilization: 90, resets_at: new Date(1_794_000_000_000 + 600e3).toISOString() }, seven_day: { utilization: 50, resets_at: null } }) });
  await s.rafraichir();
  assert.strictEqual(s.etat().h5, 90);
  avancer(601e3);
  assert.strictEqual(s.etat().h5, 0);
  assert.strictEqual(s.etat().sem, 50);
  assert.ok(maintenant() > 0);
});

test('Suivi : sans connexion Claude Code, aucune valeur et l’erreur le dit', async () => {
  const { s } = suivi({ dossier: fs.mkdtempSync(path.join(os.tmpdir(), 'cub-vide-')), appel: async () => corps() });
  await s.rafraichir();
  assert.strictEqual(s.etat(), null);
  assert.strictEqual(s.erreur.code, 'jeton');
});

test('Suivi : garde la dernière valeur dans un fichier (sans jeton) et la retrouve au redémarrage', async () => {
  const d = dossier(Date.now() + 7200e3);
  const a = new Suivi({ dossierClaude: d, appel: async () => corps(), maintenant: () => Date.now() });
  await a.rafraichir();
  const fichierCache = fs.readFileSync(path.join(d, 'usage-bar-cache.json'), 'utf8');
  assert.ok(!fichierCache.includes(JETON), 'le cache ne contient jamais le jeton');
  const b = new Suivi({ dossierClaude: d, appel: async () => { throw new ErreurUsage('reseau', 'x'); }, maintenant: () => Date.now() });
  assert.strictEqual(b.etat().h5, 48); // avant toute lecture réseau
});

// ---- Fiabilité (0.12.0) ----

test('demander : un 429 transmet le délai Retry-After, un délai dépassé est nommé comme tel', async () => {
  const faux429 = { request(opts, cb) {
    const req = new EventEmitter(); req.end = () => {}; req.destroy = () => {};
    const res = new EventEmitter(); res.statusCode = 429; res.headers = { 'retry-after': '120' }; res.setEncoding = () => {};
    setImmediate(() => { cb(res); res.emit('end'); });
    return req;
  } };
  await assert.rejects(demander(JETON, { transport: faux429 }), (e) => e.code === 'limite' && e.reessayerDansMs === 120000);
  const lent = { request() {
    const req = new EventEmitter(); req.end = () => setImmediate(() => req.emit('timeout'));
    req.destroy = (e) => setImmediate(() => req.emit('error', e));
    return req;
  } };
  await assert.rejects(demander(JETON, { transport: lent }), (e) => e.code === 'delai' && !e.message.includes(JETON));
});

test('delaiRetryAfter : secondes, date HTTP, valeur absente ou invalide', () => {
  const t = Date.parse('2026-11-29T20:00:00Z');
  assert.strictEqual(delaiRetryAfter('30', t), 30000);
  assert.strictEqual(delaiRetryAfter('Sun, 29 Nov 2026 20:05:00 GMT', t), 300000);
  assert.strictEqual(delaiRetryAfter(undefined, t), null);
  assert.strictEqual(delaiRetryAfter('bientôt', t), null);
});

test('Suivi : après une panne réseau, réessaie vite (15 s, 30 s, 60 s…) puis revient à l’intervalle', async () => {
  let panne = true;
  let n = 0;
  const { s, avancer } = suivi({ appel: async () => { n++; if (panne) throw new ErreurUsage('reseau', 'réseau indisponible'); return corps(); } });
  await s.rafraichir();                 // échec 1 → réessai dans 15 s
  avancer(14e3); await s.rafraichir(); assert.strictEqual(n, 1);
  avancer(2e3); await s.rafraichir(); assert.strictEqual(n, 2); // échec 2 → 30 s
  avancer(29e3); await s.rafraichir(); assert.strictEqual(n, 2);
  avancer(2e3); await s.rafraichir(); assert.strictEqual(n, 3); // échec 3 → 60 s
  panne = false;
  avancer(61e3); await s.rafraichir(); assert.strictEqual(n, 4, 'reconnecté seul');
  assert.strictEqual(s.etat().h5, 48);
  assert.strictEqual(s.erreur, null);
  avancer(30e3); await s.rafraichir(); assert.strictEqual(n, 4, 'de nouveau au rythme normal');
});

test('Suivi : le recul réseau ne dépasse jamais l’intervalle normal', async () => {
  let n = 0;
  const { s, avancer } = suivi({ appel: async () => { n++; throw new ErreurUsage('reseau', 'x'); } });
  for (let i = 0; i < 8; i++) { await s.rafraichir(); avancer(121e3); }
  assert.strictEqual(n, 8, 'un essai toutes les 2 min au pire');
});

test('Suivi : un 429 respecte le Retry-After d’Anthropic (borné entre 1 et 30 min)', async () => {
  for (const [demande, attendu] of [[120000, 120], [5000, 60], [3 * 3600e3, 1800]]) {
    let n = 0;
    const { s, avancer } = suivi({ appel: async () => { n++; throw new ErreurUsage('limite', 'trop', { reessayerDansMs: demande }); } });
    await s.rafraichir();
    avancer((attendu - 2) * 1000); await s.rafraichir();
    assert.strictEqual(n, 1, `${demande} : encore en pause`);
    avancer(3000); await s.rafraichir();
    assert.strictEqual(n, 2, `${demande} : on réessaie après ${attendu} s`);
  }
});

test('Suivi : jeton refusé puis renouvelé par Claude Code, on réessaie sans attendre les 5 min', async () => {
  const d = dossier(1_794_000_000_000 + 7200e3);
  let refus = true;
  let n = 0;
  const { s, avancer } = suivi({ dossier: d, appel: async () => { n++; if (refus) throw new ErreurUsage('jeton', 'jeton refusé'); return corps(); } });
  await s.rafraichir();
  avancer(20e3); await s.rafraichir();
  assert.strictEqual(n, 1, 'toujours en pause : rien n’a changé');
  refus = false;
  const f = path.join(d, '.credentials.json');
  fs.writeFileSync(f, fs.readFileSync(f)); // Claude Code réécrit sa connexion
  fs.utimesSync(f, new Date(), new Date(Date.now() + 5000));
  avancer(5e3); await s.rafraichir();
  assert.strictEqual(n, 2);
  assert.strictEqual(s.etat().h5, 48);
});

test('Suivi : plusieurs fenêtres partagent une seule lecture', async () => {
  const d = dossier(1_794_000_000_000 + 7200e3);
  let t = 1_794_000_000_000;
  let n = 0;
  const appel = async () => { n++; return corps(); };
  const fenetres = [1, 2, 3].map((i) => new Suivi({ dossierClaude: d, maintenant: () => t, appel, id: `fenetre-${i}` }));
  for (const f of fenetres) await f.rafraichir();
  assert.strictEqual(n, 1, 'une seule fenêtre appelle');
  for (const f of fenetres) assert.strictEqual(f.etat().h5, 48, 'les autres reprennent sa lecture');
  t += 121e3;
  for (const f of fenetres) await f.rafraichir();
  assert.strictEqual(n, 2, 'toujours un seul appel par intervalle, pas un par fenêtre');
});

test('Suivi : une fenêtre qui appelle fait patienter les autres, qui reprennent sa réponse', async () => {
  const d = dossier(1_794_000_000_000 + 7200e3);
  const t = 1_794_000_000_000;
  let liberer;
  let n = 0;
  const lent = () => { n++; return new Promise((r) => { liberer = () => r(corps(12, 34)); }); };
  const a = new Suivi({ dossierClaude: d, maintenant: () => t, appel: lent, id: 'a' });
  const b = new Suivi({ dossierClaude: d, maintenant: () => t, appel: lent, id: 'b' });
  const pa = a.rafraichir();
  await b.rafraichir();
  assert.strictEqual(n, 1, 'b voit la réservation de a');
  liberer(); await pa;
  await b.rafraichir();
  assert.strictEqual(b.etat().h5, 12);
});

test('Suivi : une pause 429 vue par une fenêtre vaut pour toutes', async () => {
  const d = dossier(1_794_000_000_000 + 7200e3);
  let t = 1_794_000_000_000;
  let n = 0;
  const appel = async () => { n++; throw new ErreurUsage('limite', 'trop'); };
  const a = new Suivi({ dossierClaude: d, maintenant: () => t, appel, id: 'a' });
  await a.rafraichir();
  const b = new Suivi({ dossierClaude: d, maintenant: () => t, appel, id: 'b' });
  t += 60e3;
  await b.rafraichir();
  assert.strictEqual(n, 1, 'b respecte la pause de a');
});

test('Suivi : une fenêtre 5 h qui se termine déclenche une relecture sans attendre l’intervalle', async () => {
  let t0 = 1_794_000_000_000;
  let n = 0;
  const { s, avancer } = suivi({ appel: async () => { n++; return { five_hour: { utilization: n === 1 ? 90 : 3, resets_at: new Date(t0 + (n === 1 ? 70e3 : 5 * 3600e3)).toISOString() }, seven_day: null }; } });
  await s.rafraichir();
  avancer(75e3); // la fenêtre est finie, l'intervalle de 2 min ne l'est pas
  await s.rafraichir();
  assert.strictEqual(n, 2);
  assert.strictEqual(s.etat().h5, 3);
  assert.ok(s.etat().h5Fin, 'la nouvelle heure de remise à zéro est connue');
});

test('Suivi : un rafraîchissement forcé relit aussitôt, au plus une fois toutes les 10 s, et respecte un 429', async () => {
  let n = 0;
  let quota = false;
  const { s, avancer } = suivi({ appel: async () => { n++; if (quota) throw new ErreurUsage('limite', 'trop'); return corps(); } });
  await s.rafraichir();
  avancer(11e3); await s.rafraichir({ forcer: true });
  assert.strictEqual(n, 2);
  avancer(3e3); await s.rafraichir({ forcer: true });
  assert.strictEqual(n, 2, 'pas de rafale de clics');
  quota = true;
  avancer(11e3); await s.rafraichir({ forcer: true });
  assert.strictEqual(n, 3);
  avancer(11e3); await s.rafraichir({ forcer: true });
  assert.strictEqual(n, 3, 'un forçage ne passe pas outre une pause 429');
});

test('Suivi : le cache partagé n’est jamais lu à moitié écrit et ne contient jamais le jeton', async () => {
  const d = dossier(Date.now() + 7200e3);
  const s = new Suivi({ dossierClaude: d, appel: async () => corps(), maintenant: () => Date.now() });
  await s.rafraichir();
  const restes = fs.readdirSync(d).filter((n) => n.endsWith('.tmp'));
  assert.deepStrictEqual(restes, [], 'pas de fichier temporaire oublié');
  assert.ok(!fs.readFileSync(path.join(d, 'usage-bar-cache.json'), 'utf8').includes(JETON));
  assert.ok(!fs.existsSync(path.join(d, 'usage-bar-appel.json')), 'la réservation est libérée');
});

test('Suivi : un cache corrompu est ignoré sans casser le démarrage', () => {
  const d = dossier();
  fs.writeFileSync(path.join(d, 'usage-bar-cache.json'), '{"a": 12, "h5": ');
  const s = new Suivi({ dossierClaude: d, appel: async () => corps() });
  assert.strictEqual(s.etat(), null);
});

test('Suivi : etat donne l’heure exacte de la lecture (pour le rythme d’usage)', async () => {
  const { s, maintenant } = suivi();
  const avant = maintenant();
  await s.rafraichir();
  assert.strictEqual(s.etat().lu, avant);
});
