// Barre d'état : contexte de la session, limite 5 h, limite semaine de Claude Code et sous-agents utilisés.
// Deux sources :
//  - les limites 5 h / semaine : GET /api/oauth/usage d'Anthropic avec le jeton de connexion de Claude Code,
//    comme le fait Claude Code lui-même (usage.js : un appel toutes les 2 minutes au plus, partagé entre fenêtres)
//  - la dernière session (~/.claude/projects/<dossier>/*.jsonl), en local : tokens du dernier message (contexte.js)
//    et délégations aux sous-agents (agents.js, lecture incrémentale)
//
// Fiabilité :
//  - la barre se met à jour même quand la fenêtre VS Code n'a pas le focus (Claude dans un autre terminal, second
//    écran) : les lectures locales ne coûtent presque rien, l'appel à Anthropic garde son intervalle ;
//  - pendant que Claude écrit, au plus un rafraîchissement par seconde (jamais bloqué par une écriture continue) ;
//  - sortie de veille, retour du focus, clic sur une limite : relecture immédiate ;
//  - largeur fixe des blocs (affichage.js) : la barre ne saute pas.
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const agents = require('./agents');
const usageApi = require('./usage');
const { Projection } = require('./projection');
const { Contexte } = require('./contexte');
const aff = require('./affichage');
const { regrouper, veilleDetectee } = require('./cadence');
const { choisir } = require('./sessions');
const { Alertes } = require('./alertes');

const NBSP = ' ';

function dossierClaude() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

// Dossier des journaux de session du dossier ouvert (convention de Claude Code), ou null.
function dossierProjet(claude) {
  const dossier = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0] && vscode.workspace.workspaceFolders[0].uri.fsPath;
  return dossier ? path.join(claude, 'projects', dossier.replace(/[^A-Za-z0-9]/g, '-')) : null;
}

// Journaux de session du dossier ouvert : [{ f, size, mtime, naissance }]. Un seul readdir + un stat par fichier.
function sessionsDuDossier(claude) {
  try {
    const projet = dossierProjet(claude);
    if (!projet) return [];
    const liste = [];
    for (const n of fs.readdirSync(projet)) {
      if (!n.endsWith('.jsonl')) continue;
      const f = path.join(projet, n);
      let st;
      try { st = fs.statSync(f); } catch (e) { continue; } // supprimé entre readdir et stat
      liste.push({ f, size: st.size, mtime: st.mtimeMs, naissance: st.birthtimeMs || 0 });
    }
    return liste;
  } catch (e) { return []; }
}

function dossierSousAgents(session) {
  return path.join(path.dirname(session.f), path.basename(session.f, '.jsonl'), 'subagents');
}

// Un état de lecture par fichier : on ne relit que ce qui a été ajouté.
const etatsAgents = new Map();
function sousAgents(session) {
  if (!session) return null;
  const f = session.f;
  try {
    const e = agents.lire(f, etatsAgents.get(f) || agents.vide());
    etatsAgents.set(f, e);
    const dossier = dossierSousAgents(session);
    let secondaires = [];
    try {
      secondaires = fs.readdirSync(dossier).filter((n) => n.endsWith('.jsonl')).map((n) => {
        const fs_ = path.join(dossier, n);
        const s = agents.lire(fs_, etatsAgents.get(fs_) || agents.vide());
        etatsAgents.set(fs_, s);
        return s;
      });
    } catch (err) { /* aucun sous-agent lancé */ }
    const r = agents.agreger(e, secondaires);
    r.actifs = agents.actifs(dossier);
    r.enRetard = e.enRetard || secondaires.some((s) => s.enRetard); // gros journal pas encore lu jusqu'au bout
    return r;
  } catch (err) { return null; }
}

