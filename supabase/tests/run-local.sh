#!/usr/bin/env bash
# Teste les migrations et les règles de sécurité sur un PostgreSQL local (sans Docker).
# Usage : supabase/tests/run-local.sh   (nécessite PostgreSQL 16 : initdb, pg_ctl, psql)
set -euo pipefail
cd "$(dirname "$0")"
BIN=${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}
DIR=$(mktemp -d)
RUN_AS=()
if [ "$(id -u)" = 0 ]; then chown postgres "$DIR"; RUN_AS=(su postgres -c); fi
run() { if [ ${#RUN_AS[@]} -gt 0 ]; then "${RUN_AS[@]}" "$*"; else bash -c "$*"; fi; }
run "$BIN/initdb -D $DIR/d -A trust -U postgres >/dev/null"
run "$BIN/pg_ctl -D $DIR/d -o '-p 5499 -k $DIR' -l $DIR/log start >/dev/null"
trap 'run "$BIN/pg_ctl -D $DIR/d stop -m fast >/dev/null"; rm -rf "$DIR"' EXIT
P=(psql -h "$DIR" -p 5499 -U postgres -v ON_ERROR_STOP=1 -q -X)
"${P[@]}" -f stubs.sql
for f in ../migrations/*.sql; do "${P[@]}" -f "$f"; done
for t in *.test.sql; do echo "== $t"; "${P[@]}" -f "$t"; done
echo "Tous les tests SQL sont passés."
