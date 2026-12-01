<#
.SYNOPSIS
  Starts, stops or restarts the AI Studio server (studio_server.py) in the background on Windows.

.DESCRIPTION
  - estado    : health, PID, who launched it and whether jobs are running (episodes, voice batches, LoRA training,
                video tests, model downloads).
  - iniciar   : launches it hidden through WMI, so its parent process is Windows and not this terminal: closing the
                terminal does not stop the server.
  - detener   : stops only the process listening on -Puerto and its launcher (ComfyUI keeps running). Refuses while
                jobs are running, unless -Forzar.
  - reiniciar : detener + iniciar.
  - correr    : internal use (what the hidden process runs).

  Python: AI_STUDIO_PYTHON (environment or .env), else `python` from PATH.
  API key: AI_STUDIO_API_KEY (environment or .env).
  Server output goes to logs\studio_server_<port>.out.log and .err.log (the previous run is kept as .prev).
  Works with Windows PowerShell 5.1 and PowerShell 7.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\studio_server.ps1 estado
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\studio_server.ps1 reiniciar
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\studio_server.ps1 iniciar -Puerto 8998 -Pruebas -Dist studio_web\dist-test
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\studio_server.ps1 detener -Puerto 8998
#>
param(
    [Parameter(Position = 0)]
    [ValidateSet('estado', 'iniciar', 'detener', 'reiniciar', 'correr')]
    [string]$Accion = 'estado',
    [int]$Puerto = 8999,
    [switch]$Pruebas,       # STUDIO_NO_DAEMONS=1: no ComfyUI watchdog (second instance for testing)
    [string]$Dist = '',     # STUDIO_WEB_DIST: serve another build of the web app
    [switch]$Forzar,        # stop even if jobs are running (they are cut)
    [int]$EsperaSeg = 150
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
$Root = Split-Path -Parent $PSScriptRoot
$EnvFile = Join-Path $Root '.env'
$Server = Join-Path $Root 'studio_server.py'
$LogDir = Join-Path $Root 'logs'
$Base = "http://127.0.0.1:$Puerto"

function Get-EnvValue([string]$Name) {
    $v = [Environment]::GetEnvironmentVariable($Name)
    if ($v) { return $v }
    if (Test-Path $EnvFile) {
        foreach ($l in Get-Content $EnvFile -Encoding UTF8) {
            if ($l -match "^\s*$Name\s*=\s*(.+?)\s*$") { return $Matches[1].Trim('"', "'") }
        }
    }
    return ''
}

function Get-Python {
    $p = Get-EnvValue 'AI_STUDIO_PYTHON'
    if ($p) {
        if (-not [IO.Path]::IsPathRooted($p)) { $p = Join-Path $Root $p }
        return $p
    }
    $cmd = Get-Command python -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd) { return $cmd.Source }
    return ''
}

function Get-ApiKey { return (Get-EnvValue 'AI_STUDIO_API_KEY') }

function Invoke-Api([string]$Path, [int]$Timeout = 5) {
    # Invoke-WebRequest + explicit UTF-8: PowerShell 5.1 reads JSON without charset as Latin-1
    $h = @{}
    $k = Get-ApiKey
    if ($k) { $h['X-API-Key'] = $k }
    $r = Invoke-WebRequest -Uri "$Base$Path" -Headers $h -TimeoutSec $Timeout -UseBasicParsing
    return ([Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray()) | ConvertFrom-Json)
}

function Get-ListenerPid {
    $c = Get-NetTCPConnection -LocalPort $Puerto -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($c) { return [int]$c.OwningProcess }
    return $null
}

function Get-Proc([int]$Id) {
    return Get-CimInstance Win32_Process -Filter "ProcessId=$Id" -ErrorAction SilentlyContinue
}

