// Barre d'état : contexte de la session, limite 5 h, limite semaine de Claude Code et sous-agents utilisés.
// Deux sources :
//  - les limites 5 h / semaine : GET /api/oauth/usage d'Anthropic avec le jeton de connexion de Claude Code,
//    comme le fait Claude Code lui-même (usage.js : un appel toutes les 2 minutes au plus, dernière valeur gardée)
//  - la dernière session (~/.claude/projects/<dossier>/*.jsonl), en local : tokens du dernier message et
//    délégations aux sous-agents (agents.js, lecture incrémentale)
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const agents = require('./agents');
const usageApi = require('./usage');
const { Projection } = require('./projection');

const CLAUDE = path.join(os.homedir(), '.claude');
// Script qui rédige le recap de session (hooks du /clear) ; le bouton « clear possible » n'existe que s'il est installé.
const RECAP = path.join(os.homedir(), '.local', 'bin', 'recap-session');

const NBSP = '\u00a0'; // la barre d'état écrase les espaces ordinaires : on garde des espaces insécables pour une largeur stable

function reste(finEpoch) {
  const diff = Math.floor(finEpoch - Date.now() / 1000);
  if (!(diff > 0)) return 'maintenant';
  const j = Math.floor(diff / 86400);
  const h = Math.floor((diff % 86400) / 3600);
  const m = String(Math.floor((diff % 3600) / 60)).padStart(2, '0');
  if (j > 0) return `${j}j ${h}h`;
  if (h > 0) return `${h}h${m}`;
  return `${Number(m)}min`;
}

// Les limites telles que le suivi les connaît (voir usage.js) ; null tant qu'aucune lecture n'a abouti.
let suivi = null;
function usage() {
  const e = suivi && suivi.etat();
  return e ? { h5: e.h5, h5Fin: e.h5Fin, sem: e.sem, semFin: e.semFin, age: e.age, ancien: e.ancien, erreur: e.erreur } : null;
}

function age(secondes) {
  if (secondes < 90) return 'à l\'instant';
  const m = Math.round(secondes / 60);
  return m < 90 ? `il y a ${m} min` : `il y a ${Math.round(m / 60)} h`;
}

// Dernier journal de session du dossier ouvert : { f, size, mtime } ou null. Un seul readdir+stat par passage.
function derniereSession() {
  try {
    const dossier = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0].uri.fsPath;
    if (!dossier) return null;
    const projet = path.join(CLAUDE, 'projects', dossier.replace(/[^A-Za-z0-9]/g, '-'));
    let meilleur = null;
    for (const n of fs.readdirSync(projet)) {
      if (!n.endsWith('.jsonl')) continue;
      const f = path.join(projet, n);
      const st = fs.statSync(f);
      if (!meilleur || st.mtimeMs > meilleur.mtime) meilleur = { f, size: st.size, mtime: st.mtimeMs };
    }
    return meilleur;
  } catch (e) { return null; }
}

// Un état de lecture par fichier : on ne relit que ce qui a été ajouté.
const etatsAgents = new Map();
function sousAgents(session) {
  if (!session) return null;
  const f = session.f;
  try {
    const e = agents.lire(f, etatsAgents.get(f) || agents.vide());
    etatsAgents.set(f, e);
    // Les messages des sous-agents sont dans <session>/subagents/agent-*.jsonl
    const dossier = path.join(path.dirname(f), path.basename(f, '.jsonl'), 'subagents');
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
    return r;
  } catch (err) { return null; }
}

