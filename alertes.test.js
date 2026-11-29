const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Alertes } = require('./alertes');

const dossier = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cub-alertes-'));
const FIN = 1_800_000_000;

test('une alerte par seuil : 80 % puis 95 %, jamais deux fois', () => {
  const a = new Alertes(dossier());
  assert.strictEqual(a.aSignaler('h5', 50, FIN), null);
  assert.strictEqual(a.aSignaler('h5', 81, FIN), 80);
  assert.strictEqual(a.aSignaler('h5', 85, FIN), null);
  assert.strictEqual(a.aSignaler('h5', 96, FIN), 95);
  assert.strictEqual(a.aSignaler('h5', 99, FIN), null);
});

test('un saut direct à 95 % ne donne qu’une alerte, et 80 % n’arrive pas après coup', () => {
  const a = new Alertes(dossier());
  assert.strictEqual(a.aSignaler('sem', 97, FIN), 95);
  assert.strictEqual(a.aSignaler('sem', 82, FIN), null);
});

test('plusieurs fenêtres VS Code : une seule notification au total', () => {
  const d = dossier();
  const fenetres = [new Alertes(d), new Alertes(d), new Alertes(d)];
  const donnees = fenetres.map((a) => a.aSignaler('h5', 88, FIN)).filter(Boolean);
  assert.deepStrictEqual(donnees, [80]);
});

test('après un rechargement, une alerte déjà donnée ne revient pas', () => {
  const d = dossier();
  assert.strictEqual(new Alertes(d).aSignaler('h5', 90, FIN), 80);
  assert.strictEqual(new Alertes(d).aSignaler('h5', 90, FIN), null);
});

test('une nouvelle fenêtre de limite (autre fin) réarme les alertes', () => {
  const a = new Alertes(dossier());
  assert.strictEqual(a.aSignaler('h5', 90, FIN), 80);
  assert.strictEqual(a.aSignaler('h5', 90, FIN + 18000), 80);
  assert.strictEqual(a.aSignaler('sem', 90, FIN), 80, 'la limite semaine a ses propres alertes');
});

test('les repères de plus d’une semaine sont nettoyés', () => {
  const d = dossier();
  new Alertes(d).aSignaler('h5', 90, FIN);
  const rep = path.join(d, 'usage-bar-alertes');
  const [nom] = fs.readdirSync(rep);
  const vieux = new Date(Date.now() - 9 * 86400e3);
  fs.utimesSync(path.join(rep, nom), vieux, vieux);
  new Alertes(d);
  assert.deepStrictEqual(fs.readdirSync(rep), []);
});

test('disque en lecture seule : on alerte quand même, une fois par fenêtre', () => {
  const d = dossier();
  fs.writeFileSync(path.join(d, 'usage-bar-alertes'), 'un fichier à la place du dossier');
  const a = new Alertes(d);
  assert.strictEqual(a.aSignaler('h5', 90, FIN), 80);
  assert.strictEqual(a.aSignaler('h5', 90, FIN), null);
});
