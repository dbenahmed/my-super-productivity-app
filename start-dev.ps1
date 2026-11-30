$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

function Test-PortOpen {
    param([string]$HostName = '127.0.0.1', [int]$Port = 4200)
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $async = $client.BeginConnect($HostName, $Port, $null, $null)
        $ok = $async.AsyncWaitHandle.WaitOne(300)
        if ($ok -and $client.Connected) {
            $client.EndConnect($async)
            return $true
        }
        return $false
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

$serverProc = $null

try {
    if (Test-PortOpen -Port 4200) {
        Write-Host 'Dev server already running on http://localhost:4200.'
    } else {
        Write-Host 'Starting Angular dev server (npm run startFrontend)...'
        $serverProc = Start-Process `
            -FilePath 'cmd.exe' `
            -ArgumentList '/c', 'npm run startFrontend' `
            -WorkingDirectory $PSScriptRoot `
            -PassThru
    }

    Write-Host 'Building Electron main/preload...'
    & npm run electron:build
    if ($LASTEXITCODE -ne 0) {
        throw "electron:build failed with exit code $LASTEXITCODE"
    }

    if (-not (Test-PortOpen -Port 4200)) {
        Write-Host 'Waiting for http://localhost:4200...'
        $deadline = (Get-Date).AddSeconds(120)
        while (-not (Test-PortOpen -Port 4200)) {
            if ($serverProc -and $serverProc.HasExited) {
                throw "Dev server exited unexpectedly (exit code $($serverProc.ExitCode))."
            }
            if ((Get-Date) -gt $deadline) {
                throw 'Timed out waiting for http://localhost:4200.'
            }
            Start-Sleep -Milliseconds 500
        }
    }

    Write-Host 'Launching Electron in DEV mode...'
    $env:NODE_ENV = 'DEV'
    & "$PSScriptRoot\node_modules\.bin\electron.cmd" .
} finally {
    if ($serverProc -and -not $serverProc.HasExited) {
        Write-Host 'Stopping Angular dev server...'
        & taskkill /PID $serverProc.Id /T /F | Out-Null
    }
}