// Tokens du dernier message de la session : on ne relit le journal que s'il a changé (taille ou date),
// et on cherche d'abord dans les 64 derniers Ko avant d'élargir.
let cacheCtx = { f: null, size: -1, mtime: -1, tokens: null };
function lireTokens(session) {
  const fd = fs.openSync(session.f, 'r');
  try {
    for (const fenetre of [65536, 600000]) {
      const lu = Math.min(session.size, fenetre);
      const buf = Buffer.alloc(lu);
      fs.readSync(fd, buf, 0, lu, session.size - lu);
      const lignes = buf.toString('utf8').split('\n');
      for (let i = lignes.length - 1; i >= 0; i--) {
        if (!lignes[i].includes('"usage"')) continue;
        let d; try { d = JSON.parse(lignes[i]); } catch (e) { continue; }
        const u = d && d.type === 'assistant' && !d.isSidechain && d.message && d.message.usage;
        if (u) return (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
      }
      if (lu >= session.size) break;
    }
  } finally { fs.closeSync(fd); }
  return null;
}

function contexte(session, fenetre) {
  if (!session) return null;
  try {
    if (cacheCtx.f !== session.f || cacheCtx.size !== session.size || cacheCtx.mtime !== session.mtime) {
      cacheCtx = { f: session.f, size: session.size, mtime: session.mtime, tokens: lireTokens(session) };
    }
    const tokens = cacheCtx.tokens;
    return tokens == null ? null : { tokens, pct: Math.round((100 * tokens) / fenetre) };
  } catch (e) { return null; }
}

// Cinq niveaux. Tout le bloc prend la couleur de son niveau :
// bleu (1), vert (2), ambre (3), orange (4), rouge (5).
const DEGRADE = ['#4a9eff', '#4caf50', '#ffc107', '#ff8a00', '#f44336'];

function niveau(pct) {
  return pct > 0 ? Math.max(1, Math.min(5, Math.round(pct / 20))) : 0;
}

function activate(context) {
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

  // Disposition « unique » : contexte, 5 h et semaine tiennent dans un seul bloc, à la couleur du plus chargé.
  const jauges = [elCtx, el5h, elSem];
  const parties = new Map();
  let unique = false;
  function fusionner() {
    const p = jauges.map((e) => parties.get(e)).filter(Boolean);
    if (!p.length) return;
    const pire = p.reduce((a, b) => ((b.n || 0) > (a.n || 0) ? b : a), p[0]);
    ecrireDirect(elCtx, {
      text: p.map((x) => x.text).join(NBSP.repeat(2)),
      tooltip: p.map((x) => x.tooltip).join('\n\n'),
      color: pire.color,
      fond: p.find((x) => x.fond) ? p.find((x) => x.fond).fond : undefined,
    });
    for (const e of [el5h, elSem]) { e.hide(); dernier.delete(e); }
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
    for (const e of jauges) { e.hide(); dernier.delete(e); }
  }

  // Un symbole, un pourcentage de largeur fixe (3 chiffres), la couleur dit le niveau. Le reste va au survol.
  function afficher(el, icone, pct, marque, tooltip) {
    const n = niveau(pct);
    ecrire(el, {
      n,
      text: `$(${icone}) ${String(pct).padStart(3, NBSP)}%${marque || ''}`,
      tooltip,
      color: n > 0 && pct < 95 ? DEGRADE[n - 1] : undefined,
      fond: pct >= 95 ? 'statusBarItem.errorBackground' : undefined,
    });
  }

  function maj() {
    const cfg = vscode.workspace.getConfiguration('claudeUsageBar');
    appliquerDisposition(cfg);
    const session = derniereSession();
    const ctx = contexte(session, cfg.get('contextWindow') || 1000000);
    if (ctx) {
      afficher(elCtx, 'layers', ctx.pct, '', `Contexte : ${ctx.tokens.toLocaleString('fr-FR')} tokens (${ctx.pct} %)`);
    } else {
      ecrire(elCtx, { text: `$(layers) ${NBSP.repeat(2)}–%`, tooltip: 'Contexte : aucune session dans ce dossier' });
    }
    recap(ctx, cfg.get('recapThreshold') || 30);
    limites(usage());
    majAgents(cfg, session);
  }

  // Au-delà du seuil de contexte, on peut faire /clear sans rien perdre : le recap s'écrit tout seul au /clear
  // (hooks) et revient dans la nouvelle session. Cliquer le rédige tout de suite et l'ouvre.
  function recap(ctx, seuil) {
    if (!ctx || ctx.pct < seuil || !fs.existsSync(RECAP)) { elRecap.hide(); dernier.delete(elRecap); return; }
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
  const alertes = new Set();
  const heure = (ms) => new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  function rythme(cle, us, nom, fin) {
    const proj = projections[cle];
    if (!us.ancien) proj.ajouter(Date.now() - us.age * 1000, us[cle], us[fin]);
    // Le plus haut seuil franchi et pas encore signalé dans cette fenêtre ; les seuils inférieurs sont alors réputés signalés.
    const franchi = [95, 80].find((seuil) => us[cle] >= seuil && !alertes.has(`${cle}:${us[fin]}:${seuil}`));
    if (franchi && !us.ancien) {
      for (const seuil of [95, 80]) if (seuil <= franchi) alertes.add(`${cle}:${us[fin]}:${seuil}`);
      vscode.window.showWarningMessage(`Claude : ${nom} à ${us[cle]} %${us[fin] ? `, remise à zéro dans ${reste(us[fin])}` : ''}.`);
    }
    const e = proj.estimer(Date.now());
    if (!e) return '';
    return e.atteinteMs ? `\nAu rythme actuel : limite atteinte vers ${heure(e.atteinteMs)}` : `\nAu rythme actuel : environ ${e.finPct} % en fin de fenêtre`;
  }

  // Limites 5 h et semaine. Sans valeur fiable, la barre le dit (« ? ») au lieu de disparaître ou de rester figée ;
  // une valeur ancienne est marquée « ~ » et datée au survol.
  function limites(us) {
    const raison = (suivi && suivi.erreur && suivi.erreur.message) || 'pas encore lu';
    for (const [el, icone, cle, fin, nom] of [[el5h, 'clock', 'h5', 'h5Fin', 'Limite 5 h'], [elSem, 'calendar', 'sem', 'semFin', 'Limite semaine']]) {
      if (!us || us[cle] == null) {
        ecrire(el, { text: `$(${icone}) ${NBSP.repeat(2)}?%`, tooltip: `${nom} : indisponible (${raison}). Réessai automatique.` });
        continue;
      }
      const reset = us[fin] ? `, remise à zéro dans ${reste(us[fin])}` : '';
      const projete = rythme(cle, us, nom, fin);
      afficher(el, icone, us[cle], us.ancien ? '~' : '',
        `${nom} : ${us[cle]} %${reset}${projete}\nLu ${age(us.age)}${us.ancien && us.erreur ? ` — lecture impossible depuis (${us.erreur.message})` : ''}`);
    }
  }

  function majAgents(cfg, session) {
    const e = cfg.get('showAgents') === false ? null : sousAgents(session);
    if (!e) { elAg.hide(); dernier.delete(elAg); return; }
    // Toujours affiché, même à 0 : voir que rien n'a été délégué est une information.
    const a = e.actifs || 0;
    ecrire(elAg, { text: `$(organization) ${agents.total(e)}${a ? ` $(pulse) ${a}` : ''}`, tooltip: agents.detail(e) });
  }

  const config = vscode.workspace.getConfiguration('claudeUsageBar');
  suivi = new usageApi.Suivi({ dossierClaude: CLAUDE, intervalleMs: (config.get('usageRefreshSeconds') || 120) * 1000 });

  // Un seul passage : lecture éventuelle des limites (au plus une fois par intervalle), puis un seul rendu.
  const passer = () => {
    maj();
    suivi.rafraichir().then(() => limites(usage()), () => limites(usage()));
  };

  passer();

  // Rafraîchissement immédiat : on surveille le dossier des journaux de session (inotify, aucune lecture tant que rien
  // ne bouge). Un message réécrit le journal plusieurs fois de suite : on attend 1 s de calme avant de redessiner.
  let veilleur = null;
  let attente = null;
  function surveiller() {
    if (veilleur) { try { veilleur.close(); } catch (e) { /* déjà fermé */ } veilleur = null; }
    const s_ = derniereSession();
    if (!s_) return;
    try {
      veilleur = fs.watch(path.dirname(s_.f), { persistent: false }, (type, nom) => {
        if (!nom || !String(nom).endsWith('.jsonl') || !vscode.window.state.focused) return;
        clearTimeout(attente);
        attente = setTimeout(passer, 1000);
      });
      veilleur.on('error', () => { veilleur = null; }); // le minuteur reste le filet de sécurité
    } catch (e) { veilleur = null; }
  }
  surveiller();
  context.subscriptions.push({ dispose: () => { clearTimeout(attente); if (veilleur) veilleur.close(); } });
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(surveiller));

  // Fenêtre en arrière-plan : rien ne se lit ni ne se dessine ; un seul passage au retour.
  const minuteur = setInterval(() => { if (vscode.window.state.focused) { if (!veilleur) surveiller(); passer(); } }, (config.get('refreshSeconds') || 30) * 1000);
  context.subscriptions.push({ dispose: () => clearInterval(minuteur) });
  context.subscriptions.push(vscode.window.onDidChangeWindowState((e) => { if (e.focused) passer(); }));
}

function deactivate() {}
module.exports = { activate, deactivate };
