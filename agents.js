// Sous-agents de la session : combien de délégations, vers quel agent, sur quel modèle.
// Lecture incrémentale d'un journal de session (~/.claude/projects/<dossier>/*.jsonl) : on ne relit
// que les octets ajoutés depuis le passage précédent, car ces fichiers atteignent des dizaines de Mo.
const fs = require('fs');
const path = require('path');

const OUTILS_AGENT = new Set(['Agent', 'Task']);

function vide() { return { offset: 0, agents: {}, modeles: {} }; }

function compter(etat, ligne) {
  if (!ligne.includes('"type":"assistant"')) return;
  let d; try { d = JSON.parse(ligne); } catch (e) { return; }
  const msg = d && d.message;
  if (!msg || typeof msg !== 'object') return;
  const cote = d.isSidechain ? 'sous-agent' : 'session';
  if (msg.model && msg.usage) {
    const cle = `${cote} ${String(msg.model).replace(/^claude-/, '')}`;
    etat.modeles[cle] = (etat.modeles[cle] || 0) + 1;
  }
  if (d.isSidechain || !Array.isArray(msg.content)) return;
  for (const b of msg.content) {
    if (b && b.type === 'tool_use' && OUTILS_AGENT.has(b.name)) {
      const nom = (b.input && b.input.subagent_type) || '(défaut)';
      etat.agents[nom] = (etat.agents[nom] || 0) + 1;
    }
  }
}

const MORCEAU = 1 << 20;      // lecture par morceaux de 1 Mo : jamais un journal entier en mémoire
const BUDGET = 8 * MORCEAU;    // au plus 8 Mo par passage : un journal de 90 Mo ne fige pas VS Code

// Lit les nouvelles lignes complètes de `fichier` et met `etat` à jour. Un fichier qui rétrécit repart de zéro.
// Au plus `budget` octets par appel : s'il en reste, `etat.enRetard` vaut true et l'appel suivant continue.
function lire(fichier, etat, { morceau = MORCEAU, budget = BUDGET } = {}) {
  const taille = fs.statSync(fichier).size;
  if (taille < etat.offset) etat = vide();
  etat.enRetard = false;
  if (taille === etat.offset) return etat;
  const fd = fs.openSync(fichier, 'r');
  try {
    const debut = etat.offset;
    let pos = etat.offset;
    let reste = Buffer.alloc(0);   // début de ligne pas encore terminée, commencé à etat.offset
    let lus = 0;
    while (pos < taille) {
      // Budget atteint : on s'arrête dès qu'au moins une ligne entière a été traitée dans ce passage (la ligne
      // commencée sera relue au suivant). Une ligne plus grosse que le budget est lue jusqu'au bout.
      if (lus >= budget && etat.offset > debut) { etat.enRetard = true; break; }
      const n = Math.min(morceau, taille - pos);
      const buf = Buffer.alloc(n);
      const recu = fs.readSync(fd, buf, 0, n, pos);
      if (recu <= 0) break;
      pos += recu;
      lus += recu;
      const tout = reste.length ? Buffer.concat([reste, buf.subarray(0, recu)]) : buf.subarray(0, recu);
      const fin = tout.lastIndexOf(0x0a);
      if (fin < 0) { reste = tout; continue; } // ligne plus longue qu'un morceau : on continue de l'assembler
      for (const l of tout.subarray(0, fin).toString('utf8').split('\n')) compter(etat, l);
      etat.offset += fin + 1;
      reste = tout.subarray(fin + 1);
    }
  } finally { fs.closeSync(fd); }
  return etat;
}

// Somme les messages par modèle des journaux de sous-agents (<session>/subagents/agent-*.jsonl) dans une
// copie de l'état de la session : les délégations restent celles de la session, jamais comptées en double.
function agreger(principal, secondaires) {
  const r = { agents: { ...principal.agents }, modeles: { ...principal.modeles } };
  for (const s of secondaires) {
    for (const [k, v] of Object.entries(s.modeles)) r.modeles[k] = (r.modeles[k] || 0) + v;
  }
  return r;
}

// Agents « actifs » : leur journal a été modifié il y a moins de `seuilMs` (ils écrivent en travaillant).
function actifs(dossier, maintenant = Date.now(), seuilMs = 20000) {
  try {
    return fs.readdirSync(dossier)
      .filter((n) => n.startsWith('agent-') && n.endsWith('.jsonl'))
      .filter((n) => maintenant - fs.statSync(path.join(dossier, n)).mtimeMs < seuilMs).length;
  } catch (e) { return 0; }
}

function total(etat) { return Object.values(etat.agents).reduce((a, b) => a + b, 0); }

function detail(etat) {
  const agents = Object.entries(etat.agents).sort((a, b) => b[1] - a[1]).map(([n, c]) => `${n} ×${c}`);
  const modeles = Object.entries(etat.modeles).sort().map(([n, c]) => `${n} : ${c} msg`);
  return [
    `Sous-agents (session en cours) : ${total(etat)} délégation(s), ${etat.actifs || 0} actif(s) maintenant`,
    agents.length ? agents.join(', ') : 'aucun appel',
    '',
    ...modeles,
  ].join('\n');
}

module.exports = { vide, lire, compter, agreger, total, detail, actifs, MORCEAU, BUDGET };
