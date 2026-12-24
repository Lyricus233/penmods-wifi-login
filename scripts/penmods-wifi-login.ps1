[CmdletBinding()]
param(
    [ValidateSet('Check', 'Install', 'Status', 'Logs', 'Disable', 'Rollback')]
    [string]$Mode = 'Check',
    [string]$AdbPath,
    [string]$Serial,
    [string]$NodeBinary
)

$ErrorActionPreference = 'Stop'
if (-not $AdbPath) {
    $adb = Get-Command -Name adb -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $adb) { throw 'ADB was not found on PATH. Install Android SDK Platform-Tools or pass -AdbPath.' }
    $AdbPath = $adb.Source
}
if (-not (Test-Path -LiteralPath $AdbPath -PathType Leaf)) {
    throw "ADB executable not found: $AdbPath"
}

$AdbPath = (Resolve-Path -LiteralPath $AdbPath).Path
$target = @()
$syncFault = 'ADB file transfer returned an invalid stat response.'

function Invoke-WifiAdb {
    param([string[]]$AdbArguments, [string]$InputText)

    $previousPreference = $ErrorActionPreference
    try {
        # Windows PowerShell can report native stderr as PowerShell errors.
        $ErrorActionPreference = 'Continue'
        if ($PSBoundParameters.ContainsKey('InputText')) {
            $OutputEncoding = [System.Text.Encoding]::ASCII
            $reply = @($InputText | & $AdbPath @target @AdbArguments 2>&1)
        } else {
            $reply = @(& $AdbPath @target @AdbArguments 2>&1)
        }
        $adbExit = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousPreference
    }

    $lines = @($reply | ForEach-Object { $_.ToString() })
    $lines | Write-Output
    # The legacy ADB sync client can interpret the login banner as a status code.
    if ($lines -match 'log\s*in.*adb shell auth|stat response has wrong message id:\s*(?:1768386412|69676f6c)\b') {
        throw "The device requires ADB shell authentication. Run $authCommand and retry."
    }
    if ($adbExit -ne 0) {
        if ($AdbArguments[0] -eq 'push' -and $lines -match 'stat response has wrong message id') {
            throw $syncFault
        }
        throw "ADB $($AdbArguments[0]) failed with exit code $adbExit."
    }
}

function Get-WifiFileDigest([string]$LocalPath) {
    $stream = [System.IO.File]::OpenRead($LocalPath)
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
        [System.BitConverter]::ToString($sha256.ComputeHash($stream)).Replace('-', '').ToLowerInvariant()
    } finally {
        $sha256.Dispose()
        $stream.Dispose()
    }
}

function Send-WifiFile([string]$LocalPath, [string]$RemotePath, [string]$Digest) {
    if (-not $Digest) { $Digest = Get-WifiFileDigest $LocalPath }
    $temporary = "$RemotePath.uploading"
    try {
        Invoke-WifiAdb @('push', $LocalPath, $temporary)
    } catch {
        if ($_.Exception.Message -ne $syncFault) { throw }
        Write-Output 'ADB file transfer failed. Retrying through the device shell.'
        $base64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($LocalPath))
        Invoke-WifiAdb @('shell', '-T', "tr -d '\r' | base64 -d > '$temporary'") -InputText $base64
    }

    $verify = "echo '$Digest  $temporary' | sha256sum -c - && mv -f '$temporary' '$RemotePath' && echo WIFI_UPLOAD_VERIFIED"
    $reply = @(Invoke-WifiAdb @('shell', $verify))
    $reply | Write-Output
    if ($reply -notcontains 'WIFI_UPLOAD_VERIFIED') {
        throw "The device did not verify the checksum for $RemotePath."
    }
}

if (-not $Serial) {
    $deviceList = @(Invoke-WifiAdb @('devices'))
    $readyDevices = @($deviceList | ForEach-Object {
        if ($_ -match '^([^\s]+)\s+device\s*$') { $Matches[1] }
    })
    if ($readyDevices.Count -ne 1) {
        $deviceList | Write-Output
        throw 'Connect one ADB device or use -Serial to select a device from adb devices.'
    }
    $Serial = $readyDevices[0]
}
$target = @('-s', $Serial)
$authCommand = "& '$($AdbPath.Replace("'", "''"))' -s '$($Serial.Replace("'", "''"))' shell auth"
$ready = @(Invoke-WifiAdb @('shell', 'echo WIFI_SHELL_READY'))
if ($ready -notcontains 'WIFI_SHELL_READY') {
    $ready | Write-Output
    throw "ADB shell access could not be verified. Run $authCommand and retry."
}

if ($Mode -in 'Check', 'Install') {
    $preflight = @(Invoke-WifiAdb @('shell', 'if test -d /userdisk/PenMods && test -d /userdata && command -v wpa_cli >/dev/null && command -v sha256sum >/dev/null; then echo WIFI_PENMODS_READY; fi'))
    if ($preflight -notcontains 'WIFI_PENMODS_READY') {
        throw 'The device requires PenMods, wpa_cli and sha256sum.'
    }
    if ($Mode -eq 'Check') {
        Invoke-WifiAdb @('shell', 'uname -m')
        Write-Output 'Device prerequisites verified. The installer checks Node.js during installation.'
        return
    }
}

$installer = '/userdisk/install-penmods-wifi-login.sh'
$installerArguments = @('shell', 'sh', $installer, $Mode.ToLowerInvariant())
if ($Mode -eq 'Install') {
    $packagePath = Join-Path $PSScriptRoot 'penmods-wifi-login.tar.gz'
    $installerPath = Join-Path $PSScriptRoot 'install-penmods-wifi-login.sh'
    if (-not (Test-Path -LiteralPath $packagePath -PathType Leaf) -or
        -not (Test-Path -LiteralPath $installerPath -PathType Leaf)) {
        throw 'Run this script from the extracted installation package or the dist directory.'
    }
    if ($NodeBinary) {
        if (-not (Test-Path -LiteralPath $NodeBinary -PathType Leaf)) {
            throw "Node.js executable not found: $NodeBinary"
        }
        $NodeBinary = (Resolve-Path -LiteralPath $NodeBinary).Path
    } else {
        $bundledNode = Join-Path $PSScriptRoot 'node-runtime'
        if (Test-Path -LiteralPath $bundledNode -PathType Leaf) { $NodeBinary = $bundledNode }
    }
    Send-WifiFile $packagePath '/userdisk/penmods-wifi-login.tar.gz'
    Send-WifiFile $installerPath $installer
    if ($NodeBinary) {
        $runtimeHash = Get-WifiFileDigest $NodeBinary
        Send-WifiFile $NodeBinary '/userdisk/penmods-wifi-login-node' $runtimeHash
        $installerArguments += $runtimeHash
    }
}
$reply = @(Invoke-WifiAdb $installerArguments)
$reply | Write-Output
if ($Mode -eq 'Install' -and $reply -notcontains 'WIFI_PLUGIN_INSTALLED') {
    throw 'The device did not confirm plugin installation.'
}
