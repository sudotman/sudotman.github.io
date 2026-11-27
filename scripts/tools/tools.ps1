# Runs `docker compose` for the tools stack on the media PC.
#
#   powershell -File C:\ProgramData\Tools\tools.ps1 up -d --build
#   powershell -File C:\ProgramData\Tools\tools.ps1 update      # pull, rebuild, restart, prune
#
# Works over SSH and from a scheduled task, where Docker Desktop's credential
# helpers fail ("A specified logon session does not exist"): they need an
# interactive Windows logon. The helpers are hidden from this process and the
# CLI gets a config of its own, so anonymous pulls go straight through.

$ErrorActionPreference = 'Continue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$bin = 'C:\Program Files\Docker\Docker\resources\bin'
$docker = Join-Path $bin 'docker.exe'

$env:PATH = ($env:PATH -split ';' | Where-Object {
    $_ -and -not (Test-Path (Join-Path $_ 'docker-credential-wincred.exe')) -and
    -not (Test-Path (Join-Path $_ 'docker-credential-desktop.exe'))
}) -join ';'
$env:DOCKER_CONFIG = Join-Path $here '.docker'
if (-not (Test-Path $env:DOCKER_CONFIG)) { New-Item -ItemType Directory $env:DOCKER_CONFIG | Out-Null }
if (-not (Test-Path (Join-Path $env:DOCKER_CONFIG 'config.json'))) {
    Set-Content (Join-Path $env:DOCKER_CONFIG 'config.json') '{}' -Encoding ascii
}

Set-Location $here
$profiles = @()
if ((Get-Content .env -ErrorAction SilentlyContinue) -match '^TUNNEL_TOKEN=.+') { $profiles = @('--profile', 'tunnel') }

if ($args.Count -eq 1 -and $args[0] -eq 'update') {
    $log = Join-Path $here 'update.log'
    if ((Test-Path $log) -and (Get-Item $log).Length -gt 65536) { Move-Item $log "$log.previous" -Force }
    Add-Content $log ((Get-Date).ToString('o') + ' update') -Encoding UTF8
    & $docker compose @profiles pull --ignore-buildable 2>&1 | Add-Content $log -Encoding UTF8
    & $docker compose @profiles build --pull 2>&1 | Add-Content $log -Encoding UTF8
    & $docker compose @profiles up -d 2>&1 | Add-Content $log -Encoding UTF8
    & $docker image prune -f 2>&1 | Add-Content $log -Encoding UTF8
    exit 0
}

& $docker compose @profiles @args
exit $LASTEXITCODE
