// Limites 5 h et semaine de Claude Code, lues là où Claude Code les lit lui-même : GET /api/oauth/usage d'Anthropic,
// avec le jeton de connexion de Claude Code (~/.claude/.credentials.json), pour le compte de l'utilisateur.
//
// Pourquoi : l'ancien fichier ~/.claude/vscode-claude-status-cache.json n'est plus écrit par l'extension Claude Code
// (la barre restait figée sur des chiffres de la veille).
//
// Prudence et fiabilité :
//  - un appel toutes les 2 minutes au plus (intervalle minimal 60 s), PARTAGÉ entre toutes les fenêtres VS Code :
//    la dernière lecture est rangée dans ~/.claude/usage-bar-cache.json (sans jeton), chaque fenêtre la relit avant
//    d'appeler, et une fenêtre qui appelle le signale (usage-bar-appel.json) pour que les autres attendent sa réponse ;
//  - après un refus de débit (429) : pause du délai demandé par Anthropic (Retry-After), 10 min sinon, partagée elle
//    aussi entre les fenêtres ;
//  - après un jeton refusé : 5 min, sauf si Claude Code a renouvelé sa connexion entre-temps (on réessaie aussitôt) ;
//  - après une panne réseau ou une réponse en erreur : on réessaie vite (15 s, 30 s, 60 s…, jusqu'à l'intervalle),
//    pour se reconnecter seul après une coupure ou une sortie de veille ;
//  - le jeton n'est jamais écrit dans le cache, les journaux ni les messages d'erreur ;
//  - une valeur ancienne est signalée comme telle, jamais présentée comme actuelle.
const fs = require('fs');
const https = require('https');
const path = require('path');

const URL_USAGE = { hostname: 'api.anthropic.com', path: '/api/oauth/usage' };
const ANCIEN = 15 * 60;   // au-delà (en secondes), la valeur est affichée comme ancienne
const PERIME = 3 * 3600;  // au-delà, elle n'est plus affichée du tout
const PAUSE_LIMITE_MS = 10 * 60000;
const PAUSE_JETON_MS = 5 * 60000;
const RECUL_RESEAU_MS = 15000;
const RESERVATION_MS = 20000; // une fenêtre qui appelle « réserve » l'appel ce temps-là au plus
const FORCAGE_MIN_MS = 10000; // un rafraîchissement demandé à la main : pas plus d'un toutes les 10 s

class ErreurUsage extends Error {
  constructor(code, message, { reessayerDansMs } = {}) {
    super(message);
    this.code = code;
    if (reessayerDansMs) this.reessayerDansMs = reessayerDansMs;
  }
}

function fichierJeton(dossierClaude) { return path.join(dossierClaude, '.credentials.json'); }

// Le jeton d'accès de Claude Code, ou une ErreurUsage('jeton') s'il est absent ou périmé.
function lireJeton(dossierClaude, maintenantMs = Date.now()) {
  let o;
  try {
    o = JSON.parse(fs.readFileSync(fichierJeton(dossierClaude), 'utf8')).claudeAiOauth;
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

// Délai d'un en-tête Retry-After (secondes ou date HTTP), en ms, ou null.
function delaiRetryAfter(valeur, maintenantMs = Date.now()) {
  if (valeur == null || valeur === '') return null;
  const s = Number(valeur);
  if (isFinite(s)) return s >= 0 ? s * 1000 : null;
  const d = Date.parse(valeur);
  return isFinite(d) ? Math.max(0, d - maintenantMs) : null;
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
      res.on('error', () => reject(new ErreurUsage('reseau', 'réponse interrompue')));
      res.on('end', () => {
        if (res.statusCode === 401 || res.statusCode === 403) return reject(new ErreurUsage('jeton', 'jeton refusé'));
        if (res.statusCode === 429) {
          const ms = delaiRetryAfter(res.headers && res.headers['retry-after']);
          return reject(new ErreurUsage('limite', 'trop de requêtes', { reessayerDansMs: ms }));
        }
        if (res.statusCode !== 200) return reject(new ErreurUsage('http', `réponse ${res.statusCode}`));
        try { resolve(JSON.parse(texte)); } catch (e) { reject(new ErreurUsage('http', 'réponse illisible')); }
      });
    });
    req.on('timeout', () => req.destroy(new ErreurUsage('delai', 'délai dépassé')));
    // Une erreur réseau peut contenir l'adresse ou d'autres détails : on ne la recopie jamais telle quelle.
    req.on('error', (e) => reject(e instanceof ErreurUsage ? e : new ErreurUsage('reseau', 'réseau indisponible')));
    req.end();
  });
}

function lireJson(f) {
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; }
}

