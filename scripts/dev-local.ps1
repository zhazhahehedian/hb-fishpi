# Run the upstream full-app sandbox on Windows. Keep the pinned tools local.
[CmdletBinding()]
param([switch]$Legacy, [switch]$Mine)

$ErrorActionPreference = 'Stop'
$oldPath = $env:Path
$oldFishpi = $env:HB_FISHPI
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    $tools = Join-Path $env:LOCALAPPDATA 'hb-fishpi\tools\node_modules'
    foreach ($bin in 'node-win-x64\bin', '@oven\bun-windows-x64\bin') {
        $dir = Join-Path $tools $bin
        if (Test-Path -LiteralPath $dir -PathType Container) {
            $env:Path = "$dir;$env:Path"
        }
    }
    foreach ($tool in 'node', 'bun') {
        if (-not (Get-Command "$tool.exe" -ErrorAction SilentlyContinue)) {
            throw "Missing $tool. See README.md for Windows prerequisites."
        }
    }
    if (-not (Test-Path -LiteralPath 'node_modules\wrangler\package.json')) {
        bun install --frozen-lockfile
        if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
    }
    if ($Mine) {
        if ($Legacy) { throw 'Choose either -Legacy or -Mine.' }
        node scripts/dev-mine.mjs
        if ($LASTEXITCODE -ne 0) { throw 'Local mine server exited with an error.' }
        return
    }
    $env:HB_FISHPI = if ($Legacy) { '0' } else { '1' }
    $port = if ($Legacy) { 4195 } else { 4215 }
    Write-Host "Local accounts: http://127.0.0.1:$port/__local/full-app"
    bun run dev:full-app
    if ($LASTEXITCODE -ne 0) { throw 'Local full-app server exited with an error.' }
} finally {
    $env:HB_FISHPI = $oldFishpi
    $env:Path = $oldPath
    Pop-Location
}
