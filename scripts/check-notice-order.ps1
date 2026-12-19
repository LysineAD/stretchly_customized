param([int]$NoticeProcess)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class NoticeOrder {
    [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr w, uint action);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr w, int action);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern IntPtr GetWindowLongPtrW(IntPtr w, int index);
}
"@
$notice = (Get-Process -Id $NoticeProcess).MainWindowHandle
if (!$notice.ToInt64()) { throw 'Missing visible notice' }
if (!([NoticeOrder]::GetWindowLongPtrW($notice, -20).ToInt64() -band 8)) { throw 'Notice lost WS_EX_TOPMOST' }
$probe = New-Object System.Windows.Forms.Form
try {
    $probe.FormBorderStyle = 'None'
    $probe.StartPosition = 'Manual'
    $probe.ShowInTaskbar = $false
    $probe.Opacity = 0.01
    $probe.Bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $before = [NoticeOrder]::GetForegroundWindow()
    # Show a borderless fullscreen window without taking keyboard focus.
    [void][NoticeOrder]::ShowWindow($probe.Handle, 4)
    $above = [NoticeOrder]::GetWindow($probe.Handle, 3)
    while ($above.ToInt64() -and $above -ne $notice) {
        $above = [NoticeOrder]::GetWindow($above, 3)
    }
    if ($above -ne $notice) { throw 'Notice below fullscreen window' }
    if ([NoticeOrder]::GetForegroundWindow() -ne $before) { throw 'Focus changed' }
    Write-Output 'Verified topmost style and native order above a borderless fullscreen window'
} finally {
    $probe.Dispose()
}
