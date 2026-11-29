const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Contexte, lireTokens } = require('./contexte');

const assistant = (input, lu = 0, cree = 0, extra = {}) => JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: input, cache_read_input_tokens: lu, cache_creation_input_tokens: cree } }, ...extra });
const outil = (taille) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x'.repeat(taille) }] } });

function journal(lignes) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cub-ctx-')), 'session.jsonl');
  fs.writeFileSync(f, lignes.join('\n') + '\n');
  return f;
}
const session = (f) => { const st = fs.statSync(f); return { f, size: st.size, mtime: st.mtimeMs }; };

test('lireTokens : additionne entrée, cache lu et cache créé du dernier message de l’assistant', () => {
  const f = journal([assistant(10), assistant(100, 2000, 300)]);
  assert.strictEqual(lireTokens(f, fs.statSync(f).size), 2400);
});

test('lireTokens : ignore les messages des sous-agents et les lignes illisibles', () => {
  const f = journal([assistant(500), assistant(9, 0, 0, { isSidechain: true }), '{"usage": cassé']);
  assert.strictEqual(lireTokens(f, fs.statSync(f).size), 500);
});

test('lireTokens : retrouve le dernier message derrière une grosse sortie d’outil (1 Mo)', () => {
  const f = journal([assistant(4242), outil(1_000_000)]);
  assert.strictEqual(lireTokens(f, fs.statSync(f).size), 4242);
});

test('lireTokens : une ligne en cours d’écriture (coupée) ne fausse rien', () => {
  const f = journal([assistant(700)]);
  fs.appendFileSync(f, assistant(999).slice(0, 40)); // pas encore de fin de ligne
  assert.strictEqual(lireTokens(f, fs.statSync(f).size), 700);
});

test('Contexte : calcule le pourcentage de la fenêtre', () => {
  const f = journal([assistant(250000)]);
  assert.deepStrictEqual(new Contexte().lire(session(f), 1000000), { tokens: 250000, pct: 25 });
});

test('Contexte : garde la dernière valeur de la session quand le dernier message est hors de portée', () => {
  const f = journal([assistant(123456)]);
  const c = new Contexte();
  assert.strictEqual(c.lire(session(f), 1000000).tokens, 123456);
  fs.appendFileSync(f, outil(5_000_000) + '\n'); // bien au-delà de toutes les fenêtres de lecture
  assert.strictEqual(c.lire(session(f), 1000000).tokens, 123456, 'la jauge ne disparaît pas');
});

test('Contexte : une nouvelle session ne reprend pas la valeur de l’ancienne', () => {
  const c = new Contexte();
  c.lire(session(journal([assistant(800000)])), 1000000);
  assert.strictEqual(c.lire(session(journal(['{"type":"user"}'])), 1000000), null);
});

test('Contexte : fichier disparu entre deux passages, la dernière valeur reste', () => {
  const f = journal([assistant(4000)]);
  const c = new Contexte();
  const s = session(f);
  c.lire(s, 1000000);
  fs.unlinkSync(f);
  assert.strictEqual(c.lire({ ...s, size: s.size + 10 }, 1000000).tokens, 4000);
});

test('Contexte : ne relit pas un journal inchangé', () => {
  const f = journal([assistant(10)]);
  const c = new Contexte();
  const s = session(f);
  c.lire(s, 1000);
  fs.writeFileSync(f, assistant(20) + '\n'); // contenu changé mais on garde les mêmes taille/date annoncées
  assert.strictEqual(c.lire(s, 1000).tokens, 10);
});

test('Contexte : sans session, rien', () => {
  assert.strictEqual(new Contexte().lire(null, 1000), null);
});

test('lireTokens : un message <synthetic> (interruption, erreur) à 0 token ne fait pas tomber le contexte à 0 %', () => {
  const synthetique = JSON.stringify({ type: 'assistant', message: { model: '<synthetic>', usage: { input_tokens: 0, output_tokens: 0 } } });
  const f = journal([assistant(612000), synthetique]);
  assert.strictEqual(lireTokens(f, fs.statSync(f).size), 612000);
});
