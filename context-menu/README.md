# Windows desktop context-menu command

这个目录提供一个小型 Windows 64 位原生 COM DLL，用来在桌面空白处与文件夹空白处的右键菜单里加入 **打开 note++**。

## 实现方式

- `NotePPContextMenu.cpp` 实现 `IExplorerCommand` 与 `IClassFactory`，导出 `DllGetClassObject` / `DllCanUnloadNow`。它不依赖 .NET、Python 或 VC 运行库，只链接系统 DLL。
- 注册位置是 `HKCU\Software\Classes\DesktopBackground\Shell\notepp` 与 `HKCU\Software\Classes\Directory\Background\Shell\notepp`。每个动词同时写入直接启动命令与 `ExplorerCommandHandler` COM 类。Windows 11 默认的新版右键菜单会把这些普通桌面动词放在“显示更多选项”里；应用顶栏和托盘的右键菜单不受影响。
- `GetTitle` 返回“打开 note++”，`Invoke` 从 `HKCU\Software\notepp\InstallDir`（回退 `HKLM`、再回退 DLL 所在 `context-menu` 文件夹的上级目录）找到 `notepp.exe` 并用 `ShellExecuteW` 启动。已运行的 note++ 会通过单实例机制唤出窗口。
- 图标使用安装目录中的 `context-menu\notepp-menu.ico`，菜单命令无需硬编码仓库路径。
- Windows 11 现代主菜单的 `desktop5:ItemType` 清单不接受 `DesktopBackground`（`MakeAppx` 会报 schema 错误）；因此本目录不包含 MSIX。可选的经典完整右键菜单开关让该条目直接显示在原版主菜单第一层。

## 安装

需要已安装的 note++ 目录、64 位 MinGW-w64 的 `g++.exe`，以及 PowerShell 7。把下面路径换成你的实际路径：

```powershell
pwsh -NoProfile -File context-menu/install.ps1 `
  -InstallDir 'D:\notepp\app' `
  -MinGwBin 'D:\DevTools\mingw64\bin' `
  -ClassicMenu
```

- 不传 `-ClassicMenu`：保留 Windows 11 新版右键菜单，条目在“显示更多选项”内。
- 传 `-ClassicMenu`：设置 `HKCU\Software\Classes\CLSID\{86ca1aa0-34aa-4e8b-a509-50c905bae2a2}\InprocServer32` 的空默认值，使整个系统右键菜单回到经典完整样式；脚本默认重启资源管理器（加 `-NoExplorerRestart` 可跳过）。
- 重新编译 DLL：删除 `context-menu/build/NotePPContextMenu.dll` 或运行前更新 `.cpp`；生成的 `build/` 已在 `.gitignore` 中。

## 卸载

```powershell
pwsh -NoProfile -File context-menu/install.ps1 `
  -InstallDir 'D:\notepp\app' `
  -Uninstall
```

这会移除桌面与文件夹空白处动词、COM 注册、`HKCU\Software\notepp` 和安装目录里的 `context-menu\`。经典菜单开关是独立的系统外观设置；需要一起恢复 Windows 11 新菜单时加 `-RestoreWindows11Menu`。

## 验证记录（本机）

- 通过系统鼠标右键空白桌面并点击“显示更多选项 → 打开 note++”：启动成功。
- 启用 `-ClassicMenu` 并重启 Explorer 后，桌面右键主菜单第一层直接出现带图标的“打开 note++”；真实鼠标点击后 `notepp.exe` 主窗口启动，关闭后进程退出。截图保存在本机 `artifacts/ui/desktop-context-menu-classic.png`（含桌面内容，不入库）。
- MinGW 编译出的 DLL 依赖仅为 `ADVAPI32 / KERNEL32 / msvcrt / SHELL32 / SHLWAPI / USER32`，导出 `DllGetClassObject` 与 `DllCanUnloadNow`。

本功能是应用的可选系统集成，当前 NSIS 安装器尚未自动部署它；公开仓库不包含生成的 DLL、编译工具或注册表导出。
