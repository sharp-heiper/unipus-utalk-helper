[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidatePattern('(?-i)^[a-p]{32}$')]
    [string] $ExtensionId,

    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$')]
    [string] $ConsoleProfile = 'default',

    [string] $BlExecutable,

    [switch] $Uninstall
)

$ErrorActionPreference = 'Stop'
$hostName = 'cn.unipus_helper.bailian_quota'
$registryPath = 'Software\Microsoft\Edge\NativeMessagingHosts\' + $hostName
$localAppData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
$installPath = Join-Path $localAppData ('UnipusScoreHelper\BailianQuota\' + $ExtensionId)
$exePath = Join-Path $installPath 'BailianQuotaHost.exe'
$settingsPath = Join-Path $installPath 'settings.json'
$manifestPath = Join-Path $installPath 'native-host.json'
$registry = [Microsoft.Win32.Registry]::CurrentUser
$oldKey = $registry.OpenSubKey($registryPath)
$registered = ''
if ($null -ne $oldKey) {
    try { $registered = [string] $oldKey.GetValue('') }
    finally { $oldKey.Dispose() }
}

if ($registered -and -not [string]::Equals($registered, $manifestPath, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'The quota helper is registered for another extension ID. Uninstall it using that extension ID first.'
}

if ($Uninstall) {
    if ($registered) { $registry.DeleteSubKey($registryPath, $false) }
    foreach ($file in @($exePath, $settingsPath, $manifestPath)) {
        if (Test-Path -LiteralPath $file -PathType Leaf) { Remove-Item -LiteralPath $file }
    }
    Write-Output 'Removed the Edge quota helper for this extension ID.'
    exit 0
}

function Get-LocalExecutable([string] $Path, [string] $FileName) {
    if (-not [IO.Path]::IsPathRooted($Path)) {
        throw ('Provide an absolute path to ' + $FileName + '.')
    }
    $file = Get-Item -LiteralPath $Path
    if ($file.PSIsContainer -or $file.Name -ne $FileName -or $file.FullName -notmatch '^[A-Za-z]:\\') {
        throw ('Expected a local ' + $FileName + ' executable.')
    }
    return $file.FullName
}

$cliScript = ''
if ($BlExecutable) {
    $runPath = Get-LocalExecutable $BlExecutable 'bl.exe'
} else {
    $npmShim = Get-Command bl.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($npmShim) {
        $cliCandidate = Join-Path ([IO.Path]::GetDirectoryName($npmShim.Source)) 'node_modules\bailian-cli\dist\bailian.mjs'
        if (Test-Path -LiteralPath $cliCandidate -PathType Leaf) {
            $cliScript = (Get-Item -LiteralPath $cliCandidate).FullName
        }
    }
    if ($cliScript) {
        $nodeCommand = Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1
        $runPath = Get-LocalExecutable $nodeCommand.Source 'node.exe'
    } else {
        $nativeCli = Get-Command bl.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $nativeCli) {
            throw 'Install the official Bailian CLI or pass its existing bl.exe path using -BlExecutable.'
        }
        $runPath = Get-LocalExecutable $nativeCli.Source 'bl.exe'
    }
}

$windowsPath = [Environment]::GetFolderPath([Environment+SpecialFolder]::Windows)
$compiler = @(
    (Join-Path $windowsPath 'Microsoft.NET\Framework64\v4.0.30319\csc.exe')
    (Join-Path $windowsPath 'Microsoft.NET\Framework\v4.0.30319\csc.exe')
) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
if (-not $compiler) { throw 'Windows .NET Framework 4.x C# compiler was not found.' }

[void] [IO.Directory]::CreateDirectory($installPath)
$source = Join-Path $PSScriptRoot 'BailianQuotaHost.cs'
$staging = Join-Path $installPath ([Guid]::NewGuid().ToString('N') + '.exe')
try {
    & $compiler /nologo /target:exe /optimize+ /reference:System.Web.Extensions.dll "/out:$staging" $source
    if ($LASTEXITCODE -ne 0) { throw 'Could not compile the quota helper.' }
    [IO.File]::Copy($staging, $exePath, $true)
} finally {
    if (Test-Path -LiteralPath $staging -PathType Leaf) { Remove-Item -LiteralPath $staging }
}

$utf8 = [Text.UTF8Encoding]::new($false)
$settings = @{
    extensionId = $ExtensionId
    executable = $runPath
    script = $cliScript
    profile = $ConsoleProfile
}
$manifest = @{
    name = $hostName
    description = 'Unipus voice clone free quota from Aliyun Model Studio'
    path = $exePath
    type = 'stdio'
    allowed_origins = @('chrome-extension://' + $ExtensionId + '/')
}
[IO.File]::WriteAllText($settingsPath, ($settings | ConvertTo-Json -Compress), $utf8)
[IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Compress), $utf8)
$key = $registry.CreateSubKey($registryPath)
try { $key.SetValue('', $manifestPath, [Microsoft.Win32.RegistryValueKind]::String) }
finally { $key.Dispose() }
Write-Output 'Registered the quota helper for this Edge extension ID.'
