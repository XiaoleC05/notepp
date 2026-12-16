# note++

note++ 是一本只放在本机的悬浮笔记：写、找、离线听写、导出四件事，没有账号，没有云同步。

![note++ 编辑界面](docs/images/writing.png)

## 使用

安装后从桌面快捷方式或开始菜单打开 `note++`。窗口不透明，默认 720 × 640，居中显示；之后的每次打开都回到上次关闭的位置、大小、收起状态和置顶状态。

| 位置或动作 | 结果 |
| --- | --- |
| 顶栏空白处按住拖动 | 移动窗口。光标在任意一边或四角 5–11 像素内拖动可缩放。 |
| 拖到宽小于 360 或高小于 240 后松开 | 收成 224 × 40 的软件条。单击软件条恢复上一次展开的尺寸与位置。 |
| 顶栏从左到右 | logo、导出、历史、设置、最小化、关闭。导出与历史都是无文字图标，历史紧邻设置左侧；设置与窗口按钮之间有一条短竖线，最小化与关闭位于最右端。 |
| 顶栏最小化按钮 | 将窗口最小化到任务栏，不销毁窗口或结束听写；单击任务栏按钮或托盘图标可恢复原来的位置与大小。 |
| 顶栏关闭按钮 | 先保存当前笔记并退出 note++，与系统关闭窗口一致。需要继续留在后台时，请使用右键菜单或托盘的“隐藏到托盘”。 |
| 点击导出图标 | 按设置中的默认格式导出当前笔记。没有内容时只做一次轻提示，不弹窗。 |
| 右键导出图标 | 选择仅本次使用的格式，不改变默认设置。 |
| 历史按钮 | 从顶栏下方展开历史；不换页、不卸载编辑区。左侧按“今天 / 昨天 / 具体日期”分组，右侧每行显示题目和日期，悬停或聚焦时补全创建时间并显示“编辑”“删除”图标。 |
| 历史每行的“编辑”图标 | 打开该笔记、收起历史并把焦点放进正文编辑器；标题输入框和正文照常即时保存。 |
| 历史每行的“删除”图标 | 当前行出现“确认删除”“取消”。选“取消”或按 Esc 不删除；确认后永久移除该笔记的本地 Markdown 文件。删的是当前笔记时切到最近修改的剩余笔记，没有剩余则新建空白笔记；删除失败会提示并保留笔记。 |
| 搜索框 | 搜索题目与正文；1 个汉字也可搜。结果仍只显示题目与日期。按 Esc 关闭面板。 |
| 设置按钮 | 只设置默认导出格式：`md`、`txt`、`pdf`、`docx`。默认 `md`。 |
| 左下角 `+` | 当前内容先保存，再新建空白笔记。空白笔记不进入历史。 |
| 左下角话筒 | 点击开始离线听写，再次点击结束并提交。录音时按钮展开为五条短波形和计时。 |
| 顶部标题输入框 | 单击输入或修改标题；按 Enter 跳到正文。清空标题后，题目自动取正文里第一行有内容的文字。 |
| 右下角保存图标 | 立即把当前标题和正文写入本机，不等自动保存的短暂延迟。写入成功后图标短暂变成对勾；写入失败则变红并提示，点击可重试。空白草稿时按钮置灰，不创建文件。 |
| 右下角复制图标 | 把当前笔记的 Markdown 原稿正文复制到剪贴板（不含文件元数据）。图标短暂变成对勾。 |
| 顶栏空白处右键 / 托盘右键 | 显示或隐藏、固定在最上层、导出当前笔记、退出。 |
| 桌面或文件夹空白处右键 | 部署可选右键集成后，Windows 11 新版主菜单第一层直接显示带图标的“打开 note++”；点击启动或唤出 note++ 窗口。见“桌面右键入口”。 |
| 托盘图标左键 | 显示或隐藏窗口。 |
| 关闭窗口或托盘退出 | 先保存再退出。隐藏到托盘不退出进程，并会结束正在进行的听写。 |

