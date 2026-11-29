// Tests de bout en bout de l'extension, avec un VS Code simulé : vrais fichiers de session, vraie surveillance
// (fs.watch), vrais minuteurs. Seul l'appel à Anthropic est simulé.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { ErreurUsage } = require('./usage');

const corps = (h5 = 48, sem = 66) => ({
  five_hour: { utilization: h5, resets_at: new Date(Date.now() + 5 * 3600e3).toISOString() },
  seven_day: { utilization: sem, resets_at: new Date(Date.now() + 3 * 86400e3).toISOString() },
});
const assistant = (input) => JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: input } } });

let vscodeCourant = null;
const chargerOriginal = Module._load;
Module._load = function (requete, ...reste) {
  if (requete === 'vscode') return vscodeCourant;
  return chargerOriginal.call(this, requete, ...reste);
};

function fauxVscode(espace, config) {
  const elements = [];
  const ecouteurs = { focus: [], config: [], dossiers: [] };
  const commandes = new Map();
  const abonnement = (liste) => (fn) => { liste.push(fn); return { dispose() {} }; };
  return {
    elements, ecouteurs, commandes, config,
    el: (nom) => elements.find((e) => e.name === nom),
    StatusBarAlignment: { Left: 1, Right: 2 },
    ProgressLocation: { Window: 10 },
    ThemeColor: class { constructor(id) { this.id = id; } },
    window: {
      state: { focused: false }, // la fenêtre n'a PAS le focus : la barre doit vivre quand même
      createStatusBarItem() {
        const it = { text: '', visible: false, historique: [], show() { this.visible = true; this.historique.push(this.text); }, hide() { this.visible = false; }, dispose() {} };
        elements.push(it);
        return it;
      },
      onDidChangeWindowState: abonnement(ecouteurs.focus),
      avertissements: [],
      showWarningMessage(m) { this.avertissements.push(m); }, withProgress(o, fn) { return fn(); }, showTextDocument() {},
    },
    workspace: {
      workspaceFolders: [{ uri: { fsPath: espace } }],
      getConfiguration: () => ({ get: (k) => config[k] }),
      onDidChangeConfiguration: abonnement(ecouteurs.config),
      onDidChangeWorkspaceFolders: abonnement(ecouteurs.dossiers),
      ouverts: [],
      async openTextDocument(f) { this.ouverts.push(f); return {}; },
    },
    commands: { registerCommand(nom, fn) { commandes.set(nom, fn); return { dispose() {} }; } },
  };
}

// Un poste simulé : dossier Claude, connexion, dossier de travail et son journal de session.
function poste({ config = {}, appel = async () => corps(), ...options } = {}) {
  const claude = options.claude || fs.mkdtempSync(path.join(os.tmpdir(), 'cub-ext-claude-'));
  fs.writeFileSync(path.join(claude, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'jeton-de-test', expiresAt: Date.now() + 3600e3 } }));
  const espace = options.espace || fs.mkdtempSync(path.join(os.tmpdir(), 'cub-ext-espace-'));
  const projet = path.join(claude, 'projects', espace.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(projet, { recursive: true });
  const journal = path.join(projet, 'session.jsonl');
  if (!options.garderJournal) fs.writeFileSync(journal, options.journal || assistant(100000) + '\n');
  const vs = fauxVscode(espace, { refreshSeconds: 30, usageRefreshSeconds: 120, contextWindow: 1000000, showAgents: true, recapThreshold: 30, layout: 'separe', ...config });
  vs.claude = claude;
  vscodeCourant = vs;
  delete require.cache[require.resolve('./extension')];
  const ext = require('./extension');
  const context = { subscriptions: [] };
  ext.activate(context, { dossierClaude: claude, appel, rafaleMs: 150, reculReseauMs: 150, forcageMinMs: 100, recap: options.recap || path.join(claude, 'pas-de-recap') });
  const arreter = () => { for (const s of context.subscriptions) s.dispose(); };
  return { vs, claude, espace, journal, arreter, ctx: () => vs.el('Claude : contexte'), h5: () => vs.el('Claude : limite 5 h'), sem: () => vs.el('Claude : limite semaine') };
}

