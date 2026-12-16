param(
  [Parameter(Mandatory=$true)][int]$StartX,
  [Parameter(Mandatory=$true)][int]$StartY,
  [Parameter(Mandatory=$true)][int]$EndX,
  [Parameter(Mandatory=$true)][int]$EndY
)
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class NoteppNativeMouse {
  [DllImport("user32.dll", SetLastError=true)] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll", SetLastError=true)] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
}
"@
[NoteppNativeMouse]::SetCursorPos($StartX, $StartY) | Out-Null
Start-Sleep -Milliseconds 120
[NoteppNativeMouse]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 90
for ($i = 1; $i -le 12; $i++) {
  $x = [int]($StartX + ($EndX - $StartX) * $i / 12)
  $y = [int]($StartY + ($EndY - $StartY) * $i / 12)
  [NoteppNativeMouse]::SetCursorPos($x, $y) | Out-Null
  [NoteppNativeMouse]::mouse_event(0x0001, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 25
}
Start-Sleep -Milliseconds 90
[NoteppNativeMouse]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 120
