[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^(?:[01]\d|2[0-3]):[0-5]\d$')][string]$At,
    [Parameter(Mandatory)][string]$BrowserExe,
    [ValidatePattern('^[\w -]+$')][string]$Profile = 'Default'
)

$ErrorActionPreference = 'Stop'
$tkBrowserFile = Get-Item -LiteralPath $BrowserExe
if ($tkBrowserFile.Name -notin @('msedge.exe', 'chrome.exe')) { throw 'Select the installed Edge or Chrome executable.' }
$tkTime = [datetime]::ParseExact($At, 'HH:mm', [Globalization.CultureInfo]::InvariantCulture)
$tkName = 'HTC ERP TK Orders Browser'
$tkAccount = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$tkPrincipal = New-ScheduledTaskPrincipal -UserId $tkAccount -LogonType Interactive -RunLevel Limited
$tkAction = New-ScheduledTaskAction -Execute $tkBrowserFile.FullName -Argument ('--profile-directory="{0}" about:blank' -f $Profile)
$tkTrigger = New-ScheduledTaskTrigger -Daily -At $tkTime
$tkSettings = New-ScheduledTaskSettingsSet -WakeToRun -StartWhenAvailable -RunOnlyIfNetworkAvailable -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $tkName -Action $tkAction -Trigger $tkTrigger -Settings $tkSettings -Principal $tkPrincipal -Force | Out-Null
Write-Output "Registered $tkName at $At (Windows local time)."
