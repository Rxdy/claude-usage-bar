const test = require('node:test');
const assert = require('node:assert');
const { regrouper, veilleDetectee } = require('./cadence');

// Minuteurs simulés : le temps n'avance que quand on le demande.
function horloge() {
  let t = 0;
  let suivants = [];
  return {
    programmer: (fn, ms) => { const m = { fn, a: t + ms }; suivants.push(m); return m; },
    annuler: (m) => { suivants = suivants.filter((x) => x !== m); },
    avancer(ms) {
      t += ms;
      for (const m of suivants.filter((x) => x.a <= t)) { suivants = suivants.filter((x) => x !== m); m.fn(); }
    },
  };
}

test('regrouper : une rafale donne un seul passage, au bout du délai', () => {
  const h = horloge();
  let n = 0;
  const f = regrouper(() => n++, 1000, h);
  for (let i = 0; i < 10; i++) { f(); h.avancer(50); }
  assert.strictEqual(n, 0);
  h.avancer(500);
  assert.strictEqual(n, 1);
});

test('regrouper : des écritures continues ne bloquent jamais le rafraîchissement', () => {
  const h = horloge();
  let n = 0;
  const f = regrouper(() => n++, 1000, h);
  // Claude écrit toutes les 200 ms pendant 10 s : un anti-rebond classique ne passerait jamais.
  for (let i = 0; i < 50; i++) { f(); h.avancer(200); }
  assert.ok(n >= 9, `au moins un passage par seconde, vu ${n}`);
});

test('regrouper : annuler empêche le passage prévu', () => {
  const h = horloge();
  let n = 0;
  const f = regrouper(() => n++, 1000, h);
  f();
  assert.strictEqual(f.enAttente(), true);
  f.annuler();
  h.avancer(2000);
  assert.strictEqual(n, 0);
  assert.strictEqual(f.enAttente(), false);
});

test('veilleDetectee : un battement très en retard signale une sortie de veille', () => {
  assert.strictEqual(veilleDetectee(0, 1_000_000, 30000), false, 'pas de battement précédent');
  assert.strictEqual(veilleDetectee(1_000_000, 1_030_500, 30000), false, 'battement normal');
  assert.strictEqual(veilleDetectee(1_000_000, 1_000_000 + 45 * 60000, 30000), true, '45 min de veille');
  assert.strictEqual(veilleDetectee(1_000_000, 1_000_000 + 50000, 10000), false, 'au moins une minute d’écart');
});
