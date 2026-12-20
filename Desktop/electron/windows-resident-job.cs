using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class DfscResidentJob
{
    const uint Synchronize = 0x00100000;
    const uint WaitSignaled = 0;
    const uint WaitAbandoned = 0x80;
    const uint WaitTimeout = 0x102;
    const uint Infinite = 0xFFFFFFFF;
    const uint JobAssignProcess = 1;
    const uint JobQuery = 4;
    const uint ProcessQueryLimitedInformation = 0x1000;
    const uint KillOnJobClose = 0x2000;
    const uint CreateSuspended = 0x4;
    const uint CreateNoWindow = 0x08000000;
    const uint ExtendedStartupInfoPresent = 0x00080000;
    const uint StartfUseStdHandles = 0x100;
    const int JobList = 0x2000D;
    const int HandleList = 0x20002;
    const int ErrorFileNotFound = 2;
    const int ErrorAlreadyExists = 183;
    const int BasicAccountingInformation = 1;
    const int ExtendedLimitInformation = 9;
    const uint LockTimeoutMs = 5000;
    const int DrainTimeoutMs = 5000;
    const uint TerminationCode = 1;
    const int HelperErrorCode = 125;

    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits
    {
        public BasicLimits Basic;
        public ulong Reads, Writes, Other, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Accounting
    {
        public long UserTime, KernelTime, PeriodUserTime, PeriodKernelTime;
        public uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Startup
    {
        public uint Size;
        public string Reserved, Desktop, Title;
        public uint X, Y, XSize, YSize, XChars, YChars, Fill, Flags;
        public ushort Show, ReservedSize;
        public IntPtr ReservedData, Input, Output, Error;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct StartupEx
    {
        public Startup Info;
        public IntPtr Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo
    {
        public IntPtr Process, Thread;
        public uint Pid, ThreadId;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateJobObject(IntPtr security, string name);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr OpenJobObject(uint access, bool inherit, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits info, uint length);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool QueryInformationJobObject(IntPtr job, int kind, out Accounting info, uint length, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateMutex(IntPtr security, bool initialOwner, string name);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr OpenMutex(uint access, bool inherit, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool ReleaseMutex(IntPtr mutex);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateEvent(IntPtr security, bool manualReset, bool initialState, string name);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr OpenEvent(uint access, bool inherit, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetEvent(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, uint flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value,
        IntPtr size, IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll")]
    static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcess(string executable, StringBuilder command, IntPtr processAttributes,
        IntPtr threadAttributes, bool inherit, uint flags, IntPtr environment, string cwd,
        ref StartupEx startup, out ProcessInfo process);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForMultipleObjects(uint count, IntPtr[] handles, bool waitAll, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")]
    static extern uint GetCurrentProcessId();
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetProcessTimes(IntPtr process, out long started, out long finished, out long kernel, out long user);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr GetStdHandle(int id);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool DuplicateHandle(IntPtr sourceProcess, IntPtr source, IntPtr targetProcess,
        out IntPtr target, uint access, bool inherit, uint options);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateFile(string path, uint access, uint share, IntPtr security, uint disposition,
        uint attributes, IntPtr template);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    static void Require(bool success)
    {
        if (!success) throw new Win32Exception(Marshal.GetLastWin32Error());
    }

    static bool IsHandle(IntPtr handle) { return handle != IntPtr.Zero && handle != new IntPtr(-1); }

    static IntPtr RequireHandle(IntPtr handle)
    {
        Require(IsHandle(handle));
        return handle;
    }

    static void Close(ref IntPtr handle)
    {
        if (IsHandle(handle)) CloseHandle(handle);
        handle = IntPtr.Zero;
    }

    static void RequireNew(IntPtr handle)
    {
        int error = Marshal.GetLastWin32Error();
        if (!IsHandle(handle) || error == ErrorAlreadyExists) throw new Win32Exception(error);
    }

    static bool HasGuidSuffix(string value, string prefix)
    {
        Guid guid;
        return value.StartsWith(prefix, StringComparison.Ordinal)
            && Guid.TryParseExact(value.Substring(prefix.Length), "D", out guid)
            && value == prefix + guid.ToString("D");
    }

    static long ProcessStarted(IntPtr process)
    {
        long started, finished, kernel, user;
        Require(GetProcessTimes(process, out started, out finished, out kernel, out user));
        return started;
    }

    static bool IsLive(IntPtr process) { return WaitForSingleObject(process, 0) == WaitTimeout; }

    static void Enter(IntPtr mutex)
    {
        uint result = WaitForSingleObject(mutex, LockTimeoutMs);
        if (result == WaitTimeout) throw new TimeoutException();
        Require(result == WaitSignaled || result == WaitAbandoned);
    }

    static void ConfigureJob(IntPtr job)
    {
        var limits = new ExtendedLimits();
        limits.Basic.Flags = KillOnJobClose;
        Require(SetInformationJobObject(job, ExtendedLimitInformation, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits))));
    }

    static void DrainJob(IntPtr job)
    {
        Require(TerminateJobObject(job, TerminationCode));
        var elapsed = Stopwatch.StartNew();
        for (;;)
        {
            if (ActiveProcesses(job) == 0) return;
            if (elapsed.ElapsedMilliseconds >= DrainTimeoutMs) throw new TimeoutException();
            Thread.Sleep(20);
        }
    }

    static uint ActiveProcesses(IntPtr job)
    {
        Accounting info;
        Require(QueryInformationJobObject(job, BasicAccountingInformation, out info,
            (uint)Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero));
        return info.ActiveProcesses;
    }

    static void ReadRelease()
    {
        using (var input = Console.OpenStandardInput(0))
        {
            int head = input.ReadByte();
            if (head == -1) return;
            if (head != 'r') throw new InvalidDataException();
            foreach (char expected in "elease\n")
                if (input.ReadByte() != expected) throw new InvalidDataException();
        }
    }

    static void Reply(string value)
    {
        Console.WriteLine(value);
        Console.Out.Flush();
    }

    static int Hold(string name)
    {
        IntPtr generation = IntPtr.Zero, gate = IntPtr.Zero, revoked = IntPtr.Zero;
        try
        {
            generation = CreateJobObject(IntPtr.Zero, name);
            RequireNew(generation);
            ConfigureJob(generation);
            gate = CreateMutex(IntPtr.Zero, false, name + "-launch");
            RequireNew(gate);
            revoked = CreateEvent(IntPtr.Zero, true, false, name + "-released");
            RequireNew(revoked);
            string quotedName = "\"" + name.Replace("\\", "\\\\") + "\"";
            try
            {
                Reply("{\"type\":\"ready\",\"job\":" + quotedName + ",\"pid\":" + GetCurrentProcessId()
                    + ",\"started\":\"" + ProcessStarted(GetCurrentProcess()).ToString(CultureInfo.InvariantCulture) + "\"}");
                ReadRelease();
            }
            finally
            {
                // Revoke before taking the lock. A launch waiting on the gate cannot slip ahead of release.
                Require(SetEvent(revoked));
                Enter(gate);
                try { DrainJob(generation); }
                finally { Require(ReleaseMutex(gate)); }
            }
            Reply("{\"type\":\"released\",\"job\":" + quotedName + ",\"active\":0}");
            return 0;
        }
        finally
        {
            Close(ref revoked);
            Close(ref gate);
            Close(ref generation);
        }
    }

    static IntPtr DuplicateStandardHandle(int index)
    {
        IntPtr original = GetStdHandle(-10 - index);
        IntPtr fallback = IntPtr.Zero;
        try
        {
            if (!IsHandle(original))
            {
                fallback = RequireHandle(CreateFile("NUL", index == 0 ? 0x80000000 : 0x40000000, 3,
                    IntPtr.Zero, 3, 0x80, IntPtr.Zero));
                original = fallback;
            }
            IntPtr self = GetCurrentProcess(), copy;
            Require(DuplicateHandle(self, original, self, out copy, 0, true, 2));
            return copy;
        }
        finally { Close(ref fallback); }
    }

    static string Quote(string value)
    {
        var text = new StringBuilder("\"");
        int slashes = 0;
        foreach (char character in value)
        {
            if (character == '\\') { slashes++; continue; }
            text.Append('\\', character == '"' ? 2 * slashes + 1 : slashes).Append(character);
            slashes = 0;
        }
        return text.Append('\\', 2 * slashes).Append('"').ToString();
    }

    static IntPtr HandleArray(IntPtr[] handles)
    {
        IntPtr buffer = Marshal.AllocHGlobal(IntPtr.Size * handles.Length);
        Marshal.Copy(handles, 0, buffer, handles.Length);
        return buffer;
    }

    static ProcessInfo StartSuspended(IntPtr generation, IntPtr invocation, string[] args, int executableIndex)
    {
        string executable = args[executableIndex];
        if (!Path.IsPathRooted(executable) || !string.Equals(Path.GetExtension(executable), ".exe", StringComparison.OrdinalIgnoreCase)
            || !string.Equals(Path.GetFullPath(executable), executable, StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException();
        var command = new StringBuilder(Quote(executable));
        for (int i = executableIndex + 1; i < args.Length; i++) command.Append(' ').Append(Quote(args[i]));
        if (command.Length >= 32767) throw new ArgumentException();

        var handles = new IntPtr[3];
        IntPtr attributes = IntPtr.Zero, jobList = IntPtr.Zero, handleList = IntPtr.Zero;
        bool initialized = false;
        try
        {
            for (int i = 0; i < handles.Length; i++) handles[i] = DuplicateStandardHandle(i);
            var startup = new StartupEx();
            startup.Info.Size = (uint)Marshal.SizeOf(typeof(StartupEx));
            startup.Info.Flags = StartfUseStdHandles;
            startup.Info.Input = handles[0];
            startup.Info.Output = handles[1];
            startup.Info.Error = handles[2];
            IntPtr size = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref size);
            if (size == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
            attributes = Marshal.AllocHGlobal(size);
            Require(InitializeProcThreadAttributeList(attributes, 2, 0, ref size));
            initialized = true;
            jobList = HandleArray(new[] { generation, invocation });
            handleList = HandleArray(handles);
            Require(UpdateProcThreadAttribute(attributes, 0, new IntPtr(JobList), jobList,
                new IntPtr(2 * IntPtr.Size), IntPtr.Zero, IntPtr.Zero));
            Require(UpdateProcThreadAttribute(attributes, 0, new IntPtr(HandleList), handleList,
                new IntPtr(handles.Length * IntPtr.Size), IntPtr.Zero, IntPtr.Zero));
            startup.Attributes = attributes;
            ProcessInfo child;
            Require(CreateProcess(executable, command, IntPtr.Zero, IntPtr.Zero, true,
                CreateNoWindow | ExtendedStartupInfoPresent | CreateSuspended, IntPtr.Zero, null, ref startup, out child));
            return child;
        }
        finally
        {
            if (initialized) DeleteProcThreadAttributeList(attributes);
            if (attributes != IntPtr.Zero) Marshal.FreeHGlobal(attributes);
            if (jobList != IntPtr.Zero) Marshal.FreeHGlobal(jobList);
            if (handleList != IntPtr.Zero) Marshal.FreeHGlobal(handleList);
            for (int i = 0; i < handles.Length; i++) Close(ref handles[i]);
        }
    }

    static void RequireOpenGeneration(IntPtr keeper, IntPtr revoked)
    {
        if (!IsLive(keeper) || WaitForSingleObject(revoked, 0) != WaitTimeout)
            throw new InvalidOperationException();
    }

    static bool ParsePid(string value, out uint pid)
    {
        return uint.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out pid) && pid > 0;
    }

    static int Launch(string name, string[] args)
    {
        uint keeperPid;
        long expectedStarted;
        if (args.Length < 6 || !ParsePid(args[2], out keeperPid)
            || !long.TryParse(args[3], NumberStyles.None, CultureInfo.InvariantCulture, out expectedStarted)
            || expectedStarted <= 0)
            return HelperErrorCode;
        int delimiter = 4;
        string reportName = null, invocationName = null;
        bool reportIdentity = false;
        while (delimiter + 2 < args.Length && args[delimiter] != "--")
        {
            string option = args[delimiter], value = args[delimiter + 1];
            if (option == "--status" && reportName == null && HasGuidSuffix(value, "dfsc-resident-launch-"))
                reportName = value;
            else if (option == "--invocation" && invocationName == null && HasGuidSuffix(value, @"Local\DFSC-") && value != name)
                invocationName = value;
            else if (option == "--identity" && !reportIdentity && value == "1")
                reportIdentity = true;
            else return HelperErrorCode;
            delimiter += 2;
        }
        if (delimiter + 1 >= args.Length || args[delimiter] != "--") return HelperErrorCode;

        IntPtr keeper = IntPtr.Zero, generation = IntPtr.Zero, invocation = IntPtr.Zero;
        IntPtr gate = IntPtr.Zero, revoked = IntPtr.Zero;
        ProcessInfo child = new ProcessInfo();
        StreamWriter report = null;
        try
        {
            if (reportName != null)
            {
                var pipe = new NamedPipeClientStream(".", reportName, PipeDirection.Out);
                try
                {
                    pipe.Connect(2000);
                    report = new StreamWriter(pipe, new UTF8Encoding(false));
                }
                catch { pipe.Dispose(); throw; }
            }
            keeper = RequireHandle(OpenProcess(ProcessQueryLimitedInformation | Synchronize, false, keeperPid));
            if (ProcessStarted(keeper) != expectedStarted) throw new InvalidOperationException();
            gate = RequireHandle(OpenMutex(Synchronize | 1, false, name + "-launch"));
            revoked = RequireHandle(OpenEvent(Synchronize, false, name + "-released"));
            Enter(gate);
            try
            {
                RequireOpenGeneration(keeper, revoked);
                generation = RequireHandle(OpenJobObject(JobAssignProcess, false, name));
                invocation = CreateJobObject(IntPtr.Zero, invocationName);
                if (invocationName == null) RequireHandle(invocation);
                else RequireNew(invocation);
                ConfigureJob(invocation);
                child = StartSuspended(generation, invocation, args, delimiter + 1);
                // Do not extend the generation's lifetime past preparation, even if this wrapper lives longer.
                Close(ref generation);
                RequireOpenGeneration(keeper, revoked);
                Require(ResumeThread(child.Thread) != Infinite);
            }
            finally { Require(ReleaseMutex(gate)); }
            if (report != null)
            {
                report.WriteLine("{\"type\":\"started\",\"pid\":" + child.Pid
                    + (reportIdentity ? ",\"created\":\"" + ProcessStarted(child.Process).ToString(CultureInfo.InvariantCulture) + "\"" : "")
                    + "}");
                report.Dispose();
                report = null;
            }

            // A crashed keeper triggers local cleanup even if a concurrent observer briefly holds a Job handle.
            uint completed = WaitForMultipleObjects(2, new[] { keeper, child.Process }, false, Infinite);
            if (completed != WaitSignaled + 1) throw new InvalidOperationException();
            uint code;
            Require(GetExitCodeProcess(child.Process, out code));
            DrainJob(invocation);
            return unchecked((int)code);
        }
        catch
        {
            if (report != null)
            {
                try { report.WriteLine("{\"type\":\"failed\"}"); }
                catch (IOException) { }
            }
            throw;
        }
        finally
        {
            // Releasing our kill-on-close handle also covers forced wrapper termination.
            Close(ref invocation);
            Close(ref child.Thread);
            Close(ref child.Process);
            Close(ref generation);
            Close(ref revoked);
            Close(ref gate);
            Close(ref keeper);
            if (report != null)
            {
                try { report.Dispose(); }
                catch (IOException) { }
            }
        }
    }

    static int Members(string name, string[] args)
    {
        IntPtr generation = RequireHandle(OpenJobObject(JobQuery, false, name));
        try
        {
            for (int i = 2; i < args.Length; i++)
            {
                uint pid;
                if (!ParsePid(args[i], out pid)) return HelperErrorCode;
                IntPtr process = RequireHandle(OpenProcess(ProcessQueryLimitedInformation | Synchronize, false, pid));
                try
                {
                    bool isMember;
                    Require(IsProcessInJob(process, generation, out isMember));
                    if (!isMember || !IsLive(process)) return 1;
                }
                finally { Close(ref process); }
            }
            return 0;
        }
        finally { Close(ref generation); }
    }

    // Return 2 separately from a live zero-count Job. After the keeper exits,
    // the caller may prove retirement this way, but it is not a clean release receipt.
    static int VerifyEmpty(string name)
    {
        IntPtr job = OpenJobObject(JobQuery, false, name);
        if (!IsHandle(job))
        {
            int error = Marshal.GetLastWin32Error();
            if (error == ErrorFileNotFound) return 2;
            throw new Win32Exception(error);
        }
        try { return ActiveProcesses(job) == 0 ? 0 : 1; }
        finally { Close(ref job); }
    }

    public static int Main(string[] args)
    {
        if (args.Length < 2 || !HasGuidSuffix(args[1], @"Local\DFSC-")) return HelperErrorCode;
        try
        {
            if (args[0] == "hold" && args.Length == 2) return Hold(args[1]);
            if (args[0] == "launch") return Launch(args[1], args);
            if (args[0] == "members" && args.Length > 2) return Members(args[1], args);
            if (args[0] == "verify-empty" && args.Length == 2) return VerifyEmpty(args[1]);
            return HelperErrorCode;
        }
        catch (Exception error)
        {
            var native = error as Win32Exception;
            // Do not print argv, executable paths, or environment values.
            Console.Error.WriteLine("Windows resident Job {0} failed ({1}{2}).",
                args[0] == "hold" || args[0] == "launch" || args[0] == "members" || args[0] == "verify-empty" ? args[0] : "operation",
                error.GetType().Name, native == null ? "" : ": " + native.NativeErrorCode);
            return HelperErrorCode;
        }
    }
}