async function attendre(condition, delaiMs = 4000, message = 'condition jamais remplie') {
  const fin = Date.now() + delaiMs;
  while (Date.now() < fin) {
    if (condition()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(message);
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

test('démarrage : contexte et limites affichés', async () => {
  const p = poste();
  try {
    await attendre(() => p.h5().text.includes('48%'), 2000, 'limite 5 h jamais affichée');
    assert.ok(p.ctx().text.includes('10%'), p.ctx().text);
    assert.ok(p.sem().text.includes('66%'), p.sem().text);
  } finally { p.arreter(); }
});

test('fenêtre sans le focus : le contexte suit quand même la session en direct', async () => {
  const p = poste();
  try {
    await attendre(() => p.ctx().text.includes('10%'));
    fs.appendFileSync(p.journal, assistant(420000) + '\n');
    await attendre(() => p.ctx().text.includes('42%'), 3000, 'la barre est restée figée sans le focus');
  } finally { p.arreter(); }
});

test('Claude écrit sans arrêt : la barre se met à jour pendant l’écriture, pas seulement après', async () => {
  const p = poste();
  try {
    await attendre(() => p.ctx().text.includes('10%'));
    const vus = new Set();
    for (let i = 1; i <= 25; i++) {
      fs.appendFileSync(p.journal, assistant(100000 + i * 10000) + '\n'); // une écriture toutes les 60 ms
      await pause(60);
      vus.add(p.ctx().text);
    }
    assert.ok(vus.size >= 4, `trop peu de mises à jour pendant l'écriture : ${vus.size}`);
  } finally { p.arreter(); }
});

test('réseau coupé au démarrage : « ? », puis la valeur revient seule', async () => {
  let panne = true;
  const p = poste({ config: { refreshSeconds: 0.2 }, appel: async () => { if (panne) throw new ErreurUsage('reseau', 'réseau indisponible'); return corps(21, 7); } });
  try {
    await attendre(() => p.h5().text.includes('?') && /réseau indisponible/.test(p.h5().tooltip), 2000, 'la panne n’est pas expliquée au survol');
    panne = false;
    await attendre(() => p.h5().text.includes('21%'), 4000, 'pas de reconnexion automatique');
    assert.ok(p.sem().text.includes('7%'));
  } finally { p.arreter(); }
});

test('clic sur une limite : relecture immédiate', async () => {
  let valeur = 30;
  const p = poste({ appel: async () => corps(valeur, 10) });
  try {
    await attendre(() => p.h5().text.includes('30%'));
    valeur = 31;
    await pause(120); // au-delà de l'intervalle minimal entre deux forçages (100 ms dans ce test, 10 s en vrai)
    await p.vs.commandes.get('claudeUsageBar.rafraichir')();
    await attendre(() => p.h5().text.includes('31%'), 1000, 'le clic n’a pas relu la limite');
  } finally { p.arreter(); }
});

test('largeur fixe : tous les textes d’une jauge ont la même longueur, de « ? » à 100 %', async () => {
  let panne = true;
  const p = poste({ config: { refreshSeconds: 0.2 }, appel: async () => { if (panne) throw new ErreurUsage('reseau', 'x'); return corps(3, 3); } });
  try {
    await attendre(() => p.h5().text.includes('?'));
    panne = false;
    await attendre(() => p.h5().text.includes('3%'));
    // Une autre fenêtre VS Code publie ses lectures dans le cache partagé : celle-ci les reprend.
    const cache = path.join(p.vs.claude, 'usage-bar-cache.json');
    for (const v of [57, 100]) {
      await pause(5); // une lecture strictement plus récente que celle de cette fenêtre
      fs.writeFileSync(cache, JSON.stringify({ h5: { pct: v, fin: null }, sem: { pct: v, fin: null }, a: Date.now() }));
      await attendre(() => p.h5().text.includes(`${v}%`), 2000, `lecture partagée à ${v} % non reprise : ${p.h5().historique.join(' | ')} — cache : ${fs.readFileSync(cache, 'utf8')}`);
    }
    const longueurs = new Set(p.h5().historique.map((t) => t.length));
    assert.strictEqual(longueurs.size, 1, `la jauge change de largeur : ${p.h5().historique.join(' | ')}`);
    assert.ok(p.h5().historique.length >= 4);
  } finally { p.arreter(); }
});

test('changement de réglage : appliqué tout de suite, sans recharger VS Code', async () => {
  const p = poste();
  try {
    await attendre(() => p.h5().text.includes('48%'));
    p.vs.config.layout = 'unique';
    for (const fn of p.vs.ecouteurs.config) fn({ affectsConfiguration: (s) => s === 'claudeUsageBar' });
    await attendre(() => p.ctx().text.includes('48%') && p.ctx().text.includes('66%'), 1000, 'disposition unique non appliquée');
    assert.strictEqual(p.h5().visible, false);
  } finally { p.arreter(); }
});

test('arrêt de l’extension : plus aucune mise à jour ensuite', async () => {
  const p = poste({ config: { refreshSeconds: 0.2 } });
  await attendre(() => p.ctx().text.includes('10%'));
  p.arreter();
  const avant = p.ctx().historique.length;
  fs.appendFileSync(p.journal, assistant(900000) + '\n');
  await pause(800);
  assert.strictEqual(p.ctx().historique.length, avant);
});

test('session créée après le démarrage : prise en compte sans recharger', async () => {
  const p = poste({ config: { refreshSeconds: 0.2 } });
  try {
    await attendre(() => p.ctx().text.includes('10%'));
    const nouvelle = path.join(path.dirname(p.journal), 'nouvelle.jsonl');
    await pause(20);
    fs.writeFileSync(nouvelle, assistant(730000) + '\n');
    await attendre(() => p.ctx().text.includes('73%'), 3000, 'la nouvelle session n’a pas été suivie');
  } finally { p.arreter(); }
});

// ---- 0.13.0 ----

test('alerte à 80 % : une seule notification pour deux fenêtres VS Code, et pas de nouvelle après rechargement', async () => {
  const a = poste({ appel: async () => corps(86, 10) });
  let b;
  try {
    await attendre(() => a.h5().text.includes('86%'));
    b = poste({ claude: a.claude, espace: a.espace, garderJournal: true, appel: async () => corps(86, 10) });
    await attendre(() => b.h5().text.includes('86%'));
    await pause(100);
    const total = a.vs.window.avertissements.length + b.vs.window.avertissements.length;
    assert.strictEqual(total, 1, `notifications : ${[...a.vs.window.avertissements, ...b.vs.window.avertissements].join(' / ')}`);
    assert.match(a.vs.window.avertissements[0], /Limite 5 h à 86 %/);
  } finally { a.arreter(); if (b) b.arreter(); }
});

test('rythme d’usage : le survol estime l’heure à laquelle la limite sera atteinte', async () => {
  const p = poste({ config: { refreshSeconds: 0.2 }, appel: async () => { throw new ErreurUsage('reseau', 'x'); } });
  try {
    const cache = path.join(p.claude, 'usage-bar-cache.json');
    const fin = Math.floor(Date.now() / 1000) + 4 * 3600;
    // deux lectures partagées à 14 minutes d'écart : 20 % puis 40 %
    fs.writeFileSync(cache, JSON.stringify({ h5: { pct: 20, fin }, sem: { pct: 5, fin: null }, a: Date.now() - 14 * 60000 }));
    await attendre(() => p.h5().text.includes('20%'));
    fs.writeFileSync(cache, JSON.stringify({ h5: { pct: 40, fin }, sem: { pct: 5, fin: null }, a: Date.now() }));
    await attendre(() => /limite atteinte vers \d\d:\d\d/.test(p.h5().tooltip || ''), 2000, `pas d’estimation : ${p.h5().tooltip}`);
  } finally { p.arreter(); }
});

test('bouton recap : visible au-delà du seuil, le clic rédige le recap et l’ouvre', async () => {
  const dossierScript = fs.mkdtempSync(path.join(os.tmpdir(), 'cub-recap-'));
  const script = path.join(dossierScript, 'recap-session');
  const sortie = path.join(dossierScript, 'recap.md');
  fs.writeFileSync(script, `#!/bin/sh\necho "# recap" > "${sortie}"\necho "${sortie}"\n`, { mode: 0o755 });
  const p = poste({ recap: script, journal: assistant(450000) + '\n' });
  try {
    const recap = () => p.vs.el('Claude : recap');
    await attendre(() => recap().visible && recap().text.includes('/clear possible'), 2000);
    await p.vs.commandes.get('claudeUsageBar.recap')();
    await attendre(() => p.vs.workspace.ouverts.includes(sortie), 3000, 'le recap n’a pas été ouvert');
  } finally { p.arreter(); }
});

test('bouton recap : caché sous le seuil, ou si le script n’est pas installé', async () => {
  const p = poste(); // 10 % de contexte, pas de script
  try {
    await attendre(() => p.ctx().text.includes('10%'));
    assert.strictEqual(p.vs.el('Claude : recap').visible, false);
  } finally { p.arreter(); }
});

test('deux Claude en parallèle dans le même dossier : la barre reste sur sa session', async () => {
  // L'autre session existe déjà (née plus de 2 s avant que la session suivie n'écrive) : ce n'est pas un /clear.
  const claude = fs.mkdtempSync(path.join(os.tmpdir(), 'cub-ext-claude-'));
  const espace = fs.mkdtempSync(path.join(os.tmpdir(), 'cub-ext-espace-'));
  const projet = path.join(claude, 'projects', espace.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(projet, { recursive: true });
  const autre = path.join(projet, 'autre.jsonl');
  fs.writeFileSync(autre, assistant(900000) + '\n');
  if (!fs.statSync(autre).birthtimeMs) return; // système sans date de création : cas couvert par sessions.test.js
  await pause(2200);
  const p = poste({ claude, espace, config: { refreshSeconds: 0.2 } });
  try {
    await attendre(() => p.ctx().text.includes('10%'));
    for (let i = 0; i < 8; i++) {
      fs.appendFileSync(autre, assistant(900000) + '\n'); // l'autre Claude écrit…
      if (i % 2) fs.appendFileSync(p.journal, assistant(110000) + '\n'); // …la session suivie aussi
      await pause(80);
    }
    await pause(300);
    assert.ok(p.ctx().text.includes('11%'), `a sauté sur l’autre session : ${p.ctx().text}`);
    assert.match(p.ctx().tooltip, /1 autre\(s\) session\(s\) active\(s\)/);
  } finally { p.arreter(); }
});

test('/clear : la barre passe tout de suite à la nouvelle session', async () => {
  const p = poste({ config: { refreshSeconds: 0.2 } });
  try {
    await attendre(() => p.ctx().text.includes('10%'));
    const nouvelle = path.join(path.dirname(p.journal), 'apres-clear.jsonl');
    fs.writeFileSync(nouvelle, assistant(30000) + '\n');
    await attendre(() => p.ctx().text.includes('\u2007\u20073%'), 2000, `pas passée à la nouvelle session : ${JSON.stringify(p.ctx().historique)}`);
  } finally { p.arreter(); }
});

test('journal de 40 Mo : le démarrage ne fige pas VS Code et le compte des délégations finit juste', async () => {
  const ligneAgent = JSON.stringify({ type: 'assistant', message: { model: 'claude-sonnet-5-5', usage: { input_tokens: 1 }, content: [{ type: 'tool_use', name: 'Agent', input: { subagent_type: 'trouve' } }] } }) + '\n';
  const bourrage = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'b'.repeat(200000) }] } }) + '\n';
  let contenu = '';
  for (let i = 0; i < 200; i++) contenu += ligneAgent + bourrage;
  const debut = Date.now();
  const p = poste({ journal: contenu + assistant(100000) + '\n' });
  const duree = Date.now() - debut;
  try {
    assert.ok(duree < 400, `activation trop longue : ${duree} ms`);
    const ag = () => p.vs.el('Claude : sous-agents');
    await attendre(() => ag().text.includes('$(organization) 200'), 6000, `compte final faux : ${ag().text}`);
  } finally { p.arreter(); }
});
