<#
  Install or update the KG Soft demo booking site on a Windows server (Caddy + NSSM).

  First time (the repository is public, so no deploy key is needed):

    git clone https://github.com/Arshopin2100/Calendly-booking-system-for-kgsoft.git C:\apps\kgsoft-booking
    powershell -ExecutionPolicy Bypass -File C:\apps\kgsoft-booking\deploy\windows\install.ps1

  Later updates: run the same install.ps1 line again. It is safe to repeat.

  What it does:
    1. checks Node.js, npm, git, NSSM and Caddy, and that the port is free
    2. updates the code to origin/main (fast-forward only)
    3. installs packages (npm ci, production only)
    4. writes .env once (port, address, admin password, data folder); later runs keep it
    5. installs or restarts the Windows service (NSSM, automatic start, restart on exit)
    6. adds the site block to the Caddyfile (backup first; checked with caddy validate and put
       back if it fails), then reloads Caddy
    7. maps the site's address to 127.0.0.1 in the hosts file, because this server cannot reach
       its own public address (no NAT hairpin); the CRM on this server reads the product list
       from the booking site
    8. checks that the site answers

  This file must stay ASCII: Windows PowerShell 5.1 misreads UTF-8 scripts without a BOM.
#>
param(
  [string]$Domain = 'book.kgsofttechnologies.com',
  [int]$Port = 3030,
  [string]$DataDir = 'C:\apps\kgsoft-booking-data',
  [string]$Service = 'KgsoftBooking',
  [string]$Branch = 'main',
  [string]$Caddyfile = 'C:\apps\wafiERP\deploy\Caddyfile',
  [string]$TimeZone = 'Asia/Kolkata',
  # Leave the Caddyfile alone (add the block by hand).
  [switch]$NoCaddy,
  # Leave the hosts file alone.
  [switch]$NoHosts
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$EnvFile = Join-Path $Root '.env'
$Logs = Join-Path $DataDir 'logs'

function Step([string]$text) { Write-Host "==> $text" -ForegroundColor Cyan }
function Exec([string]$what, [scriptblock]$cmd) {
  & $cmd
  if ($LASTEXITCODE -ne 0) { throw "$what failed (exit code $LASTEXITCODE)" }
}
# Caddy logs to stderr, which Windows PowerShell 5.1 turns into errors; run it through cmd.
function Invoke-Caddy([string]$verb) {
  cmd /c "caddy $verb --config `"$Caddyfile`" --adapter caddyfile >nul 2>&1"
  return ($LASTEXITCODE -eq 0)
}
function Read-DotEnv([string]$path) {
  $values = @{}
  foreach ($line in [IO.File]::ReadAllLines($path)) {
    if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') { $values[$matches[1]] = $matches[2].Trim().Trim('"') }
  }
  return $values
}
function Stop-Booking {
  $status = (Get-Service $Service).Status
  if ($status -eq 'Stopped') { return }
  # NSSM can hang in StopPending on Windows Server 2016: give it 20 s, then end node and NSSM.
  $nssmPid = (Get-CimInstance Win32_Service -Filter "Name='$Service'").ProcessId
  if ($status -ne 'StopPending') { Stop-Service $Service -NoWait }
  $deadline = (Get-Date).AddSeconds(20)
  while ((Get-Service $Service).Status -ne 'Stopped' -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
  if ((Get-Service $Service).Status -ne 'Stopped' -and $nssmPid -gt 0) {
    Get-CimInstance Win32_Process -Filter "ParentProcessId=$nssmPid" |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Stop-Process -Id $nssmPid -Force -ErrorAction SilentlyContinue
    (Get-Service $Service).WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
  }
  Write-Host "stopped $Service"
}

Step 'Check tools'
$missing = @()
foreach ($tool in 'node', 'npm', 'git', 'nssm') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { $missing += $tool }
}
if (-not $NoCaddy -and -not (Get-Command caddy -ErrorAction SilentlyContinue)) { $missing += 'caddy (or use -NoCaddy)' }
if ($missing.Count) { throw "Not found on PATH: $($missing -join ', ')" }
$nodeExe = (Get-Command node).Source
Write-Host "node $(node -v) at $nodeExe"

$existing = Get-Service $Service -ErrorAction SilentlyContinue
if (Test-Path $EnvFile) {
  $cfg = Read-DotEnv $EnvFile
  if ($cfg['PORT']) { $Port = [int]$cfg['PORT'] }
}
if (-not $existing -or $existing.Status -ne 'Running') {
  $busy = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
  if ($busy) { throw "Port $Port is already in use (process $($busy[0].OwningProcess)). Run again with -Port <free port>." }
}

Set-Location $Root
Step "Update code from GitHub ($Branch)"
if (git status --porcelain --untracked-files=no) {
  git status --short --untracked-files=no
  throw 'This checkout has local edits. Changes belong in GitHub, not on the server.'
}
$scriptHash = (Get-FileHash $PSCommandPath).Hash
Exec 'git fetch' { git fetch --quiet origin $Branch }
Exec 'git checkout' { git checkout --quiet $Branch }
Exec 'git merge' { git merge --ff-only --quiet "origin/$Branch" }
Write-Host "at $((git rev-parse --short HEAD).Trim())"
# PowerShell has already loaded this file, so a newer install.ps1 only takes effect on the next run.
if ((Get-FileHash $PSCommandPath).Hash -ne $scriptHash) {
  Write-Host 'install.ps1 itself was updated. Run the same command again to finish with the new version.' -ForegroundColor Yellow
  exit 2
}

Step 'Install packages'
Exec 'npm ci' { cmd /c "npm ci --omit=dev --no-audit --no-fund" }

New-Item -ItemType Directory -Force (Join-Path $DataDir 'data') | Out-Null
New-Item -ItemType Directory -Force $Logs | Out-Null

$newPassword = $null
if (-not (Test-Path $EnvFile)) {
  Step 'Write .env (first run only)'
  $newPassword = (node -e "process.stdout.write(require('crypto').randomBytes(12).toString('base64url'))")
  if (-not $newPassword -or $newPassword.Length -lt 12) { throw 'Could not make an admin password' }
  $lines = @(
    "# Written by deploy\windows\install.ps1. Edit, then restart the service (Restart-Service $Service).",
    "PORT=$Port",
    'HOST=127.0.0.1',
    "BASE_URL=https://$Domain",
    "ADMIN_PASSWORD=$newPassword",
    "BUSINESS_TIMEZONE=$TimeZone",
    "DATA_DIR=$(Join-Path $DataDir 'data')",
    '',
    '# Optional: Google Calendar + Meet (README -> Google Calendar + Meet)',
    'GOOGLE_CLIENT_ID=',
    'GOOGLE_CLIENT_SECRET=',
    '',
    '# Optional: SMTP email from this app (not needed when the CRM sends the messages)',
    'SMTP_HOST=',
    'SMTP_PORT=587',
    'SMTP_SECURE=false',
    'SMTP_USER=',
    'SMTP_PASS=',
    'MAIL_FROM=',
    'NOTIFY_EMAIL='
  )
  [IO.File]::WriteAllText($EnvFile, (($lines -join "`r`n") + "`r`n"), (New-Object Text.UTF8Encoding($false)))
}
# Guard: an .env without PORT on its own line means the app would fall back to port 3000.
if (-not (Read-DotEnv $EnvFile)['PORT']) { throw "$EnvFile has no PORT line. Delete it and run again to rewrite it." }

Step 'Windows service'
if (-not $existing) {
  Exec 'nssm install' { nssm install $Service $nodeExe server.js | Out-Null }
  $settings = @(
    @('AppDirectory', $Root),
    @('DisplayName', 'KG Soft demo booking'),
    @('Description', "Demo booking site https://$Domain (deploy\windows\install.ps1)."),
    @('Start', 'SERVICE_AUTO_START'),
    @('AppStdout', (Join-Path $Logs 'booking.log')),
    @('AppStderr', (Join-Path $Logs 'booking.log')),
    @('AppRotateFiles', '1'),
    @('AppRotateOnline', '1'),
    @('AppRotateBytes', '10485760'),
    @('AppRestartDelay', '5000'),
    # Without a console NSSM skips its Ctrl+C step, which left services stuck in StopPending.
    @('AppNoConsole', '1')
  )
  foreach ($s in $settings) { Exec "nssm set $($s[0])" { nssm set $Service $s[0] $s[1] | Out-Null } }
  Write-Host "installed $Service"
} else {
  Stop-Booking
}
Start-Service $Service
Write-Host "started $Service"

if (-not $NoCaddy) {
  Step 'Caddy'
  $text = [IO.File]::ReadAllText($Caddyfile)
  if ($text -match ('(?m)^\s*' + [regex]::Escape($Domain) + '\s*\{')) {
    Write-Host "$Domain already has a block in $Caddyfile (left as it is)"
  } else {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $backup = "$Caddyfile.bak-$stamp"
    Copy-Item $Caddyfile $backup
    $block = @(
      '',
      '# KG Soft demo booking (C:\apps\kgsoft-booking\deploy\windows\install.ps1)',
      "$Domain {",
      '	encode zstd gzip',
      '	header {',
      '		Strict-Transport-Security "max-age=31536000; includeSubDomains"',
      '		X-Content-Type-Options "nosniff"',
      '		Referrer-Policy "strict-origin-when-cross-origin"',
      '		-Server',
      '	}',
      "	reverse_proxy 127.0.0.1:$Port",
      '}'
    )
    $out = $text.TrimEnd() + "`r`n" + ($block -join "`r`n") + "`r`n"
    [IO.File]::WriteAllText($Caddyfile, $out, (New-Object Text.UTF8Encoding($false)))
    if (-not (Invoke-Caddy 'validate')) {
      Copy-Item $backup $Caddyfile -Force
      throw "caddy validate failed; the Caddyfile was put back as it was ($backup)."
    }
    Write-Host "added $Domain to $Caddyfile (backup $backup)"
  }
  if (-not (Invoke-Caddy 'reload')) { throw 'caddy reload failed (the file is valid; try the reload by hand).' }
  Write-Host 'Caddy checked and reloaded'
}

if (-not $NoHosts) {
  Step 'Hosts file (this server reaches the site locally)'
  $hosts = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
  $hostsText = [IO.File]::ReadAllText($hosts)
  if ($hostsText -match ('(?m)^\s*127\.0\.0\.1\s+' + [regex]::Escape($Domain) + '\s*$')) {
    Write-Host 'already mapped'
  } else {
    Copy-Item $hosts "$hosts.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
    [IO.File]::AppendAllText($hosts, "`r`n127.0.0.1 $Domain`r`n", (New-Object Text.ASCIIEncoding))
    Write-Host "mapped $Domain to 127.0.0.1"
  }
}

Step 'Check'
$ok = $false
for ($i = 0; $i -lt 20 -and -not $ok; $i++) {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 "http://127.0.0.1:$Port/api/config"
    $ok = ($r.StatusCode -eq 200)
  } catch { Start-Sleep -Seconds 2 }
}
if (-not $ok) { throw "The booking site does not answer on port $Port. Log: $(Join-Path $Logs 'booking.log')" }
Write-Host "booking site answers on 127.0.0.1:$Port"

Write-Host ''
Write-Host "Done: https://$Domain  (admin: https://$Domain/admin)" -ForegroundColor Green
if ($newPassword) {
  Write-Host "Admin password: $newPassword" -ForegroundColor Yellow
  Write-Host "(kept in $EnvFile as ADMIN_PASSWORD)"
}
Write-Host 'CRM webhook from this server: use http://127.0.0.1:3010/api/v1/public/demo-bookings/<id> (the id is'
Write-Host 'the end of the webhook URL the CRM shows), because the server cannot reach its own public address.'
