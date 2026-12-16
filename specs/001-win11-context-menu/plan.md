# 计划与实现记录：Win11 新版右键菜单进入 note++

## 选定方案

用户确认：稀疏 MSIX + 本机自签名开发证书；交付本机安装与源码脚本/文档，不重打包 NSIS；移除经典覆盖并重启资源管理器。诊断阶段临时扩大 Root 信任后已清除，最终只需 `LocalMachine\TrustedPeople`。

## 最终实现

1. **包清单** `context-menu/AppxManifest.template.xml`
   - `notepp.ContextMenu`、x64、版本 1.0.0.0，Publisher 由证书 Subject 注入。
   - `AllowExternalContent=true`、`runFullTrust`、`unvirtualizedResources`、`win32App` / `mediumIL`，`Executable="notepp.exe"`。
   - 一个 `com:SurrogateServer` 注册 STA DLL 与 CLSID `AF500E63-AF74-4243-ADAB-CD02535C60DF`。
   - 一个 `desktop5:ItemType Type="Directory\Background"`、一个 `desktop5:Verb Id="OpenNotePP"`。
2. **DLL 身份清单** `context-menu/NotePPContextMenu.manifest`
   - `assemblyIdentity` 加 `msix publisher/packageName/applicationId`，发布者占位符由安装器替换；`windres --use-temp-file` 编译为资源对象，与 DLL 链接。
3. **安装器** `context-menu/install.ps1`
   - 找 MinGW 与 SDK 工具；找或建 3 年自签名代码签名证书；导出公钥；检查/导入 `LocalMachine\TrustedPeople`，非管理员且未信任时给出一次性提权命令并非零退出。
   - 每次重新生成身份清单并编译 DLL；先停止仅属于本 CLSID 的 `DllHost.exe`，再把 DLL 与 `notepp-menu.ico` 复制到外部 `$InstallDir`。
   - 生成布局与图标，`makeappx pack /nv`、`signtool sign /fd SHA256 /sha1`；移除同名旧包后 `Add-AppxPackage -ExternalLocation`。
   - 写 `HKCU\Software\notepp\InstallDir`；清理旧 HKCU 动词/CLSID；`-RestoreWindows11Menu` 清经典覆盖；默认重启 Explorer。
   - `-Uninstall` 先解析并校验 `$InstallDir`：拒绝源码根、脚本目录、包含源码的父目录及既无 `notepp.exe` 又非 HKCU 登记位置的目标；先停仅本 CLSID 的代理再删包、HKCU 键、外部 DLL/图标；旧 `context-menu` 目录仅在含已知旧 DLL/图标时删除。可选清证书、清经典覆盖、跳过重启；`-RemoveDeveloperCertificate` 单独使用会被拒绝。默认重启 Explorer 前输出会关闭窗口的提示。
4. **验证**：正常用户安装、提取内嵌清单、真实桌面/文件夹右键、点击唤出、代理占用 DLL 时重装、卸载与重装后复测；真实截图仅留本机忽略目录。
5. **文档**：更新目录 README、根 README、验证记录与本任务三件套。

## 实测排除的假设

- `CurrentUser\TrustedPeople` 单独不足以侧载（`0x800B0109`）；`LocalMachine\TrustedPeople` 足够，Root 不是最终必需。
- 扩展仅为选中文件夹、`neutral` 架构、无内嵌清单等分别测试仍未显示；根因不是这些单点。
- 只把 DLL 放入包布局并注册成功时，Shell 仍不激活它；与可工作的稀疏包对比发现其外部根目录也含 DLL。把 DLL/图标复制到 `D:\05_Code\note++\app` 后，`DllHost.exe /Processid:{AF500E63...}` 在右键时启动，菜单出现条目。这是缺失的关键部署步骤。
- 同时声明 `Directory\Background` 与 `DesktopBackground`（无论 desktop5 或 desktop10、Verb Id 是否相同）在 Win11 26H2 会让桌面出现两个 child，并被收进以应用显示名命名的二级菜单。只保留 `Directory\Background` 一个注册时，桌面与文件夹都直接显示唯一的第一层「打开 note++」。因此最终清单放弃 `desktop10:DesktopBackground`。

## 风险与边界

- 行为依赖 Windows 11 26H2 对 `Directory\Background` 的枚举；未来系统更新可能改变分组规则。升级功能前重跑真实 UI 冒烟。
- 外部 DLL/图标写入 `$InstallDir`，卸载会删除这两个同名文件；文档已说明。
- 自签名证书仅限本机开发；正式分发需要可信 CA 与新包身份，不在本次范围。
- 已有 note++ 实例未被结束，冷启动新进程未单独验证；点击确已通过菜单命令唤起同一实例。

## 回滚

- `install.ps1 -InstallDir <app> -Uninstall -RemoveDeveloperCertificate`；清理机器级公钥需管理员。
- 仓库改动可由本次提交整体回退；`context-menu/build`、`context-menu/pkg` 为忽略生成物。
