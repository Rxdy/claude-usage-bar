// Quelle session suivre quand le dossier en contient plusieurs. Pur (aucun accès au disque) pour être testé.
//
// Avant : toujours la plus récemment modifiée. Avec deux Claude qui travaillent en parallèle dans le même dossier,
// la barre sautait de l'une à l'autre à chaque écriture. Maintenant on reste sur la session suivie tant qu'elle vit,
// et on passe à une autre :
//  - si la session suivie ne bouge plus depuis une minute ;
//  - ou si l'autre est née après la dernière écriture de la session suivie : c'est un /clear (ou une nouvelle
//    conversation), que l'on suit tout de suite.

const INACTIVE_MS = 60000;
const MARGE_MS = 2000; // horodatages du système de fichiers : un peu de jeu

// candidats : [{ f, size, mtime, naissance }] (naissance : date de création, 0 si le système ne la donne pas).
// Rend { session, autresActives } : la session à suivre (ou null) et le nombre d'autres sessions actives.
function choisir(suivie, candidats, maintenant = Date.now()) {
  if (!candidats.length) return { session: null, autresActives: 0 };
  const recente = candidats.reduce((a, b) => (b.mtime > a.mtime ? b : a));
  const actuelle = suivie && candidats.find((c) => c.f === suivie.f);
  let session = recente;
  if (actuelle && actuelle.f !== recente.f) {
    const endormie = maintenant - actuelle.mtime > INACTIVE_MS;
    const neeApres = recente.naissance > 0 && recente.naissance >= actuelle.mtime - MARGE_MS;
    session = endormie || neeApres ? recente : actuelle;
  }
  const autresActives = candidats.filter((c) => c.f !== session.f && maintenant - c.mtime <= INACTIVE_MS).length;
  return { session, autresActives };
}

module.exports = { choisir, INACTIVE_MS };
