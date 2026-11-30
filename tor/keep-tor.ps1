# Watchdog do Tor do servico HVS.
# Roda a cada 5 min pela tarefa agendada "hvs-tor-watchdog" (via watchdog.vbs).
#
# Regras:
#  - processo do tor.exe (com este torrc) vivo + porta SOCKS 9070 aberta  -> ok
#  - processo vivo + porta fechada                                        -> aguarda
#    (se ficar assim por mais de $stallMin minutos, considera travado e reinicia)
#  - processo ausente + porta fechada                                     -> inicia o tor
#  - processo ausente + porta aberta (outro tor servindo)                 -> nao faz nada
#
# NUNCA inicia uma segunda instancia com o mesmo DataDirectory: o tor novo
# falharia no lock e ainda poderia atropelar o log/descriptor do que esta no ar.
$ErrorActionPreference = 'SilentlyContinue'

$here      = Split-Path -Parent $MyInvocation.MyCommand.Path
$log       = Join-Path $here 'keep-tor.log'
$stateFile = Join-Path $here 'watchdog.state'
$torExe    = 'C:\Users\Henrique\Desktop\Tor Browser\Browser\TorBrowser\Tor\tor.exe'
$torRc     = Join-Path $here 'torrc'
$port      = 9070
$stallMin  = 15

function Write-Log([string]$msg) {
    Add-Content -Path $log -Value ("{0} {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg)
}

# Mantem o log pequeno (o arquivo cresce a cada rodada, 24h por dia).
if ((Test-Path $log) -and ((Get-Item $log).Length -gt 1MB)) {
    Move-Item -Path $log -Destination ($log + '.old') -Force
}

# Teste de porta TCP sem depender do Test-NetConnection (que da falso
# negativo com 127.0.0.1 neste host e fazia o watchdog relancar o tor a toa).
function Test-Port([int]$p, [int]$timeoutMs = 1500) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $client.BeginConnect('127.0.0.1', $p, $null, $null)
        if (-not $iar.AsyncWaitHandle.WaitOne($timeoutMs, $false)) { return $false }
        $client.EndConnect($iar)
        return $true
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

function Get-TorPid {
    Get-CimInstance Win32_Process -Filter "Name = 'tor.exe'" |
        Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($torRc, [StringComparison]::OrdinalIgnoreCase) -ge 0 } |
        Select-Object -First 1 -ExpandProperty ProcessId
}

function Start-Tor {
    # Win32_Process.Create: sem janela de console e sem herdar o console do
    # PowerShell escondido (o Start-Process pisca uma janela no modo agendado).
    $cmd = '"{0}" -f "{1}"' -f $torExe, $torRc
    $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd }
    if ($r.ReturnValue -ne 0) { Write-Log "falha ao iniciar tor (retorno=$($r.ReturnValue))" }
}

$torPid = Get-TorPid
$open   = Test-Port $port
$now    = Get-Date

if ($torPid -and $open) {
    Set-Content -Path $stateFile -Value $now.ToString('o')
    Write-Log "ok (pid $torPid, porta $port aberta)"
    exit 0
}

if ($torPid -and -not $open) {
    $since = $null
    if (Test-Path $stateFile) {
        try { $since = [datetime]::Parse((Get-Content $stateFile -Raw).Trim()) } catch { $since = $null }
    }
    $stalled = if ($since) { [math]::Round(($now - $since).TotalMinutes) } else { 0 }
    if ($since -and ($now - $since).TotalMinutes -ge $stallMin) {
        Write-Log "pid $torPid sem porta $port ha $stalled min - reiniciando"
        Stop-Process -Id $torPid -Force
        Start-Sleep -Seconds 2
        Start-Tor
        Write-Log "tor reiniciado"
    } else {
        Write-Log "pid $torPid vivo, porta $port fechada ha $stalled min - aguardando"
    }
    exit 0
}

if ($open) {
    Write-Log "porta $port aberta por processo nao identificado - nada a fazer"
    exit 0
}

Write-Log "tor ausente - iniciando"
Start-Tor
Write-Log "tor iniciado"
exit 0
