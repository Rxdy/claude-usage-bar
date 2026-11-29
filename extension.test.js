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
      showWarningMessage() {}, withProgress() {}, showTextDocument() {},
    },
    workspace: {
      workspaceFolders: [{ uri: { fsPath: espace } }],
      getConfiguration: () => ({ get: (k) => config[k] }),
      onDidChangeConfiguration: abonnement(ecouteurs.config),
      onDidChangeWorkspaceFolders: abonnement(ecouteurs.dossiers),
      openTextDocument: async () => ({}),
    },
    commands: { registerCommand(nom, fn) { commandes.set(nom, fn); return { dispose() {} }; } },
  };
}

// Un poste simulé : dossier Claude, connexion, dossier de travail et son journal de session.
function poste({ config = {}, appel = async () => corps() } = {}) {
  const claude = fs.mkdtempSync(path.join(os.tmpdir(), 'cub-ext-claude-'));
  fs.writeFileSync(path.join(claude, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'jeton-de-test', expiresAt: Date.now() + 3600e3 } }));
  const espace = fs.mkdtempSync(path.join(os.tmpdir(), 'cub-ext-espace-'));
  const projet = path.join(claude, 'projects', espace.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(projet, { recursive: true });
  const journal = path.join(projet, 'session.jsonl');
  fs.writeFileSync(journal, assistant(100000) + '\n');
  const vs = fauxVscode(espace, { refreshSeconds: 30, usageRefreshSeconds: 120, contextWindow: 1000000, showAgents: true, recapThreshold: 30, layout: 'separe', ...config });
  vs.claude = claude;
  vscodeCourant = vs;
  delete require.cache[require.resolve('./extension')];
  const ext = require('./extension');
  const context = { subscriptions: [] };
  ext.activate(context, { dossierClaude: claude, appel, rafaleMs: 150, reculReseauMs: 150, recap: path.join(claude, 'pas-de-recap') });
  const arreter = () => { for (const s of context.subscriptions) s.dispose(); };
  return { vs, journal, arreter, ctx: () => vs.el('Claude : contexte'), h5: () => vs.el('Claude : limite 5 h'), sem: () => vs.el('Claude : limite semaine') };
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
    await pause(10);
    await new Promise((r) => setTimeout(r, 10050)); // un forçage au plus toutes les 10 s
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
