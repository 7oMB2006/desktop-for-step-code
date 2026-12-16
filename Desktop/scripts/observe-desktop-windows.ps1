$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;

public static class DesktopObservation {
    private delegate bool Enumerate(IntPtr hwnd, IntPtr data);
    private delegate void WinEvent(IntPtr hook, uint evt, IntPtr hwnd, int obj, int child, uint thread, uint time);
    [StructLayout(LayoutKind.Sequential)]
    private struct Message { public IntPtr hwnd; public uint message; public UIntPtr wParam; public IntPtr lParam; public uint time; public int x, y; public uint reserved; }
    [DllImport("user32.dll")] private static extern bool EnumWindows(Enumerate callback, IntPtr data);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] private static extern IntPtr SetWinEventHook(uint first, uint last, IntPtr module, WinEvent callback, uint process, uint thread, uint flags);
    [DllImport("user32.dll")] private static extern bool UnhookWinEvent(IntPtr hook);
    [DllImport("user32.dll")] private static extern bool PeekMessage(out Message msg, IntPtr hwnd, uint first, uint last, uint remove);
    [DllImport("user32.dll")] private static extern IntPtr DispatchMessage(ref Message msg);

    private static uint Owner(IntPtr hwnd) {
        uint pid;
        return GetWindowThreadProcessId(hwnd, out pid) != 0 ? pid : 0;
    }

    public static void Watch() {
        var windows = new HashSet<uint>();
        var shown = new HashSet<uint>();
        var foreground = new HashSet<uint>();
        WinEvent observe = delegate(IntPtr hook, uint evt, IntPtr hwnd, int obj, int child, uint thread, uint time) {
            if (obj != 0 || child != 0) return;
            var pid = Owner(hwnd);
            if (pid != 0) (evt == 3 ? foreground : shown).Add(pid);
        };
        var focusHook = SetWinEventHook(3, 3, IntPtr.Zero, observe, 0, 0, 0);
        var showHook = SetWinEventHook(0x8002, 0x8002, IntPtr.Zero, observe, 0, 0, 0);
        try {
            if (focusHook == IntPtr.Zero || showHook == IntPtr.Zero) throw new InvalidOperationException("Cannot observe desktop window events");
            var stop = Task.Run(() => Console.ReadLine());
            Console.WriteLine("ready");
            int samples = 0;
            while (true) {
                Message msg;
                while (PeekMessage(out msg, IntPtr.Zero, 0, 0, 1)) DispatchMessage(ref msg);
                var active = Owner(GetForegroundWindow());
                if (active != 0) foreground.Add(active);
                if (!EnumWindows(delegate(IntPtr hwnd, IntPtr data) {
                    var pid = Owner(hwnd);
                    if (pid != 0) {
                        windows.Add(pid);
                        if (IsWindowVisible(hwnd)) shown.Add(pid);
                    }
                    return true;
                }, IntPtr.Zero)) throw new InvalidOperationException("Cannot enumerate desktop windows");
                samples++;
                if (stop.IsCompleted) break;
                Thread.Sleep(20);
            }
            Console.WriteLine("{\"samples\":" + samples + ",\"windows\":[" + String.Join(",", windows)
                + "],\"shown\":[" + String.Join(",", shown) + "],\"foreground\":[" + String.Join(",", foreground) + "]}");
        } finally {
            if (showHook != IntPtr.Zero) UnhookWinEvent(showHook);
            if (focusHook != IntPtr.Zero) UnhookWinEvent(focusHook);
            GC.KeepAlive(observe);
        }
    }
}
'@
[DesktopObservation]::Watch()
