# Builds "Communication Hub Work Setup.exe" from the client file IT sends back.
# Normally started by double-clicking "Build work installer.cmd". Asks for:
#   1. the client_secret_....json file from IT
#   2. the company name shown on the sign-in button
#   3. the company email domain
# The parameters are only for running it unattended.
param(
  [string]$ClientFile,
  [string]$CompanyName,
  [string]$Domain,
  [switch]$NoPause
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$utf8 = New-Object System.Text.UTF8Encoding($false)   # no byte-order mark

function Say($text, $color = 'Gray') { Write-Host $text -ForegroundColor $color }
function Fail($text) {
  Say "`nERROR: $text" Red
  if (-not $NoPause) { Read-Host "`nPress Enter to close" | Out-Null }
  exit 1
}

Say "`nCommunication Hub - build the work installer`n" Cyan

# --- 1. Tools ---------------------------------------------------------------
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Fail "Node.js isn't installed. Install the LTS version from https://nodejs.org (accept the defaults), then run this again."
}

# --- 2. Client file ---------------------------------------------------------
if (-not $ClientFile) {
  Say "Step 1 of 3: choose the .json file IT sent you."
  Add-Type -AssemblyName System.Windows.Forms
  $dlg = New-Object System.Windows.Forms.OpenFileDialog
  $dlg.Title = 'Choose the client file from IT (client_secret_....json)'
  $dlg.Filter = 'Google client file (*.json)|*.json'
  $dlg.InitialDirectory = [Environment]::GetFolderPath('UserProfile') + '\Downloads'
  if ($dlg.ShowDialog() -ne 'OK') { Fail 'No file chosen.' }
  $ClientFile = $dlg.FileName
}
if (-not (Test-Path -LiteralPath $ClientFile)) { Fail "File not found: $ClientFile" }
try {
  $json = [IO.File]::ReadAllText($ClientFile).TrimStart([char]0xFEFF) | ConvertFrom-Json
} catch { Fail "That file isn't a valid Google client file." }
if ($json.web) { Fail 'This client is the "Web application" type. Ask IT to create a "Desktop app" client (Part 5 of their guide).' }
if (-not $json.installed.client_id -or -not $json.installed.client_secret) {
  Fail 'This file has no client ID/secret. Ask IT for the file downloaded in Part 5 of their guide (it starts with client_secret_).'
}
Say "  Client file OK: $($json.installed.client_id)" Green

# --- 3. Company name and domain --------------------------------------------
if (-not $CompanyName) { $CompanyName = Read-Host "`nStep 2 of 3: company name for the sign-in button (for example: Acme)" }
$CompanyName = $CompanyName.Trim()
if (-not $CompanyName) { Fail 'A company name is needed.' }

if (-not $Domain) { $Domain = Read-Host "`nStep 3 of 3: company email domain, the part after @ (for example: acme.com)" }
$Domain = $Domain.Trim().TrimStart('@').ToLower()
if ($Domain -notmatch '^[a-z0-9.-]+\.[a-z]{2,}$') { Fail "'$Domain' doesn't look like an email domain (like acme.com)." }

# --- 4. Save settings into the project -------------------------------------
Copy-Item -LiteralPath $ClientFile -Destination (Join-Path $root 'google-oauth-work.json') -Force
$cfg = [ordered]@{ name = $CompanyName; domain = $Domain } | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $root 'work-account.json'), $cfg, $utf8)
Say "`nSaved: sign-in button will read 'Sign in with $CompanyName account' (only $Domain accounts)." Green

# --- 5. Build ---------------------------------------------------------------
# Built from a short folder in TEMP: the installer compiler fails on long paths.
$build = Join-Path $env:TEMP 'commshub-build'
Say "`nPreparing the build (the first time this downloads tools and can take a few minutes)..."
robocopy $root $build /MIR /XD dist node_modules .git setup-package /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { Fail 'Copying the project to the build folder failed.' }

Push-Location $build
try {
  if (-not (Test-Path 'node_modules\electron-builder')) {
    Say 'Installing build tools (npm install)...'
    & npm install --no-audit --no-fund
    if ($LASTEXITCODE) { Fail 'npm install failed. Check the internet connection and try again.' }
  }
  Say 'Building the installer...'
  & npx electron-builder --win nsis --config builder-work.js
  if ($LASTEXITCODE) { Fail 'The build failed. The messages above say why.' }
  $exe = Get-ChildItem dist -Filter 'Communication Hub Work Setup*.exe' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $exe) { Fail 'The build finished but no installer was found.' }
} finally { Pop-Location }

# --- 6. Put it in the setup package ----------------------------------------
$out = Join-Path $root 'setup-package'
New-Item -ItemType Directory -Force $out | Out-Null
Copy-Item -LiteralPath $exe.FullName -Destination $out -Force
Say "`nDone! The installer is in the setup-package folder:" Green
Say "  $(Join-Path $out $exe.Name)" Green
Say "Share that file with your coworkers (shared drive, Teams, intranet or your deployment tool)."
if (-not $NoPause) {
  Start-Process explorer.exe $out
  Read-Host "`nPress Enter to close" | Out-Null
}
