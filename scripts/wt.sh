#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: scripts/wt.sh <command> [arguments]

Commands:
  create <slug> [base]   Create <WT_ROOT>/<slug> on branch wt/<slug>.
  list                   List worktrees with dirty state and merge state.
  rm <slug>              Remove a merged, clean worktree and delete its branch.
  archive <slug>         Remove a clean worktree and rename its branch to archive/<slug>-<date>.
  prune                  Drop stale worktree registrations.

Environment:
  WT_ROOT   Worktree parent directory. Default: ~/wt/<repository-name>.
  WT_BASE   Base branch name. Default: main.
EOF
}

die() {
  printf 'wt.sh: %s\n' "$*" >&2
  exit 1
}

repo_root=$(git rev-parse --show-toplevel 2>/dev/null) || die 'not inside a Git repository'
repo_name=$(basename "$repo_root")
base_branch=${WT_BASE:-main}
wt_root=${WT_ROOT:-"$HOME/wt/$repo_name"}
case "$wt_root" in
  "~/"*) wt_root="$HOME/${wt_root#\~/}" ;;
esac
if [ -d "$wt_root" ]; then
  wt_root=$(cd "$wt_root" && pwd -P)
fi

resolve_base() {
  local requested=${1:-}
  if [ -n "$requested" ]; then
    printf '%s\n' "$requested"
    return
  fi
  if git rev-parse --verify --quiet "refs/remotes/origin/$base_branch" >/dev/null; then
    printf 'origin/%s\n' "$base_branch"
  else
    printf '%s\n' "$base_branch"
  fi
}

check_slug() {
  local slug=$1
  [ -n "$slug" ] || die 'missing slug'
  case "$slug" in
    *[!a-z0-9._-]*|.*|*..*|*/*) die "invalid slug: $slug (use lowercase letters, digits, dot, dash, underscore)" ;;
  esac
}

branch_of() {
  printf 'wt/%s\n' "$1"
}

path_of() {
  printf '%s/%s\n' "$wt_root" "$1"
}

require_registered() {
  local path=$1
  git worktree list --porcelain | grep -Fx "worktree $path" >/dev/null 2>&1 \
    || die "not a registered worktree: $path"
}

require_clean() {
  local path=$1
  local status
  status=$(git -C "$path" status --porcelain)
  [ -z "$status" ] || die "worktree has uncommitted changes: $path"
}

command_create() {
  local slug=${1:-}
  [ -n "$slug" ] || die 'usage: wt.sh create <slug> [base]'
  check_slug "$slug"

  local path branch base
  path=$(path_of "$slug")
  branch=$(branch_of "$slug")
  base=$(resolve_base "${2:-}")

  [ ! -e "$path" ] || die "path already exists: $path"
  if git show-ref --verify --quiet "refs/heads/$branch"; then
    die "branch already exists: $branch"
  fi
  git rev-parse --verify --quiet "$base^{commit}" >/dev/null || die "unknown base: $base"

  mkdir -p "$wt_root"
  wt_root=$(cd "$wt_root" && pwd -P)
  path=$(path_of "$slug")
  git worktree add -b "$branch" "$path" "$base"
  printf '\ncreated %s on %s from %s\n' "$path" "$branch" "$base"
  printf 'next: cd %s && pnpm install\n' "$path"
}

command_list() {
  local current='' branch='' dirty='' merged='' line
  while IFS= read -r line || [ -n "$line" ]; do
    if [ -z "$line" ]; then
      if [ -n "$current" ]; then
        dirty=$(git -C "$current" status --porcelain 2>/dev/null | wc -l | tr -d ' ')
        merged='-'
        if [ -n "$branch" ] && [ "$branch" != "$base_branch" ] && [ "$branch" != '(detached)' ]; then
          if git merge-base --is-ancestor "$branch" "$base_branch" 2>/dev/null; then
            merged='yes'
          else
            merged='no'
          fi
        fi
        printf '%-52s %-24s dirty=%-3s merged=%s\n' "$current" "${branch:-(detached)}" "$dirty" "$merged"
      fi
      current='' branch='' continue
    fi
    case "$line" in
      'worktree '*) current=${line#worktree } ;;
      'branch '*) branch=${line#branch }; branch=${branch#refs/heads/} ;;
      'detached') branch='(detached)' ;;
    esac
  done < <(git worktree list --porcelain)
}

command_rm() {
  local slug=${1:-}
  [ -n "$slug" ] || die 'usage: wt.sh rm <slug>'
  check_slug "$slug"

  local path branch
  path=$(path_of "$slug")
  branch=$(branch_of "$slug")

  require_registered "$path"
  require_clean "$path"

  if git show-ref --verify --quiet "refs/heads/$branch"; then
    if ! git merge-base --is-ancestor "$branch" "$base_branch"; then
      die "$branch is not merged into $base_branch; use: wt.sh archive $slug"
    fi
  fi

  git worktree remove "$path"
  if git show-ref --verify --quiet "refs/heads/$branch"; then
    git branch -d "$branch"
  fi
  printf 'removed %s\n' "$path"
}

command_archive() {
  local slug=${1:-}
  [ -n "$slug" ] || die 'usage: wt.sh archive <slug>'
  check_slug "$slug"

  local path branch archive
  path=$(path_of "$slug")
  branch=$(branch_of "$slug")
  archive="archive/$slug-$(date +%Y%m%d)"

  require_registered "$path"
  require_clean "$path"
  git show-ref --verify --quiet "refs/heads/$branch" || die "branch not found: $branch"
  if git show-ref --verify --quiet "refs/heads/$archive"; then
    die "archive branch already exists: $archive"
  fi

  git worktree remove "$path"
  git branch -m "$branch" "$archive"
  printf 'archived %s as %s\n' "$branch" "$archive"
}

command_prune() {
  git worktree prune -v
}

command=${1:-}
[ $# -gt 0 ] && shift

case "$command" in
  create) command_create "$@" ;;
  list) command_list ;;
  rm) command_rm "$@" ;;
  archive) command_archive "$@" ;;
  prune) command_prune ;;
  help|-h|--help|'') usage ;;
  *) usage >&2; exit 1 ;;
esac
