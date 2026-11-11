// Limites 5 h et semaine de Claude Code, lues là où Claude Code les lit lui-même : GET /api/oauth/usage d'Anthropic,
// avec le jeton de connexion de Claude Code (~/.claude/.credentials.json), pour le compte de l'utilisateur.
//
// Pourquoi : l'ancien fichier ~/.claude/vscode-claude-status-cache.json n'est plus écrit par l'extension Claude Code
// (la barre restait figée sur des chiffres de la veille).
//
// Prudence :
//  - un appel toutes les 2 minutes au plus (intervalle minimal 60 s) ; recul de 10 min après un refus de débit (429),
//    de 5 min après un jeton refusé (Claude Code le renouvelle tout seul) ;
//  - le jeton n'est jamais écrit dans le cache, les journaux ni les messages d'erreur ;
//  - la dernière valeur est gardée dans ~/.claude/usage-bar-cache.json (sans jeton) pour ne pas repartir à vide ;
//  - une valeur ancienne est signalée comme telle, jamais présentée comme actuelle.
const fs = require('fs');
const https = require('https');
const path = require('path');

const URL_USAGE = { hostname: 'api.anthropic.com', path: '/api/oauth/usage' };
const ANCIEN = 15 * 60;   // au-delà (en secondes), la valeur est affichée comme ancienne
const PERIME = 3 * 3600;  // au-delà, elle n'est plus affichée du tout

class ErreurUsage extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// Le jeton d'accès de Claude Code, ou une ErreurUsage('jeton') s'il est absent ou périmé.
function lireJeton(dossierClaude, maintenantMs = Date.now()) {
  let o;
  try {
    o = JSON.parse(fs.readFileSync(path.join(dossierClaude, '.credentials.json'), 'utf8')).claudeAiOauth;
  } catch (e) { throw new ErreurUsage('jeton', 'connexion de Claude Code introuvable'); }
  if (!o || !o.accessToken) throw new ErreurUsage('jeton', 'pas de connexion Claude Code');
  if (o.expiresAt && o.expiresAt < maintenantMs) throw new ErreurUsage('jeton', 'connexion expirée (Claude Code la renouvelle à son prochain usage)');
  return o.accessToken;
}

// { h5: { pct, fin }, sem: { pct, fin } } : pct de 0 à 100, fin en secondes epoch. Null si la réponse est inutilisable.
function analyser(corps) {
  const fenetre = (f) => {
    if (!f || typeof f.utilization !== 'number' || !isFinite(f.utilization)) return null;
    const fin = f.resets_at ? Math.floor(Date.parse(f.resets_at) / 1000) : NaN;
    return { pct: Math.max(0, Math.round(f.utilization)), fin: isFinite(fin) ? fin : null };
  };
  const h5 = fenetre(corps && corps.five_hour);
  const sem = fenetre(corps && corps.seven_day);
  return h5 || sem ? { h5, sem } : null;
}

// L'appel réseau. `jeton` n'apparaît dans aucun message d'erreur.
function demander(jeton, { transport = https, delaiMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = transport.request({
      ...URL_USAGE, method: 'GET', timeout: delaiMs,
      headers: { Authorization: `Bearer ${jeton}`, 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': 'claude-usage-bar (extension VS Code locale)' },
    }, (res) => {
      let texte = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { texte += c; });
      res.on('end', () => {
        if (res.statusCode === 401 || res.statusCode === 403) return reject(new ErreurUsage('jeton', 'jeton refusé'));
        if (res.statusCode === 429) return reject(new ErreurUsage('limite', 'trop de requêtes'));
        if (res.statusCode !== 200) return reject(new ErreurUsage('http', `réponse ${res.statusCode}`));
        try { resolve(JSON.parse(texte)); } catch (e) { reject(new ErreurUsage('http', 'réponse illisible')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('délai dépassé')));
    req.on('error', () => reject(new ErreurUsage('reseau', 'réseau indisponible')));
    req.end();
  });
}

class Suivi {
  constructor({ dossierClaude, intervalleMs = 120000, maintenant = () => Date.now(), appel = demander } = {}) {
    this.dossier = dossierClaude;
    this.intervalleMs = Math.max(60000, intervalleMs);
    this.maintenant = maintenant;
    this.appel = appel;
    this.valeur = null;      // dernière valeur connue : { h5, sem, a } (a : ms epoch de la lecture)
    this.erreur = null;      // dernier échec : { code, message }
    this.prochain = 0;       // pas d'appel avant cet instant
    this.enCours = null;
    this._charger();
  }

  _fichier() { return path.join(this.dossier, 'usage-bar-cache.json'); }

  _charger() {
    try {
      const c = JSON.parse(fs.readFileSync(this._fichier(), 'utf8'));
      if (c && typeof c.a === 'number' && (c.h5 || c.sem)) this.valeur = { h5: c.h5 || null, sem: c.sem || null, a: c.a };
    } catch (e) { /* pas de cache */ }
  }

  _sauver() {
    try { fs.writeFileSync(this._fichier(), JSON.stringify(this.valeur), { mode: 0o600 }); } catch (e) { /* tant pis */ }
  }

  // Une lecture si l'intervalle est écoulé (ou si une fenêtre vient de se terminer). Ne lève jamais.
  rafraichir() {
    const t = this.maintenant();
    const fenetreFinie = this.valeur && [this.valeur.h5, this.valeur.sem].some((f) => f && f.fin && f.fin * 1000 < t && this.valeur.a < f.fin * 1000);
    if (this.enCours) return this.enCours;
    if (t < this.prochain && !fenetreFinie) return Promise.resolve();
    if (t < this.prochain) return Promise.resolve(); // même une fenêtre finie respecte un recul
    this.prochain = t + this.intervalleMs;
    this.enCours = (async () => {
      try {
        const lu = analyser(await this.appel(lireJeton(this.dossier, t)));
        if (!lu) throw new ErreurUsage('http', 'réponse sans limites');
        this.valeur = { ...lu, a: this.maintenant() };
        this.erreur = null;
        this._sauver();
      } catch (e) {
        this.erreur = { code: e.code || 'reseau', message: e.message };
        if (e.code === 'limite') this.prochain = t + 10 * 60000;
        else if (e.code === 'jeton') this.prochain = t + 5 * 60000;
      } finally { this.enCours = null; }
    })();
    return this.enCours;
  }

  // Ce qu'il faut afficher : null (rien de fiable), ou { h5, h5Fin, sem, semFin, age (s), ancien, erreur }.
  etat() {
    if (!this.valeur) return null;
    const t = this.maintenant();
    const age = Math.max(0, Math.round((t - this.valeur.a) / 1000));
    if (age > PERIME) return null;
    // Une fenêtre dont la fin est passée repart de zéro : l'ancien pourcentage ne vaut plus
    const f = (w) => (w ? (w.fin && w.fin * 1000 < t ? { pct: 0, fin: null } : w) : null);
    const h5 = f(this.valeur.h5);
    const sem = f(this.valeur.sem);
    return {
      h5: h5 && h5.pct, h5Fin: h5 && h5.fin, sem: sem && sem.pct, semFin: sem && sem.fin,
      age, ancien: age > ANCIEN, erreur: this.erreur,
    };
  }
}

module.exports = { ErreurUsage, lireJeton, analyser, demander, Suivi, ANCIEN, PERIME };
