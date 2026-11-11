# Claude Usage Bar

Extension VS Code locale : contexte de la session, limites 5 h et semaine de Claude Code, et sous-agents, dans la barre d'état. Un symbole et un pourcentage par bloc, la couleur indique le niveau ; le détail est au survol.

| Symbole | Sens |
|---|---|
| `layers` | contexte de la session (tokens du dernier message / fenêtre) |
| `clock` | limite des 5 heures |
| `calendar` | limite de la semaine |
| `organization` `pulse` | délégations aux sous-agents, et combien travaillent |
| `history` | « /clear possible » : recap de session au-delà d'un seuil de contexte |

Un `~` après le pourcentage signale une valeur ancienne ; `?` une lecture impossible.

## Données
- Limites : `GET /api/oauth/usage` d'Anthropic avec le jeton de Claude Code (`~/.claude/.credentials.json`), au plus un appel par intervalle (120 s par défaut), recul après un 429 ou un jeton refusé. Le jeton n'est jamais écrit ni journalisé.
- Contexte et sous-agents : journaux locaux `~/.claude/projects/<dossier>/*.jsonl`, lus de façon incrémentale et seulement s'ils ont changé.

## Développement
```
npm test   # node --test, aucune dépendance
```
Installation : packagée par Nix (`nix-config`), ou dossier copié dans `~/.vscode/extensions/local.claude-usage-bar`.
