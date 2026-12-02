param(
    [ValidateRange(1024,65535)][int]$Port = 8000,
    [string]$Bind = '127.0.0.1',
    [string]$Certificate,
    [string]$PrivateKey
)
$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
    if ([bool]$Certificate -ne [bool]$PrivateKey) { throw 'Indica el certificado y su clave privada juntos.' }
    if ($Bind -ne '127.0.0.1' -and !$Certificate) { throw 'El acceso por red requiere un certificado HTTPS.' }
    $python = if (Test-Path -LiteralPath '.venv/Scripts/python.exe') { '.venv/Scripts/python.exe' } else { 'python' }
    $uvicornArgs = @('app.main:app','--app-dir','backend','--host',$Bind,'--port',$Port)
    if ($Certificate) {
        $uvicornArgs += @('--ssl-certfile',(Resolve-Path -LiteralPath $Certificate).Path,
                          '--ssl-keyfile',(Resolve-Path -LiteralPath $PrivateKey).Path)
    }
    & $python -m uvicorn @uvicornArgs
    if ($LASTEXITCODE -ne 0) { throw "FieldTrack 360 terminó con código $LASTEXITCODE." }
} finally {
    Pop-Location
}
