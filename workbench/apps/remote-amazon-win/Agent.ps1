param([switch]$Configure, [switch]$RunOnce, [switch]$StartAtLogon, [switch]$StartAtBoot)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Security
. "$PSScriptRoot/Collector.ps1"
. "$PSScriptRoot/SecretInput.ps1"
$dataPath = Join-Path $env:LOCALAPPDATA 'HTCERP-AmazonCollector'
$configPath = Join-Path $dataPath 'device.dpapi'
$jobPath = Join-Path $dataPath 'job.dpapi'
$readPath = Join-Path $dataPath 'read.dpapi'
$name = 'HTCERP Amazon Collector'

function Reveal-CollectorSecret([Security.SecureString]$Value) {
    return [System.Net.NetworkCredential]::new('', $Value).Password
}

function Get-CollectorSafeError($ErrorRecord, [string]$Fallback) {
    $exception = $ErrorRecord.Exception
    if ($exception.Message -cmatch '^[A-Z][A-Z0-9_]{2,70}$') { return $exception.Message }
    $type = $exception.GetType().Name
    if ($exception.InnerException) { $type = $exception.InnerException.GetType().Name }
    if ($type -cnotmatch '^[A-Za-z][A-Za-z0-9]{1,60}$') { return $Fallback }
    $origin = $ErrorRecord.InvocationInfo
    $file = [IO.Path]::GetFileName($origin.ScriptName)
    if ($file -in 'Agent.ps1','Collector.ps1','SecretInput.ps1' -and $origin.ScriptLineNumber -gt 0) {
        return ('{0} [{1}:{2} {3}]' -f $Fallback, $file, $origin.ScriptLineNumber, $type)
    }
    return ('{0} [{1}]' -f $Fallback, $type)
}

function Write-CollectorState($Path, $Value, [switch]$LegacyFormat) {
    $serialized = $Value | ConvertTo-Json -Compress
    if ($LegacyFormat) {
        $secret = ConvertTo-SecureString $serialized -AsPlainText -Force | ConvertFrom-SecureString
    } else {
        $bytes = [Text.Encoding]::UTF8.GetBytes($serialized)
        $protected = [Security.Cryptography.ProtectedData]::Protect($bytes, [byte[]]@(), 'CurrentUser')
        $secret = 'dpapi:' + [Convert]::ToBase64String($protected)
    }
    $temp = "$Path.$PID.tmp"
    try {
        [IO.File]::WriteAllText($temp, $secret)
        if ([IO.File]::Exists($Path)) { [IO.File]::Replace($temp, $Path, [NullString]::Value) }
        else { [IO.File]::Move($temp, $Path) }
    } finally { if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) } }
}

