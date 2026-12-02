# Ejecuta TODAS las pruebas del proyecto, de la mas rapida a la mas completa:
#   1. Backend: unitarias y de contrato.      3. Frontend: unitarias.
#   2. Backend: extremo a extremo (base cvsp_test; necesita PostgreSQL).
#   4. En vivo: front + back + Moodle reales (solo si iniciar-todo.bat esta corriendo).
. "$PSScriptRoot\entorno.ps1"
$failed = @()
function Run([string]$Name, [string]$Dir, [string]$Cmd) {
    Write-Host "`n== $Name" -ForegroundColor Cyan
    Push-Location $Dir; & cmd.exe /c $Cmd; $code = $LASTEXITCODE; Pop-Location
    if ($code -ne 0) { $script:failed += $Name }
}
$startedPg = $false
if (-not (Test-PortListening $PostgresPort)) {
    Start-Process "$PostgresBin\postgres.exe" -ArgumentList $PostgresArgs -WindowStyle Hidden | Out-Null
    [void](Wait-PortListening $PostgresPort 60); $startedPg = $true
}
Run 'Backend: unitarias y contrato' $BackDir 'npx jest'
Run 'Backend: extremo a extremo' $BackDir 'npm run test:e2e'
Run 'Frontend: unitarias' $FrontDir 'npx ng test --watch=false'
if ((Test-PortListening $BackPort) -and (Test-PortListening $FrontPort)) {
    Run 'En vivo: front + back + Moodle' $BackDir 'npm run test:live'
} else { Write-Host "`n(Pruebas en vivo omitidas: levanta el entorno con iniciar-todo.bat)" -ForegroundColor Yellow }
if ($startedPg) { & "$PostgresBin\pg_ctl.exe" -D $PostgresData -m fast -w stop | Out-Null }
if ($failed) { Write-Host "`nFALLARON: $($failed -join ', ')" -ForegroundColor Red; exit 1 }
Write-Host "`nTodas las pruebas pasaron." -ForegroundColor Green
