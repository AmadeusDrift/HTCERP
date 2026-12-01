param([Parameter(Mandatory = $true)][string]$Run)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $Run).Path
$local = Join-Path $root '_local'
$jobs = @(Get-ChildItem -LiteralPath $local -Filter 'job.jsx' -File -Recurse | Sort-Object FullName | Where-Object {
    $receipt = Join-Path $_.DirectoryName 'result.json'
    !(Test-Path -LiteralPath $receipt) -or !((Get-Content -LiteralPath $receipt -Raw | ConvertFrom-Json).success)
})
if (!$jobs.Count) { exit 0 }

$photoshop = New-Object -ComObject Photoshop.Application
try {
    foreach ($job in $jobs) {
        $photoshop.DoJavaScriptFile($job.FullName) | Out-Null
        $receipt = Join-Path $job.DirectoryName 'result.json'
        if (!(Test-Path -LiteralPath $receipt) -or !((Get-Content -LiteralPath $receipt -Raw | ConvertFrom-Json).success)) {
            throw "Photoshop layout failed: $($job.FullName)"
        }
    }
} finally {
    [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($photoshop)
}
