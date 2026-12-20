// Standalone read-only prototype. A caller must bind job, pid and creation time
// to a trusted launch receipt; these values are not a task authorization token.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class WindowsTaskResources
{
    const uint Query = 0x1000, Synchronize = 0x100000, WaitTimeout = 258;
    const uint JobQuery = 4;
    const int MaxMembers = 512;

    [StructLayout(LayoutKind.Sequential)]
    struct MemoryCounters
    {
        public uint Size, PageFaults;
        public UIntPtr PeakWorkingSet, WorkingSet, PeakPagedPool, PagedPool,
            PeakNonPagedPool, NonPagedPool, Pagefile, PeakPagefile;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr OpenJobObject(uint access, bool inherit, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool QueryInformationJobObject(IntPtr job, int kind, IntPtr buffer, uint length, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll")]
    static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);
    [DllImport("psapi.dll", SetLastError = true)]
    static extern bool GetProcessMemoryInfo(IntPtr process, ref MemoryCounters counters, uint size);
    [DllImport("iphlpapi.dll", SetLastError = true)]
    static extern uint GetExtendedTcpTable(IntPtr table, ref int size, bool ordered, int family, int type, uint reserved);

    static void Require(bool value) { if (!value) throw new Win32Exception(Marshal.GetLastWin32Error()); }
    static IntPtr Handle(IntPtr value) { Require(value != IntPtr.Zero); return value; }
    static long Created(IntPtr process)
    {
        long created, exited, kernel, user;
        Require(GetProcessTimes(process, out created, out exited, out kernel, out user));
        return created;
    }
    static long Cpu(IntPtr process)
    {
        long created, exited, kernel, user;
        Require(GetProcessTimes(process, out created, out exited, out kernel, out user));
        return checked(kernel + user);
    }
    static bool LiveMember(IntPtr job, IntPtr process)
    {
        bool member;
        return WaitForSingleObject(process, 0) == WaitTimeout && IsProcessInJob(process, job, out member) && member;
    }
    static uint[] Members(IntPtr job)
    {
        int size = 8 + IntPtr.Size * MaxMembers;
        IntPtr data = Marshal.AllocHGlobal(size);
        try
        {
            Require(QueryInformationJobObject(job, 3, data, (uint)size, IntPtr.Zero));
            int assigned = Marshal.ReadInt32(data), count = Marshal.ReadInt32(data, 4);
            if (count < 1 || count > MaxMembers || assigned != count) throw new InvalidOperationException("Unstable Job membership");
            var result = new uint[count];
            for (int i = 0; i < count; i++) result[i] = checked((uint)Marshal.ReadIntPtr(data, 8 + IntPtr.Size * i).ToInt64());
            Array.Sort(result);
            return result;
        }
        finally { Marshal.FreeHGlobal(data); }
    }
    static bool Equal(uint[] a, uint[] b)
    {
        if (a.Length != b.Length) return false;
        for (int i = 0; i < a.Length; i++) if (a[i] != b[i]) return false;
        return true;
    }
    static void Ports(int family, HashSet<uint> members, SortedSet<int> ports)
    {
        int size = 0;
        uint code = GetExtendedTcpTable(IntPtr.Zero, ref size, false, family, 3, 0);
        if (code != 122 || size <= 0 || size > 16 * 1024 * 1024) throw new InvalidOperationException("TCP table unavailable");
        IntPtr data = Marshal.AllocHGlobal(size);
        try
        {
            code = GetExtendedTcpTable(data, ref size, false, family, 3, 0);
            if (code != 0) throw new InvalidOperationException("TCP table changed");
            int count = Marshal.ReadInt32(data);
            int row = family == 2 ? 24 : 56;
            if (count < 0 || 4L + (long)count * row > size) throw new InvalidOperationException("Invalid TCP table");
            for (int i = 0; i < count; i++)
            {
                int offset = 4 + i * row;
                int state = Marshal.ReadInt32(data, offset + (family == 2 ? 0 : 48));
                uint pid = unchecked((uint)Marshal.ReadInt32(data, offset + (family == 2 ? 20 : 52)));
                if (state != 2 || !members.Contains(pid)) continue;
                int portOffset = offset + (family == 2 ? 8 : 20);
                int port = Marshal.ReadByte(data, portOffset) * 256 + Marshal.ReadByte(data, portOffset + 1);
                if (port > 0) ports.Add(port);
            }
        }
        finally { Marshal.FreeHGlobal(data); }
    }
    static int Main(string[] args)
    {
        var handles = new List<IntPtr>();
        IntPtr job = IntPtr.Zero;
        try
        {
            Guid id; uint root; long expected;
            if (args.Length != 3 || !args[0].StartsWith(@"Local\DFSC-", StringComparison.Ordinal)
                || !Guid.TryParseExact(args[0].Substring(11), "D", out id)
                || args[0] != @"Local\DFSC-" + id.ToString("D")
                || !uint.TryParse(args[1], NumberStyles.None, CultureInfo.InvariantCulture, out root) || root == 0
                || !long.TryParse(args[2], NumberStyles.None, CultureInfo.InvariantCulture, out expected) || expected <= 0)
                return 2;
            job = Handle(OpenJobObject(JobQuery, false, args[0]));
            uint[] pids = Members(job);
            int rootIndex = Array.IndexOf(pids, root);
            if (rootIndex < 0) throw new InvalidOperationException("Root is not a Job member");
            foreach (uint pid in pids)
            {
                IntPtr process = Handle(OpenProcess(Query | Synchronize, false, pid));
                handles.Add(process);
                if (!LiveMember(job, process)) throw new InvalidOperationException("Job membership changed");
            }
            if (Created(handles[rootIndex]) != expected) throw new InvalidOperationException("Root identity changed");
            long cpuBefore = 0;
            foreach (IntPtr process in handles) cpuBefore = checked(cpuBefore + Cpu(process));
            var clock = Stopwatch.StartNew();
            Thread.Sleep(300);
            long cpuAfter = 0; ulong memory = 0;
            foreach (IntPtr process in handles)
            {
                if (!LiveMember(job, process)) throw new InvalidOperationException("Job membership changed");
                cpuAfter = checked(cpuAfter + Cpu(process));
                var counters = new MemoryCounters();
                counters.Size = (uint)Marshal.SizeOf(typeof(MemoryCounters));
                Require(GetProcessMemoryInfo(process, ref counters, counters.Size));
                memory = checked(memory + counters.WorkingSet.ToUInt64());
            }
            double seconds = clock.Elapsed.TotalSeconds;
            var ports = new SortedSet<int>();
            var members = new HashSet<uint>(pids);
            Ports(2, members, ports);
            Ports(23, members, ports);
            if (!Equal(pids, Members(job)) || Created(handles[rootIndex]) != expected)
                throw new InvalidOperationException("Job membership changed");
            foreach (IntPtr process in handles)
                if (!LiveMember(job, process)) throw new InvalidOperationException("Job membership changed");
            double cpu = (cpuAfter - cpuBefore) / 10000000.0 / seconds * 100.0;
            if (cpu < 0 || Double.IsNaN(cpu) || Double.IsInfinity(cpu)) throw new InvalidOperationException("Invalid CPU sample");
            Console.WriteLine("{\"memoryBytes\":" + memory.ToString(CultureInfo.InvariantCulture)
                + ",\"cpuPercent\":" + cpu.ToString("0.###", CultureInfo.InvariantCulture)
                + ",\"ports\":[" + String.Join(",", ports) + "],\"sampleDurationMs\":"
                + Math.Round(seconds * 1000).ToString(CultureInfo.InvariantCulture) + "}");
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.GetType().Name + ": resource sample unavailable");
            return 1;
        }
        finally
        {
            foreach (IntPtr handle in handles) CloseHandle(handle);
            if (job != IntPtr.Zero) CloseHandle(job);
        }
    }
}
