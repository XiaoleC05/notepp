[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$InstallDir,
  [string]$MinGwBin,
  [switch]$Uninstall,
  [switch]$RestoreWindows11Menu,
  [switch]$RemoveDeveloperCertificate,
  [switch]$NoExplorerRestart,
  [string]$MakeAppxPath,
  [string]$SignToolPath,
  [string]$CertificateSubject = 'CN=notepp Local Context Menu'
)

$ErrorActionPreference = 'Stop'
if ($RemoveDeveloperCertificate -and -not $Uninstall) { throw '-RemoveDeveloperCertificate can only be used together with -Uninstall.' }
$packageName = 'notepp.ContextMenu'
$clsid = 'AF500E63-AF74-4243-ADAB-CD02535C60DF'
$classicClsid = '{86ca1aa0-34aa-4e8b-a509-50c905bae2a2}'
$classicKey = "HKCU:\Software\Classes\CLSID\$classicClsid\InprocServer32"
$certFriendlyName = 'note++ context menu local signing'
$verbScopes = @('DesktopBackground', 'Directory\Background')
$repoRoot = Split-Path -Parent $PSScriptRoot
$buildDir = Join-Path $PSScriptRoot 'build'
$pkgDir = Join-Path $PSScriptRoot 'pkg'
$layoutDir = Join-Path $pkgDir 'layout'
$msixPath = Join-Path $pkgDir 'notepp-context-menu.msix'
$cerPath = Join-Path $buildDir 'notepp-context-menu-dev.cer'

function Restart-ExplorerIfNeeded {
  if ($NoExplorerRestart) { return }
  Write-Output 'Restarting Explorer to reload the context-menu registration; open Explorer windows will close.'
  Get-Process -Name explorer -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
  if (-not (Get-Process -Name explorer -ErrorAction SilentlyContinue)) { Start-Process explorer.exe }
  Start-Sleep -Seconds 2
}

function Stop-OwnContextSurrogate {
  # Only the packaged surrogate launched for this CLSID holds the external DLL.
  Get-CimInstance Win32_Process -Filter "Name = 'DllHost.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($clsid, [StringComparison]::OrdinalIgnoreCase) -ge 0 } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 300
}

function Remove-LegacyRegistration {
  foreach ($scope in $verbScopes) {
    $verb = "HKCU:\Software\Classes\$scope\Shell\notepp"
    if (Test-Path -LiteralPath $verb) { Remove-Item -LiteralPath $verb -Recurse -Force }
  }
  $comKey = "HKCU:\Software\Classes\CLSID\{$clsid}"
  if (Test-Path -LiteralPath $comKey) { Remove-Item -LiteralPath $comKey -Recurse -Force }
}

function Remove-ClassicMenuOverride {
  if (Test-Path -LiteralPath $classicKey) {
    Remove-Item -LiteralPath (Split-Path -Parent $classicKey) -Recurse -Force
    return $true
  }
  return $false
}

function Remove-DeveloperCertificate {
  $certs = @(Get-ChildItem 'Cert:\CurrentUser\My' -CodeSigningCert -ErrorAction SilentlyContinue |
    Where-Object { $_.Subject -eq $CertificateSubject -and $_.FriendlyName -eq $certFriendlyName })
  foreach ($item in $certs) {
    Remove-Item -LiteralPath "Cert:\CurrentUser\My\$($item.Thumbprint)" -Force
    foreach ($store in @('CurrentUser\TrustedPeople', 'LocalMachine\TrustedPeople')) {
      if (Get-ChildItem "Cert:\$store" -ErrorAction SilentlyContinue | Where-Object { $_.Thumbprint -eq $item.Thumbprint }) {
        try {
          Remove-Item -LiteralPath "Cert:\$store\$($item.Thumbprint)" -Force -ErrorAction Stop
        } catch {
          Write-Warning "Could not remove the public certificate from $store; run uninstall with -RemoveDeveloperCertificate from an elevated PowerShell to remove machine-wide trust. $($_.Exception.Message)"
        }
      }
    }
    Write-Output "Removed developer certificate private key $($item.Thumbprint)."
  }
  if ($certs.Count -eq 0) { Write-Output 'No note++ developer certificate found to remove.' }
}

