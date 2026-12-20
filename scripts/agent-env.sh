#!/usr/bin/env bash
# Usage: bash scripts/agent-env.sh <command> [args...]
if [ "$#" -eq 0 ]; then
  echo 'usage: agent-env.sh <command> [args...]' >&2
  exit 2
fi
export GIT_TERMINAL_PROMPT=0
export GCM_INTERACTIVE=never
export GH_PROMPT_DISABLED=1
exec "$@"
