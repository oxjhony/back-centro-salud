# Configuracion compartida por iniciar-todo.ps1, preparar-entorno.ps1 y probar-todo.ps1.
# Si cambias una ruta o un puerto, hazlo aqui.

$Root        = $PSScriptRoot
$BackDir     = "$Root\back-centro-salud"
$FrontDir    = "$Root\front-centro-salud"
$MoodleDir   = "$Root\moodle"

$PhpExe      = 'C:\laragon\bin\php\php-8.3.33-Win32-vs16-x64\php.exe'
$PostgresBin = 'C:\Program Files\PostgreSQL\16\bin'
# Instancia propia del proyecto: no usa el servicio de PostgreSQL del sistema (puerto 5432).
# Aloja las dos bases: cvsp (backend) y moodle (Moodle).
$PostgresData = "$Root\_postgres-data"
# Base de Moodle dentro de esa instancia. Credenciales de DESARROLLO (la instancia solo escucha en 127.0.0.1);
# deben coincidir con dbname, dbuser y dbpass de moodle\config.php.
$MoodleDbName     = 'moodle'
$MoodleDbUser     = 'moodleuser'
$MoodleDbPassword = 'moodlepass123'

$MoodlePort   = 8090   # debe coincidir con wwwroot en moodle\config.php
$PostgresPort = 5433   # debe coincidir con DATABASE_URL en back-centro-salud\.env y dbport en moodle\config.php
$BackPort     = 3001   # PORT en back-centro-salud\.env (el 3000 lo usa otro proyecto)
$FrontPort    = 4200   # puerto por defecto de ng serve

$PostgresArgs = "-D `"$PostgresData`" -p $PostgresPort -c listen_addresses=127.0.0.1"
$MoodleArgs   = "-d zend_extension=opcache -d opcache.enable=1 -d opcache.enable_cli=1 -d opcache.memory_consumption=256 -d opcache.max_accelerated_files=30000 -d opcache.validate_timestamps=0 -S 127.0.0.1:$MoodlePort -t `"$MoodleDir\public`""

$PostgresStopArgs = "-D `"$PostgresData`" -m fast -w stop"

function Test-PortListening([int]$Port) {
    [bool](Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
}

function Wait-PortListening([int]$Port, [int]$TimeoutSeconds = 60) {
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        if (Test-PortListening $Port) { return $true }
        Start-Sleep -Milliseconds 500
    }
    return $false
}
