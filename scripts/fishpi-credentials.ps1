# Check the local two-line merchant file without echoing it. Only -Load sets
# variables in the current process. This script never enables checkout.
[CmdletBinding()]
param(
    [string]$Path = (Join-Path (Split-Path -Parent $PSScriptRoot) 'fdcKey.json'),
    [switch]$Load
)

$ErrorActionPreference = 'Stop'
$lines = [System.IO.File]::ReadAllLines((Resolve-Path -LiteralPath $Path).Path)
if ($lines.Length -ne 2 -or $lines[0] -cnotmatch '^app_[A-Za-z0-9_-]+$' -or
    [string]::IsNullOrWhiteSpace($lines[1]) -or $lines[1] -ne $lines[1].Trim()) {
    throw 'Expected two lines: app ID, then the complete app secret without surrounding whitespace.'
}
if ($lines[1] -match '^[0-9]{6}$') {
    Write-Warning 'This looks like a security code. Verify the actual app secret in the merchant dashboard before use.'
}
if ($Load) {
    if ($env:FISHPI_CREDIT_MODE -eq 'sandbox' -or $env:HB_FISHPI -eq '1') {
        throw 'Keep the local sandbox separate from merchant credentials.'
    }
    $env:FISHPI_APP_ID = $lines[0]
    $env:FISHPI_APP_SECRET = $lines[1]
    Write-Host 'Merchant credentials loaded in this process only.'
} else {
    Write-Host 'Merchant file format OK. No network request or environment change.'
}
