# Run from PowerShell with -Live for one real request. Never pass a key on the command line.
param([switch]$Live)

$ErrorActionPreference = 'Stop'
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    if (-not $env:STUDYFLOW_TEST_DATABASE_URL -and (Test-Path -LiteralPath '.data/database-env.ps1')) {
        . .\.data\database-env.ps1
    }
    $python = if (Test-Path -LiteralPath '.venv/Scripts/python.exe') { '.\.venv\Scripts\python.exe' } else { 'python' }
    $options = @()
    if ($Live) { $options += '--live' }
    & $python -X utf8 -m scripts.check_deepseek @options
    if ($LASTEXITCODE -ne 0) { throw 'DeepSeek check did not pass.' }
} finally {
    Pop-Location
}
