# Windows 11 右键菜单入口

这个目录把 **打开 note++** 放进 Windows 11 新版右键主菜单的第一层：桌面空白处和文件夹空白处都直接显示带图标的条目，不走“显示更多选项”，也不再修改经典完整右键菜单。

## 文件

- `NotePPContextMenu.cpp`：64 位原生 COM DLL，实现 `IExplorerCommand` 与 `IClassFactory`，导出 `DllGetClassObject` / `DllCanUnloadNow`。`GetTitle` 返回“打开 note++”，`Invoke` 从 `HKCU\Software\notepp\InstallDir`（回退 `HKLM`、再回退可执行文件相对路径）找到 `notepp.exe` 并用 `ShellExecuteW` 启动；已有实例由 note++ 的单实例机制唤出。
- `AppxManifest.template.xml`：稀疏 MSIX 清单模板，`__PUBLISHER__` 由签名证书 Subject 替换。
- `NotePPContextMenu.manifest`：嵌入 DLL 的 `msix` 包身份清单模板，`publisher` 同样由证书 Subject 替换，`packageName="notepp.ContextMenu"`，`applicationId="NotePPContext"`。
- `install.ps1`：编译、打包、签名、注册与卸载脚本。

## 工作原理与维护要点

- 未打包的 note++ 通过**稀疏 MSIX** 获得包身份：`uap10:AllowExternalContent=true`、`uap10:RuntimeBehavior="win32App"`、`uap10:TrustLevel="mediumIL"`，包名 `notepp.ContextMenu`，应用 ID `NotePPContext`，进程架构 `x64`。
- 包清单用 `com:SurrogateServer` 注册 STA DLL，并通过 `desktop4:FileExplorerContextMenus` 下的**单个** `desktop5:ItemType Type="Directory\Background"` 和 `desktop5:Verb Id="OpenNotePP"` 指向 CLSID `AF500E63-AF74-4243-ADAB-CD02535C60DF`。
- **桌面与文件夹只注册一次。** 在实测的 Windows 11 26H2（build 26300.10251）上，`Directory\Background` 同时覆盖桌面空白处与文件夹空白处。额外声明 `desktop10:ItemType Type="DesktopBackground"` 会让桌面出现两条命令，Windows 会把它们收进一个以应用显示名命名的二级菜单；这不符合“第一层直接出现”。清单模板中的注释是防止回归的提示。
- **DLL 与图标必须同时放到稀疏包的外部安装目录。** 打包 COM 加载器按外部包根解析 `com:Class/@Path`，只在 `WindowsApps` 的包副本里放 DLL 时，包状态和注册都正常，但资源管理器会静默跳过该命令。脚本因此把 `NotePPContextMenu.dll` 与 `notepp-menu.ico` 复制到 `$InstallDir`，与 `notepp.exe` 同目录；图标查找的是 DLL 所在目录的 `notepp-menu.ico`。卸载会删除这两个文件。
- DLL 内嵌 `RT_MANIFEST` 包身份清单，安装时用当前证书 Subject 重新生成；每次安装都会用 `windres.exe --use-temp-file` 与 `g++.exe` 重新编译，避免旧 DLL 或旧发布者身份残留。DLL 只链接系统 DLL，不依赖 .NET、Python 或 VC 运行库。
- 每次安装先移除同名旧包，再 `Add-AppxPackage -Path <msix> -ExternalLocation $InstallDir`。若上一次右键菜单启动的打包 `DllHost.exe` 仍占用外部 DLL，脚本只结束命令行含本 CLSID 的那个代理进程，不影响其他 COM 服务器。

## 安装前提

