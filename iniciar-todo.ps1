# Levanta el entorno de desarrollo completo en una sola ventana:
#   PostgreSQL (bases cvsp y moodle), Moodle (PHP), backend (NestJS) y frontend (Angular).
# Al salir (tecla Q, Ctrl+C o cerrando la ventana) se detienen todos los procesos.
#
# Se ejecuta con doble clic en iniciar-todo.bat. La primera vez, ejecuta antes preparar-entorno.bat.

$ErrorActionPreference = 'Stop'

# --- Configuracion ------------------------------------------------------------
# Rutas y puertos viven en entorno.ps1, compartido con preparar-entorno.ps1 y probar-todo.ps1.
. "$PSScriptRoot\entorno.ps1"

# Stage 1 = base de datos: arranca primero y se espera a que acepte conexiones.
# Stop    = orden de apagado limpio; sin ella el proceso simplemente se termina.
$services = @(
    @{
        Name = 'pg'; Color = 'Blue'; Port = $PostgresPort; Url = "127.0.0.1:$PostgresPort"; Stage = 1
        Dir  = $Root
        Exe  = "$PostgresBin\postgres.exe"
        Args = $PostgresArgs
        Stop = @{ Exe = "$PostgresBin\pg_ctl.exe"; Args = $PostgresStopArgs }
        # PostgreSQL registra cada sentencia rechazada por una restriccion: es ruido esperado.
        Quiet = ' (STATEMENT|HINT|DETAIL):  '
    }
    @{
        Name = 'moodle'; Color = 'Magenta'; Port = $MoodlePort; Url = "http://127.0.0.1:$MoodlePort"; Stage = 2
        Dir  = $MoodleDir
        Exe  = $PhpExe
        Args = $MoodleArgs
        # El servidor embebido de PHP registra cada peticion; solo se muestran errores.
        Quiet = '^\[[^\]]+\] \S+ (Accepted|Closing|\[[23]\d\d\]: )'
    }
    @{
        Name = 'back'; Color = 'Cyan'; Port = $BackPort; Url = "http://localhost:$BackPort"; Stage = 2
        Dir  = $BackDir
        Exe  = $env:ComSpec
        Args = '/d /c npm run start:dev'
    }
    @{
        Name = 'front'; Color = 'Green'; Port = $FrontPort; Url = "http://localhost:$FrontPort"; Stage = 2
        Dir  = $FrontDir
        Exe  = $env:ComSpec
        Args = '/d /c npm start'
    }
)

