@echo off
echo ARGS:%* >> "%FAKE_LOG%"
if exist message-ia-master.md (echo FICHIER-PRESENT >> "%FAKE_LOG%")
type "%~dp0agy-output.jsonl"