标题输入框与正文使用居中的窄列，行内左对齐。标题输入框固定在上方，正文编辑器占满顶栏下方的整个工作区。在正文里输入、用键盘移动光标或点击定位时进入输入态：活动行以短暂的缓出滚动锚定在窗口的垂直中点，换行、逐行移动和跨全文跳转不再瞬间跳位，首行和末行也能居中，该行之前和之后的正文在整窗上下方连续排版。连续按键会平滑追向最新位置；同一行内继续输入不会带着视口漂移。滚动滚轮或触控板浏览时立即接管滚动并取消尚未完成的居中动画，切换到阅读态：取消居中留白，正文从工作区顶部到底部自由滚动，末行会停在底部新建、话筒、保存和复制图标上方。标题输入框保持固定，离开正文也会回到阅读态。窗口极矮时，输入态的居中位置略向下调整，保证整行光标可见。系统启用“减少动态效果”时，光标居中、切换、展开、复制和保存反馈动效缩短为近乎即时。

Markdown 即时排版：标题、粗体、斜体、删除线、行内代码、链接、引用、代码块、列表与表格会即时呈现；光标进入某一行时显示该行的 Markdown 标记，离开后只保留排版。底层与复制结果始终是原始 Markdown。

| 历史与搜索 | 设置 |
| --- | --- |
| ![历史](docs/images/history.png) | ![设置](docs/images/settings.png) |

## 保存与导出