# --- Soporte nativo -------------------------------------------------------------
# Todos los procesos se asignan a un Job Object de Windows con KILL_ON_JOB_CLOSE:
# si esta ventana muere por cualquier motivo, Windows termina el arbol completo.
Add-Type -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class DevStack
{
    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS
    {
        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
        public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    const int JobObjectExtendedLimitInformation = 9;
    const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
    const int CTRL_CLOSE_EVENT = 2, CTRL_LOGOFF_EVENT = 5, CTRL_SHUTDOWN_EVENT = 6;

    delegate bool CtrlHandler(int type);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")]
    static extern bool TerminateJobObject(IntPtr job, uint exitCode);
    [DllImport("kernel32.dll")]
    static extern bool SetConsoleCtrlHandler(CtrlHandler handler, bool add);

    static readonly ConcurrentQueue<string[]> lines = new ConcurrentQueue<string[]>();
    static readonly List<Process> started = new List<Process>();
    // Procesos con orden de apagado limpio: { proceso, ejecutable, argumentos }.
    static readonly List<object[]> gracefulStops = new List<object[]>();
    static readonly object gate = new object();
    static IntPtr job;
    static CtrlHandler handler;
    static bool stopped;

    public static void Init()
    {
        job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());

        var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        int length = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        IntPtr buffer = Marshal.AllocHGlobal(length);
        try
        {
            Marshal.StructureToPtr(info, buffer, false);
            if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, buffer, (uint)length))
                throw new Win32Exception(Marshal.GetLastWin32Error());
        }
        finally { Marshal.FreeHGlobal(buffer); }

        // Al cerrar la ventana Windows da ~5 s antes de matar el proceso:
        // alcanza para pedirle a PostgreSQL un apagado limpio.
        handler = new CtrlHandler(OnConsoleEvent);
        SetConsoleCtrlHandler(handler, true);
    }

    static bool OnConsoleEvent(int type)
    {
        if (type == CTRL_CLOSE_EVENT || type == CTRL_LOGOFF_EVENT || type == CTRL_SHUTDOWN_EVENT)
            Shutdown(4000);
        return false;
    }

    public static Process Start(string name, string exe, string args, string dir)
    {
        var psi = new ProcessStartInfo(exe, args);
        psi.WorkingDirectory = dir;
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.RedirectStandardInput = true;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        psi.StandardOutputEncoding = Encoding.UTF8;
        psi.StandardErrorEncoding = Encoding.UTF8;

        var process = Process.Start(psi);
        if (!AssignProcessToJobObject(job, process.Handle))
        {
            int error = Marshal.GetLastWin32Error();
            try { process.Kill(); } catch (Exception) { }
            throw new Win32Exception(error);
        }

        DataReceivedEventHandler onLine = (sender, e) =>
        {
            if (e.Data != null) lines.Enqueue(new[] { name, e.Data });
        };
        process.OutputDataReceived += onLine;
        process.ErrorDataReceived += onLine;
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();

        lock (gate) { started.Add(process); }
        return process;
    }

    public static void AddGracefulStop(Process process, string stopExe, string stopArgs)
    {
        lock (gate) { gracefulStops.Add(new object[] { process, stopExe, stopArgs }); }
    }

    public static string[] NextLine()
    {
        string[] line;
        return lines.TryDequeue(out line) ? line : null;
    }

    public static void Shutdown(int gracefulTimeoutMs)
    {
        lock (gate)
        {
            if (stopped) return;
            stopped = true;
        }

        try
        {
            // Las ordenes de apagado se lanzan todas a la vez y comparten el plazo.
            var watch = Stopwatch.StartNew();
            var pending = new List<Process[]>();
            foreach (var stop in gracefulStops)
            {
                var target = (Process)stop[0];
                if (target.HasExited) continue;
                var psi = new ProcessStartInfo((string)stop[1], (string)stop[2]);
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                pending.Add(new[] { Process.Start(psi), target });
            }
            foreach (var pair in pending)
            {
                int left = Math.Max(0, gracefulTimeoutMs - (int)watch.ElapsedMilliseconds);
                // Si la orden fallo no tiene sentido esperar al proceso: lo termina el job.
                if (pair[0].WaitForExit(left) && pair[0].ExitCode == 0)
                    pair[1].WaitForExit(Math.Max(0, gracefulTimeoutMs - (int)watch.ElapsedMilliseconds));
            }
        }
        catch (Exception) { }

        TerminateJobObject(job, 0);
    }
}
'@

function Write-Tagged([string]$Name, [string]$Color, [string]$Text) {
    Write-Host ('[{0}] ' -f $Name.PadRight(6)) -ForegroundColor $Color -NoNewline
    Write-Host $Text
}

# Secuencias ANSI (colores, y el "limpiar pantalla" del compilador en modo watch,
# que borraria la salida de los demas servicios).
$ansiPattern = "$([char]27)(\[[0-9;?]*[ -/]*[@-~]|c)"

function Show-PendingOutput {
    while ($null -ne ($entry = [DevStack]::NextLine())) {
        $svc = $byName[$entry[0]]
        $text = $entry[1] -replace $ansiPattern, ''
        if ($svc.Quiet -and $text -match $svc.Quiet) { continue }
        Write-Tagged $svc.Name $svc.Color $text
    }
}

function Get-Listeners {
    @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue)
}

function Start-Stage([int]$Stage) {
    foreach ($svc in $services | Where-Object { $_.Stage -eq $Stage }) {
        $svc.Process = [DevStack]::Start($svc.Name, $svc.Exe, $svc.Args, $svc.Dir)
        if ($svc.Stop) { [DevStack]::AddGracefulStop($svc.Process, $svc.Stop.Exe, $svc.Stop.Args) }
    }
}

