// Projection d'une limite : à ce rythme, quand sera-t-elle atteinte ? Calculée sur les relevés de la fenêtre en cours.
// Pur (aucun accès à VS Code ni au disque) pour être testé.

class Projection {
  constructor() { this.releves = []; this.fin = null; }

  // Un relevé (pourcentage lu à l'instant t, en ms). Une nouvelle fenêtre (autre fin) ou une baisse repart de zéro.
  ajouter(t, pct, fin) {
    const dernier = this.releves[this.releves.length - 1];
    if (this.fin !== fin || (dernier && pct < dernier.pct)) this.releves = [];
    this.fin = fin;
    if (dernier && dernier.t === t) return;
    this.releves.push({ t, pct });
    if (this.releves.length > 120) this.releves.shift();
  }

  // { atteinteMs } si la limite sera atteinte avant la fin de fenêtre ; { finPct } sinon ; null si pas assez de recul.
  estimer(maintenantMs, minMs = 10 * 60000) {
    if (this.releves.length < 2) return null;
    const a = this.releves[0];
    const b = this.releves[this.releves.length - 1];
    if (b.t - a.t < minMs || b.pct <= a.pct) return null; // pas assez de recul, ou ça ne monte pas
    const parMs = (b.pct - a.pct) / (b.t - a.t);
    const atteinteMs = maintenantMs + (100 - b.pct) / parMs;
    const finMs = this.fin ? this.fin * 1000 : null;
    if (finMs && atteinteMs > finMs) return { finPct: Math.min(100, Math.round(b.pct + parMs * (finMs - maintenantMs))) };
    return { atteinteMs };
  }
}

module.exports = { Projection };
