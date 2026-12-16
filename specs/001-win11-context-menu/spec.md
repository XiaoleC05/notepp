# 规格：Win11 新版右键菜单进入 note++

## 问题

旧版 `context-menu/` 只注册 `HKCU\Software\Classes\...\Shell\notepp` 经典动词，并依赖全系统经典右键覆盖才能进入主菜单第一层。Windows 11 新版主菜单只接受带包身份、注册在 MSIX 清单中的 `IExplorerCommand`；未打包应用可以通过稀疏 MSIX 获得包身份。目标是在不改变系统菜单外观的前提下，让桌面和文件夹空白处的新版主菜单第一层直接显示 note++。

## 目标

Windows 11 新版右键主菜单第一层，桌面空白处与文件夹空白处都直接显示带图标的「打开 note++」；点击后唤起已安装的 `D:\05_Code\note++\app\notepp.exe` 主窗口，已有实例由 note++ 单实例机制唤出。

## 范围

- 重写 `context-menu/install.ps1`，新增 `context-menu/AppxManifest.template.xml` 与内嵌身份清单 `context-menu/NotePPContextMenu.manifest`。
- 安装器把原生 DLL 和图标部署到外部安装目录，注册并更新每用户稀疏 MSIX；卸载移除包、外部文件及旧注册。
- 更新 `context-menu/README.md`、主 `README.md` 的桌面右键入口与 `docs/verification.md`。
- 在本机 `app` 安装目录实际部署并用真实系统鼠标验收。
- 不修改应用 TypeScript 主代码、preload、界面、数据逻辑与 `NotePPContextMenu.cpp`。

## 验收标准

| AC | 判定方式 |
| --- | --- |
| AC-1 安装与注册 | 正常用户权限运行安装脚本退出码 0；`Get-AppxPackage -Name notepp.ContextMenu` 为 `Status=Ok`；清单含 `com:SurrogateServer` 与单个 `desktop5:ItemType Type="Directory\Background"` / `Verb Id="OpenNotePP"`；`$InstallDir` 有 DLL 与图标且哈希与构建物一致；旧 HKCU 动词、旧 CLSID 与经典覆盖键不存在。 |
| AC-2 桌面菜单 | 真实右键桌面空白处，Win11 新版圆角紧凑菜单第一层直接出现笔记图标与「打开 note++」，无“显示更多选项”依赖、无二级菜单；保留本机截图。 |
| AC-3 唤出 | 真实点击桌面或文件夹菜单项后，前台窗口变为 note++ 主窗口；已有实例 PID 与启动时间不变。冷启动新进程单独标注未验证（不结束用户已有实例）。 |
| AC-4 文件夹菜单 | 真实右键普通文件夹空白处，新版主菜单第一层同样直接出现带图标的「打开 note++」，点击可唤出 note++。 |
| AC-5 生命周期 | 右键菜单代理进程占用 DLL 时重装成功；`install.ps1 -Uninstall` 退出码 0，包、外部 DLL/图标与 HKCU 键全部移除；重新安装后 AC-2、AC-3、AC-4 再次通过。 |
| AC-6 回归与复核 | `npm run typecheck`、`npm test -- --reporter=dot` 通过；`review_agent` 独立复核脚本、注册状态与真实验证记录。 |

## 约束

- 稀疏 MSIX + 当前用户自签名开发证书；私钥只在 `CurrentUser\My`，公钥先到 `LocalMachine\TrustedPeople`（首次导入需一次管理员权限）。`CurrentUser\TrustedPeople` 单独使用会导致 `0x800B0109`；不把证书导入 Root。
- 包注册和后续更新无需管理员；安装器可移除经典覆盖并重启资源管理器。
- 仅本机开发侧载；正式分发需受信任 CA 证书，不重打包 1.66 GB NSIS，也不把自签名证书集成进发布安装包。
- 构建依赖本机 64 位 MinGW-w64（`g++.exe`、`windres.exe`）与 Windows SDK Build Tools（`makeappx.exe`、`signtool.exe`）。
- 兼容性以实测 Windows 11 26H2 build 26300.10251 为准。

## 不做

- 不增加文件、选中文件夹、驱动器等其他场景。
- 不启用开发者模式、不使用经典菜单冒充新版第一层、不修改 Explorer 二进制或引入第三方菜单工具。
- 不实现从停止状态冷启动的自动化测试（已有实例不结束）。
