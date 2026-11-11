// node --test vscode/claude-usage-bar
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { lireJeton, analyser, demander, Suivi, ErreurUsage, ANCIEN, PERIME } = require('./usage');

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
