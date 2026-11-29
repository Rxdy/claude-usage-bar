#!/usr/bin/env bash
# Livraison de l'extension, selon bam (https://github.com/Rxdy/bam) : le .vsix est construit UNE fois, à la fusion
# dans dev, puis le même fichier est promu vers staging puis main, sans jamais être reconstruit.
#
#   Empreinte  hash des fichiers qui entrent dans le .vsix (modules hors tests, package.json, README, LICENSE,
#              .vscodeignore) : identifie le code construit, quel que soit le commit de fusion qui l'apporte.
#   Artefact   ghcr.io/rxdy/claude-usage-bar:c-<empreinte>, puis les tags d'étape dev, staging, prod et vX.Y.Z.
#
# Commandes :
#   livraison.sh empreinte [commit]   affiche c-<empreinte> du code au commit donné (HEAD par défaut)
#   livraison.sh existe <tag>         code 0 si l'artefact existe
#   livraison.sh digest <tag>         affiche le digest de l'artefact
#   livraison.sh attendre <tag>       attend l'artefact 20 minutes au plus (build de dev en cours)
set -euo pipefail

RECETTE=1 # changer ce numéro force une reconstruction (ex. nouvelle version de vsce)
ARTEFACT=ghcr.io/rxdy/claude-usage-bar

sources() {
  git ls-tree -r --name-only "$1" | grep -E '^[a-z]+\.js$' | grep -v '\.test\.js$'
  printf '%s\n' package.json README.md LICENSE .vscodeignore
}

empreinte() {
  local commit=${1:-HEAD} p
  {
    echo "recette $RECETTE"
    sources "$commit" | sort -u | while read -r p; do echo "$p $(git rev-parse -q --verify "$commit:$p" || echo absent)"; done
  } | sha256sum | cut -c1-16 | sed 's/^/c-/'
}
existe() { oras manifest fetch "$ARTEFACT:$1" >/dev/null 2>&1; }
digest() { oras manifest fetch --descriptor "$ARTEFACT:$1" | jq -r .digest; }
attendre() {
  local i
  for i in $(seq 1 40); do
    existe "$1" && return 0
    echo "Artefact $1 pas encore publié ($i/40), le build de dev est peut-être en cours..." >&2
    sleep 30
  done
  echo "::error::Aucun artefact $1 : ce code n'est pas passé par une fusion dans dev, ou son build a échoué. On ne reconstruit jamais ici."
  return 1
}

case "${1:-}" in
  empreinte | existe | digest | attendre) cmd=$1; shift; "$cmd" "$@" ;;
  *) sed -n '2,13p' "$0"; exit 1 ;;
esac
