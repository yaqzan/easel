# Easel watchdog - keeps the server (and its tunnel, if you run one) alive on Windows.
# Registered by install-tasks.ps1 as "Easel Watchdog" (every 5 min + at logon).
#
# Probe cheaply FIRST, act only on pieces that are actually down. Two modes:
#   -Controller <script>  hand restarts to your own service controller, called as
#                         `<script> start -Service easel-web|easel-tunnel`
#   (no controller)       start `caddy run` with ops\easel.caddy and, when
#                         ops\cloudflared-config.yml exists, `cloudflared tunnel run`
# Never capture controller output: its Start-Process children hold inherited
# pipes open (the '| Out-Null' form once wedged a watchdog task for 8+ hours).
#
# Safe to run by hand:  powershell -ExecutionPolicy Bypass -File watchdog.ps1

param(
    [int]$Port = 5009,
    [string]$Tunnel = 'easel',
    [string]$Controller = '',
    [string]$Caddy = 'caddy'
)

$ErrorActionPreference = 'Continue'

$Root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$TunnelConfig = Join-Path $Root 'ops\cloudflared-config.yml'
$LogDir = Join-Path $PSScriptRoot 'logs'
$LogFile = Join-Path $LogDir 'watchdog.log'

function Write-Log {
    param([string]$Message)
    if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
    Add-Content -Path $LogFile -Value ("{0}  {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message)
}

function Rotate-Log {
    if ((Test-Path $LogFile) -and ((Get-Item $LogFile).Length -gt 512KB)) {
        $tail = Get-Content $LogFile -Tail 1500
        Set-Content -Path $LogFile -Value $tail
    }
}

function Test-App {
    param([string]$Url = "http://127.0.0.1:$Port/")
    try {
        $r = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 8
        return ($r.StatusCode -eq 200)
    } catch { return $false }
}

function Test-Tunnel {
    return [bool](Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match "run\s+$([regex]::Escape($Tunnel))(\s|$)" })
}

function Start-Piece {
    param([string]$Svc)
    # Start-Process doesn't quote arguments, so a path with a space in it needs its own quotes.
    if ($Controller) {
        Start-Process powershell.exe -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass',
            '-File', "`"$Controller`"", 'start', '-Service', $Svc -WindowStyle Hidden -Wait
    } elseif ($Svc -eq 'easel-web') {
        Start-Process $Caddy -ArgumentList 'run', '--config', "`"$(Join-Path $Root 'ops\easel.caddy')`"", '--adapter', 'caddyfile' `
            -WorkingDirectory $Root -WindowStyle Hidden `
            -RedirectStandardOutput (Join-Path $LogDir 'app.log') -RedirectStandardError (Join-Path $LogDir 'app.err.log')
    } elseif ($Svc -eq 'easel-gen') {
        Start-Process py -ArgumentList '-3.11', '-u', '-m', 'gen', 'serve' `
            -WorkingDirectory $Root -WindowStyle Hidden `
            -RedirectStandardOutput (Join-Path $LogDir 'gen.log') -RedirectStandardError (Join-Path $LogDir 'gen.err.log')
    } else {
        Start-Process cloudflared -ArgumentList 'tunnel', '--config', "`"$TunnelConfig`"", 'run', $Tunnel `
            -WorkingDirectory $Root -WindowStyle Hidden `
            -RedirectStandardOutput (Join-Path $LogDir 'tunnel.log') -RedirectStandardError (Join-Path $LogDir 'tunnel.err.log')
    }
}

Rotate-Log

# The tunnel is optional: without a config (and no controller owning it) it isn't watched.
$watchTunnel = [bool]$Controller -or (Test-Path $TunnelConfig)

$down = @()
if (-not (Test-App)) { $down += 'easel-web' }
if ($watchTunnel -and -not (Test-Tunnel)) { $down += 'easel-tunnel' }
# Prompt fills are optional too: watched only where they have been set up.
if ((Test-Path (Join-Path $Root 'gen\config.json')) -and -not (Test-App 'http://127.0.0.1:5010/gen/status')) { $down += 'easel-gen' }

if (-not $down) {
    Write-Log 'all up'
} else {
    foreach ($svc in $down) {
        Write-Log "$svc DOWN -> start"
        Start-Piece $svc
    }
    Start-Sleep -Seconds 20
    Write-Log ("post-start: app={0} tunnel={1}" -f (Test-App), $(if ($watchTunnel) { Test-Tunnel } else { 'n/a' }))
}
