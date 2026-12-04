$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$sourceDirectory = Join-Path $PSScriptRoot 'src'
$distDirectory = Join-Path $root 'dist'
$frameworkDirectory = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$compiler = Join-Path $frameworkDirectory 'csc.exe'
$output = Join-Path $distDirectory 'MangaNotice.exe'

if (-not (Test-Path -LiteralPath $compiler)) {
    throw ".NET Framework C# compiler was not found: $compiler"
}

New-Item -ItemType Directory -Path $distDirectory -Force | Out-Null
$sources = Get-ChildItem -LiteralPath $sourceDirectory -Filter '*.cs' | Sort-Object Name | ForEach-Object { $_.FullName }
if ($sources.Count -eq 0) {
    throw 'No C# source files were found.'
}

$arguments = @(
    '/nologo',
    '/target:winexe',
    '/platform:x64',
    '/optimize+',
    '/codepage:65001',
    '/main:MangaNotice.Program',
    ('/out:' + $output),
    ('/reference:' + (Join-Path $frameworkDirectory 'System.dll')),
    ('/reference:' + (Join-Path $frameworkDirectory 'System.Core.dll')),
    ('/reference:' + (Join-Path $frameworkDirectory 'System.Drawing.dll')),
    ('/reference:' + (Join-Path $frameworkDirectory 'System.Windows.Forms.dll')),
    ('/reference:' + (Join-Path $frameworkDirectory 'System.Numerics.dll')),
    ('/reference:' + (Join-Path $frameworkDirectory 'System.Net.Http.dll')),
    ('/reference:' + (Join-Path $frameworkDirectory 'System.Web.Extensions.dll'))
) + $sources

& $compiler $arguments
if ($LASTEXITCODE -ne 0) {
    throw "Build failed with exit code $LASTEXITCODE."
}

$targetConfig = Join-Path $distDirectory 'config.json'
if (-not (Test-Path -LiteralPath $targetConfig)) {
    Copy-Item -LiteralPath (Join-Path $root 'config.example.json') -Destination $targetConfig
}

Write-Host "Built: $output"
Write-Host "Config: $targetConfig"
