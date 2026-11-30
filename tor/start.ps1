# Sobe o servico completo: docker compose (mysql + backend + frontend + nginx
# normal + nginx-tor) e o Tor (hidden service -> nginx-tor em 127.0.0.1:8082).
# Idempotente. O Tor e reiniciado de proposito para aplicar o torrc vigente —
# o endereco .onion NAO muda (o HiddenServiceDir continua o mesmo).
# Uso: powershell -ExecutionPolicy Bypass -File start.ps1
$ErrorActionPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
$here = $PSScriptRoot

Write-Host '==> docker compose up (rebuild do codigo + ressuba dos containers)'
docker compose -f (Join-Path $root 'docker-compose.yml') up -d --build --force-recreate backend frontend nginx nginx-tor

Write-Host '==> reiniciando o tor (hidden service)'
Get-CimInstance Win32_Process -Filter "Name = 'tor.exe'" |
  Where-Object { $_.CommandLine -like "*$here\torrc*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Sleep -Seconds 1
Start-Process -FilePath 'C:\Users\Henrique\Desktop\Tor Browser\Browser\TorBrowser\Tor\tor.exe' `
  -ArgumentList '-f', (Join-Path $here 'torrc')

Write-Host '==> aguardando backend (via nginx :8081) e hostname do onion'
$hs = Join-Path $here 'hs\hostname'
foreach ($i in 1..120) {
  $okApi = $false
  try {
    $r = Invoke-WebRequest 'http://127.0.0.1:8081/api/v1/propaganda?pagina=0' -UseBasicParsing -TimeoutSec 2
    $okApi = $r.StatusCode -eq 200
  } catch {}
  if ($okApi -and (Test-Path $hs)) { break }
  Start-Sleep -Seconds 2
}

if (Test-Path $hs) {
  $onion = (Get-Content $hs -Raw).Trim()
  Write-Host ''
  Write-Host "ONION: $onion" -ForegroundColor Green
  Write-Host "normal: http://127.0.0.1:8081"
  Write-Host "tor   : http://$onion"
} else {
  Write-Host 'onion ainda nao gerado (veja tor\tor.log)' -ForegroundColor Yellow
}
