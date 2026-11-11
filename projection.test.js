const test = require('node:test');
const assert = require('node:assert');
const { Projection } = require('./projection');

const MIN = 60000;

test('Projection : pas assez de recul, aucune estimation', () => {
  const p = new Projection();
  p.ajouter(0, 10, 9999);
  p.ajouter(5 * MIN, 12, 9999);
  assert.strictEqual(p.estimer(5 * MIN), null);
});

test('Projection : limite atteinte avant la fin de la fenêtre', () => {
  const p = new Projection();
  p.ajouter(0, 10, 100000); // fin dans 100 000 s
  p.ajouter(30 * MIN, 40, 100000); // 1 % par minute
  const r = p.estimer(30 * MIN);
  assert.strictEqual(r.atteinteMs, 30 * MIN + 60 * MIN);
});

test('Projection : la fenêtre se termine avant la limite, on donne le pourcentage final', () => {
  const p = new Projection();
  const fin = (60 * MIN + 30 * MIN) / 1000; // fin 60 min après le dernier relevé
  p.ajouter(0, 10, fin);
  p.ajouter(30 * MIN, 20, fin); // 1/3 % par minute -> +20 en 60 min
  assert.deepStrictEqual(p.estimer(30 * MIN), { finPct: 40 });
});

test('Projection : une nouvelle fenêtre ou une baisse repart de zéro', () => {
  const p = new Projection();
  p.ajouter(0, 50, 1);
  p.ajouter(30 * MIN, 60, 1);
  p.ajouter(40 * MIN, 5, 2);
  assert.strictEqual(p.releves.length, 1);
  assert.strictEqual(p.estimer(40 * MIN), null);
});

test('Projection : une valeur qui ne monte pas ne donne rien', () => {
  const p = new Projection();
  p.ajouter(0, 30, 5);
  p.ajouter(30 * MIN, 30, 5);
  assert.strictEqual(p.estimer(30 * MIN), null);
});
