param([string]$PgBin)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
if(-not $PgBin){$PgBin=Join-Path $root '.data/runtime/pgsql/bin'}
& (Join-Path $PgBin 'pg_ctl.exe') -D (Join-Path $root '.data/postgres-data') -m fast -w stop
