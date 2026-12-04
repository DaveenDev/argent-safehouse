#!/usr/bin/env bash
# burn.sh <worktree-dir>: remove a Cover after merge/abandon (branch kept for history)
set -euo pipefail
if [[ $# -ne 1 ]]; then echo "usage: burn.sh <worktree-dir>" >&2; exit 64; fi
git worktree remove "$1"
git worktree prune
