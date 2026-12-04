#!/usr/bin/env bash
# Morning Briefing: summarise the Dossier with `claude -p`, save it, optionally send it to Telegram.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p logs
prompt="Read dossier/projects/*/state.md and the last 20 lines of dossier/decisions.md. Write a morning briefing: max 10 lines, blockers first, then the top 3 missions for today."
summary="$(claude -p "$prompt")"
echo "$summary" > "logs/briefing-$(date +%F).md"
echo "$summary"
# Optional Telegram delivery. Needs an explicit opt-in besides the env vars (a stray TG_BOT_TOKEN in the environment is not enough):
#   run `bin/briefing.sh --telegram`, or create the flag file `.argent-briefing-telegram` in the repo root (for cron). Remove the file to stop.
optin=0
for a in "$@"; do [[ "$a" == "--telegram" ]] && optin=1; done
[[ -f .argent-briefing-telegram ]] && optin=1
#   A token that is not shaped like a bot token (digits:letters/digits/_/-) is never written into the curl config: no send.
if [[ "$optin" == 1 && -n "${TG_BOT_TOKEN:-}" && -n "${TG_CHAT_ID:-}" && "${TG_BOT_TOKEN}" =~ ^[0-9]+:[A-Za-z0-9_-]+$ ]]; then
  # The bot token goes in through a curl config on stdin (printf is a builtin), so it never shows in the process list.
  printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "${TG_BOT_TOKEN}" | curl -s --config - \
    --data-urlencode "chat_id=${TG_CHAT_ID}" --data-urlencode "text=${summary}" >/dev/null
fi
