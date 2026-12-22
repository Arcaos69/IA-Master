#!/usr/bin/env bash
# Faux Claude Code pour la mise à jour : `--version` lit FAKE_VERSION_FILE, `update` l'avance (ou échoue / traîne selon FAKE_UPDATE_MODE).
echo "ARGS:$*" >> "${FAKE_LOG}"
if [ "$1" = "--version" ]; then echo "$(cat "${FAKE_VERSION_FILE}") (Claude Code)"; exit 0; fi
if [ "$1" = "update" ]; then
  case "${FAKE_UPDATE_MODE}" in
    fail) echo "network down" >&2; exit 1 ;;
    hang) exec sleep 30 ;;
    same) echo "Claude Code is up to date"; exit 0 ;;
    *) echo "2.2.0" > "${FAKE_VERSION_FILE}"; echo "Updated"; exit 0 ;;
  esac
fi
exit 0