// `deps` ne sert qu'aux tests (appel réseau simulé, reculs courts) ; VS Code n'en passe pas.
function activate(context, deps = {}) {
  const CLAUDE = deps.dossierClaude || dossierClaude();
  // Script qui rédige le recap de session (hooks du /clear) ; le bouton « clear possible » n'existe que s'il est installé.
  const RECAP = deps.recap || path.join(os.homedir(), '.local', 'bin', 'recap-session');
  const ctxLecteur = new Contexte();

  // Les blocs les plus changeants (sous-agents, recap) sont les plus à gauche : dans une zone alignée à droite,
  // ce qui varie en largeur ne décale que ce qui est à sa gauche. Les trois jauges, de largeur fixe, restent donc
  // immobiles à droite.
  const creer = (nom, priorite) => {
    const it = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, priorite);
    it.name = nom;
    context.subscriptions.push(it);
    return it;
  };
  const elAg = creer('Claude : sous-agents', 1004);
  const elRecap = creer('Claude : recap', 1003);
  elRecap.command = 'claudeUsageBar.recap';
  const elCtx = creer('Claude : contexte', 1002);
  const el5h = creer('Claude : limite 5 h', 1001);
  const elSem = creer('Claude : limite semaine', 1000);
  el5h.command = 'claudeUsageBar.rafraichir';
  elSem.command = 'claudeUsageBar.rafraichir';

  // N'écrit dans la barre que ce qui a changé : pas de redessin (donc pas de scintillement) à valeur égale.
  const dernier = new Map();
  function ecrireDirect(el, { text, tooltip, color, fond }) {
    const cle = JSON.stringify([text, tooltip, color || '', fond || '']);
    if (dernier.get(el) === cle) return;
    dernier.set(el, cle);
    el.text = text;
    el.tooltip = tooltip;
    el.color = color;
    el.backgroundColor = fond ? new vscode.ThemeColor(fond) : undefined;
    el.show();
  }
  function cacher(el) { el.hide(); dernier.delete(el); }

  // Disposition « unique » : contexte, 5 h et semaine tiennent dans un seul bloc, à la couleur du plus chargé.
  const jauges = [elCtx, el5h, elSem];
  const parties = new Map();
  let unique = false;
  function fusionner() {
    const p = jauges.map((e) => parties.get(e)).filter(Boolean);
    if (!p.length) return;
    const pire = p.reduce((a, b) => ((b.n || 0) > (a.n || 0) ? b : a), p[0]);
    const fond = p.find((x) => x.fond);
    ecrireDirect(elCtx, {
      text: p.map((x) => x.text).join(NBSP.repeat(2)),
      tooltip: p.map((x) => x.tooltip).join('\n\n'),
      color: pire.color,
      fond: fond ? fond.fond : undefined,
    });
    for (const e of [el5h, elSem]) cacher(e);
  }
  function ecrire(el, props) {
    if (unique && jauges.includes(el)) { parties.set(el, props); fusionner(); return; }
    ecrireDirect(el, props);
  }
  function appliquerDisposition(cfg) {
    const voulu = cfg.get('layout') === 'unique';
    if (voulu === unique) return;
    unique = voulu;
    parties.clear();
    elCtx.command = unique ? 'claudeUsageBar.rafraichir' : undefined;
    for (const e of jauges) cacher(e);
  }

  let suivie = null; // session suivie : on y reste tant qu'elle vit (sessions.js)
  function maj() {
    const cfg = vscode.workspace.getConfiguration('claudeUsageBar');
    appliquerDisposition(cfg);
    const choix = choisir(suivie, sessionsDuDossier(CLAUDE));
    const session = choix.session;
    suivie = session;
    const fenetre = cfg.get('contextWindow') || 1000000;
    const ctx = ctxLecteur.lire(session, fenetre);
    if (ctx) {
      const lignes = [`Contexte : ${ctx.tokens.toLocaleString('fr-FR')} tokens (${ctx.pct} %)`];
      if (ctx.tokens > fenetre) lignes.push(`Plus que la fenêtre réglée (${fenetre.toLocaleString('fr-FR')} tokens) : vérifie le réglage claudeUsageBar.contextWindow.`);
      if (choix.autresActives) lignes.push(`${choix.autresActives} autre(s) session(s) active(s) dans ce dossier : la barre suit celle-ci.`);
      ecrire(elCtx, { ...aff.jauge('layers', ctx.pct, { contexte: true }), tooltip: lignes.join('\n') });
    } else {
      ecrire(elCtx, { ...aff.jaugeVide('layers', '–'), tooltip: 'Contexte : aucune session dans ce dossier' });
    }
    recap(ctx, cfg.get('recapThreshold') || 15);
    limites(usage());
    majAgents(cfg, session);
    surveiller(session);
  }

  // Au-delà du seuil de contexte, on peut faire /clear sans rien perdre : le recap s'écrit tout seul au /clear
  // (hooks) et revient dans la nouvelle session. Cliquer le rédige tout de suite et l'ouvre.
  function recap(ctx, seuil) {
    if (!ctx || ctx.pct < seuil || !fs.existsSync(RECAP)) { cacher(elRecap); return; }
    ecrire(elRecap, {
      text: '$(history) /clear possible',
      tooltip: `Contexte à ${ctx.pct} % : tu peux faire /clear. Le recap est écrit tout seul et repris par la nouvelle session.\nClic : le rédiger maintenant et l'ouvrir.`,
    });
  }

  context.subscriptions.push(vscode.commands.registerCommand('claudeUsageBar.recap', () => {
    const dossier = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0].uri.fsPath;
    if (!dossier) return;
    vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Recap de la session…' }, () =>
      new Promise((resolve) => {
        execFile(RECAP, ['maintenant'], { cwd: dossier, timeout: 120000 }, (err, sortie) => {
          resolve();
          if (err) { vscode.window.showWarningMessage('Recap impossible : ' + ((err.stderr || err.message || '').toString().trim() || 'erreur')); return; }
          vscode.workspace.openTextDocument(sortie.trim()).then((doc) => vscode.window.showTextDocument(doc, { preview: true }));
        });
      }));
  }));

  // Rythme d'usage (au survol) et alerte unique à 80 % puis 95 % par fenêtre.
  const projections = { h5: new Projection(), sem: new Projection() };
  const alertes = new Alertes(CLAUDE); // une notification par seuil, toutes fenêtres confondues (alertes.js)
  const heure = (ms) => new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  function rythme(cle, us, nom, fin) {
    const proj = projections[cle];
    if (!us.ancien) proj.ajouter(us.lu, us[cle], us[fin]); // l'heure exacte de la lecture : jamais deux fois le même relevé
    // Le plus haut seuil franchi et pas encore signalé dans cette fenêtre de limite, par aucune fenêtre VS Code.
    if (!us.ancien && alertes.aSignaler(cle, us[cle], us[fin])) {
      vscode.window.showWarningMessage(`Claude : ${nom} à ${us[cle]} %${us[fin] ? `, remise à zéro dans ${aff.reste(us[fin])}` : ''}.`);
    }
    const e = proj.estimer(Date.now());
    if (!e) return '';
    return e.atteinteMs ? `\nAu rythme actuel : limite atteinte vers ${heure(e.atteinteMs)}` : `\nAu rythme actuel : environ ${e.finPct} % en fin de fenêtre`;
  }

  // Les limites telles que le suivi les connaît (voir usage.js) ; null tant qu'aucune lecture n'a abouti.
  let suivi = null;
  function usage() { return suivi ? suivi.etat() : null; }

  // Limites 5 h et semaine. Sans valeur fiable, la barre le dit (« ? ») au lieu de disparaître ou de rester figée ;
  // une valeur ancienne est marquée « ~ » et datée au survol.
  function limites(us) {
    const raison = (suivi && suivi.erreur && suivi.erreur.message) || 'pas encore lu';
    for (const [el, icone, cle, fin, nom] of [[el5h, 'clock', 'h5', 'h5Fin', 'Limite 5 h'], [elSem, 'calendar', 'sem', 'semFin', 'Limite semaine']]) {
      if (!us || us[cle] == null) {
        ecrire(el, { ...aff.jaugeVide(icone, '?'), tooltip: `${nom} : indisponible (${raison}). Réessai automatique.\nClic : réessayer maintenant.` });
        continue;
      }
      const reset = us[fin] ? `, remise à zéro dans ${aff.reste(us[fin])}` : '';
      const projete = rythme(cle, us, nom, fin);
      const echec = us.erreur ? ` — dernière tentative échouée (${us.erreur.message}), réessai automatique` : '';
      ecrire(el, {
        ...aff.jauge(icone, us[cle], { ancien: us.ancien }),
        tooltip: `${nom} : ${us[cle]} %${reset}${projete}\nLu ${aff.age(us.age)}${echec}\nClic : relire maintenant.`,
      });
    }
  }

  function majAgents(cfg, session) {
    const e = cfg.get('showAgents') === false ? null : sousAgents(session);
    if (!e) { cacher(elAg); return; }
    // Toujours affiché, même à 0 : voir que rien n'a été délégué est une information.
    const a = e.actifs || 0;
    const enCours = e.enRetard ? '\n(lecture du journal en cours…)' : '';
    ecrire(elAg, { text: `$(organization) ${agents.total(e)}${a ? ` $(pulse) ${a}` : ''}`, tooltip: agents.detail(e) + enCours });
    // Gros journal lu par tranches : on enchaîne vite le passage suivant, sans bloquer VS Code entre deux tranches.
    if (e.enRetard && !suite) suite = setTimeout(() => { suite = null; passer(); }, 50);
  }
  let suite = null;

  const config = () => vscode.workspace.getConfiguration('claudeUsageBar');
  suivi = new usageApi.Suivi({
    dossierClaude: CLAUDE,
    intervalleMs: (config().get('usageRefreshSeconds') || 120) * 1000,
    ...(deps.appel ? { appel: deps.appel } : {}),
    ...(deps.reculReseauMs ? { reculReseauMs: deps.reculReseauMs } : {}),
    ...(deps.forcageMinMs ? { forcageMinMs: deps.forcageMinMs } : {}),
  });

  // Un seul passage : rendu local, puis lecture éventuelle des limites (au plus une fois par intervalle), puis rendu.
  let actif = true;
  const passer = (options) => {
    if (!actif) return Promise.resolve();
    try { maj(); } catch (e) { /* un passage raté ne doit jamais arrêter les suivants */ }
    return suivi.rafraichir(options).then(() => { if (actif) limites(usage()); }, () => { if (actif) limites(usage()); });
  };

  context.subscriptions.push(vscode.commands.registerCommand('claudeUsageBar.rafraichir', () => passer({ forcer: true })));

  // Rafraîchissement immédiat : on surveille le dossier des journaux de session et celui des sous-agents (inotify,
  // aucune lecture tant que rien ne bouge). Une rafale d'écritures donne un passage par seconde au plus.
  const rafale = regrouper(() => passer(), deps.rafaleMs || 1000);
  const veilleurs = new Map(); // dossier → watcher
  function veiller(dossier) {
    if (veilleurs.has(dossier)) return;
    try {
      const w = fs.watch(dossier, { persistent: false }, (type, nom) => {
        if (nom && !String(nom).endsWith('.jsonl')) return;
        rafale();
      });
      w.on('error', () => { try { w.close(); } catch (e) { /* déjà fermé */ } veilleurs.delete(dossier); }); // le minuteur reste le filet
      veilleurs.set(dossier, w);
    } catch (e) { /* dossier absent : on réessaie au prochain passage */ }
  }
  function surveiller(session) {
    const voulus = new Set();
    const projet = dossierProjet(CLAUDE);
    if (projet) voulus.add(projet);
    if (session) voulus.add(dossierSousAgents(session));
    for (const [d, w] of veilleurs) if (!voulus.has(d)) { try { w.close(); } catch (e) { /* déjà fermé */ } veilleurs.delete(d); }
    for (const d of voulus) veiller(d);
  }

  // Filet de sécurité : un passage toutes les `refreshSeconds`, que la fenêtre ait le focus ou non.
  let minuteur = null;
  let battement = 0;
  function demarrerMinuteur() {
    if (minuteur) clearInterval(minuteur);
    const periodeMs = (config().get('refreshSeconds') || 30) * 1000;
    battement = Date.now();
    minuteur = setInterval(() => {
      const t = Date.now();
      const reveil = veilleDetectee(battement, t, periodeMs);
      battement = t;
      passer(reveil ? { forcer: true } : undefined); // sortie de veille : on relit tout de suite
    }, periodeMs);
  }
  demarrerMinuteur();

  context.subscriptions.push(vscode.window.onDidChangeWindowState((e) => { if (e.focused) passer(); }));
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => passer()));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (!e.affectsConfiguration('claudeUsageBar')) return;
    suivi.changerIntervalle((config().get('usageRefreshSeconds') || 120) * 1000);
    for (const el of [elAg, elRecap, elCtx, el5h, elSem]) dernier.delete(el); // tout redessiner avec les nouveaux réglages
    demarrerMinuteur();
    passer();
  }));
  context.subscriptions.push({
    dispose: () => {
      actif = false;
      clearInterval(minuteur);
      clearTimeout(suite);
      rafale.annuler();
      for (const w of veilleurs.values()) { try { w.close(); } catch (e) { /* déjà fermé */ } }
      veilleurs.clear();
    },
  });

  passer();
}

function deactivate() {}
module.exports = { activate, deactivate };
