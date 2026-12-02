const test = require('node:test');
const assert = require('node:assert');
const aff = require('./affichage');

// Largeur « visuelle » d'un texte de bloc : on compte les caractères hors icône. Chiffres et U+2007 ont la même
// largeur, « % », « ~ », « ? », « – » occupent chacun une place ; deux textes de même gabarit ne font pas sauter la barre.
const gabarit = (texte) => texte.replace(/^\$\([a-z-]+\) /, '').replace(/[0-9 ]/g, '9').replace(/[~?–]/g, 'x').replace(/x%/, '9%');

test('jauge : même largeur pour 0, 5, 42, 100 %, fraîche ou ancienne', () => {
  const textes = [0, 5, 42, 99, 100].flatMap((p) => [aff.jauge('clock', p).text, aff.jauge('clock', p, { ancien: true }).text]);
  const formes = new Set(textes.map((t) => t.length));
  assert.strictEqual(formes.size, 1, `longueurs différentes : ${[...formes]}`);
  const g = new Set(textes.map(gabarit));
  assert.strictEqual(g.size, 2, 'seul le repère final change de caractère (« ~ » ou espace chiffre)');
});

test('jauge vide (« ? », « – ») : même longueur qu’une jauge chiffrée', () => {
  const ref = aff.jauge('clock', 42).text.length;
  assert.strictEqual(aff.jaugeVide('clock', '?').text.length, ref);
  assert.strictEqual(aff.jaugeVide('clock', '–').text.length, ref);
});

test('jauge : complète avec l’espace chiffre U+2007, jamais une espace ordinaire ou insécable', () => {
  const t = aff.jauge('layers', 5).text;
  assert.ok(t.includes('  ' + '5%'), t);
  assert.ok(!/ /.test(t), 'pas d’espace insécable, plus étroite qu’un chiffre');
});

test('jauge : valeurs hors bornes ou invalides ne cassent pas la largeur', () => {
  const ref = aff.jauge('clock', 42).text.length;
  for (const v of [-3, 1234, NaN, undefined, '17']) assert.strictEqual(aff.jauge('clock', v).text.length, ref, String(v));
});

test('jauge : couleur par niveau, fond d’alerte à partir de 95 %', () => {
  assert.strictEqual(aff.jauge('clock', 0).color, undefined);
  assert.strictEqual(aff.jauge('clock', 10).color, aff.DEGRADE[0]);
  assert.strictEqual(aff.jauge('clock', 50).color, aff.DEGRADE[2]);
  assert.strictEqual(aff.jauge('clock', 94).color, aff.DEGRADE[4]);
  const alerte = aff.jauge('clock', 95);
  assert.strictEqual(alerte.color, undefined);
  assert.strictEqual(alerte.fond, 'statusBarItem.errorBackground');
});

test('niveau : 0 pour 0 %, de 1 à 5 sinon', () => {
  assert.deepStrictEqual([0, 1, 19, 30, 50, 70, 90, 100, 150].map(aff.niveau), [0, 1, 1, 2, 3, 4, 5, 5, 5]);
});

test('reste : jours, heures, minutes, et « maintenant » une fois passé', () => {
  const t = 1_800_000_000_000;
  const s = t / 1000;
  assert.strictEqual(aff.reste(s + 2 * 86400 + 3 * 3600, t), '2j 3h');
  assert.strictEqual(aff.reste(s + 3600 + 5 * 60, t), '1h05');
  assert.strictEqual(aff.reste(s + 7 * 60, t), '7min');
  assert.strictEqual(aff.reste(s - 10, t), 'maintenant');
  assert.strictEqual(aff.reste(NaN, t), 'maintenant');
});

test('age : formulations', () => {
  assert.strictEqual(aff.age(30), 'à l\'instant');
  assert.strictEqual(aff.age(600), 'il y a 10 min');
  assert.strictEqual(aff.age(3 * 3600), 'il y a 3 h');
});

test('jauge de contexte : rouge dès 15 %, échelle plus serrée que celle des limites', () => {
  const c = (p) => aff.jauge('layers', p, { contexte: true });
  assert.strictEqual(c(0).color, undefined);
  assert.strictEqual(c(3).color, aff.DEGRADE[0]);
  assert.strictEqual(c(6).color, aff.DEGRADE[1]);
  assert.strictEqual(c(10).color, aff.DEGRADE[2]);
  assert.strictEqual(c(13).color, aff.DEGRADE[3]);
  for (const p of [15, 17, 20, 50]) assert.strictEqual(c(p).color, aff.DEGRADE[4], String(p));
  assert.strictEqual(aff.jauge('clock', 15).color, aff.DEGRADE[0]); // les limites gardent l'échelle par 20 %
});
