# 任务：Win11 新版右键菜单进入 note++

- [x] T1（AC-1）新增稀疏包清单模板、内嵌身份清单并重写 `context-menu/install.ps1` 的编译、打包、签名、注册、重装与卸载流程
- [x] T2（AC-1）为 `D:\05_Code\note++\app` 安装稀疏包；确认 `Status=Ok`、最终清单为 `com:SurrogateServer` + 单个 `desktop5:Directory\Background` Verb、外部 DLL/图标与构建物哈希一致、旧 HKCU 动词与 CLSID 清理、经典覆盖不存在
- [x] T3（AC-2、AC-3）真实右键桌面空白处，确认 Win11 新版第一层直接显示带图标「打开 note++」；真实点击后唤起已运行 note++ 主窗口（PID 与启动时间不变）；冷启动新进程未验证
- [x] T4（AC-4）真实右键普通文件夹空白处，确认新版第一层直接显示带图标「打开 note++」并唤起 note++；桌面与文件夹均无二级分组菜单
- [x] T5（AC-5）打包 `DllHost.exe` 占用外部 DLL 时重装成功；执行卸载，确认包、外部 DLL/图标与旧注册移除；重新安装后再次实测桌面、文件夹菜单与点击唤出通过
- [x] T6（AC-6）更新文档与验证记录；`npm run typecheck` 通过、`npm test -- --reporter=dot` 38/38；独立 `review_agent` 复审 `VERDICT: PASS`（2 项 MAJOR 已修复关闭）；原子提交 main 并关闭 Issue #2