function Test-IsOurs($p) {
    # Only the server (venv launcher or real interpreter) or the hidden 'correr' of this script.
    # A terminal whose command happened to launch the server does NOT count.
    if (-not $p -or -not $p.CommandLine) { return $false }
    $cl = $p.CommandLine.ToLower()
    $name = "$($p.Name)".ToLower()
    if ($name -like 'python*.exe') { return $cl.Contains('studio_server.py') }
    if ($name -eq 'powershell.exe' -or $name -eq 'pwsh.exe') { return $cl.Contains('studio_server.ps1') -and $cl.Contains(' correr') }
    return $false
}

function Get-ServerChain([int]$ListenerPid) {
    # From the listening process upwards while the parent is still part of the server (venv launcher, 'correr').
    # Never includes the terminal nor the server's children: ComfyUI keeps running.
    $chain = @(Get-Proc $ListenerPid)
    for ($i = 0; $i -lt 4; $i++) {
        $parent = Get-Proc $chain[-1].ParentProcessId
        if (Test-IsOurs $parent) { $chain += $parent } else { break }
    }
    return , $chain
}

function Get-ServerTop([int]$ListenerPid) {
    return (Get-ServerChain $ListenerPid)[-1]
}

function Get-ParentChain([int]$Id) {
    $names = @()
    $p = Get-Proc $Id
    for ($i = 0; $i -lt 6 -and $p; $i++) {
        $p = Get-Proc $p.ParentProcessId
        if ($p) { $names += "$($p.Name)($($p.ProcessId))" }
    }
    return ($names -join ' <- ')
}

function Get-BusyReasons {
    # Running jobs. $null if the server does not answer.
    $why = @()
    try { $j = Invoke-Api '/jobs' 5 } catch { return $null }
    if ($j.running) { $why += "episode production: project '$($j.project_id)', episode $($j.current_episode), stage '$($j.stage)'" }
    try {
        $projs = (Invoke-Api '/api/studio/projects' 10).projects
        foreach ($p in $projs) {
            try {
                $l = Invoke-Api "/api/studio/projects/$($p.id)/lines" 10
                if ($l.job.running) { $why += "voice batch in '$($p.id)': $($l.job.actual)" }
            } catch { }
        }
    } catch {
        $why += "could not check the voice batches (AI_STUDIO_API_KEY missing or wrong in .env)"
    }
    try {
        $t = Invoke-Api '/api/studio/loras/trabajo' 10
        if ($t.running) {
            $paso = if ($t.pasos) { ", step $($t.paso)/$($t.pasos)" } else { '' }
            $why += "LoRA training '$($t.nombre)' in '$($t.proyecto)': $($t.fase)$paso"
        }
    } catch { }
    try {
        $pr = Invoke-Api '/api/studio/pruebas/trabajo' 10
        if ($pr.video) { $why += "video test in '$($pr.video.proyecto)'" }
        foreach ($d in @($pr.descargas)) {
            if ($d) { $why += "model download '$($d.nombre)' to $($d.carpeta)" }
        }
    } catch { }
    return , $why
}

function Show-Estado {
    $lp = Get-ListenerPid
    if (-not $lp) { Write-Output "Port ${Puerto}: no server listening."; return }
    $top = Get-ServerTop $lp
    Write-Output "Port ${Puerto}: PID $lp is listening (server tree from PID $($top.ProcessId), started $($top.CreationDate))"
    Write-Output "Launched from: $(Get-ParentChain $top.ProcessId)"
    try {
        $h = Invoke-RestMethod -Uri "$Base/health" -TimeoutSec 5
        Write-Output "Health: $($h.status) | ComfyUI online: $($h.comfyui_online) | TTS loaded: $($h.tts_loaded)"
    } catch { Write-Output "Health: /health does not answer" }
    $busy = Get-BusyReasons
    if ($null -eq $busy) { Write-Output "Jobs: could not query /jobs" }
    elseif ($busy.Count -eq 0) { Write-Output "Jobs: none running (safe to restart)" }
    else { $busy | ForEach-Object { Write-Output "RUNNING: $_" } }
    Write-Output "Logs: $LogDir\studio_server_$Puerto.out.log / .err.log"
}

