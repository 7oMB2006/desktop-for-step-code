// Acceptance-only binary. Never staged with the runtime.
using System;
using System.Collections.Generic;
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

    // Keep the original process object until its fixture marker has been checked.
    // Never reopen a historical PID, which may already refer to another process.
    static int Observe(string expectedImage)
    {
        var watched = new Dictionary<uint, KeyValuePair<long, IntPtr>>();
        string line;
        int result = 0;
        try
        {
            while ((line = Console.ReadLine()) != null)
            {
                try
                {
                    string[] fields = line.Split(' ');
                    uint pid;
                    if (fields.Length < 2 || !uint.TryParse(fields[1], NumberStyles.None, CultureInfo.InvariantCulture, out pid) || pid == 0)
                        throw new InvalidOperationException("Invalid observer request");
                    if (fields[0] == "watch" && fields.Length == 2)
                    {
                        IntPtr process = OpenProcess(0x101000, false, pid); // SYNCHRONIZE | QUERY_LIMITED_INFORMATION
                        Require(process != IntPtr.Zero);
                        try
                        {
                            var image = new StringBuilder(32768);
                            uint length = (uint)image.Capacity;
                            Require(QueryFullProcessImageName(process, 0, image, ref length));
                            if (!string.Equals(image.ToString(), expectedImage, StringComparison.OrdinalIgnoreCase))
                                throw new InvalidOperationException("Unexpected fixture image");
                            long started, exited, kernel, user;
                            Require(GetProcessTimes(process, out started, out exited, out kernel, out user));
                            if (WaitForSingleObject(process, 0) != 0x102)
                                throw new InvalidOperationException("Fixture was not live at registration");
                            watched.Add(pid, new KeyValuePair<long, IntPtr>(started, process));
                            process = IntPtr.Zero;
                            Mark(started.ToString(CultureInfo.InvariantCulture));
                        }
                        finally { if (process != IntPtr.Zero) Require(CloseHandle(process)); }
                    }
                    else if (fields[0] == "exited" && fields.Length == 3)
                    {
                        KeyValuePair<long, IntPtr> identity;
                        if (!watched.TryGetValue(pid, out identity) ||
                            identity.Key.ToString(CultureInfo.InvariantCulture) != fields[2])
                            throw new InvalidOperationException("Fixture identity mismatch");
                        uint status = WaitForSingleObject(identity.Value, 0);
                        if (status != 0 && status != 0x102) throw new Win32Exception(Marshal.GetLastWin32Error());
                        Mark(status == 0 ? "exited" : "live");
                    }
                    else throw new InvalidOperationException("Invalid observer request");
                }
                catch (Exception error) { Mark("error:" + error.Message); }
            }
        }
        finally
        {
            foreach (var identity in watched.Values)
                if (!CloseHandle(identity.Value)) result = 1;
        }
        return result;
    }

    public static int Main(string[] args)
    {
        if (args.Length == 2 && args[0] == "observe") return Observe(args[1]);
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
