const test = require('node:test');
const assert = require('node:assert');
const { choisir } = require('./sessions');

const T = 1_800_000_000_000;
const s = (f, mtime, naissance = 0) => ({ f, size: 1, mtime, naissance });

test('aucune session : rien à suivre', () => {
  assert.deepStrictEqual(choisir(null, [], T), { session: null, autresActives: 0 });
});

test('première fois : la plus récemment modifiée', () => {
  assert.strictEqual(choisir(null, [s('a', T - 5000), s('b', T - 1000)], T).session.f, 'b');
});

test('deux Claude en parallèle : on reste sur la session suivie, sans sauter de l’une à l’autre', () => {
  // a est suivie ; b, née bien avant, vient d'écrire une ligne
  const r = choisir(s('a', T - 800), [s('a', T - 800, T - 3600e3), s('b', T - 100, T - 7200e3)], T);
  assert.strictEqual(r.session.f, 'a');
  assert.strictEqual(r.autresActives, 1, 'l’autre session active est signalée');
});

test('/clear : la nouvelle session, née après la dernière écriture de l’ancienne, est suivie tout de suite', () => {
  const r = choisir(s('a', T - 3000), [s('a', T - 3000, T - 3600e3), s('b', T - 500, T - 2500)], T);
  assert.strictEqual(r.session.f, 'b');
  assert.strictEqual(r.autresActives, 1, 'l’ancienne a écrit il y a moins d’une minute');
});

test('session suivie endormie depuis plus d’une minute : on passe à la plus récente', () => {
  const r = choisir(s('a', T - 61000), [s('a', T - 61000, T - 3600e3), s('b', T - 100, T - 7200e3)], T);
  assert.strictEqual(r.session.f, 'b');
  assert.strictEqual(r.autresActives, 0);
});

test('session suivie supprimée : on prend la plus récente', () => {
  assert.strictEqual(choisir(s('disparue', T), [s('b', T - 100)], T).session.f, 'b');
});

test('système sans date de création : on se fie à l’inactivité seule', () => {
  assert.strictEqual(choisir(s('a', T - 3000), [s('a', T - 3000), s('b', T - 500)], T).session.f, 'a');
  assert.strictEqual(choisir(s('a', T - 70000), [s('a', T - 70000), s('b', T - 500)], T).session.f, 'b');
});