function Stop-Studio {
    $lp = Get-ListenerPid
    if (-not $lp) { Write-Output "Port ${Puerto}: no server was running."; return }
    if (-not $Forzar) {
        $busy = Get-BusyReasons
        if ($busy -and $busy.Count -gt 0) {
            $busy | ForEach-Object { Write-Output "RUNNING: $_" }
            throw "Not stopping it: jobs are running. Wait for them to finish or use -Forzar (cuts them)."
        }
    }
    $chain = Get-ServerChain $lp
    $top = $chain[-1]
    Write-Output "Stopping the server on port $Puerto (PID $(($chain | ForEach-Object { $_.ProcessId }) -join ', '); launched from: $(Get-ParentChain $top.ProcessId))"
    foreach ($p in $chain) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
    for ($i = 0; $i -lt 30; $i++) {
        if (-not (Get-ListenerPid)) { Write-Output "Stopped."; return }
        Start-Sleep -Milliseconds 500
    }
    throw "Port $Puerto is still busy after 15 s."
}

function Start-Studio {
    if (Get-ListenerPid) { throw "A server is already listening on port $Puerto (use 'reiniciar' or 'detener')." }
    $py = Get-Python
    if (-not $py -or -not (Test-Path $py)) { throw "Python not found: set AI_STUDIO_PYTHON in .env or put python in PATH." }
    if (-not (Get-ApiKey)) { throw "AI_STUDIO_API_KEY is missing in $EnvFile (the server does not start without it)." }
    $self = $PSCommandPath
    $cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$self`" correr -Puerto $Puerto"
    if ($Pruebas) { $cmd += ' -Pruebas' }
    if ($Dist) { $cmd += " -Dist `"$Dist`"" }
    $si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
    $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
        CommandLine = $cmd; CurrentDirectory = $Root; ProcessStartupInformation = $si
    }
    if ($r.ReturnValue -ne 0) { throw "WMI could not create the process (code $($r.ReturnValue))." }
    Write-Output "Launched (PID $($r.ProcessId), hidden, independent of this terminal). Waiting for /health on port $Puerto..."
    $t0 = Get-Date
    while (((Get-Date) - $t0).TotalSeconds -lt $EsperaSeg) {
        Start-Sleep -Seconds 2
        try {
            $h = Invoke-RestMethod -Uri "$Base/health" -TimeoutSec 3
            if ($h.status -eq 'ok') {
                Write-Output ("Server up in {0:N0} s | ComfyUI online: {1}" -f ((Get-Date) - $t0).TotalSeconds, $h.comfyui_online)
                return
            }
        } catch { }
    }
    $err = Join-Path $LogDir "studio_server_$Puerto.err.log"
    if (Test-Path $err) { Get-Content $err -Tail 30 | ForEach-Object { Write-Output "  $_" } }
    throw "The server did not answer in $EsperaSeg s. See $err"
}

function Invoke-Correr {
    New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
    $out = Join-Path $LogDir "studio_server_$Puerto.out.log"
    $err = Join-Path $LogDir "studio_server_$Puerto.err.log"
    foreach ($f in @($out, $err)) {
        if (Test-Path $f) { Move-Item -Force $f "$f.prev" }
    }
    $env:PYTORCH_CUDA_ALLOC_CONF = 'expandable_segments:True'
    $env:PYTHONUNBUFFERED = '1'
    $env:PYTHONIOENCODING = 'utf-8'
    $env:STUDIO_PORT = "$Puerto"
    if ($Pruebas) { $env:STUDIO_NO_DAEMONS = '1' }
    if ($Dist) { $env:STUDIO_WEB_DIST = $Dist }
    Start-Process -FilePath (Get-Python) -ArgumentList "`"$Server`"" -WorkingDirectory $Root -NoNewWindow -Wait `
        -RedirectStandardOutput $out -RedirectStandardError $err
}

switch ($Accion) {
    'estado' { Show-Estado }
    'iniciar' { Start-Studio }
    'detener' { Stop-Studio }
    'reiniciar' { Stop-Studio; Start-Studio }
    'correr' { Invoke-Correr }
}
