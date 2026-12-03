param([string]$PgBin,[int]$Port=55432)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
if(-not $PgBin){$PgBin=Join-Path $root '.data/runtime/pgsql/bin'}
$runtime=Join-Path $root '.data'
New-Item -ItemType Directory -Path $runtime -Force | Out-Null
$data=Join-Path $runtime 'postgres-data'
$envFile=Join-Path $runtime 'database-env.ps1'
if(-not(Test-Path (Join-Path $PgBin 'initdb.exe'))){throw 'Set -PgBin to an extracted official PostgreSQL bin directory'}
if(-not(Test-Path (Join-Path $data 'PG_VERSION'))){
    if(Test-Path $data){throw 'Incomplete database directory exists; inspect manually instead of resetting it'}
    $secret=[guid]::NewGuid().ToString('N')+[guid]::NewGuid().ToString('N')
    $pwFile=Join-Path $runtime 'postgres-init-password.txt'
    [IO.File]::WriteAllText($pwFile,$secret,[Text.UTF8Encoding]::new($false))
    & (Join-Path $PgBin 'initdb.exe') -D $data -U studyflow --encoding=UTF8 --locale=C --auth=scram-sha-256 --pwfile=$pwFile
    if($LASTEXITCODE -ne 0){throw 'initdb failed'}
    $lines=@(('$env:STUDYFLOW_DATABASE_URL='+"'postgresql://studyflow:${secret}@127.0.0.1:${Port}/studyflow'"),('$env:STUDYFLOW_TEST_DATABASE_URL='+"'postgresql://studyflow:${secret}@127.0.0.1:${Port}/studyflow_test'"),('$env:STUDYFLOW_SECURE_COOKIES='+"'false'"))
    [IO.File]::WriteAllLines($envFile,$lines,[Text.UTF8Encoding]::new($false))
    Remove-Item -LiteralPath $pwFile
}
if(-not(Test-Path $envFile)){throw 'Local connection configuration missing; database remains untouched'}
& (Join-Path $PgBin 'pg_ctl.exe') -D $data status *> $null
if($LASTEXITCODE -ne 0){
    $log=Join-Path $runtime 'postgres.log'
    $args=@('-D',('"'+$data+'"'),'-l',('"'+$log+'"'),'-o',('"-h 127.0.0.1 -p '+$Port+'"'),'-w','start')
    $process=Start-Process -FilePath (Join-Path $PgBin 'pg_ctl.exe') -ArgumentList $args -WindowStyle Hidden -PassThru
    $process.WaitForExit()
    if($process.ExitCode -ne 0){throw 'Database start failed; see .data/postgres.log'}
}
. $envFile
$python=Join-Path $root '.venv/Scripts/python.exe'
& $python -c "import os,psycopg; from psycopg import sql; from psycopg.conninfo import conninfo_to_dict; cfg=conninfo_to_dict(os.environ['STUDYFLOW_DATABASE_URL']); cfg['dbname']='postgres'; c=psycopg.connect(**cfg,autocommit=True); names={r[0] for r in c.execute('SELECT datname FROM pg_database')}; [c.execute(sql.SQL('CREATE DATABASE {}').format(sql.Identifier(n))) for n in ['studyflow','studyflow_test'] if n not in names]; c.close(); print('Local development and test databases ready')"
if($LASTEXITCODE -ne 0){throw 'Database preparation failed'}
Write-Output 'Connection settings saved in ignored .data/database-env.ps1; dot-source it before running commands.'
