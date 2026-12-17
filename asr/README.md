# note++ 本地离线语音 worker

`asr/worker.py` 常驻加载一个 transcribe.cpp 0.6.0 + Qwen3-ASR GGUF 模型，通过 stdin/stdout 的 JSON 行与 Electron 主进程通信。音频不离开本机。

## 文件

| 路径 | 作用 |
| --- | --- |
| `asr/worker.py` | 常驻推理进程（Python 3.13 标准库 + 本地准备的绑定） |
| `asr/client.mjs` | Node 22 ESM 客户端：spawn、解析帧、请求/取消、崩溃错误（无 npm 依赖） |
| `vendor/asr/models/Qwen3-ASR-0.6B-Q8_0.gguf` | 应用默认模型；本地准备，不入库 |
| `vendor/asr/models/Qwen3-ASR-1.7B-Q8_0.gguf` | 基准对照模型；本地准备，不入库 |
| `vendor/asr/site-packages/` | 离线运行时：transcribe_cpp 0.6.0 + native cu12 provider + NVIDIA CUDA 12 DLL；本地准备，不入库 |
| `artifacts/asr/` | 本地基准与测试素材；不入库，摘要见 `docs/verification.md` |

公开仓库只包含 `worker.py`、`client.mjs` 与本说明；模型、DLL、嵌入 Python 和测试产物需要按根目录 README 的“离线语音与打包资源”在本地准备。

## 启动（已验证）

```powershell
# 在仓库根运行；需要 Python 3.13.x 和可用的 NVIDIA 驱动
python asr/worker.py --model vendor/asr/models/Qwen3-ASR-0.6B-Q8_0.gguf --backend cuda
```

进程从 stdin 读 JSON 行，标准输出只有协议帧；ggml/CUDA 日志全部在 stderr。启动时加载模型并做 300 ms 静默 warm-up，随后输出 `ready`。`--backend` 默认 `cuda`，传精确设备，不会静默回退到 CPU；`cpu` / `vulkan` / `auto` 仅用于诊断。

- stderr 出现 `qwen3_asr: using selected cuda device: CUDA0` 且 `ready.modelBackend == "cuda"` 才表示在用 CUDA。
- 退出码：0 正常关闭；2 启动失败（缺模型、后端不可用，同时发 `fatal` 帧）；3 关闭超时强制退出；被系统/任务管理器杀死时非 0/信号。

参数：`--model PATH`、`--backend cuda|vulkan|cpu|auto`、`--device CUDA0`、`--threads N`（0=运行时默认，默认 0）、`--max-audio-ms N`（默认 120000）、`--warmup-ms N`（默认 300，0 关闭）。

## Node 调用示例

```js
import { readFile } from 'node:fs/promises';
import { AsrWorker } from './asr/client.mjs';

const worker = new AsrWorker(); // 默认 python、asr/worker.py、1.7B Q8_0、backend cuda
worker.on('log', (line) => console.error('[asr]', line));
worker.on('exit', (info) => { /* info.expected=false 表示意外退出 */ });

const ready = await worker.start();       // 加载完成并 warm-up；默认超时 300 s
const wav = await readFile('segment.wav'); // 16 kHz mono WAV
const { id, text, language, elapsedMs, rtf } = await worker.transcribeWav(wav);
// 或 raw Float32 PCM（16 kHz mono）：
// const result = await worker.transcribePcm(float32Array);

await worker.close(); // 发送 shutdown，等待退出；超时会仅结束该子进程
```

`new AsrWorker(options)`：`python`（默认 `process.env.NOTE_ASR_PYTHON || 'python'`）、`workerPath`、`model`、`backend`、`device`、`threads`、`maxAudioMs`、`warmupMs`、`cwd`、`env`。

方法：`start(timeoutMs=300000)` → `ready` 帧；`transcribeWav(bytes, {id?, language?, signal?, timeoutMs?})`、`transcribePcm(Float32Array, opts)` → `result` 帧；`cancel(id)`；`ping(timeoutMs=5000)`；`close({timeoutMs=8000})`；`stderrTail(maxChars=2000)`。事件：`ready`、`log`、`exit`、`cancel-ack`、`bye`、`worker-error`。

## 协议 `note-asr/1`

每条消息是一行 UTF-8 JSON，字段名区分大小写。

### 启动帧（worker → 父进程，一次）

```json
{"type":"ready","protocol":"note-asr/1","pid":1234,"model":{"path":"D:\\notepp\\vendor\\asr\\models\\Qwen3-ASR-0.6B-Q8_0.gguf","arch":"qwen3_asr","variant":"qwen3-asr-1.7b"},"runtime":{"transcribeCpp":"0.6.0","nativeVersion":"0.6.0","provider":"transcribe-cpp-native-cu12"},"device":{"name":"CUDA0","kind":"cuda","description":"NVIDIA GeForce RTX 4070 SUPER","deviceId":"0000:01:00.0","memoryTotalBytes":12877955072},"modelBackend":"cuda","nativeBackend":"CUDA0","modelLoadMs":2619.0,"warmupMs":168.3,"startupMs":3283.49,"limits":{"sampleRate":16000,"channels":1,"maxAudioMs":120000},"vram":{"totalBytes":12877955072,"freeBeforeLoadBytes":11608784896,"freeIdleBytes":9150922752,"usedByWorkerIdleBytes":2457862144}}
```

