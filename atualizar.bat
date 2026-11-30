@echo off
rem Atualiza o codigo (rebuild das imagens backend/frontend) e ressuba o
rem sistema: containers + tor onion. Duplo clique ou .\atualizar.bat
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tor\start.ps1"
pause
