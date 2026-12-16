[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$InstallDir,
  [string]$MinGwBin,
  [switch]$ClassicMenu,
  [switch]$Uninstall,
  [switch]$RestoreWindows11Menu,
  [switch]$NoExplorerRestart
)

$ErrorActionPreference = 'Stop'
$clsid = '{AF500E63-AF74-4243-ADAB-CD02535C60DF}'
$classicClsid = '{86ca1aa0-34aa-4e8b-a509-50c905bae2a2}'
$classicKey = "HKCU:\Software\Classes\CLSID\$classicClsid\InprocServer32"
$comKey = "HKCU:\Software\Classes\CLSID\$clsid"
$verbScopes = @('DesktopBackground', 'Directory\Background')
$repoRoot = Split-Path -Parent $PSScriptRoot

function Restart-ExplorerIfNeeded {
  if ($NoExplorerRestart) { return }
  Get-Process -Name explorer -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
  if (-not (Get-Process -Name explorer -ErrorAction SilentlyContinue)) { Start-Process explorer.exe }
  Start-Sleep -Seconds 2
}

function Set-DefaultValue([string]$Path, [string]$Value) {
  if (-not (Test-Path -LiteralPath $Path)) { New-Item -Path $Path -Force | Out-Null }
  Set-Item -LiteralPath $Path -Value $Value
}

if ($Uninstall) {
  foreach ($scope in $verbScopes) {
    $verb = "HKCU:\Software\Classes\$scope\Shell\notepp"
    if (Test-Path -LiteralPath $verb) { Remove-Item -LiteralPath $verb -Recurse -Force }
  }
  if (Test-Path -LiteralPath $comKey) { Remove-Item -LiteralPath $comKey -Recurse -Force }
  if (Test-Path -LiteralPath 'HKCU:\Software\notepp') { Remove-Item -LiteralPath 'HKCU:\Software\notepp' -Recurse -Force }
  $contextDir = Join-Path $InstallDir 'context-menu'
  if (Test-Path -LiteralPath $contextDir) { Remove-Item -LiteralPath $contextDir -Recurse -Force }
  if ($RestoreWindows11Menu -and (Test-Path -LiteralPath $classicKey)) {
    Remove-Item -LiteralPath (Split-Path -Parent $classicKey) -Recurse -Force -ErrorAction SilentlyContinue
  }
  Restart-ExplorerIfNeeded
  Write-Output 'note++ desktop context-menu command removed.'
  exit 0
}

if (-not (Test-Path -LiteralPath $InstallDir)) { throw "InstallDir not found: $InstallDir" }
$InstallDir = (Resolve-Path -LiteralPath $InstallDir).Path.TrimEnd('\')
$exe = Join-Path $InstallDir 'notepp.exe'
if (-not (Test-Path -LiteralPath $exe)) { throw "notepp.exe not found in InstallDir: $InstallDir" }

if ($MinGwBin) { $env:PATH = "$MinGwBin;$env:PATH" }
$gpp = Get-Command 'g++.exe' -ErrorAction SilentlyContinue
if (-not $gpp) { throw '64-bit MinGW-w64 g++.exe was not found. Pass -MinGwBin <path to bin> or add it to PATH.' }

$source = Join-Path $PSScriptRoot 'NotePPContextMenu.cpp'
$buildDir = Join-Path $PSScriptRoot 'build'
New-Item -ItemType Directory -Force -Path $buildDir | Out-Null
$builtDll = Join-Path $buildDir 'NotePPContextMenu.dll'
$needBuild = -not (Test-Path -LiteralPath $builtDll) -or ((Get-Item -LiteralPath $source).LastWriteTimeUtc -gt (Get-Item -LiteralPath $builtDll).LastWriteTimeUtc)
if ($needBuild) {
  & $gpp.Source -std=c++17 -O2 -shared -static -static-libgcc -static-libstdc++ -DUNICODE -D_UNICODE -D_WIN32_WINNT=0x0A00 -o $builtDll $source -lole32 -luuid -lshlwapi -lshell32 -luser32 -ladvapi32
  if ($LASTEXITCODE -ne 0) { throw 'Compiling NotePPContextMenu.dll failed.' }
}

$contextDir = Join-Path $InstallDir 'context-menu'
New-Item -ItemType Directory -Force -Path $contextDir | Out-Null
$installedDll = Join-Path $contextDir 'NotePPContextMenu.dll'
$installedIcon = Join-Path $contextDir 'notepp-menu.ico'
Copy-Item -LiteralPath $builtDll -Destination $installedDll -Force
Copy-Item -LiteralPath (Join-Path $repoRoot 'resources\icon.ico') -Destination $installedIcon -Force

New-Item -Path 'HKCU:\Software\notepp' -Force | Out-Null
Set-ItemProperty -Path 'HKCU:\Software\notepp' -Name InstallDir -Value $InstallDir -Type String

New-Item -Path $comKey -Force | Out-Null
Set-Item -LiteralPath $comKey -Value 'note++ context menu command'
$inprocKey = "$comKey\InprocServer32"
New-Item -Path $inprocKey -Force | Out-Null
Set-Item -LiteralPath $inprocKey -Value $installedDll
Set-ItemProperty -Path $inprocKey -Name ThreadingModel -Value 'Apartment'

foreach ($scope in $verbScopes) {
  $verb = "HKCU:\Software\Classes\$scope\Shell\notepp"
  New-Item -Path "$verb\command" -Force | Out-Null
  Set-Item -LiteralPath $verb -Value '打开 note++'
  Set-ItemProperty -Path $verb -Name MUIVerb -Value '打开 note++'
  Set-ItemProperty -Path $verb -Name Icon -Value $installedIcon
  Set-Item -LiteralPath "$verb\command" -Value ('"' + $exe + '"')
  Set-ItemProperty -Path "$verb\command" -Name ExplorerCommandHandler -Value $clsid
}

if ($ClassicMenu) {
  New-Item -Path $classicKey -Force | Out-Null
  Set-Item -LiteralPath $classicKey -Value ''
}

Restart-ExplorerIfNeeded

Write-Output ('Installed context-menu command into ' + $InstallDir)
Write-Output ('COM DLL: ' + $installedDll)
Write-Output ('Classic menu: ' + [bool]$ClassicMenu)
