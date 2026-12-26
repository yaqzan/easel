# Registers Easel's scheduled task. It runs through hidden_run.vbs (no console flash).
#   "Easel Watchdog"  every 5 min + at logon: restart the server / tunnel if down
#
# This machine:  .\install-tasks.ps1 -Controller C:\Development\server.ps1
# Register-ScheduledTask can need elevation; this falls back to schtasks unelevated.
param(
    [int]$Port = 5009,
    [string]$Tunnel = 'easel',
    [string]$Controller = '',
    [string]$Caddy = 'caddy'
)

$ErrorActionPreference = 'Stop'

$watchdog = Join-Path $PSScriptRoot 'watchdog.ps1'
$vbs = Join-Path $PSScriptRoot 'hidden_run.vbs'
if ($Controller -and -not (Test-Path $Controller)) { throw "controller not found at $Controller" }

function Quote([string[]]$parts) { ($parts | ForEach-Object { if ($_ -match '\s') { "`"$_`"" } else { $_ } }) -join ' ' }

# Only non-default args, so the command stays under schtasks' 261-char /tr limit.
$wdArgs = @()
if ($Port -ne 5009) { $wdArgs += @('-Port', $Port) }
if ($Tunnel -ne 'easel') { $wdArgs += @('-Tunnel', $Tunnel) }
if ($Caddy -ne 'caddy') { $wdArgs += @('-Caddy', $Caddy) }
if ($Controller) { $wdArgs += @('-Controller', (Resolve-Path $Controller).Path) }
$wdLine = '//B //Nologo ' + (Quote (@($vbs, 'powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $watchdog) + $wdArgs))

try {
    $action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument $wdLine
    $triggers = @(
        (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
            -RepetitionInterval (New-TimeSpan -Minutes 5) `
            -RepetitionDuration (New-TimeSpan -Days 3650)),
        (New-ScheduledTaskTrigger -AtLogOn)
    )
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries -StartWhenAvailable `
        -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
    Register-ScheduledTask -TaskName 'Easel Watchdog' -Action $action `
        -Trigger $triggers -Settings $settings -Force -ErrorAction Stop | Out-Null
    Write-Host 'Registered task: Easel Watchdog (every 5 min + at logon)'
} catch {
    Write-Host "Register-ScheduledTask failed ($($_.Exception.Message.Trim())) - falling back to schtasks"
    # Start-Process, because PowerShell 5.1 drops the inner quotes when it calls schtasks itself.
    $tr = "wscript.exe $wdLine" -replace '"', '\"'
    $p = Start-Process schtasks.exe -ArgumentList "/create /tn `"Easel Watchdog`" /sc minute /mo 5 /tr `"$tr`" /f" -NoNewWindow -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "schtasks fallback failed with exit code $($p.ExitCode)" }
    Write-Host 'Registered task: Easel Watchdog (every 5 min, current user)'
}
