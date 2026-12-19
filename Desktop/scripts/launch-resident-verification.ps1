param([switch]$Legacy, [switch]$NoFocus, [switch]$PassThru)

$ErrorActionPreference = 'Stop'
$package = Join-Path $PSScriptRoot 'package\win-unpacked'
$exe = Join-Path $package 'Desktop for Step Code.exe'
$archive = Join-Path $package 'resources\app.asar'
$integrity = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'package-integrity.json') -Raw | ConvertFrom-Json
if ($integrity.acceptanceContract -cne 'dfsc-desktop-acceptance-v1' -or
    $integrity.executable -cne 'win-unpacked/Desktop for Step Code.exe' -or
    (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash -ne $integrity.sha256 -or
    (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $integrity.appAsarSha256) {
    throw 'This verification package does not have the matching background launch contract. Rebuild it before launching.'
}
$manifest = Get-Content -LiteralPath (Join-Path $package 'resources\runtime\manifest.json') -Raw | ConvertFrom-Json
if ('desktop-resident-executor-v1' -notin $manifest.patches -or -not (Test-Path -LiteralPath $exe -PathType Leaf)) {
    throw 'Run this launcher beside its matching resident executor verification package.'
}

$allocator = Join-Path $PSScriptRoot 'allocate-resident-verification-profile.mjs'
$node = Join-Path $package 'resources\runtime\node\node.exe'
$selector = [Diagnostics.ProcessStartInfo]::new($node)
$selector.Arguments = '"' + $allocator + '"'
$selector.WorkingDirectory = $PSScriptRoot
$selector.UseShellExecute = $false
$selector.CreateNoWindow = $true
$selector.RedirectStandardOutput = $true
$selector.RedirectStandardError = $true
$selector.StandardErrorEncoding = [Text.Encoding]::UTF8
foreach ($name in 'NODE_OPTIONS', 'NODE_COMPILE_CACHE', 'NODE_V8_COVERAGE') {
    $selector.EnvironmentVariables.Remove($name)
}
$selection = [Diagnostics.Process]::Start($selector)
try {
    $stdout = $selection.StandardOutput.ReadToEndAsync()
    $stderr = $selection.StandardError.ReadToEndAsync()
    if (-not $selection.WaitForExit(15000)) {
        $selection.Kill()
        throw 'Timed out preparing the isolated verification profile.'
    }
    $profileName = $stdout.GetAwaiter().GetResult().Trim()
    $details = $stderr.GetAwaiter().GetResult().Trim()
    if ($selection.ExitCode -ne 0 -or $profileName -notmatch '\Atest-profile-[a-zA-Z0-9]{6}\z') {
        throw "Unable to prepare the isolated verification profile. $details"
    }
} finally {
    $selection.Dispose()
}
$profile = Join-Path $PSScriptRoot $profileName
if ($details -and $details -ne "Retained test profile: $profile") {
    [Console]::Error.WriteLine($details)
}
[Console]::Error.WriteLine("Retained verification profile: $profile")

$start = New-Object Diagnostics.ProcessStartInfo
$start.FileName = $exe
$start.Arguments = '--noerrdialogs'
$start.WorkingDirectory = $package
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.EnvironmentVariables['DESKTOP_TEST_USER_DATA'] = $profile
$start.EnvironmentVariables['DESKTOP_ACCEPTANCE_MODE'] = 'background'
$start.EnvironmentVariables['DFSC_RESIDENT_EXECUTOR'] = $(if ($Legacy) { '0' } else { '1' })
if ($NoFocus) {
    $start.EnvironmentVariables['DESKTOP_TEST_NO_FOCUS'] = '1'
} else {
    $start.EnvironmentVariables.Remove('DESKTOP_TEST_NO_FOCUS')
}
$start.EnvironmentVariables.Remove('DESKTOP_STEPPAGE_BUNDLE')
$start.EnvironmentVariables.Remove('ELECTRON_RUN_AS_NODE')
$start.EnvironmentVariables.Remove('ELECTRON_NO_ASAR')
$start.EnvironmentVariables.Remove('NODE_OPTIONS')
$process = [Diagnostics.Process]::Start($start)
if ($PassThru) { $process }
