// node --test vscode/claude-usage-bar
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { vide, lire, agreger, total, detail, actifs } = require('./agents');

const ligne = (o) => JSON.stringify(o) + '\n';
const assistant = (model, content, side = false) => ligne({ type: 'assistant', isSidechain: side, message: { model, usage: { output_tokens: 1 }, content } });
const appel = (type) => [{ type: 'tool_use', id: 'x', name: 'Agent', input: { subagent_type: type } }];

function fichier(contenu) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cub-')), 's.jsonl');
  fs.writeFileSync(f, contenu);
  return f;
}

test('compte les délégations par agent et les messages par modèle', () => {
  const f = fichier(
    assistant('claude-sonnet-5-5', appel('trouve')) + assistant('claude-sonnet-5-5', appel('Explore')) +
    assistant('claude-sonnet-5-5', appel('trouve')) + assistant('claude-haiku-5-5', [{ type: 'text', text: 'ok' }], true));
  const e = lire(f, vide());
  assert.deepStrictEqual(e.agents, { trouve: 2, Explore: 1 });
  assert.strictEqual(total(e), 3);
  assert.deepStrictEqual(e.modeles, { 'session sonnet-5-5': 3, 'sous-agent haiku-5-5': 1 });
});

test('un appel fait par un sous-agent lui-même n\'est pas compté comme une délégation de la session', () => {
  const e = lire(fichier(assistant('claude-haiku-5-5', appel('trouve'), true)), vide());
  assert.strictEqual(total(e), 0);
});

test('lecture incrémentale : seuls les octets ajoutés sont lus, sans double compte', () => {
  const f = fichier(assistant('claude-sonnet-5-5', appel('trouve')));
  let e = lire(f, vide());
  e = lire(f, e);
  assert.strictEqual(total(e), 1);
  fs.appendFileSync(f, assistant('claude-sonnet-5-5', appel('logs')));
  e = lire(f, e);
  assert.deepStrictEqual(e.agents, { trouve: 1, logs: 1 });
});

test('une ligne encore incomplète est attendue, pas perdue', () => {
  const f = fichier(assistant('claude-sonnet-5-5', appel('trouve')) + '{"type":"assistant","mess');
  let e = lire(f, vide());
  assert.strictEqual(total(e), 1);
  fs.writeFileSync(f, assistant('claude-sonnet-5-5', appel('trouve')) + assistant('claude-sonnet-5-5', appel('logs')));
  e = lire(f, e);
  assert.deepStrictEqual(e.agents, { trouve: 1, logs: 1 });
});

test('un fichier qui rétrécit repart de zéro', () => {
  const f = fichier(assistant('claude-sonnet-5-5', appel('trouve')) + assistant('claude-sonnet-5-5', appel('trouve')));
  let e = lire(f, vide());
  fs.writeFileSync(f, assistant('claude-sonnet-5-5', appel('logs')));
  e = lire(f, e);
  assert.deepStrictEqual(e.agents, { logs: 1 });
});

test('ligne illisible ignorée, détail en français', () => {
  const e = lire(fichier('pas du json "type":"assistant"\n' + assistant('claude-opus-5-5', appel('relecteur'))), vide());
  assert.match(detail(e), /1 délégation\(s\)/);
  assert.match(detail(e), /relecteur ×1/);
  assert.match(detail(e), /session opus-5-5 : 1 msg/);
});

test('aucun appel : le détail le dit', () => {
  assert.match(detail(vide()), /aucun appel/);
});

test('les journaux de sous-agents ajoutent leurs messages par modèle sans toucher aux délégations', () => {
  const principal = lire(fichier(assistant('claude-sonnet-5-5', appel('trouve'))), vide());
  const sa = lire(fichier(assistant('claude-haiku-5-5', [{ type: 'text', text: 'a' }], true) + assistant('claude-haiku-5-5', [{ type: 'text', text: 'b' }], true)), vide());
  const r = agreger(principal, [sa]);
  assert.strictEqual(total(r), 1);
  assert.strictEqual(r.modeles['sous-agent haiku-5-5'], 2);
  assert.strictEqual(principal.modeles['sous-agent haiku-5-5'], undefined); // l'état de la session n'est pas modifié
});

