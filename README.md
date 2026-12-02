# Claude Usage Bar

Une petite extension VS Code qui garde sous les yeux ce que Claude Code consomme, sans quitter l'éditeur. Elle ne fait que lire : elle ne modifie rien et n'envoie rien ailleurs qu'à Anthropic, pour lire tes propres limites.

## À quoi ça sert, concrètement

Quand on travaille des heures avec Claude Code, trois questions reviennent :

- **« Est-ce que ma conversation est devenue trop lourde ? »** Le bloc contexte montre quelle part de la fenêtre est remplie. Au-delà d'un seuil, un bouton propose de repartir à neuf sans rien perdre.
- **« Combien me reste-t-il avant d'être bloqué ? »** Deux blocs suivent les limites d'usage, celle des 5 heures et celle de la semaine, avec le temps avant leur remise à zéro.
- **« Est-ce que Claude délègue vraiment ? »** Un bloc compte les sous-agents appelés dans la session et ceux qui travaillent à l'instant.

Chaque bloc tient en un symbole et un pourcentage ; la **couleur** dit le niveau (bleu, vert, ambre, orange, rouge) et le détail apparaît au survol.

## Les services de l'extension

| Bloc | Symbole | Ce que tu y vois | Au survol |
|---|---|---|---|
| Contexte | `layers` | Part de la fenêtre de contexte utilisée par la session en cours | Nombre exact de tokens |
| Limite 5 h | `clock` | Pourcentage de la limite des 5 heures | Temps avant remise à zéro, **rythme d'usage** (« limite atteinte vers 17:40 ») et âge de la lecture |
| Limite semaine | `calendar` | Pourcentage de la limite hebdomadaire | Idem |
| Sous-agents | `organization` `pulse` | Nombre de délégations de la session, et combien sont actives | Détail par agent et par modèle |
| Recap | `history` | Apparaît au-delà d'un seuil de contexte : « /clear possible » | Clic : rédige et ouvre un résumé de la session |

### Alertes
Une notification apparaît **une seule fois par fenêtre de limite**, toutes fenêtres VS Code confondues, quand une limite franchit 80 %, puis 95 %. Une limite à 95 % passe aussi la barre en fond d'alerte.

### Rythme d'usage
Après une dizaine de minutes de recul, le survol d'une limite estime si elle sera atteinte avant sa remise à zéro (et à quelle heure) ou à quel pourcentage tu finiras la fenêtre.

### Valeurs anciennes ou indisponibles
Une valeur de plus de 15 minutes est suivie d'un `~` et datée au survol ; si elle n'a pas pu être lue, la barre affiche `?` et réessaie seule. Elle ne présente jamais une vieille valeur comme actuelle. **Clic sur une limite** : relecture immédiate (une toutes les 10 s au plus).

### Fiabilité
- **Toujours à jour, même sans le focus** : la barre suit la session en direct quand Claude tourne dans un autre terminal ou que VS Code est sur un second écran.
- **Pendant que Claude écrit**, au plus un rafraîchissement par seconde : une écriture continue ne bloque jamais l'affichage.
- **Reconnexion seule** : après une coupure réseau, réessai sous 15 s, puis 30 s, 60 s… jusqu'à l'intervalle normal. À la sortie de veille, relecture immédiate. Si Claude Code renouvelle sa connexion après un refus, on réessaie aussitôt.
- **Plusieurs fenêtres VS Code** : une seule lecture auprès d'Anthropic par intervalle, partagée par toutes (fichier `~/.claude/usage-bar-cache.json`) ; une pause imposée par Anthropic (`Retry-After`) vaut pour toutes.
- **Largeur fixe** : les pourcentages sont complétés par une espace de la largeur d'un chiffre et la place du `~` est toujours réservée, la barre ne saute pas.
- **Le contexte ne disparaît pas** derrière une très grosse sortie d'outil : la dernière valeur de la session est gardée.
- **Réglages appliqués aussitôt**, sans recharger VS Code.
- **Gros journaux** : une session de 90 Mo est lue par tranches de 8 Mo au plus (moins de 30 ms chacune), VS Code ne se fige jamais.
- **Une alerte, pas trois** : les notifications à 80 % et 95 % sont données une seule fois, toutes fenêtres VS Code confondues, même après un rechargement.
- **Deux Claude dans le même dossier** : la barre reste sur la session qu'elle suit au lieu de sauter de l'une à l'autre ; elle passe tout de suite à la nouvelle après un `/clear`. Le survol signale l'autre session active.
- **Messages internes ignorés** : un message `<synthetic>` de Claude Code (interruption, erreur) ne fait plus tomber le contexte à 0 %.

