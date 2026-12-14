$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $compiler)) { $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
$out = Join-Path $PSScriptRoot 'build'
New-Item -ItemType Directory -Force $out | Out-Null
$source = Join-Path $PSScriptRoot 'CanaryOutlook.cs'
$tests = Join-Path $PSScriptRoot 'Tests.cs'
$refs = @('/r:System.Net.Http.dll', '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll')
& $compiler /nologo /target:exe /main:Tests "/out:$out\Tests.exe" @refs $source $tests
if ($LASTEXITCODE -ne 0) { throw 'Helper test compilation failed' }
& "$out\Tests.exe"
if ($LASTEXITCODE -ne 0) { throw 'Helper tests failed' }
& $compiler /nologo /target:winexe /main:CanaryOutlook.Program "/out:$out\CanaryOutlook.exe" @refs $source
if ($LASTEXITCODE -ne 0) { throw 'Helper compilation failed' }
Copy-Item (Join-Path $PSScriptRoot 'README.md') $out
Compress-Archive -Force -Path "$out\CanaryOutlook.exe", "$out\README.md" -DestinationPath "$out\CanaryClassicOutlook.zip"
Get-FileHash "$out\CanaryClassicOutlook.zip" -Algorithm SHA256
