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

// Lit les nouvelles lignes complètes de `fichier` et met `etat` à jour. Un fichier qui rétrécit repart de zéro.
function lire(fichier, etat) {
  const taille = fs.statSync(fichier).size;
  if (taille < etat.offset) etat = vide();
  if (taille === etat.offset) return etat;
  const buf = Buffer.alloc(taille - etat.offset);
  const fd = fs.openSync(fichier, 'r');
  try { fs.readSync(fd, buf, 0, buf.length, etat.offset); } finally { fs.closeSync(fd); }
  const texte = buf.toString('utf8');
  const fin = texte.lastIndexOf('\n');
  if (fin < 0) return etat; // ligne encore incomplète
  const complet = texte.slice(0, fin);
  etat.offset += Buffer.byteLength(complet, 'utf8') + 1;
  for (const l of complet.split('\n')) compter(etat, l);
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

module.exports = { vide, lire, compter, agreger, total, detail, actifs };