- Windows 11 22H2（build 22621）或更新的 x64；本实现仅在 Windows 11 26H2（26300.10251）上真实验收。
- 已安装的 note++ 目录，含 `notepp.exe`（本机为 `D:\05_Code\note++\app`）。
- PowerShell 7。
- 64 位 MinGW-w64：`g++.exe` 和同目录的 `windres.exe`。
- Windows SDK Build Tools：`makeappx.exe` 与 `signtool.exe`。默认从 PATH、Windows Kits 目录或 `microsoft.windows.sdk.buildtools` NuGet 包中查找，也可用 `-MakeAppxPath` / `-SignToolPath` 指定。

## 证书与权限

脚本在 `CurrentUser\My` 创建或复用开发用自签名代码签名证书（默认 `CN=notepp Local Context Menu`，RSA 2048、SHA-256、3 年），只导出公钥到 `context-menu\build\notepp-context-menu-dev.cer`（已被 `.gitignore` 忽略）；私钥留在当前用户证书库，不导出 PFX。

本机实测：只把公钥放进 `CurrentUser\TrustedPeople` 时 `Add-AppxPackage` 报 `0x800B0109`；Windows 包部署服务要求公钥在本机级的 `LocalMachine\TrustedPeople`。首次安装会先生成证书和 `.cer`，然后以非管理员身份停下并给出提示。用交互式管理员 PowerShell 导入一次公钥，再以普通用户运行安装脚本：

```powershell
Import-Certificate -FilePath 'D:\05_Code\note++\context-menu\build\notepp-context-menu-dev.cer' `
  -CertStoreLocation 'Cert:\LocalMachine\TrustedPeople'
```

- 只需信任公钥，**不需要**导入 `Root`；2026-12-17 在本机临时验证 Root 后已清除，最终安装与菜单验收只在 `LocalMachine\TrustedPeople` 有该公钥时通过。本机 `certutil -user -store TrustedPeople` 不含该证书；PowerShell 7 的 `Cert:\CurrentUser` 提供程序会合并显示机器级证书，因此查询实际存储以 `certutil -user` 或注册表为准。
- 包注册、外部 DLL/图标复制、重启资源管理器都是当前用户操作，后续安装无需管理员权限。
- 这是本机开发用自签名证书，只适合本机侧载；正式分发必须换成受信任 CA 签发的证书并重新打包。不要把该私钥或开发证书用于发布构建。

## 安装与更新

```powershell
pwsh -NoProfile -File context-menu/install.ps1 `
  -InstallDir 'D:\05_Code\note++\app' `
  -MinGwBin 'D:\01_DevTools\QT\Tools\mingw1310_64\bin' `
  -RestoreWindows11Menu
```

- 脚本会编译 DLL、打包并签名稀疏 MSIX、替换本用户的 `notepp.ContextMenu` 包，并把 DLL 与图标复制到 `$InstallDir`。
- `-RestoreWindows11Menu` 会删除旧的经典完整右键菜单覆盖键 `HKCU\Software\Classes\CLSID\{86ca1aa0-34aa-4e8b-a509-50c905bae2a2}`。现在无需该开关也能使用新版第一层菜单；重复运行时输出 `Restored Windows 11 menu: False` 只表示覆盖键已不存在。
- 默认重启文件资源管理器使新注册生效；这会关闭当前打开的 Explorer 窗口，正在进行的大量文件操作建议先完成或加 `-NoExplorerRestart` 跳过。脚本在重启前会输出提示。
- 脚本同时清理旧实现的 `HKCU\Software\Classes\DesktopBackground\Shell\notepp`、`Directory\Background\Shell\notepp` 与 `HKCU\Software\Classes\CLSID\{AF500E63-AF74-4243-ADAB-CD02535C60DF}`，并写入 `HKCU\Software\notepp\InstallDir` 供 `Invoke` 定位应用。
- 连续重装会重新编译和签名；右键菜单刚启动的 `DllHost.exe` 仍加载外部 DLL 时也可以直接重跑。