function Read-CollectorState($Path) {
    $secret = [IO.File]::ReadAllText($Path)
    if ($secret.StartsWith('dpapi:', [StringComparison]::Ordinal)) {
        $protected = [Convert]::FromBase64String($secret.Substring(6))
        $bytes = [Security.Cryptography.ProtectedData]::Unprotect($protected, [byte[]]@(), 'CurrentUser')
        return ([Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json)
    }
    Reveal-CollectorSecret (ConvertTo-SecureString $secret) | ConvertFrom-Json
}

function Open-CollectorLock {
    try { return [IO.File]::Open((Join-Path $dataPath 'collector.lock'), 'OpenOrCreate', 'ReadWrite', 'None') }
    catch [IO.IOException] {
        $code = $_.Exception.HResult -band 0xffff
        if ($code -in 32,33) { throw 'COLLECTOR_ALREADY_RUNNING' }
        throw 'COLLECTOR_LOCK_UNAVAILABLE'
    }
    catch [UnauthorizedAccessException] { throw 'COLLECTOR_LOCK_UNAVAILABLE' }
}

function Register-CollectorStart([bool]$AtBoot) {
    if (-not [IO.File]::Exists($configPath)) { throw 'RUN_CONFIGURE_FIRST' }
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $powershell = Join-Path $PSHOME 'powershell.exe'
    $action = New-ScheduledTaskAction -Execute $powershell -Argument ('-NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath + '"')
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([timespan]::Zero) `
        -RestartCount 3 -RestartInterval ([timespan]::FromMinutes(1)) -StartWhenAvailable `
        -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    if ($AtBoot) {
        $trigger = New-ScheduledTaskTrigger -AtStartup
        $password = Read-Host "Windows account password for $user (not the PIN)" -AsSecureString
        Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -User $user -Settings $settings `
            -Password (Reveal-CollectorSecret $password) -Force | Out-Null
        Write-Host 'Windows boot startup is registered.'
    } else {
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
        Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -User $user -Settings $settings -Force | Out-Null
        Write-Host 'Windows logon startup is registered.'
    }
}

function Save-CollectorSetup {
    $settings = @{erp='https://htcerp.app'; clientId=(Read-CollectorSecret 'Amazon LWA Client ID' -Visible)}
    $settings.clientSecret = Read-CollectorSecret 'Amazon LWA Client Secret'
    $settings.refreshToken = Read-CollectorSecret 'Amazon SP-API Refresh Token'
    if (-not $settings.clientId -or -not $settings.clientSecret -or -not $settings.refreshToken) { throw 'CONFIG_FIELDS_REQUIRED' }
    Write-Host 'Checking the Amazon authorization...'
    Get-CollectorAmazonToken $settings | Out-Null
    Write-Host 'Amazon token received. Checking HTCERP U4 device pairing...'
    if ([IO.File]::Exists($configPath)) {
        $current = Read-CollectorState $configPath
        $settings.token = $current.token; $settings.id = $current.id
        $settings.shop = $current.shop; $settings.seller = $current.seller; $settings.marketplace = $current.marketplace
        Invoke-CollectorErp $settings '/work' @{version=2} | Out-Null
    } else {
        $code = Read-CollectorSecret 'HTCERP U4 one-time pairing code'
        if ($code -notmatch '^[a-f0-9]{64}$') { throw 'PAIR_CODE_INVALID' }
        $result = Invoke-CollectorErp $settings '/pair' @{code=$code; name=$env:COMPUTERNAME}
        if ($result.token -notmatch '^[a-f0-9]{64}$' -or $result.marketplace -ne 'ATVPDKIKX0DER' -or $result.shop -ne 'U4') { throw 'PAIR_RESPONSE_INVALID' }
        $settings.token = $result.token; $settings.id = $result.id
        $settings.shop = $result.shop; $settings.seller = $result.seller; $settings.marketplace = $result.marketplace
    }
    Write-CollectorState $configPath $settings -LegacyFormat
    Write-Host ('Paired U4 seller: ' + $settings.seller + ' / ' + $settings.marketplace)
}

function Invoke-CollectorReadCycle($Config) {
    $job = (Invoke-CollectorErp $Config '/reads/work' @{}).job
    if (-not $job) {
        if ([IO.File]::Exists($readPath)) { [IO.File]::Delete($readPath) }
        return
    }
    if ($job.kind -in 'image-file','review-file') {
        try { $artifact = Get-CollectorRemoteArtifact $Config $job }
        catch {
            if ($_.Exception.Message -ne 'ARTIFACT_TOO_LARGE') { throw }
            $artifact = $null
        }
        $status = if ($artifact -and $artifact.bytes.Length) { Send-CollectorRemoteArtifact $Config $job $artifact.bytes }
                  else { Send-CollectorRemoteRead $Config $job '{"status":422,"body":null}' }
        Write-Host ('File ' + $status + ': ' + $job.id)
        return
    }
    $pending = if ([IO.File]::Exists($readPath)) { Read-CollectorState $readPath }
    if ($null -eq $pending -or $pending.id -ne $job.id) {
        $pending = @{id = $job.id; body = (Get-CollectorRemoteRead $Config $job)}
        Write-CollectorState $readPath $pending
    }
    $status = Send-CollectorRemoteRead $Config $job $pending.body
    [IO.File]::Delete($readPath)
    Write-Host ('Read ' + $status + ': ' + $job.id)
}

function Invoke-CollectorCycle($Config) {
    foreach ($version in 4,3,2) {
        try { $work = Invoke-CollectorErp $Config '/work' @{version=$version}; break }
        catch { if ($version -eq 2 -or $_.Exception.Message -ne 'ERP_DEVICE_HTTP_400') { throw } }
    }
    try { if ($version -ge 3) { Invoke-CollectorReadCycle $Config } }
    finally { Invoke-CollectorLegacyJob $Config $work.job }
}

function Invoke-CollectorLegacyJob($Config, $job) {
    if (-not $job) {
        if ([IO.File]::Exists($jobPath)) { [IO.File]::Delete($jobPath) }
        return
    }
    if ($job.id -notmatch '^[a-f0-9-]{36}$' -or $job.shop -ne 'U4' -or $Config.shop -ne 'U4' -or $job.marketplace -ne $Config.marketplace) { throw 'JOB_SCOPE_MISMATCH' }
    $pending = if ([IO.File]::Exists($jobPath)) { Read-CollectorState $jobPath }
    if ($job.kind -eq 'orders') {
        if ($null -eq $pending -or $pending.id -ne $job.id -or $pending.page -ne $job.page) {
            $pending = @{id = $job.id; page = $job.page; body = (Get-CollectorOrdersPage $Config $job)}
            Write-CollectorState $jobPath $pending
        }
        $status = Send-CollectorOrdersPage $Config $job $pending.body
        [IO.File]::Delete($jobPath)
        if ($status -eq 'ready') { Write-Host ('Orders delivered: ' + $job.id) }
        return
    }
    if (-not (Test-CollectorJobScope $Config $job)) { throw 'JOB_SCOPE_MISMATCH' }
    if ($null -eq $pending -or $pending.id -ne $job.id -or -not $pending.reportId) {
        $pending = @{id = $job.id; reportId = (New-CollectorReport $Config $job)}
        Write-CollectorState $jobPath $pending
    }
    $info = Get-CollectorReport $Config $pending.reportId
    switch ($info.processingStatus) {
        { $_ -in 'IN_QUEUE', 'IN_PROGRESS' } { return }
        { $_ -in 'CANCELLED', 'FATAL' } {
            Invoke-CollectorErp $Config ('/jobs/' + $job.id + '/failed') @{reason=$_} | Out-Null
        }
        'DONE' {
            if (-not $info.reportDocumentId) { throw 'DOCUMENT_ID_MISSING' }
            try {
                $report = Get-CollectorReportBytes $Config $info.reportDocumentId
                Send-CollectorReport $Config $job $pending.reportId $report.bytes $info.createdTime $report.charset
                Write-Host ('Report delivered: ' + $job.id)
            } catch {
                if ($_.Exception.Message -ne 'REPORT_TOO_LARGE') { throw }
                Invoke-CollectorErp $Config ('/jobs/' + $job.id + '/failed') @{reason='REPORT_TOO_LARGE'} | Out-Null
            }
        }
        default { throw 'REPORT_STATUS_INVALID' }
    }
    [IO.File]::Delete($jobPath)
}

$lock = $null
try {
    [IO.Directory]::CreateDirectory($dataPath) | Out-Null
    if ($StartAtLogon -or $StartAtBoot) { Register-CollectorStart $StartAtBoot.IsPresent; return }
    $lock = Open-CollectorLock
    if ($Configure) { Save-CollectorSetup; return }
    if (-not [IO.File]::Exists($configPath)) { throw 'RUN_CONFIGURE_FIRST' }
    try { $config = Read-CollectorState $configPath }
    catch { throw 'COLLECTOR_CONFIG_UNREADABLE' }
    Write-Host 'U4 Collector 0.4.3 started.'
    do {
        $delay = 20
        try { Invoke-CollectorCycle $config }
        catch {
            if ($RunOnce) { throw }
            $delay = 60
            Write-Warning (Get-CollectorSafeError $_ 'COLLECTOR_REQUEST_FAILED')
        }
        if (-not $RunOnce) { Start-Sleep -Seconds $delay }
    } while (-not $RunOnce)
} catch {
    Write-Host (Get-CollectorSafeError $_ 'COLLECTOR_START_OR_REQUEST_FAILED')
    exit 1
} finally {
    if ($lock) { $lock.Dispose() }
}
