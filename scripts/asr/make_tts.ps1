# Generates public, synthetic 16 kHz mono 16-bit PCM WAV fixtures with Windows SAPI.
# Usage: pwsh -NoProfile -File scripts/asr/make_tts.ps1
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$outDir = Join-Path $PSScriptRoot '..\..\artifacts\asr\audio'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(
  16000,
  [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
  [System.Speech.AudioFormat.AudioChannel]::Mono
)
$samples = @(
  @{ id = 'zh_daily'; voice = 'Microsoft Huihui Desktop'; rate = -1; text = '今天下午三点开会，请提前准备好项目进度报告。' },
  @{ id = 'zh_dictation'; voice = 'Microsoft Huihui Desktop'; rate = -1; text = '离线语音输入的好处是，网络断开的时候也能继续工作。我们打开悬浮笔记，按住快捷键开始说话，松开以后，文字就会出现在当前的光标位置。如果识别有误，可以直接修改，不需要切换窗口。' },
  @{ id = 'zh_long'; voice = 'Microsoft Huihui Desktop'; rate = -1; text = '人工智能正在改变我们记录和整理信息的方式。过去，我们习惯用键盘逐字输入，现在，语音识别可以帮助我们把想法更快地记下来。对于经常开会的人来说，一份清晰的会议记录非常重要。它不仅要包含讨论的结论，还要写明每一项任务的负责人和完成时间。在移动办公的场景中，离线识别能够保护隐私，也能避免网络不稳定带来的延迟。当然，任何模型都可能出错，特别是遇到人名、专业术语和中英文混说的时候。因此，我们需要保留原始录音，方便之后核对，并且在界面中明确提示文字是由机器生成的。好的工具应该安静地待在后台，在需要的时候出现，不打断用户的思考。' },
  @{ id = 'mixed_meeting'; voice = 'Microsoft Huihui Desktop'; rate = -1; text = '请把这份 report 在 Friday 下午三点之前发给我，并且抄送 design team 和 marketing 的同事。' },
  @{ id = 'mixed_tech'; voice = 'Microsoft Huihui Desktop'; rate = -1; text = '我们需要在 Electron 的 main process 里面启动一个本地 ASR worker，通过 stdin 和 stdout 交换 JSON 消息。模型用 GPU 推理，界面通过 WebSocket 或者 IPC 接收最终的 transcription。' }
)
foreach ($sample in $samples) {
  $synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()
  try {
    $synth.SelectVoice($sample.voice)
    $synth.Rate = $sample.rate
    $path = Join-Path $outDir ($sample.id + '.wav')
    $synth.SetOutputToWaveFile($path, $format)
    $synth.Speak($sample.text)
    $synth.SetOutputToNull()
    Write-Output ("{0}`t{1}`t{2}" -f $sample.id, $path, $sample.voice)
  } finally {
    $synth.Dispose()
  }
}
# Machine-readable manifest including ground-truth text for scoring.
$manifest = $samples | ForEach-Object {
  [ordered]@{ id = $_['id']; file = 'artifacts/asr/audio/' + $_['id'] + '.wav'; text = $_['text']; voice = $_['voice']; engine = 'Windows SAPI System.Speech'; rate = $_['rate']; license = 'synthetic; project-generated' }
}
$manifest | ConvertTo-Json -Depth 4 | Set-Content -Path (Join-Path $outDir 'tts-manifest.json') -Encoding utf8
