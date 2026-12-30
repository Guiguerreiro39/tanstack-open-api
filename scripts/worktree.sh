#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
WORKTREES_DIR="${REPO_ROOT}/.worktrees"

slug_from_branch() {
  printf '%s' "$1" | tr '/ ' '--' | tr -cd 'A-Za-z0-9._-'
}

validate_slug() {
  local slug="$1"
  if [ -z "$slug" ] || [ "$slug" = "." ] || [ "$slug" = ".." ]; then
    printf 'Invalid worktree slug: %s\n' "$slug" >&2
    exit 1
  fi
  case "$slug" in
    *[!A-Za-z0-9._-]*)
      printf 'Invalid worktree slug: %s\n' "$slug" >&2
      exit 1
      ;;
  esac
}

link_node_modules() {
  local target="$1"
  if [ -d "${REPO_ROOT}/node_modules" ] && [ ! -e "${target}/node_modules" ] && [ ! -L "${target}/node_modules" ]; then
    ln -s "${REPO_ROOT}/node_modules" "${target}/node_modules"
  fi
}

usage() {
  cat >&2 <<'EOF'
Usage:
  scripts/worktree.sh add <branch> [base] [slug]
  scripts/worktree.sh detach <slug> [base]
  scripts/worktree.sh rm <slug>...
EOF
  exit 1
}

cmd="${1:-}"
if [ -z "$cmd" ]; then
  usage
fi
shift

case "$cmd" in
  add)
    if [ "$#" -lt 1 ] || [ "$#" -gt 3 ]; then
      usage
    fi
    branch="$1"
    base="${2:-HEAD}"
    if [ "$#" -ge 3 ]; then
      slug="$3"
    else
      slug="$(slug_from_branch "$branch")"
    fi
    validate_slug "$slug"
    target="${WORKTREES_DIR}/${slug}"
    mkdir -p "$WORKTREES_DIR"
    git -C "$REPO_ROOT" worktree add -b "$branch" "$target" "$base" >&2
    link_node_modules "$target"
    printf '%s\n' "$target"
    ;;
  detach)
    if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
      usage
    fi
    slug="$1"
    validate_slug "$slug"
    base="${2:-HEAD}"
    target="${WORKTREES_DIR}/${slug}"
    mkdir -p "$WORKTREES_DIR"
    git -C "$REPO_ROOT" worktree add --detach "$target" "$base" >&2
    link_node_modules "$target"
    printf '%s\n' "$target"
    ;;
  rm)
    if [ "$#" -lt 1 ]; then
      usage
    fi
    for slug in "$@"; do
      validate_slug "$slug"
    done
    for slug in "$@"; do
      git -C "$REPO_ROOT" worktree remove --force "${WORKTREES_DIR}/${slug}"
    done
    ;;
  *)
    usage
    ;;
esac
