#!/usr/bin/env bash
# Faux Antigravity CLI pour les tests (en chantier l'environnement est propre : sans FAKE_LOG, il écrit à côté du dossier).
FAKE_LOG="${FAKE_LOG:-$PWD/../agy-log.txt}"
echo "ARGS:$*" >> "${FAKE_LOG}"
echo "APIKEY:${ANTHROPIC_API_KEY:-absente}" >> "${FAKE_LOG}"
if [ "$1" = "models" ]; then
  if [ -n "$FAKE_LOGGED_OUT" ]; then echo "Error: authentication required" >&2; exit 1; fi
  printf 'Available models:\n  gemini-4-hydrogen   (default)\n  gemini-3.8-flash\n'; exit 0
fi
for f in message-ia-master.md; do if [ -f "$f" ]; then echo "FILE:$(cat "$f")" >> "${FAKE_LOG}"; fi; done
echo '{"event":"init","init":{"cwd":".","model":"gemini-4-hydrogen"}}'
echo '{"event":"step_update","step_update":{"conversation_id":"conv-9","step_index":0,"state":"ACTIVE","text_delta":"Salut"}}'
echo '{"event":"step_update","step_update":{"conversation_id":"conv-9","step_index":0,"state":"DONE","text_delta":" Antoine"}}'
echo '{"event":"result","result":{"conversation_id":"conv-9","status":"SUCCESS","response":"Salut Antoine","duration_seconds":1.5,"usage":{"input_tokens":7,"output_tokens":2}}}'
