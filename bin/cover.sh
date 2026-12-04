#!/usr/bin/env bash
# cover.sh <codename> <mission-slug>: give an operative its own worktree and branch
set -euo pipefail
if [[ $# -ne 2 ]]; then echo "usage: cover.sh <codename> <mission-slug>" >&2; exit 64; fi
name="$1"; slug="$2"
if [[ ! "$name$slug" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "codename and slug may only use letters, digits, dot, underscore and dash" >&2; exit 64
fi
root="$(git rev-parse --show-toplevel)"
dir="$(dirname "$root")/.covers/$(basename "$root")-$name-$slug"
git -C "$root" worktree add "$dir" -b "mission/$name/$slug"
echo "$dir"