test('les agents actifs sont ceux dont le journal a bougé il y a moins de 20 secondes', () => {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'cub-act-'));
  const maintenant = Date.now();
  const f = (nom, ageSecondes) => {
    const p = path.join(dossier, nom);
    fs.writeFileSync(p, '{}\n');
    const t = new Date(maintenant - ageSecondes * 1000);
    fs.utimesSync(p, t, t);
  };
  f('agent-a.jsonl', 3);     // en cours
  f('agent-b.jsonl', 15);    // en cours
  f('agent-c.jsonl', 60);    // fini
  f('notes.txt', 1);         // pas un journal d'agent
  assert.strictEqual(actifs(dossier, maintenant), 2);
});

test('sans dossier de sous-agents, aucun actif', () => {
  assert.strictEqual(actifs('/chemin/qui/nexiste/pas'), 0);
});

test('le détail annonce les agents actifs', () => {
  const e = vide();
  e.actifs = 2;
  assert.match(detail(e), /2 actif\(s\) maintenant/);
});

// ---- 0.13.0 : gros journaux ----

test('lecture par morceaux : même résultat qu’en une fois, lignes à cheval sur deux morceaux comprises', () => {
  let contenu = '';
  for (let i = 0; i < 300; i++) contenu += assistant('claude-sonnet-5-5', i % 3 ? [{ type: 'text', text: 'x'.repeat(i * 7) }] : appel(`agent-${i % 4}`));
  const f = fichier(contenu);
  const enUneFois = lire(f, vide(), { morceau: 1 << 30, budget: 1 << 30 });
  const parMorceaux = lire(f, vide(), { morceau: 333, budget: 1 << 30 });
  assert.deepStrictEqual(parMorceaux.agents, enUneFois.agents);
  assert.deepStrictEqual(parMorceaux.modeles, enUneFois.modeles);
  assert.strictEqual(parMorceaux.offset, fs.statSync(f).size);
});

test('budget par passage : un gros journal est lu en plusieurs passages, sans rien perdre ni compter deux fois', () => {
  let contenu = '';
  // lignes de longueurs variées : les morceaux ne tombent presque jamais pile sur une fin de ligne
  for (let i = 0; i < 200; i++) contenu += assistant('claude-sonnet-5-5', [...appel('trouve'), { type: 'text', text: 'z'.repeat((i * 37) % 251) }]);
  const f = fichier(contenu);
  let e = lire(f, vide(), { morceau: 1000, budget: 3000 });
  assert.strictEqual(e.enRetard, true, 'pas tout lu d’un coup');
  let passages = 1;
  while (e.enRetard) { e = lire(f, e, { morceau: 1000, budget: 3000 }); passages++; }
  assert.ok(passages > 3, `${passages} passages`);
  assert.strictEqual(total(e), 200);
});

test('une ligne plus grosse que le budget finit quand même par être lue', () => {
  const geante = assistant('claude-sonnet-5-5', [{ type: 'text', text: 'y'.repeat(50000) }, ...appel('logs')]);
  const f = fichier(geante + assistant('claude-sonnet-5-5', appel('trouve')));
  let e = vide();
  for (let i = 0; i < 100 && (i === 0 || e.enRetard); i++) e = lire(f, e, { morceau: 4096, budget: 8192 });
  assert.deepStrictEqual(e.agents, { logs: 1, trouve: 1 });
});

test('caractères accentués coupés entre deux morceaux : aucun octet perdu', () => {
  const f = fichier(assistant('claude-sonnet-5-5', [{ type: 'text', text: 'é'.repeat(5000) }]) + assistant('claude-sonnet-5-5', appel('Explore')));
  const e = lire(f, vide(), { morceau: 777, budget: 1 << 30 });
  assert.deepStrictEqual(e.agents, { Explore: 1 });
  assert.strictEqual(e.offset, fs.statSync(f).size);
});
