#!/usr/bin/env bash
# Faux Claude Code qui note son environnement et ses arguments à côté de son dossier de travail (hors du clone).
cat > /dev/null
env | sort > "$PWD/../env-dump.txt"
echo "ARGS:$*" > "$PWD/../args-dump.txt"
ls -a "$PWD/.." > "$PWD/../ls-dump.txt"
for a in "$@"; do if [ -f "$a" ]; then cat "$a" > "$PWD/../system-dump.txt"; fi; done
echo '{"type":"system","subtype":"init","session_id":"s-env"}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"ok","session_id":"s-env","usage":{}}'