启动失败时先发 `{"type":"fatal","protocol":"note-asr/1","code":"MODEL_NOT_FOUND","message":"..."}` 再以退出码 2 退出。

### 转写（父进程 → worker）

```json
{"type":"transcribe","id":"seg-1","format":"wav","audioBase64":"UklGR...","language":"zh"}
```

- `id`：非空字符串，父进程生成，同一时间不可重复。
- `format`：`"wav"` 或 `"f32le"`。
  - `wav`：base64(RFC 4648) 的 RIFF/WAVE；16 kHz 单声道；支持 PCM 8/16/24/32-bit、IEEE float32。建议 PCM16 或 float32。
  - `f32le`：base64 的原始 little-endian float32 字节；必须带 `"sampleRate":16000,"channels":1`（缺省值即 16000/1）。
- `language`：可选。省略时自动检测；可传 `"zh"` 等，但 Qwen3-ASR 强制语言时 `result.language` 返回 `null`（实测）。
- 单次默认上限 120 s（`--max-audio-ms` 可调，且不超过模型会话上限）；超过返回 `AUDIO_TOO_LONG`，不截断。长时听写由父进程切成有界段逐段调用（应用内约 6 秒静默、用户停止或 120 秒上限才收段；停顿会保留在同一段里，不要按 0.5 秒静默切句）；不要把整场多小时录音塞进一个请求。

输入采样率不是 16 kHz 或非单声道会被拒绝（`UNSUPPORTED_AUDIO`）；父进程负责 downmix 和重采样。非 16 kHz 音频请先用 WebAudio `OfflineAudioContext` / AudioWorklet 转成 16 kHz mono Float32。

### 结果帧（worker → 父进程）

```json
{"type":"result","id":"seg-1","text":"今天下午三点开会。","language":"zh","audioMs":6620.0,"elapsedMs":158.1,"rtf":0.024,"queueMs":0.0,"audioDecodeMs":9.5,"timings":{"melMs":2.98,"encodeMs":17.4,"decodeMs":123.28,"nativeLoadMs":2590.2},"vram":{"freeAfterBytes":9149000000,"peakUsedBytes":2501000000}}
```

`elapsedMs` 是 worker 从取到请求到完成的总时间（含 base64/WAV 解码 + 推理），`rtf = elapsedMs / audioMs`；客户端另测端到端 RTF 见基准。`text` 已 `strip()`，没有时间戳/分角色/中间结果。

### 取消与过期结果

```json
{"type":"cancel","id":"seg-1"}
```

worker 返回 `{"type":"cancel-ack","id":"seg-1","accepted":true,"wasActive":true}`，随后该请求以以下之一结束：

- `{"type":"cancelled","id":"seg-1","reason":"cancelled before start"}`：还在队列中，未执行。
- `{"type":"cancelled","id":"seg-1","reason":"aborted by session.cancel()","partialText":"..."}`：native 在检查点中止；`partialText` 可能为 `null`。
- `{"type":"cancelled","id":"seg-1","reason":"cancelled; result discarded"}`：本次 native 推理没来得及中止，已算完；worker 丢弃该结果，不发送 `result`。

Node 客户端 `AbortSignal` / `timeoutMs` 触发时会立即本地移除待决请求并发送 `cancel`，该请求以 `AbortError` / `REQUEST_TIMEOUT` 拒绝；之后到达的旧 `result` 因 `id` 不在 `Map` 中被忽略，不会污染下一句。`cancel()` 查不到待决请求时回 `accepted:false,"reason":"not_pending"`。

### 错误帧与恢复

`{"type":"error","id":"seg-1","code":"INVALID_AUDIO","message":"Expected a RIFF/WAVE file"}`。

| code | 场景 | worker 是否存活 |
| --- | --- | --- |
| `INVALID_JSON` / `INVALID_REQUEST` / `UNKNOWN_MESSAGE` | 父进程帧格式错 | 是 |
| `DUPLICATE_ID` | `id` 已在队列/执行中 | 是 |
| `INVALID_AUDIO` / `EMPTY_AUDIO` / `UNSUPPORTED_AUDIO` | 解码或格式不符 | 是 |
| `AUDIO_TOO_LONG` | 超过单段上限 | 是 |
| `TRANSCRIBE_FAILED` / `OUTPUT_TRUNCATED` | 模型/推理异常 | 通常存活；带截断的 `partialText` |
| `MODEL_NOT_FOUND` / `BACKEND_UNAVAILABLE` / `BACKEND_MISMATCH` / `STARTUP_FAILED` | 启动期 `fatal` | 退出码 2 |

