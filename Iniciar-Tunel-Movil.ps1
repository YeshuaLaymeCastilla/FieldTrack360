param([switch]$ClavesFaciles)

$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
    $webPolicy = Join-Path $env:TEMP 'fieldtrack-ngrok.json'
    if (!(Test-Path -LiteralPath $webPolicy)) { throw 'No aparece la política protegida de ngrok del acceso web.' }
    $mobilePolicy = Join-Path $env:LOCALAPPDATA 'FieldTrack360/mobile/ngrok-policy.json'
    $prepare = Join-Path $PSScriptRoot 'demo/Preparar-Acceso-Movil.py'
    $venvPython = Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
    $python = if (Test-Path -LiteralPath $venvPython) { $venvPython } else { 'python' }
    Write-Host 'Accesos para FieldTrack GPS. Cada línea muestra usuario / contraseña.'
    if ($ClavesFaciles) {
        $pin = Read-Host 'Elige un PIN privado de seis dígitos para la demo' -AsSecureString
        $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($pin)
        try { $env:FIELDTRACK_DEMO_MOBILE_PIN = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
        finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
    }
    try {
        & $python $prepare $webPolicy $mobilePolicy
        if ($LASTEXITCODE -ne 0) { throw 'No se pudo preparar el acceso móvil.' }
    } finally {
        Remove-Item Env:FIELDTRACK_DEMO_MOBILE_PIN -ErrorAction SilentlyContinue
    }
    & ngrok http 8000 --url 'https://errand-broker-unviable.ngrok-free.dev' --traffic-policy-file $mobilePolicy
    if ($LASTEXITCODE -ne 0) { throw "ngrok terminó con código $LASTEXITCODE." }
} finally {
    Pop-Location
}
