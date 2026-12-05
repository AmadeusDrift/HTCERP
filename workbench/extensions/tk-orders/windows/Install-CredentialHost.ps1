[CmdletBinding()]
param([ValidateSet('Edge', 'Chrome')][string]$Browser = 'Edge')

$ErrorActionPreference = 'Stop'
$tkCollectorHome = Join-Path $env:LOCALAPPDATA 'HTCERP-TKOrders'
$tkCompiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$tkExtension = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\manifest.json') -Raw | ConvertFrom-Json
$tkDigest = [Security.Cryptography.SHA256]::Create()
try {
    $tkKeyHash = $tkDigest.ComputeHash([Convert]::FromBase64String($tkExtension.key))
} finally {
    $tkDigest.Dispose()
}
$tkAlphabet = 'abcdefghijklmnop'
$tkExtensionId = -join $(foreach ($tkByte in $tkKeyHash[0..15]) {
    $tkAlphabet[($tkByte -shr 4)]
    $tkAlphabet[($tkByte -band 15)]
})

New-Item -ItemType Directory -Path $tkCollectorHome -Force | Out-Null
$tkProgram = Join-Path $tkCollectorHome 'TkCredentialHost.exe'
& $tkCompiler /nologo /target:winexe /codepage:65001 "/out:$tkProgram" /r:System.Security.dll /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll (Join-Path $PSScriptRoot 'CredentialHost.cs')
if ($LASTEXITCODE -ne 0) { throw 'TK credential host compilation failed.' }

$tkProvider = 'com.htcerp.tk_orders'
$tkHostManifest = Join-Path $tkCollectorHome 'native-host.json'
$tkHostDefinition = @{
    name = $tkProvider
    description = 'HTCERP TK Orders Credential Host'
    path = $tkProgram
    type = 'stdio'
    allowed_origins = @("chrome-extension://$tkExtensionId/")
}
[IO.File]::WriteAllText($tkHostManifest, ($tkHostDefinition | ConvertTo-Json -Compress), [Text.UTF8Encoding]::new($false))
$tkVendor = if ($Browser -eq 'Edge') { 'Microsoft\Edge' } else { 'Google\Chrome' }
$tkRegistryPath = "HKCU:\Software\$tkVendor\NativeMessagingHosts\$tkProvider"
New-Item -Path $tkRegistryPath -Force | Out-Null
Set-Item -Path $tkRegistryPath -Value $tkHostManifest
Write-Output "Registered native host for extension $tkExtensionId"
Start-Process -FilePath $tkProgram -ArgumentList '--configure'
