// Alertes à 80 % puis 95 % : une seule notification par seuil et par fenêtre de limite, toutes fenêtres VS Code
// confondues et même après un rechargement.
//
// Chaque alerte donnée laisse un repère dans ~/.claude/usage-bar-alertes/. Il est créé en mode exclusif (« wx ») :
// si deux fenêtres franchissent le seuil au même instant, une seule réussit la création et affiche la notification.
const fs = require('fs');
const path = require('path');

const SEUILS = [95, 80];
const DUREE_REPERE_MS = 8 * 86400e3; // au-delà d'une semaine, un repère ne sert plus à rien

class Alertes {
  constructor(dossierClaude, { maintenant = () => Date.now() } = {}) {
    this.dossier = path.join(dossierClaude, 'usage-bar-alertes');
    this.maintenant = maintenant;
    this.locales = new Set(); // repli si le disque refuse : au moins une fois par fenêtre
    this._nettoyer();
  }

  _nom(cle, fin, seuil) { return `${cle}-${fin || 'sans-fin'}-${seuil}`.replace(/[^A-Za-z0-9_-]/g, '_'); }

  // Prend l'alerte si personne ne l'a encore donnée : true pour une seule fenêtre.
  _prendre(nom) {
    if (this.locales.has(nom)) return false;
    this.locales.add(nom);
    try { fs.mkdirSync(this.dossier, { recursive: true, mode: 0o700 }); } catch (e) { return true; } // pas de dossier possible : on alerte ici
    try {
      fs.closeSync(fs.openSync(path.join(this.dossier, nom), 'wx', 0o600));
      return true;
    } catch (e) {
      return e.code !== 'EEXIST'; // déjà donnée par une autre fenêtre : non ; disque indisponible : on alerte quand même ici
    }
  }

  // Le plus haut seuil franchi et pas encore signalé : on le rend (et les seuils inférieurs sont réputés signalés),
  // ou null s'il n'y a rien à signaler.
  aSignaler(cle, pct, fin) {
    const franchi = SEUILS.find((s) => pct >= s);
    if (!franchi) return null;
    let gagne = false;
    for (const s of SEUILS) {
      if (s > franchi) continue;
      const pris = this._prendre(this._nom(cle, fin, s));
      if (s === franchi) gagne = pris;
    }
    return gagne ? franchi : null;
  }

  _nettoyer() {
    try {
      const limite = this.maintenant() - DUREE_REPERE_MS;
      for (const n of fs.readdirSync(this.dossier)) {
        const f = path.join(this.dossier, n);
        try { if (fs.statSync(f).mtimeMs < limite) fs.unlinkSync(f); } catch (e) { /* déjà supprimé */ }
      }
    } catch (e) { /* pas encore de dossier */ }
  }
}

module.exports = { Alertes, SEUILS };
