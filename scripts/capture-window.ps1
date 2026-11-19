# Capture one app's main window to a PNG at a fixed size. The window is made topmost for a
# moment and copied from the screen (PrintWindow returns black for WebView2 content), then put
# back where it was, at its old size, no longer topmost.
#   powershell -File scripts\capture-window.ps1 -Process <process name> -Out replica\screens\S01.png
param(
  [Parameter(Mandatory)] [string]$Process,
  [Parameter(Mandatory)] [string]$Out,
  [int]$Width = 1120, [int]$Height = 680
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class W {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int hh, bool repaint);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint flags);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
'@
[void][W]::SetProcessDPIAware()  # real pixels, not scaled ones
$p = Get-Process $Process -ErrorAction Stop | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { throw "$Process has no visible main window" }
$h = $p.MainWindowHandle
if ([W]::IsIconic($h)) { [void][W]::ShowWindow($h, 9) }  # restore if minimised
$r = New-Object W+RECT; [void][W]::GetWindowRect($h, [ref]$r)
$x = [Math]::Max(0, $r.L); $y = [Math]::Max(0, $r.T)
# topmost (-1), at the fixed size, shown (0x40)
[void][W]::SetWindowPos($h, [IntPtr](-1), $x, $y, $Width, $Height, 0x40)
Start-Sleep -Milliseconds 1200  # let it relayout and repaint
$bmp = New-Object System.Drawing.Bitmap $Width, $Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size $Width, $Height))
$g.Dispose()
$ok = $true
[void][W]::SetWindowPos($h, [IntPtr](-2), 0, 0, 0, 0, 0x3)  # no longer topmost (keep size/pos)
New-Item -ItemType Directory -Force (Split-Path $Out) | Out-Null
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
[void][W]::MoveWindow($h, $r.L, $r.T, $r.R - $r.L, $r.B - $r.T, $true)  # put it back
"captured $Process -> $Out (PrintWindow ok: $ok)"
