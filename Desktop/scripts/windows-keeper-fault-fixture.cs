// Acceptance-only binary. Never staged with the runtime.
using System;
using System.ComponentModel;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;

internal static class WindowsKeeperFaultFixture
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr OpenJobObject(uint access, bool inherit, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder image, ref uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetProcessTimes(IntPtr process, out long started, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr handle);

    static void Require(bool ok)
    {
        if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error());
    }

    static void Mark(string value)
    {
        Console.WriteLine(value);
        Console.Out.Flush();
    }

    public static int Main(string[] args)
    {
        uint pid;
        long birth;
        Guid generation;
        if (args.Length != 4 || !args[0].StartsWith(@"Local\DFSC-", StringComparison.Ordinal)
            || !Guid.TryParseExact(args[0].Substring(11), "D", out generation)
            || !uint.TryParse(args[2], NumberStyles.None, CultureInfo.InvariantCulture, out pid) || pid == 0
            || !long.TryParse(args[3], NumberStyles.None, CultureInfo.InvariantCulture, out birth) || birth <= 0) return 2;

        IntPtr job = IntPtr.Zero, keeper = IntPtr.Zero;
        int result = 0;
        try
        {
            // QUERY only; keep the named Job alive while the real keeper dies.
            job = OpenJobObject(4, false, args[0]);
            Require(job != IntPtr.Zero);
            Mark("job-held");
            // SYNCHRONIZE | QUERY_LIMITED_INFORMATION | TERMINATE, on one handle.
            keeper = OpenProcess(0x101001, false, pid);
            Require(keeper != IntPtr.Zero);
            var image = new StringBuilder(32768);
            uint length = (uint)image.Capacity;
            Require(QueryFullProcessImageName(keeper, 0, image, ref length));
            long started, exited, kernel, user;
            Require(GetProcessTimes(keeper, out started, out exited, out kernel, out user));
            if (started != birth || !string.Equals(image.ToString(), args[1], StringComparison.OrdinalIgnoreCase))
            {
                Mark("identity-mismatch");
                result = 3;
            }
            else
            {
                if (WaitForSingleObject(keeper, 0) != 0x102) throw new InvalidOperationException("Keeper was not live");
                Mark("identity-verified");
                Require(TerminateProcess(keeper, 1));
                if (WaitForSingleObject(keeper, 5000) != 0) throw new TimeoutException("Keeper exit was not observed");
                Mark("retained:" + pid.ToString(CultureInfo.InvariantCulture));
                Console.ReadLine();
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            result = 1;
        }
        finally
        {
            if (keeper != IntPtr.Zero && !CloseHandle(keeper)) result = 1;
            if (job != IntPtr.Zero && !CloseHandle(job)) result = 1;
        }
        return result;
    }
}