## Réglages

| Réglage | Défaut | Rôle |
|---|---|---|
| `claudeUsageBar.layout` | `separe` | `separe` : un bloc par jauge. `unique` : un seul bloc, à la couleur de la jauge la plus chargée |
| `claudeUsageBar.contextWindow` | 1 000 000 | Taille de la fenêtre de contexte du modèle, en tokens |
| `claudeUsageBar.showAgents` | `true` | Affiche le bloc sous-agents |
| `claudeUsageBar.recapThreshold` | 15 | % de contexte à partir duquel « /clear possible » apparaît |
| `claudeUsageBar.refreshSeconds` | 30 | Filet de sécurité : un passage à ce rythme même sans changement détecté (les sessions sont suivies en direct) |
| `claudeUsageBar.usageRefreshSeconds` | 120 | Intervalle entre deux lectures des limites auprès d'Anthropic (60 minimum) |

## D'où viennent les données, et ce qui reste privé

- **Limites 5 h et semaine** : une requête `GET /api/oauth/usage` à Anthropic avec le jeton de connexion de Claude Code (`~/.claude/.credentials.json`), comme le fait Claude Code lui-même. Au plus un appel par intervalle, toutes fenêtres confondues, avec pause après un refus de débit (le délai demandé par Anthropic) ou un jeton refusé. **Le jeton n'est jamais écrit** (ni dans le cache, ni dans les journaux, ni dans les messages d'erreur).
- **Contexte et sous-agents** : lus **en local** dans les journaux de session `~/.claude/projects/<dossier>/*.jsonl`, de façon incrémentale et seulement quand ils changent.
- Aucun autre service, aucune télémétrie.

## Installation

- **Avec Nix** (`nix-config`) : l'extension est un input du flake, empaquetée par home-manager.
- **Avec un fichier `.vsix`** : télécharge-le depuis les [releases](../../releases) ou depuis l'image ghcr (voir plus bas), puis `code --install-extension claude-usage-bar-X.Y.Z.vsix`.

## Développement

```
npm test        # node --test, aucune dépendance
```

La livraison suit [bam](https://github.com/Rxdy/bam), la pipeline de référence : `feature/…`, `fix/…`, `ci/…` → `dev` → `staging` → `main`.

| Étape | Workflow | Ce qui se passe |
|---|---|---|
| PR vers `dev` | `ci.yml`, `flux.yml` | syntaxe, tests, construction du `.vsix` ; branche source autorisée |
| Fusion dans `dev` | `construction.yml` | `.vsix` construit **une seule fois**, rangé sur ghcr sous `claude-usage-bar:c-<empreinte>`, tag `dev` |
| Fusion dans `staging` | `promotion.yml` | même fichier vérifié, tag `staging` : on l'installe pour l'essayer |
| PR vers `main` | `flux.yml` | refusée si le code n'est pas celui validé en recette |
| Fusion dans `main` | `promotion.yml` | release GitHub `vX.Y.Z` avec ce même fichier, tags `prod` et `vX.Y.Z` |
| À la demande | `retour-arriere.yml` | remet `prod` sur une version précédente |
| Chaque lundi | `nettoyage.yml` | supprime les `.vsix` non promus de plus de 14 jours |

**Poser une version** : monter `version` dans `package.json` par une PR vers `dev`. La promotion vers `main` refuse une version déjà publiée.

Essayer la version en recette, ou installer celle de production (nécessite [ORAS](https://oras.land)) :
```
oras pull ghcr.io/rxdy/claude-usage-bar:staging    # ou :prod, ou :v0.13.0
code --install-extension claude-usage-bar.vsix
```

Écart à bam : la recette d'une extension est le poste de travail, pas un serveur ; la vérification automatique porte sur le contenu du `.vsix` (version, modules présents, aucun test embarqué).
