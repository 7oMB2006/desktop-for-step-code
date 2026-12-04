param([switch]$Legacy, [switch]$NoFocus, [switch]$PassThru)

$ErrorActionPreference = 'Stop'
$package = Join-Path $PSScriptRoot 'package\win-unpacked'
$exe = Join-Path $package 'Desktop for Step Code.exe'
$manifest = Get-Content -LiteralPath (Join-Path $package 'resources\runtime\manifest.json') -Raw | ConvertFrom-Json
if ('desktop-resident-executor-v1' -notin $manifest.patches -or -not (Test-Path -LiteralPath $exe -PathType Leaf)) {
    throw 'Run this launcher beside its matching resident executor verification package.'
}

$profile = Join-Path $PSScriptRoot 'test-profile'
$profileItem = Get-ChildItem -LiteralPath $PSScriptRoot -Force |
    Where-Object Name -eq 'test-profile' | Select-Object -First 1
if ($null -eq $profileItem) {
    $profileItem = New-Item -Path $profile -ItemType Directory
}
if (-not $profileItem.PSIsContainer -or ($profileItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'The verification profile must be a local directory, not a redirected path.'
}

$start = New-Object Diagnostics.ProcessStartInfo
$start.FileName = $exe
$start.WorkingDirectory = $package
$start.UseShellExecute = $false
$start.EnvironmentVariables['DESKTOP_TEST_USER_DATA'] = $profileItem.FullName
$start.EnvironmentVariables['DFSC_RESIDENT_EXECUTOR'] = $(if ($Legacy) { '0' } else { '1' })
if ($NoFocus) {
    $start.EnvironmentVariables['DESKTOP_TEST_NO_FOCUS'] = '1'
} else {
    $start.EnvironmentVariables.Remove('DESKTOP_TEST_NO_FOCUS')
}
$start.EnvironmentVariables.Remove('DESKTOP_STEPPAGE_BUNDLE')
$start.EnvironmentVariables.Remove('ELECTRON_RUN_AS_NODE')
$process = [Diagnostics.Process]::Start($start)
if ($PassThru) { $process }