function Find-SdkTool([string]$Explicit, [string[]]$Names, [string[]]$Globs, [string]$Label) {
  if ($Explicit) {
    if (-not (Test-Path -LiteralPath $Explicit)) { throw "$Label not found: $Explicit" }
    return (Resolve-Path -LiteralPath $Explicit).Path
  }
  foreach ($name in $Names) {
    $command = Get-Command $name -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
  }
  foreach ($glob in $Globs) {
    $found = Get-ChildItem -Path $glob -File -ErrorAction SilentlyContinue |
      Sort-Object FullName -Descending | Select-Object -First 1
    if ($found) { return $found.FullName }
  }
  throw "$Label was not found. Pass its full path or run from a shell with the Windows SDK Build Tools installed."
}

function Save-SquarePng([string]$Source, [string]$Destination, [int]$Size) {
  $image = [System.Drawing.Image]::FromFile($Source)
  try {
    $bitmap = New-Object System.Drawing.Bitmap $Size, $Size
    try {
      $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
      try {
        $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $graphics.DrawImage($image, 0, 0, $Size, $Size)
      } finally {
        $graphics.Dispose()
      }
      $bitmap.Save($Destination, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
      $bitmap.Dispose()
    }
  } finally {
    $image.Dispose()
  }
}

if ($Uninstall) {
  if (-not (Test-Path -LiteralPath $InstallDir -PathType Container)) { throw "InstallDir not found: $InstallDir" }
  $InstallDir = (Resolve-Path -LiteralPath $InstallDir).Path.TrimEnd('\')
  $scriptRoot = (Resolve-Path -LiteralPath $PSScriptRoot).Path.TrimEnd('\')
  foreach ($protectedRoot in @($scriptRoot, $repoRoot.TrimEnd('\'))) {
    if ([string]::Equals($InstallDir, $protectedRoot, [StringComparison]::OrdinalIgnoreCase) -or
        $protectedRoot.StartsWith("$InstallDir\", [StringComparison]::OrdinalIgnoreCase)) {
      throw "Refusing to uninstall from $InstallDir because it is or contains the note++ source tree."
    }
  }
  $recordedRoot = $null
  if (Test-Path -LiteralPath 'HKCU:\Software\notepp') {
    $recorded = (Get-ItemProperty -LiteralPath 'HKCU:\Software\notepp' -Name InstallDir -ErrorAction SilentlyContinue).InstallDir
    if ($recorded -and (Test-Path -LiteralPath $recorded -PathType Container)) {
      $recordedRoot = (Resolve-Path -LiteralPath $recorded).Path.TrimEnd('\')
    }
  }
  $hasExe = Test-Path -LiteralPath (Join-Path $InstallDir 'notepp.exe') -PathType Leaf
  $isRecorded = $recordedRoot -and [string]::Equals($InstallDir, $recordedRoot, [StringComparison]::OrdinalIgnoreCase)
  if (-not $hasExe -and -not $isRecorded) { throw "Refusing to uninstall from $InstallDir because it has no notepp.exe and is not HKCU:\Software\notepp\InstallDir." }
  Stop-OwnContextSurrogate
  $packages = @(Get-AppxPackage -Name $packageName -ErrorAction SilentlyContinue)
  foreach ($package in $packages) {
    Remove-AppxPackage -Package $package.PackageFullName -ErrorAction Stop
    Write-Output "Removed package $($package.PackageFullName)."
  }
  Remove-LegacyRegistration
  if (Test-Path -LiteralPath 'HKCU:\Software\notepp') { Remove-Item -LiteralPath 'HKCU:\Software\notepp' -Recurse -Force }
  $legacyContextDir = Join-Path $InstallDir 'context-menu'
  if ((Test-Path -LiteralPath (Join-Path $legacyContextDir 'NotePPContextMenu.dll') -PathType Leaf) -or
      (Test-Path -LiteralPath (Join-Path $legacyContextDir 'notepp-menu.ico') -PathType Leaf)) {
    Remove-Item -LiteralPath $legacyContextDir -Recurse -Force
  }
  foreach ($runtimeFile in @((Join-Path $InstallDir 'NotePPContextMenu.dll'), (Join-Path $InstallDir 'notepp-menu.ico'))) {
    if (Test-Path -LiteralPath $runtimeFile -PathType Leaf) { Remove-Item -LiteralPath $runtimeFile -Force }
  }
  if ($RestoreWindows11Menu) { [void](Remove-ClassicMenuOverride) }
  if ($RemoveDeveloperCertificate) { Remove-DeveloperCertificate }
  Restart-ExplorerIfNeeded
  Write-Output 'note++ context-menu command removed.'
  exit 0
}

if (-not (Test-Path -LiteralPath $InstallDir)) { throw "InstallDir not found: $InstallDir" }
$InstallDir = (Resolve-Path -LiteralPath $InstallDir).Path.TrimEnd('\')
$exe = Join-Path $InstallDir 'notepp.exe'
if (-not (Test-Path -LiteralPath $exe)) { throw "notepp.exe not found in InstallDir: $InstallDir" }

if ($env:OS -ne 'Windows_NT') { throw 'The Windows 11 context menu can only be built and installed on Windows.' }
$osBuild = [Environment]::OSVersion.Version.Build
if ($osBuild -lt 22621) { throw "Windows 11 22H2 (build 22621) or newer is required; found build $osBuild." }

if ($MinGwBin) {
  $gppCandidate = Join-Path $MinGwBin 'g++.exe'
  if (-not (Test-Path -LiteralPath $gppCandidate)) { throw "64-bit MinGW-w64 g++.exe not found in MinGwBin: $MinGwBin" }
  $env:PATH = "$MinGwBin;$env:PATH"
}
$gpp = Get-Command 'g++.exe' -ErrorAction SilentlyContinue
if (-not $gpp) { throw '64-bit MinGW-w64 g++.exe was not found. Pass -MinGwBin <path to bin> or add it to PATH.' }

$makeAppx = Find-SdkTool -Explicit $MakeAppxPath -Names @('makeappx.exe') -Label 'MakeAppx.exe (Windows SDK Build Tools)' -Globs @(
  'C:\Program Files (x86)\Windows Kits\10\bin\*\x64\makeappx.exe',
  'C:\Program Files (x86)\Microsoft Visual Studio\NuGetPackages\microsoft.windows.sdk.buildtools\*\bin\*\x64\makeappx.exe',
  (Join-Path $env:USERPROFILE '.nuget\packages\microsoft.windows.sdk.buildtools\*\bin\*\x64\makeappx.exe')
)
$signTool = Find-SdkTool -Explicit $SignToolPath -Names @('signtool.exe') -Label 'SignTool.exe (Windows SDK Build Tools)' -Globs @(
  'C:\Program Files (x86)\Windows Kits\10\bin\*\x64\signtool.exe',
  'C:\Program Files (x86)\Microsoft Visual Studio\NuGetPackages\microsoft.windows.sdk.buildtools\*\bin\*\x64\signtool.exe',
  (Join-Path $env:USERPROFILE '.nuget\packages\microsoft.windows.sdk.buildtools\*\bin\*\x64\signtool.exe')
)

New-Item -ItemType Directory -Force -Path $buildDir | Out-Null
$cert = Get-ChildItem 'Cert:\CurrentUser\My' -CodeSigningCert -ErrorAction SilentlyContinue |
  Where-Object { $_.Subject -eq $CertificateSubject -and $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) } |
  Sort-Object @{ Expression = { $_.FriendlyName -eq $certFriendlyName }; Descending = $true }, NotAfter -Descending |
  Select-Object -First 1
if (-not $cert) {
  $cert = New-SelfSignedCertificate `
    -Type CodeSigningCert `
    -Subject $CertificateSubject `
    -FriendlyName $certFriendlyName `
    -CertStoreLocation 'Cert:\CurrentUser\My' `
    -KeyAlgorithm RSA `
    -KeyLength 2048 `
    -HashAlgorithm SHA256 `
    -KeyExportPolicy Exportable `
    -NotAfter (Get-Date).AddYears(3)
  Write-Output "Created local development code-signing certificate $($cert.Thumbprint)."
}
Export-Certificate -Cert $cert -FilePath $cerPath -Force | Out-Null
$machineTrusted = @(Get-ChildItem 'Cert:\LocalMachine\TrustedPeople' -ErrorAction SilentlyContinue |
  Where-Object { $_.Thumbprint -eq $cert.Thumbprint })
if ($machineTrusted.Count -eq 0) {
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if ($isAdmin) {
    Import-Certificate -FilePath $cerPath -CertStoreLocation 'Cert:\LocalMachine\TrustedPeople' | Out-Null
    Write-Output 'Trusted the public certificate in LocalMachine\TrustedPeople.'
  } else {
    throw "The package signing certificate is not trusted machine-wide yet. Import the public certificate once from an elevated PowerShell:`n  Import-Certificate -FilePath '$cerPath' -CertStoreLocation 'Cert:\LocalMachine\TrustedPeople'`nThen rerun this script; package installation itself stays per-user and needs no elevation."
  }
}

$templatePublisher = [System.Security.SecurityElement]::Escape($cert.Subject)
$dllManifestTemplate = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'NotePPContextMenu.manifest') -Raw -Encoding UTF8
if (-not $dllManifestTemplate.Contains('__PUBLISHER__')) { throw 'NotePPContextMenu.manifest is missing the publisher placeholder.' }
$dllManifestPath = Join-Path $buildDir 'NotePPContextMenu.manifest'
[IO.File]::WriteAllText($dllManifestPath, $dllManifestTemplate.Replace('__PUBLISHER__', $templatePublisher), [Text.UTF8Encoding]::new($false))
$resourceRc = Join-Path $buildDir 'NotePPContextMenu.res.rc'
[IO.File]::WriteAllText($resourceRc, "1 24 `"NotePPContextMenu.manifest`"`n", [Text.Encoding]::ASCII)
$resourceObj = Join-Path $buildDir 'NotePPContextMenu.res.o'
$windresPath = Join-Path (Split-Path -Parent $gpp.Source) 'windres.exe'
if (-not (Test-Path -LiteralPath $windresPath)) { throw 'windres.exe was not found next to g++.exe.' }
Push-Location -LiteralPath $buildDir
try {
  # MinGW windres needs a temp file for the preprocessor output on Windows.
  & $windresPath --use-temp-file -i $resourceRc -O coff -o $resourceObj
  if ($LASTEXITCODE -ne 0) { throw 'Embedding the package identity manifest failed.' }
} finally {
  Pop-Location
}
$source = Join-Path $PSScriptRoot 'NotePPContextMenu.cpp'
$builtDll = Join-Path $buildDir 'NotePPContextMenu.dll'
# Rebuild every time: the embedded publisher must match the certificate in use.
& $gpp.Source -std=c++17 -O2 -shared -static -static-libgcc -static-libstdc++ -DUNICODE -D_UNICODE -D_WIN32_WINNT=0x0A00 -o $builtDll $source $resourceObj -lole32 -luuid -lshlwapi -lshell32 -luser32 -ladvapi32
if ($LASTEXITCODE -ne 0) { throw 'Compiling NotePPContextMenu.dll failed.' }

# The packaged COM loader resolves Class Path against the sparse package's
# external location, so the DLL and its icon must also live beside notepp.exe.
Stop-OwnContextSurrogate
Copy-Item -LiteralPath $builtDll -Destination (Join-Path $InstallDir 'NotePPContextMenu.dll') -Force
Copy-Item -LiteralPath (Join-Path $repoRoot 'resources\icon.ico') -Destination (Join-Path $InstallDir 'notepp-menu.ico') -Force

if (Test-Path -LiteralPath $layoutDir) { Remove-Item -LiteralPath $layoutDir -Recurse -Force }
$assetsDir = Join-Path $layoutDir 'Assets'
New-Item -ItemType Directory -Force -Path $assetsDir | Out-Null
$templatePath = Join-Path $PSScriptRoot 'AppxManifest.template.xml'
$template = Get-Content -LiteralPath $templatePath -Raw -Encoding UTF8
if (-not $template.Contains('__PUBLISHER__')) { throw 'AppxManifest.template.xml is missing the publisher placeholder.' }
$publisher = [System.Security.SecurityElement]::Escape($cert.Subject)
$manifest = $template.Replace('__PUBLISHER__', $publisher)
[IO.File]::WriteAllText((Join-Path $layoutDir 'AppxManifest.xml'), $manifest, [Text.UTF8Encoding]::new($false))

Copy-Item -LiteralPath $builtDll -Destination (Join-Path $layoutDir 'NotePPContextMenu.dll') -Force
Copy-Item -LiteralPath (Join-Path $repoRoot 'resources\icon.ico') -Destination (Join-Path $layoutDir 'notepp-menu.ico') -Force
Add-Type -AssemblyName System.Drawing
$iconSource = Join-Path $repoRoot 'resources\icon.png'
Save-SquarePng -Source $iconSource -Destination (Join-Path $assetsDir 'Square150x150Logo.png') -Size 150
Save-SquarePng -Source $iconSource -Destination (Join-Path $assetsDir 'Square44x44Logo.png') -Size 44

New-Item -ItemType Directory -Force -Path $pkgDir | Out-Null
& $makeAppx pack /o /d $layoutDir /nv /p $msixPath
if ($LASTEXITCODE -ne 0) { throw 'MakeAppx failed to build the sparse package.' }
& $signTool sign /fd SHA256 /sha1 $cert.Thumbprint /d 'note++ context menu' $msixPath
if ($LASTEXITCODE -ne 0) { throw 'SignTool failed to sign the sparse package.' }

$existing = @(Get-AppxPackage -Name $packageName -ErrorAction SilentlyContinue)
foreach ($package in $existing) {
  Remove-AppxPackage -Package $package.PackageFullName -ErrorAction Stop
}
Add-AppxPackage -Path $msixPath -ExternalLocation $InstallDir -ErrorAction Stop
$installed = @(Get-AppxPackage -Name $packageName -ErrorAction SilentlyContinue |
  Where-Object { $_.Status -eq 'Ok' }) | Select-Object -First 1
if (-not $installed) { throw 'The sparse package was not registered in the current user account.' }

New-Item -Path 'HKCU:\Software\notepp' -Force | Out-Null
Set-ItemProperty -Path 'HKCU:\Software\notepp' -Name InstallDir -Value $InstallDir -Type String
Remove-LegacyRegistration
$restored = $false
if ($RestoreWindows11Menu) { $restored = Remove-ClassicMenuOverride }
Restart-ExplorerIfNeeded

Write-Output "Installed package: $($installed.PackageFullName)"
Write-Output "External location: $InstallDir"
Write-Output "Signing certificate: $($cert.Subject) [$($cert.Thumbprint)]"
Write-Output "MSIX: $msixPath"
Write-Output "Restored Windows 11 menu: $restored"
exit 0
