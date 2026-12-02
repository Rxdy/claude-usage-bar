// Mise en forme des blocs de la barre d'état. Pur (aucun accès à VS Code ni au disque) pour être testé.
//
// Largeur stable : la barre d'état utilise une police proportionnelle, où une espace (même insécable) est plus étroite
// qu'un chiffre. On complète donc avec l'espace « chiffre » U+2007, aussi large qu'un chiffre, et on réserve toujours
// la place du repère « ~ » (valeur ancienne) : un bloc garde la même largeur quelle que soit sa valeur.

const CHIFFRE = ' '; // espace de la largeur d'un chiffre
const REPERE_VIDE = CHIFFRE; // place du « ~ » quand la valeur est fraîche

// Cinq niveaux. Tout le bloc prend la couleur de son niveau : bleu (1), vert (2), ambre (3), orange (4), rouge (5).
const DEGRADE = ['#4a9eff', '#4caf50', '#ffc107', '#ff8a00', '#f44336'];

function niveau(pct) {
  return pct > 0 ? Math.max(1, Math.min(5, Math.round(pct / 20))) : 0;
}

// Contexte : la fenêtre est grande (1 M) mais la session coûte cher bien avant qu'elle soit pleine.
// Le rouge commence donc à 15 % (150 000 tokens) : c'est l'heure du /clear, pas celle de la panique.
const SEUILS_CONTEXTE = [0, 5, 8, 12, 15]; // début des niveaux 1 (bleu) à 5 (rouge)

function niveauContexte(pct) {
  if (!(pct > 0)) return 0;
  let n = 1;
  SEUILS_CONTEXTE.forEach((s, i) => { if (pct >= s) n = i + 1; });
  return n;
}

// Un pourcentage sur 3 caractères de largeur chiffre : «   5», «  42», « 100». Borné à 0..999.
function troisChiffres(pct) {
  const n = Math.max(0, Math.min(999, Math.round(Number(pct) || 0)));
  return String(n).padStart(3, CHIFFRE);
}

// « $(clock)  42% » + repère. `ancien` : la valeur date, on l'indique par « ~ ».
function jauge(icone, pct, { ancien = false, contexte = false } = {}) {
  const n = contexte ? niveauContexte(pct) : niveau(pct);
  return {
    n,
    text: `$(${icone}) ${troisChiffres(pct)}%${ancien ? '~' : REPERE_VIDE}`,
    color: n > 0 && pct < 95 ? DEGRADE[n - 1] : undefined,
    fond: pct >= 95 ? 'statusBarItem.errorBackground' : undefined,
  };
}

// Valeur inconnue (« ? ») ou absente (« – »), à la même largeur qu'une jauge.
function jaugeVide(icone, symbole) {
  return { n: 0, text: `$(${icone}) ${CHIFFRE.repeat(2)}${symbole}%${REPERE_VIDE}` };
}

function reste(finEpoch, maintenantMs = Date.now()) {
  const diff = Math.floor(finEpoch - maintenantMs / 1000);
  if (!(diff > 0)) return 'maintenant';
  const j = Math.floor(diff / 86400);
  const h = Math.floor((diff % 86400) / 3600);
  const m = String(Math.floor((diff % 3600) / 60)).padStart(2, '0');
  if (j > 0) return `${j}j ${h}h`;
  if (h > 0) return `${h}h${m}`;
  return `${Number(m)}min`;
}

function age(secondes) {
  if (secondes < 90) return 'à l\'instant';
  const m = Math.round(secondes / 60);
  return m < 90 ? `il y a ${m} min` : `il y a ${Math.round(m / 60)} h`;
}

module.exports = { CHIFFRE, DEGRADE, SEUILS_CONTEXTE, niveau, niveauContexte, troisChiffres, jauge, jaugeVide, reste, age };