# --- Comprobaciones previas -----------------------------------------------------
$missing = @(
    $PhpExe, "$PostgresBin\postgres.exe",
    "$MoodleDir\public", "$MoodleDir\config.php", "$PostgresData\PG_VERSION",
    "$BackDir\node_modules", "$BackDir\.env", "$FrontDir\node_modules"
) | Where-Object { -not (Test-Path -LiteralPath $_) }

if ($missing) {
    Write-Host 'No se puede iniciar, falta:' -ForegroundColor Red
    $missing | ForEach-Object { Write-Host "  $_" }
    Write-Host 'Ejecuta preparar-entorno.bat: crea las bases de datos, el .env y las dependencias.'
    Write-Host 'Las rutas de PHP y PostgreSQL estan en entorno.ps1.'
    exit 1
}

$ports = $services | ForEach-Object { $_.Port }
$busy = @(Get-Listeners | Where-Object { $ports -contains $_.LocalPort } | Sort-Object LocalPort -Unique)
if ($busy) {
    # Un proceso es "del proyecto" si su linea de comandos apunta a esta carpeta
    # (p. ej. un arranque anterior que quedo huerfano). Solo esos se ofrecen para cerrar.
    $rootNorm = $Root.Replace('/', '\').TrimEnd('\') + '\'
    $owners = foreach ($conn in $busy) {
        $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$($conn.OwningProcess)" -ErrorAction SilentlyContinue
        $cmd = if ($proc -and $proc.CommandLine) { $proc.CommandLine.Replace('/', '\') } else { '' }
        [pscustomobject]@{
            Port = $conn.LocalPort; Pid = $conn.OwningProcess
            Name = if ($proc) { $proc.Name } else { '?' }
            Ours = $cmd.IndexOf($rootNorm, [StringComparison]::OrdinalIgnoreCase) -ge 0
        }
    }

    Write-Host 'Hay puertos ocupados:' -ForegroundColor Red
    foreach ($o in $owners) {
        $tag = if ($o.Ours) { 'de este proyecto' } else { 'AJENO al proyecto' }
        Write-Host ('  {0} -> {1} (PID {2}, {3})' -f $o.Port, $o.Name, $o.Pid, $tag)
    }

    $foreign = @($owners | Where-Object { -not $_.Ours })
    if ($foreign -or [Console]::IsInputRedirected) {
        if ($foreign) { Write-Host 'Los procesos ajenos no se cierran automaticamente: cierralos a mano.' }
        Write-Host 'Cierra esos procesos (o una instancia anterior de este script) y vuelve a intentar.'
        exit 1
    }

    Write-Host 'Parecen restos de un arranque anterior. Cerrarlos y continuar? [S/N] ' -ForegroundColor Yellow -NoNewline
    $answer = [Console]::ReadKey($true)
    Write-Host $answer.KeyChar
    if ($answer.Key -ne 'S') { exit 1 }

    foreach ($o in $owners) {
        if ($o.Port -eq $PostgresPort) {
            # Apagado limpio de PostgreSQL; si falla, se termina como los demas.
            & "$PostgresBin\pg_ctl.exe" -D $PostgresData -m fast -w -t 20 stop *> $null
            if ($LASTEXITCODE -eq 0) { continue }
        }
        & taskkill.exe /PID $o.Pid /T /F *> $null
    }

    $deadline = (Get-Date).AddSeconds(20)
    do {
        Start-Sleep -Milliseconds 500
        $still = @(Get-Listeners | Where-Object { $ports -contains $_.LocalPort })
    } while ($still -and (Get-Date) -lt $deadline)
    if ($still) {
        Write-Host ('Siguen ocupados: {0}. Cierralos a mano y vuelve a intentar.' -f (($still.LocalPort | Sort-Object -Unique) -join ', ')) -ForegroundColor Red
        exit 1
    }
    Write-Host 'Puertos liberados.' -ForegroundColor Green
}

# --- Arranque -------------------------------------------------------------------
$previousEncoding = [Console]::OutputEncoding
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

# La salida va por tuberia, no por una terminal: sin colores ANSI ni preguntas interactivas.
$env:NO_COLOR = '1'
$env:NG_CLI_ANALYTICS = 'false'

$interactive = -not [Console]::IsInputRedirected
$byName = @{}
$services | ForEach-Object { $byName[$_.Name] = $_ }

[DevStack]::Init()

Write-Host ''
Write-Host ' Centro de Salud - entorno de desarrollo' -ForegroundColor White
foreach ($svc in $services) {
    Write-Host ('   {0} {1}' -f $svc.Name.PadRight(7), $svc.Url) -ForegroundColor $svc.Color
}
Write-Host ' Q o Ctrl+C para detener todo (cerrar la ventana tambien lo detiene).' -ForegroundColor DarkGray
Write-Host ''

try {
    # Ctrl+C se lee como una tecla mas para poder apagar ordenadamente.
    if ($interactive) { [Console]::TreatControlCAsInput = $true }

    # PostgreSQL primero: el backend y Moodle no reintentan la conexion si arrancan antes que el.
    Start-Stage 1
    $deadline = (Get-Date).AddSeconds(90)
    do {
        Show-PendingOutput
        Start-Sleep -Milliseconds 300
        $databasesUp = Test-PortListening $PostgresPort
        if ($databasesUp) {
            & "$PostgresBin\pg_isready.exe" -q -h 127.0.0.1 -p $PostgresPort
            $databasesUp = $LASTEXITCODE -eq 0
        }
        $crashed = $services | Where-Object { $_.Stage -eq 1 -and $_.Process.HasExited }
    } until ($databasesUp -or $crashed -or (Get-Date) -gt $deadline)
    Show-PendingOutput
    if (-not $databasesUp) { throw 'PostgreSQL no arranco. Revisa los mensajes de arriba.' }

    Start-Stage 2

    $lastPortCheck = [DateTime]::MinValue
    $stopRequested = $false

    while (-not $stopRequested) {
        Show-PendingOutput

        foreach ($svc in $services) {
            if (-not $svc.Exited -and $svc.Process.HasExited) {
                $svc.Exited = $true
                Show-PendingOutput
                Write-Tagged $svc.Name 'Red' "se detuvo (codigo $($svc.Process.ExitCode))."
            }
        }
        if (-not ($services | Where-Object { -not $_.Exited })) {
            Write-Host 'Todos los servicios se detuvieron.' -ForegroundColor Red
            break
        }

        $waiting = @($services | Where-Object { -not $_.Ready -and -not $_.Exited })
        if ($waiting -and ([DateTime]::Now - $lastPortCheck).TotalSeconds -ge 1.5) {
            $listening = Get-Listeners | ForEach-Object { $_.LocalPort }
            foreach ($svc in $waiting) {
                if ($listening -contains $svc.Port) {
                    $svc.Ready = $true
                    Write-Tagged $svc.Name $svc.Color "listo en $($svc.Url)"
                }
            }
            $lastPortCheck = [DateTime]::Now
        }

        if ($interactive) {
            while ([Console]::KeyAvailable) {
                $key = [Console]::ReadKey($true)
                $isCtrlC = $key.Key -eq 'C' -and ($key.Modifiers -band [ConsoleModifiers]::Control)
                if ($key.Key -eq 'Q' -or $isCtrlC) { $stopRequested = $true }
            }
        }

        Start-Sleep -Milliseconds 100
    }
}
finally {
    Write-Host ''
    Write-Host 'Deteniendo servicios...' -ForegroundColor Yellow
    [DevStack]::Shutdown(15000)
    Show-PendingOutput
    if ($interactive) { [Console]::TreatControlCAsInput = $false }
    [Console]::OutputEncoding = $previousEncoding
    Write-Host 'Todo detenido.' -ForegroundColor Yellow
}