单条请求失败不会杀死常驻进程。若进程崩溃或被强杀，Node 客户端把所有待决请求以 `AsrWorkerError{code:'WORKER_EXITED', exitCode, signal, stderrTail}` 拒绝，`message` 含 `stderr tail`；之后调用立即得到 `WORKER_NOT_RUNNING`；启动前退出为 `WORKER_EXITED` / `STARTUP_FAILED` / `SPAWN_FAILED` / `START_TIMEOUT`。

### 其他帧

- `{"type":"ping","id":"p"}` → `{"type":"pong","id":"p","pid":1234,"activeId":null}`
- `{"type":"shutdown"}` → 取消当前请求、退出并关闭模型，最后发 `{"type":"bye","protocol":"note-asr/1"}`；退出码 0。stdin EOF 同样触发关闭。

## 离线与嵌入 Python

运行时不需要网络：`worker.py` 与 `client.mjs` 不导入任何网络库；模型、绑定、DLL 全在 `vendor/asr/` 本地，worker 只把 `ROOT/vendor/asr/site-packages` 插入 `sys.path`。验收里用 `scripts/asr/offline_guard.py` 禁用 Python 的 `socket.connect` / `create_connection` / `getaddrinfo` 后仍成功转写 jfk。未做 OS 级防火墙抓包；CUDA 驱动与本地设备访问除外，没有任何 HTTP 请求。

**应用内实现（已实测）：** Electron 主进程的 `VoiceController` 直接以 `spawn` 启动 `worker.py`，通过 JSON 行协议发送 16 kHz 单声道 float32 分段并接收最终/未定稿结果；它负责 VAD、取消过期 partial 与长时队列。正常说话中的停顿保留在同一段音频里，约 6 秒静默、用户停止或 120 秒上限才收段，让 Qwen3-ASR 按整句上下文给出标点；超过约 22 秒时预览请求间隔会自适应拉长。应用显式传入 0.6B 模型并指定 `--backend cuda`；`AsrWorker` / `worker.py` 的 CLI 默认值仍是 1.7B。

**打包布局（已实测，Windows x64）：**

```text
resources/runtime/
  asr/worker.py
  vendor/asr/site-packages/              # transcribe_cpp + native cu12 + CUDA wheels
  vendor/asr/models/Qwen3-ASR-0.6B-Q8_0.gguf
  python-embed/python.exe                # 官方 embeddable Python 3.13.x x64
```

- `electron-builder.yml` 的 `extraResources` 把 `asr/worker.py`、本地准备的 `vendor/asr/site-packages`、0.6B 模型、`artifacts/packaging/python-embed` 与许可证复制到 `resources/runtime/`，作为真实文件落盘（DLL 与 GGUF 不能从 asar 内加载）。
- `VoiceController` 以 `cwd=resources/runtime` 启动 worker，worker 从自身位置 `parents[1]` 定位 `vendor/asr/site-packages`；模型路径由主进程显式传入。
- 首次点击话筒前在后台预热；点击只负责开始/结束，音频在内存中按 100 ms 帧处理，不写入磁盘。应用在隐藏、缩成软件条、切换或新建笔记前先提交当前片段。
- 官方 Windows embeddable Python 3.13.7 已随打包态 exe 真实运行并通过听写；不只是方案。

## 测试与复现

```powershell
node scripts/asr/test-worker.mjs                 # 12 项：启动、WAV/f32le、错误恢复、取消/abort、崩溃、离线
python scripts/asr/benchmark.py --runs 2         # 重新生成 artifacts/asr/benchmark.json
python scripts/asr/write_model_info.py           # 重算哈希并重写 artifacts/asr/model-info.json
```

上述命令需要本地先准备模型、站点包、嵌入 Python 与合成测试音频（公开仓库不含这些二进制与产物）。应用默认 0.6B；1.7B 的对照结果摘要见 `docs/verification.md`。

## 已知限制

- 仅返回最终文本，无流式 partial、词级时间戳、说话人分离（Qwen3-ASR 在 transcribe.cpp 中不支持这些）。
- 自动语言检测在中英混说时不可靠：1.7B 把 3 条中文为主混说样本标成 `en`，0.6B 标成 `zh`；文本仍可正确转写多数内容。界面不要把这个字段当作硬事实，宁可记录用户设置或隐藏。
- 主动取消是尽力而为：native 在检查点中止，有时本次推理会算完再丢弃；父进程要立即丢 UI 上的过期结果，用 `AbortSignal` 或自己比对 `id`。
- 单 worker 串行处理请求；需要并发时由父进程起多个进程（显存会叠加）。
- 应用发布模型为 0.6B Q8_0（约 850 MB）；1.7B Q8_0 只作为本地对照备选。没有测更低量化，不宣称其准确率。
