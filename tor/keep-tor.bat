@echo off
rem Watchdog do Tor do servico HVS (execucao manual/visivel).
rem A tarefa agendada "hvs-tor-watchdog" usa o watchdog.vbs, que chama este
rem mesmo keep-tor.ps1 de forma totalmente silenciosa.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0keep-tor.ps1"
