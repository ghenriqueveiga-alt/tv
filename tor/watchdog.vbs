' Launcher silencioso do watchdog do Tor (tarefa "hvs-tor-watchdog").
' A logica fica em keep-tor.ps1; aqui so chamamos o PowerShell sem janela.
' (0 = janela oculta, False = nao esperar terminar)
Option Explicit

Dim shell, base, ps1, cmd
base = "C:\Users\Henrique\Documents\Dev\hvs\tv\tor"
ps1  = base & "\keep-tor.ps1"

Set shell = CreateObject("WScript.Shell")
cmd = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & ps1 & """"
shell.Run cmd, 0, False