// Écriture atomique : une autre fenêtre ne lit jamais un fichier à moitié écrit.
function ecrireJson(f, valeur) {
  const tmp = `${f}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(valeur), { mode: 0o600 });
    fs.renameSync(tmp, f);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (err) { /* rien à nettoyer */ }
  }
}

function mtime(f) {
  try { return fs.statSync(f).mtimeMs; } catch (e) { return null; }
}

class Suivi {
  constructor({
    dossierClaude, intervalleMs = 120000, maintenant = () => Date.now(), appel = demander,
    reculReseauMs = RECUL_RESEAU_MS, forcageMinMs = FORCAGE_MIN_MS, id = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`,
  } = {}) {
    this.dossier = dossierClaude;
    this.intervalleMs = Math.max(60000, intervalleMs);
    this.maintenant = maintenant;
    this.appel = appel;
    this.reculReseauMs = reculReseauMs;
    this.forcageMinMs = forcageMinMs;
    this.id = id;
    this.valeur = null;      // dernière valeur connue : { h5, sem, a } (a : ms epoch de la lecture)
    this.erreur = null;      // dernier échec : { code, message }
    this.prochain = 0;       // pas d'appel avant cet instant
    this.pauseJusqua = 0;    // pause imposée (429 ou jeton refusé) : même un forçage la respecte
    this.echecs = 0;         // échecs réseau d'affilée, pour le recul progressif
    this.dernierAppel = 0;
    this.jetonVu = null;     // date du fichier de connexion lors d'un refus de jeton
    this.enCours = null;
    this._charger();
  }

  changerIntervalle(ms) { this.intervalleMs = Math.max(60000, ms); }

  _fichier() { return path.join(this.dossier, 'usage-bar-cache.json'); }
  _fichierAppel() { return path.join(this.dossier, 'usage-bar-appel.json'); }

  // Reprend la lecture partagée si elle est plus récente que la nôtre (une autre fenêtre a appelé).
  _charger() {
    const c = lireJson(this._fichier());
    if (c && typeof c.a === 'number' && (c.h5 || c.sem) && (!this.valeur || c.a > this.valeur.a)) {
      this.valeur = { h5: c.h5 || null, sem: c.sem || null, a: c.a };
      this.erreur = null;
      this.echecs = 0;
    }
    if (c && typeof c.pause === 'number' && c.pause > this.pauseJusqua) this.pauseJusqua = c.pause;
  }

  _sauver() {
    ecrireJson(this._fichier(), { ...this.valeur, pause: this.pauseJusqua || undefined });
  }

  // Une autre fenêtre est-elle en train d'appeler ?
  _reserveeAilleurs(t) {
    const r = lireJson(this._fichierAppel());
    return !!(r && r.id !== this.id && typeof r.t === 'number' && t - r.t < RESERVATION_MS && t >= r.t);
  }

  _fenetreFinie(t) {
    return !!(this.valeur && [this.valeur.h5, this.valeur.sem].some((f) => f && f.fin && f.fin * 1000 < t && this.valeur.a < f.fin * 1000));
  }

  // Claude Code a-t-il renouvelé sa connexion depuis le refus ? Alors la pause « jeton » ne tient plus.
  _jetonRenouvele() {
    return this.jetonVu != null && mtime(fichierJeton(this.dossier)) !== this.jetonVu;
  }

  // Une lecture si c'est le moment. Ne lève jamais. `forcer` : demandée à la main (clic, sortie de veille).
  rafraichir({ forcer = false } = {}) {
    if (this.enCours) return this.enCours;
    const t = this.maintenant();
    this._charger();

    if (this.erreur && this.erreur.code === 'jeton' && this._jetonRenouvele()) { this.pauseJusqua = 0; this.prochain = 0; }
    if (t < this.pauseJusqua) return Promise.resolve();

    const recent = this.valeur && t - this.valeur.a < this.intervalleMs && t >= this.valeur.a;
    const fenetreFinie = this._fenetreFinie(t);
    let ok;
    if (forcer) ok = t - this.dernierAppel >= this.forcageMinMs;
    else if (fenetreFinie) ok = t - this.dernierAppel >= 60000; // une fenêtre vient de se terminer : on relit tout de suite
    else ok = t >= this.prochain && !recent;
    if (!ok) return Promise.resolve();

    if (this._reserveeAilleurs(t)) { this.prochain = t + 5000; return Promise.resolve(); } // on attend sa réponse

    ecrireJson(this._fichierAppel(), { id: this.id, t });
    this.dernierAppel = t;
    this.prochain = t + this.intervalleMs;
    this.enCours = (async () => {
      try {
        const lu = analyser(await this.appel(lireJeton(this.dossier, t)));
        if (!lu) throw new ErreurUsage('http', 'réponse sans limites');
        this.valeur = { ...lu, a: this.maintenant() };
        this.erreur = null;
        this.echecs = 0;
        this.jetonVu = null;
        this._sauver();
      } catch (e) {
        const code = e.code || 'reseau';
        this.erreur = { code, message: e.message };
        if (code === 'limite') {
          const ms = Math.min(30 * 60000, Math.max(60000, e.reessayerDansMs || PAUSE_LIMITE_MS));
          this.pauseJusqua = t + ms;
          this.prochain = this.pauseJusqua;
          if (this.valeur) this._sauver(); else ecrireJson(this._fichier(), { pause: this.pauseJusqua });
        } else if (code === 'jeton') {
          this.pauseJusqua = t + PAUSE_JETON_MS;
          this.prochain = this.pauseJusqua;
          this.jetonVu = mtime(fichierJeton(this.dossier));
        } else {
          // réseau, délai, réponse en erreur : on réessaie vite, puis de moins en moins souvent
          this.echecs += 1;
          this.prochain = t + Math.min(this.intervalleMs, this.reculReseauMs * 2 ** (this.echecs - 1));
        }
      } finally {
        this.enCours = null;
        try { if ((lireJson(this._fichierAppel()) || {}).id === this.id) fs.unlinkSync(this._fichierAppel()); } catch (e) { /* déjà libéré */ }
      }
    })();
    return this.enCours;
  }

  // Ce qu'il faut afficher : null (rien de fiable), ou { h5, h5Fin, sem, semFin, lu (ms), age (s), ancien, erreur }.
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
      lu: this.valeur.a, age, ancien: age > ANCIEN, erreur: this.erreur,
    };
  }
}

module.exports = { ErreurUsage, lireJeton, analyser, delaiRetryAfter, demander, Suivi, ANCIEN, PERIME };
