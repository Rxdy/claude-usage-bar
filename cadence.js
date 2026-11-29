// Cadence des rafraîchissements. Pur (minuteurs injectables) pour être testé.

// Regroupe une rafale d'appels : le premier programme `fn` dans `ms`, les suivants ne la repoussent pas.
// (Un « anti-rebond » qui repousse à chaque appel ne s'exécuterait jamais tant que Claude écrit sans pause.)
function regrouper(fn, ms, { programmer = setTimeout, annuler = clearTimeout } = {}) {
  let minuteur = null;
  const declencher = () => {
    if (minuteur) return;
    minuteur = programmer(() => { minuteur = null; fn(); }, ms);
  };
  declencher.annuler = () => { if (minuteur) annuler(minuteur); minuteur = null; };
  declencher.enAttente = () => minuteur !== null;
  return declencher;
}

// Détecte une sortie de veille : entre deux battements prévus toutes les `periodeMs`, il s'est écoulé bien plus.
function veilleDetectee(precedentMs, maintenantMs, periodeMs) {
  return precedentMs > 0 && maintenantMs - precedentMs > Math.max(3 * periodeMs, 60000);
}

module.exports = { regrouper, veilleDetectee };
