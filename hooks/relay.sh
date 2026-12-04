#!/usr/bin/env bash
# Forwards a Claude Code hook event to The Wire. Fire-and-forget: never blocks or fails the agent.
[ "${ARGENT_RELAY:-}" = "0" ] && exit 0   # opt-out: the Wire's own Claude CLI calls must not show up as sessions
payload="$(cat)"
extra=()
[ -n "${ARGENT_CONSOLE_ID:-}" ] && extra=(-H "X-Argent-Console: ${ARGENT_CONSOLE_ID}")
curl -s -m 2 -X POST "http://127.0.0.1:${ARGENT_PORT:-7717}/events" \
  "${extra[@]}" \
  -H "Content-Type: application/json" \
  -H "X-Argent-Token: ${ARGENT_TOKEN:-}" \
  --data-binary "$payload" </dev/null >/dev/null 2>&1 &
exit 0
