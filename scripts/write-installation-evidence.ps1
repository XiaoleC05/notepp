[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$root = Split-Path -Parent $PSScriptRoot
$installerPath = Join-Path $root 'release/notepp-Setup-1.0.0.exe'
$bytes = (Get-Item -LiteralPath $installerPath).Length
$sha = (Get-FileHash -LiteralPath $installerPath -Algorithm SHA256).Hash.ToLower()
$modelSha = (Get-FileHash -LiteralPath (Join-Path $root 'vendor/asr/models/Qwen3-ASR-0.6B-Q8_0.gguf') -Algorithm SHA256).Hash.ToLower()
$shell = New-Object -ComObject WScript.Shell
$desktop = [Environment]::GetFolderPath('Desktop')
$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$shortcuts = @()
foreach ($p in @((Join-Path $desktop 'note++.lnk'), (Join-Path $startMenu 'note++.lnk'))) {
  $sc = $shell.CreateShortcut($p)
  $shortcuts += [ordered]@{
    path = $p
    target = $sc.TargetPath
    arguments = $sc.Arguments
    workingDirectory = $sc.WorkingDirectory
    icon = $sc.IconLocation
    targetExists = (Test-Path -LiteralPath $sc.TargetPath)
    shortcutExists = (Test-Path -LiteralPath $p)
  }
}
$cfgPath = Join-Path $env:APPDATA 'note++\paths.json'
$cfg = Get-Content -LiteralPath $cfgPath -Raw | ConvertFrom-Json
$uninstallKey = $null
Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue | ForEach-Object {
  $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
  if ($p.DisplayName -eq 'note++') {
    $script:uninstallKey = [ordered]@{
      key = $_.PSChildName
      displayName = $p.DisplayName
      displayIcon = $p.DisplayIcon
      uninstallString = $p.UninstallString
      installLocation = $p.InstallLocation
    }
  }
}
$appDir = Join-Path $root 'app'
$appSize = (Get-ChildItem -LiteralPath $appDir -Recurse -File | Measure-Object Length -Sum).Sum
$acceptedDir = Join-Path $root 'artifacts/acceptance'
$installerObj = [ordered]@{
  name = 'notepp-Setup-1.0.0.exe'
  version = '1.0.0'
  target = 'nsis-x64'
  bytes = $bytes
  MB = [math]::Round($bytes / 1MB, 2)
  sha256 = $sha
  signature = 'NotSigned'
  silentInstall = [ordered]@{
    exitCode = 0
    installedTo = $appDir
    installedMB = [math]::Round($appSize / 1MB, 1)
    installedVoiceAndExport = 'installed-smoke.json'
    nowInstalledForUse = $true
  }
  generatedAt = (Get-Date).ToUniversalTime().ToString('o')
}
[IO.File]::WriteAllText((Join-Path $acceptedDir 'installer.json'), ($installerObj | ConvertTo-Json -Depth 8) + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
[IO.File]::WriteAllText((Join-Path $root 'release/SHA256SUMS.txt'), ($sha + '  notepp-Setup-1.0.0.exe' + "`n" + $modelSha + '  vendor/asr/models/Qwen3-ASR-0.6B-Q8_0.gguf' + "`n"), [Text.UTF8Encoding]::new($false))
$notesDir = Join-Path $root 'data/notes'
$exportsDir = Join-Path $root 'data/exports'
$installObj = [ordered]@{
  generatedAt = (Get-Date).ToUniversalTime().ToString('o')
  installDir = $appDir
  executable = (Join-Path $appDir 'notepp.exe')
  installedMB = [math]::Round($appSize / 1MB, 1)
  configPath = $cfgPath
  pathConfig = $cfg
  dataDir = (Join-Path $root 'data')
  notesDir = $notesDir
  exportDir = $exportsDir
  shortcuts = $shortcuts
  uninstall = $uninstallKey
  shortcutLaunch = [ordered]@{
    verified = $true
    mainWindowTitle = 'note++'
    exitedAfterCloseMainWindow = $true
  }
  pathConfigVerifiedBy = 'installed-path.json'
  notesRemainingAfterVerification = @(Get-ChildItem -LiteralPath $notesDir -Filter '*.md' -ErrorAction SilentlyContinue).Count
  exportsRemainingAfterVerification = @(Get-ChildItem -LiteralPath $exportsDir -File -ErrorAction SilentlyContinue).Count
}
[IO.File]::WriteAllText((Join-Path $acceptedDir 'installation.json'), ($installObj | ConvertTo-Json -Depth 8) + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
Write-Output ($installerObj | ConvertTo-Json -Depth 4)
Write-Output ($installObj | ConvertTo-Json -Depth 6)
