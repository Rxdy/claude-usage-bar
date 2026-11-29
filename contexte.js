// Contexte de la session : tokens du dernier message de l'assistant, lus à la fin du journal de session.
// On ne relit le journal que s'il a changé (taille ou date), en cherchant d'abord dans les 64 derniers Ko.
//
// Fiabilité : si la dernière lecture ne trouve rien alors que le fichier est le même (une énorme sortie d'outil
// repousse le dernier message au-delà de la fenêtre lue, ou une ligne est en cours d'écriture), on garde la valeur
// précédente au lieu de faire disparaître la jauge.
const fs = require('fs');

const FENETRES = [65536, 600000, 4000000];

function lireTokens(fichier, taille) {
  const fd = fs.openSync(fichier, 'r');
  try {
    for (const fenetre of FENETRES) {
      const lu = Math.min(taille, fenetre);
      const buf = Buffer.alloc(lu);
      fs.readSync(fd, buf, 0, lu, taille - lu);
      const lignes = buf.toString('utf8').split('\n');
      for (let i = lignes.length - 1; i >= 0; i--) {
        if (!lignes[i].includes('"usage"')) continue;
        let d; try { d = JSON.parse(lignes[i]); } catch (e) { continue; }
        const u = d && d.type === 'assistant' && !d.isSidechain && d.message && d.message.usage;
        if (!u || d.message.model === '<synthetic>') continue; // message écrit par Claude Code lui-même (interruption, erreur) : 0 token, pas un vrai contexte
        const total = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
        if (total > 0) return total;
      }
      if (lu >= taille) break;
    }
  } finally { fs.closeSync(fd); }
  return null;
}

class Contexte {
  constructor() { this.cache = { f: null, size: -1, mtime: -1, tokens: null }; }

  // session : { f, size, mtime } ; rend { tokens, pct } ou null.
  lire(session, fenetre) {
    if (!session) return null;
    try {
      const c = this.cache;
      if (c.f !== session.f || c.size !== session.size || c.mtime !== session.mtime) {
        let tokens = lireTokens(session.f, session.size);
        if (tokens == null && c.f === session.f) tokens = c.tokens; // même session : on garde la dernière valeur
        this.cache = { f: session.f, size: session.size, mtime: session.mtime, tokens };
      }
      const tokens = this.cache.tokens;
      return tokens == null ? null : { tokens, pct: Math.round((100 * tokens) / fenetre) };
    } catch (e) {
      // fichier disparu ou illisible un instant : la dernière valeur de cette session vaut mieux que rien
      const t = this.cache.f === session.f ? this.cache.tokens : null;
      return t == null ? null : { tokens: t, pct: Math.round((100 * t) / fenetre) };
    }
  }
}

module.exports = { lireTokens, Contexte, FENETRES };
