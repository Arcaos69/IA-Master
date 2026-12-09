#!/usr/bin/env bash
# Faux Claude Code pour les tests : enregistre ce qu'il reçoit et répond en stream-json.
if [ "$1" = "auth" ] && [ "$2" = "login" ]; then
  echo "ARGS:$* CONFIG:${CLAUDE_CONFIG_DIR} BROWSER:${BROWSER}" >> "${FAKE_LOG}"
  echo "Opening browser to sign in…"
  echo "If the browser didn't open, visit: https://claude.ai/oauth/authorize?code=true&state=etat123"
  printf 'Paste code here if prompted > '
  read -r code
  echo "CODE:${code}" >> "${FAKE_LOG}"
  if [ "$code" = "BON-CODE" ]; then mkdir -p "${CLAUDE_CONFIG_DIR}"; touch "${CLAUDE_CONFIG_DIR}/.connecte"; echo "Login successful."; exit 0; fi
  echo "Invalid code" >&2; exit 1
fi
if [ "$1" = "auth" ] && [ "$2" = "logout" ]; then rm -f "${CLAUDE_CONFIG_DIR}/.connecte"; exit 0; fi
if [ "$1" = "auth" ] && [ -n "$FAKE_NEED_LOGIN" ] && [ ! -f "${CLAUDE_CONFIG_DIR}/.connecte" ]; then
  echo '{"loggedIn":false,"authMethod":"none"}'; exit 1
fi
prompt=$(cat)
{
  echo "ARGS:$*"
  echo "CONFIG:${CLAUDE_CONFIG_DIR}"
  echo "APIKEY:${ANTHROPIC_API_KEY:-absente}"
  echo "EFFORT:${CLAUDE_CODE_EFFORT_LEVEL:-aucun}"
  echo "PROMPT:${prompt}"
  for a in "$@"; do if [ -f "$a" ]; then echo "SYSTEM:$(cat "$a")"; fi; done
  if [ -d fichiers-joints ]; then for f in fichiers-joints/*; do echo "FICHIER:${f}=$(cat "$f")"; done; fi
} >> "${FAKE_LOG}"
if [ "$1" = "auth" ]; then
  if [ -n "$FAKE_LOGGED_OUT" ]; then echo '{"loggedIn":false,"authMethod":"none"}'; exit 1; fi
  echo '{"loggedIn":true,"authMethod":"claude.ai","email":"antoine@example.com"}'; exit 0
fi
if [[ " $* " == *" --resume perdue "* ]]; then
  echo '{"type":"result","subtype":"error_during_execution","is_error":true,"result":"No conversation found with session ID: perdue","session_id":"x"}'
  exit 1
fi
echo '{"type":"system","subtype":"init","session_id":"sess-123","model":"claude-sonnet-5-5"}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Bon"}},"parent_tool_use_id":null}'
trap 'exit 130' INT
sleep "${FAKE_SLEEP:-0}" & wait $!
echo '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"jour !"}},"parent_tool_use_id":null}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"(sous-agent)"}},"parent_tool_use_id":"toolu_1"}'
echo '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1796814000,"rateLimitType":"five_hour","utilization":0.3},"uuid":"u1","session_id":"sess-123"}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"Bonjour !","session_id":"sess-123","total_cost_usd":0.012,"duration_ms":900,"usage":{"input_tokens":10,"cache_read_input_tokens":5,"output_tokens":3}}'
