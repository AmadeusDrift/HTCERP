$ErrorActionPreference = 'Stop'
$illustrator = New-Object -ComObject Illustrator.Application
$script = Join-Path $PSScriptRoot 'crystal_layout.jsx'
$null = $illustrator.DoJavaScriptFile($script, [type]::Missing, [type]::Missing)