生成物都在忽略目录：`context-menu\build\`（DLL、资源、公开 `.cer`）与 `context-menu\pkg\`（布局与 `.msix`），不入库。

## 卸载

```powershell
pwsh -NoProfile -File context-menu/install.ps1 `
  -InstallDir 'D:\05_Code\note++\app' `
  -Uninstall
```

- 卸载前校验解析后的 `$InstallDir`：拒绝仓库根、`context-menu` 源码目录或任何包含源码树的父目录；目录必须含 `notepp.exe`，或是 `HKCU\Software\notepp\InstallDir` 记录的位置，否则不改动包和文件。这样误传仓库根或 `.` 不会递归删掉源码。
- 停止仅属于本 CLSID 的打包代理后，移除 `notepp.ContextMenu` 包、`HKCU\Software\notepp`、旧 HKCU 动词与 CLSID、`$InstallDir\NotePPContextMenu.dll`、`$InstallDir\notepp-menu.ico`。只有 `$InstallDir\context-menu` 中确实存在旧版 `NotePPContextMenu.dll` 或 `notepp-menu.ico` 时才删除该旧目录，不会递归清理无关的 `context-menu` 文件夹。
- 可用 `-RestoreWindows11Menu` 一并清理经典菜单覆盖，`-NoExplorerRestart` 跳过重启；`-RemoveDeveloperCertificate` 只能与 `-Uninstall` 同用，删除本脚本创建的开发证书私钥并尝试清理 `TrustedPeople` 公钥（清理机器级信任需要管理员权限；脚本从不操作 Root）。
- 卸载不会删除 note++ 主程序、笔记或用户数据。

## 本机验收记录

- 环境：Windows 11 26H2，build 26300.10251，1920 × 1080，100% 缩放；最终状态 `Get-AppxPackage notepp.ContextMenu` 为 `Status=Ok`、`SignatureKind=Developer`，MSIX `Get-AuthenticodeSignature` 为 `Valid`。
- 最终安装后 `LocalMachine\TrustedPeople` 有公钥、`CurrentUser\My` 有对应私钥；两个 Root 存储均无该证书，`certutil -user -store TrustedPeople` 也不列出该证书。构建产物、外部 DLL 与 `WindowsApps` 内 DLL 的 SHA-256 一致，嵌入清单由 `mt.exe` 提取核对。
- 真实系统鼠标在普通文件夹空白处右键：新版主菜单第一层直接显示笔记图标与“打开 note++”，没有二级菜单；点击后前台变为已运行的 note++ 主窗口，进程 PID 与启动时间不变（单实例唤出）。最终截图存本机 `artifacts/ui/final-folder-menu-after-reinstall.png`（不入库）。
- 真实系统鼠标在桌面空白处右键：新版主菜单第一层直接显示带图标的“打开 note++”，没有“显示更多选项”或应用二级菜单；点击后同样唤出已运行的 note++ 窗口。最终截图存本机 `artifacts/ui/final-desktop-menu-after-reinstall.png`（含个人桌面，不入库、不外传）。
- 已在右键菜单保持打开、打包 `DllHost.exe` 占用外部 DLL 时重跑安装成功；代理同样占用 DLL 时 `-Uninstall` 退出码 0，包、旧注册、外部 DLL/图标均清除，且放在无关 `$InstallDir\context-menu\keep.txt` 的哨兵文件未被删除（测试后手动清理该哨兵目录）。误传仓库根、`.`, `context-menu`、其父目录、无关 `artifacts` 或不存在的目录均退出 1 且未改动任何包/键/文件；`-RemoveDeveloperCertificate` 未配 `-Uninstall` 也被拒绝。随后重新安装并复测上述两个入口与唤出均通过。
- 未验证：从没有 note++ 进程的冷启动。验收时已有用户实例在运行，未擅自结束；两个入口点击均经同一 `Invoke → ShellExecuteW(app\notepp.exe)` 路径唤出该实例。

本功能是可选系统集成；当前 NSIS 安装器没有内置部署步骤，也没有为发布重打包。