- 每则笔记的真实来源是本地 Markdown 文件，位于数据目录的 `notes\` 下；未配置路径时数据目录为 `%APPDATA%\note++\`。文件开头的 frontmatter 保存 `id`、`title`、`titleExplicit`、`createdAt`、`updatedAt`；`title` 为空且 `titleExplicit: false` 表示题目取正文首行。应用以原子替换方式写入。
- 首次写入非空标题或正文时确定创建时间；标题或正文变化都会更新最后修改时间。打开、搜索、复制和切换导出格式都不会改动时间。
- 停止输入约 0.38 秒后写盘；点击右下角保存图标会立即写盘；切换笔记、导出、隐藏和退出前也会立即写盘。写入失败时笔记仍保留为待写入状态，可以直接重试，不会丢内容。
- 题目优先使用标题输入框；留空时自动取正文第一个有内容的行，并去掉 Markdown 装饰。旧版自动生成的标题会在升级后转为自动题目，避免与正文首行重复。
- 设置写在数据目录的 `settings.json`；窗口状态写在同目录的 `window-state.json`。备份或迁移时复制整个数据目录即可。
- 删除是永久的：确认后移除 `notes\` 下对应的 `.md` 文件、搜索索引和尚未写盘的防抖修改，不进入回收站；已经导出的副本不受影响。

导出时使用系统保存对话框。同名文件存在时由系统询问是否覆盖；测试模式下的自动导出会在文件名后追加 `-2`、`-3` 而不是覆盖。

| 格式 | 内容 |
| --- | --- |
| `md` | 带 `title`、`createdAt`、`updatedAt` frontmatter 的原始 Markdown，正文与编辑器内容逐字一致。 |
| `txt` | 去掉 Markdown 控制符的可读纯文本，开头写明题目、创建时间、最后修改时间。 |
| `pdf` | A4 单栏、嵌入中文字体、品牌标题与时间抬头、可选取的文字、可点击链接，页脚再次显示创建与修改时间及页码。由 Electron / Chromium 离线排版，不请求网络资源。 |
| `docx` | 标准 OOXML 文档，含标题、段落、粗体、斜体、删除线、列表、引用、代码块、表格与链接；页脚与文档自定义属性带两项时间。 |

PDF 与 DOCX 只负责导出，不是可继续编辑的主文件。内部始终保存 Markdown。首版不管理图片粘贴与附件。PDF 样张见 [docs/images/pdf-export.png](docs/images/pdf-export.png)。

## 路径配置

程序启动时读取 `%APPDATA%\note++\paths.json`。它只配置两个目录，缺省或损坏时自动回退，不影响启动：

```json
{
  "dataDir": "D:\\notepp\\data",
  "exportDir": "D:\\notepp\\data\\exports"
}
```

- `dataDir`：笔记、设置、窗口位置的根；实际笔记在 `<dataDir>\notes\`，设置在 `<dataDir>\settings.json`，窗口状态在 `<dataDir>\window-state.json`。
- `exportDir`：导出对话框的默认目录；文件仍可通过对话框另存到其他位置。
- 相对路径按 `paths.json` 所在目录解析；绝对路径原样使用。环境变量 `NOTEPP_DATA_DIR` 与 `NOTEPP_EXPORT_DIR` 优先于文件配置；测试时也用它隔离数据。
- 修改 `paths.json` 后重启即可生效；不会自动搬走旧目录里的笔记。需要迁移时先关闭应用，把旧数据目录整体复制到新位置，再更新配置。
- 安装器会在桌面与开始菜单创建 `note++.lnk`；快捷方式直接启动安装目录里的 `notepp.exe`，无需额外工作目录或环境变量。

## 桌面右键入口

`context-menu/` 是一个可选的原生 Windows 11 右键集成，用稀疏 MSIX 为未打包的 note++ 提供包身份，并注册实现 `IExplorerCommand` 的 COM DLL。部署后，**桌面空白处和文件夹空白处的新版右键主菜单第一层都直接出现带图标的“打开 note++”**，无需“显示更多选项”，也不再依赖经典完整右键菜单。

- 安装脚本会编译原生 DLL、生成并签名稀疏 MSIX，并把 `NotePPContextMenu.dll` 与图标放到 `$InstallDir`，由打包 COM 代理在右键时调用。点击调用已安装的 `notepp.exe`；已有实例由 note++ 单实例机制唤出。
- 需要 Windows 11 x64、PowerShell 7、64 位 MinGW-w64（`g++.exe` 与 `windres.exe`）及 Windows SDK Build Tools（`makeappx.exe`、`signtool.exe`）。首次侧载需用管理员 PowerShell 把脚本生成的公开开发证书导入 `LocalMachine\TrustedPeople`（只需一次，不导入 Root）；之后每用户安装与更新无需管理员。自签名证书只适合本机开发，正式发布需换受信任 CA 证书。
- 安装脚本传入 `-RestoreWindows11Menu` 时清理旧的经典右键菜单覆盖；默认重启资源管理器以加载新注册（会关闭已打开的 Explorer 窗口，可加 `-NoExplorerRestart` 跳过）。卸载会移除包、旧注册与复制到安装目录的 DLL/图标。命令、权限、卸载与验收细节见 [context-menu/README.md](context-menu/README.md)。当前 NSIS 安装包没有自动部署这个可选组件。

## 离线语音

随安装包发布的是 **Qwen3-ASR-0.6B Q8_0**，通过 `transcribe.cpp 0.6.0` 原生 CUDA 运行时在本机执行，不依赖训练框架、账号或网络。

- 测试机：Intel Core i7-14700KF、NVIDIA GeForce RTX 4070 SUPER 12 GB、32 GB 内存、Windows 11 x64。
- 实测（CUDA0）：就绪约 1.83 秒；全样本中位实时率 RTF 0.020、最大 0.023；worker 峰值显存约 1114 MiB；72.82 秒中文音频单次往返约 1352 毫秒。
- 准确率来自约 206 秒的合成语音集，中文为主、含中英混说的 7 条样本：中文相关字错误率 0.00%，17 个英文术语全部召回；59.61 秒拼接样本有 0.90% 字错误。完整数据与限制见 [docs/verification.md](docs/verification.md) 和 [asr/README.md](asr/README.md)。
- 1.7B Q8_0 也通过资源门槛，但同一合成集上中文相关 CER 1.82%、英文术语召回 88.24%，因此没有作为发布默认；可通过环境变量 `NOTEPP_ASR_MODEL` 指向兼容 GGUF 做对比。
- 听写采用 100 毫秒能量分析帧、VAD 预卷、约 0.5 秒停顿收句、单段上限 28 秒。说话时约每 1.1 秒尝试一次未定稿预览；正式片段才写入正文并保存。移动光标、输入文字、清空或切换笔记会清掉过期未定稿。
- 麦克风音频只存在于内存，不写入文件。应用不在运行时请求模型或下载任何内容；首次使用时模型已在安装包内。首次点击前在后台预热模型，界面不等待模型加载。隐藏到托盘、收成软件条、新建或切换笔记时，会先结束录音并提交当前片段。
- 没有全局语音快捷键；只通过输入区左下角话筒切换。没有注册、登录或录音历史。

![听写中的未定稿与波形](docs/images/voice-recording.png)

## 开发与构建

需要 Windows 10/11 x64、Node.js 22+、npm。界面使用 React + Vite + CodeMirror 6，外壳为 Electron（主进程与 preload 由 esbuild 打包）。基础测试不需要 Python 或 GPU。

```powershell
npm install
npm run typecheck
npm test                    # 39 项单元/集成测试
npm run test:e2e            # 构建后启动真实 Electron；29 项端到端检查
npm run test:title          # 构建后验证标题输入、搜索、重启恢复与纯标题导出（7 项）
npm run test:manage         # 构建后验证历史列表编辑、行内确认删除、当前笔记切换、迟到编辑防护与重启恢复（14 项）
npm run test:os-window      # 真实系统鼠标：拖动、边缘缩放与缩成软件条
```

以下命令依赖本机另行准备的离线语音资源（见下一节）：

```powershell
npm run test:voice          # 0.6B + 嵌入 Python + 假麦克风实时听写
npm run test:soak           # 约 2 小时等效语音处理（120 × 60 秒）
npm run pack                # 生成 release/win-unpacked
npm run test:packaged       # 启动已打包的 exe，实测语音与导出
npm run dist                # 生成 NSIS 安装包 release/notepp-Setup-1.0.0.exe
```

`NOTEPP_DATA_DIR` 可把笔记与窗口状态指向临时目录；`NOTEPP_DISABLE_VOICE=1` 关闭语音预加载，`NOTE_ASR_PYTHON` 可覆盖嵌入 Python 路径。

### 离线语音与打包资源

公开源码仓库不包含下列大文件或第三方再分发二进制，`.gitignore` 已排除它们。只跑单元和核心 UI 测试不需要准备这些。

| 本地相对路径 | 用途 | 来源 |
| --- | --- | --- |
| `vendor/asr/models/Qwen3-ASR-0.6B-Q8_0.gguf` | 应用默认语音模型 | https://huggingface.co/handy-computer/Qwen3-ASR-0.6B-gguf |
| `vendor/asr/site-packages/` | transcribe.cpp 0.6.0 Python 绑定、native cu12 provider、NVIDIA CUDA/cuBLAS wheels | https://github.com/handy-computer/transcribe.cpp/releases/tag/v0.6.0 与 PyPI `transcribe-cpp` |
| `artifacts/packaging/python-embed/` | 官方 Windows embeddable Python 3.13 x64，供打包后的 worker 使用 | https://www.python.org/downloads/windows/ |
| `artifacts/asr/licenses/` | 模型许可证与 NOTICE，打包时带入 `runtime/licenses` | 模型仓库 |
| `artifacts/asr/audio/` | 语音测试与基准使用的合成 WAV | 本地生成，见 `scripts/asr/` |

打包时 `electron-builder.yml` 会把 `asr/worker.py`、上述站点包、0.6B 模型、`python-embed` 与许可证复制到安装目录的 `resources/runtime/`；`electronDist` 使用本机 `node_modules/electron/dist`，不重新下载 Electron。完整协议、测试方式和已知限制见 [asr/README.md](asr/README.md)。

## 公开源码范围

- 本仓库包含：`src/`、`tests/`、`scripts/`、`asr/worker.py`、`asr/client.mjs`、`context-menu/` 原生右键命令源码、图标资源、构建配置、测试摘要与通用界面截图。
- 本仓库不包含：模型权重、CUDA DLL、Python 运行时、`node_modules/`、构建产物、安装包、本机快捷方式、本机笔记数据、测试日志与带本机路径的验收 JSON。
- 应用源码许可证见 [LICENSE](LICENSE)，第三方组件说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 验证

完整结果、指标和限制见 [docs/verification.md](docs/verification.md)。摘要：

| 检查 | 结果 |
| --- | --- |
| TypeScript 严格检查 | 通过 |
| 单元/集成测试 | 39 / 39 |
| 核心 Electron 端到端 | 29 / 29 |
| 标题输入 Electron 端到端 | 7 / 7 |
| 历史笔记编辑与删除 Electron 端到端 | 14 / 14 |
| 真实系统鼠标窗口验收 | 5 / 5 |
| 语音端到端（假麦克风 + 嵌入 Python + CUDA） | 3 / 3 |
| 语音耐久（120 × 59.61 秒） | 120 / 120，119.2 分钟等效，中位 RTF 0.0167 |
| 已打包与已安装副本的听写/导出冒烟 | 通过 |
