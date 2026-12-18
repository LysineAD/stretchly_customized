import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
export const pressShortcut = async () => {
  const command = 'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public static class BreakShortcutProbe { [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra); }\'; try { [BreakShortcutProbe]::keybd_event(0x11,0,0,[UIntPtr]::Zero); [BreakShortcutProbe]::keybd_event(0x12,0,0,[UIntPtr]::Zero); [BreakShortcutProbe]::keybd_event(0x87,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 80 } finally { [BreakShortcutProbe]::keybd_event(0x87,0,2,[UIntPtr]::Zero); [BreakShortcutProbe]::keybd_event(0x12,0,2,[UIntPtr]::Zero); [BreakShortcutProbe]::keybd_event(0x11,0,2,[UIntPtr]::Zero) }'
  await run('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], { windowsHide: true })
}
