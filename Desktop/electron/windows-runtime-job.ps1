param([string]$Spec, [string]$Verify, [string]$PreviewJob, [int]$PreviewPort, [long]$PreviewStartedAt,
  [string]$CheckNoPayload, [int]$RootPid, [string]$BuildHookJob)
$ErrorActionPreference = 'Stop'
$source = @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class DfscRuntimeJob {
  [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
    public long ProcessTime, JobTime;
    public uint Flags;
    public UIntPtr MinWorkingSet, MaxWorkingSet;
    public uint ActiveLimit;
    public UIntPtr Affinity;
    public uint Priority, Scheduling;
  }
  [StructLayout(LayoutKind.Sequential)] struct IoCounters {
    public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
  }
  [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
    public BasicLimits Basic;
    public IoCounters Io;
    public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
  }
  [StructLayout(LayoutKind.Sequential)] struct Accounting {
    public long UserTime, KernelTime, PeriodUserTime, PeriodKernelTime;
    public uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
  }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct Startup {
    public uint Size;
    public string Reserved, Desktop, Title;
    public uint X, Y, Width, Height, XChars, YChars, Fill, Flags;
    public ushort Show, ReservedBytes;
    public IntPtr ReservedData, Input, Output, Error;
  }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo {
    public IntPtr Process, Thread;
    public uint Pid, Tid;
  }
  [StructLayout(LayoutKind.Sequential)] struct StartupEx {
    public Startup Info;
    public IntPtr Attributes;
  }
  [StructLayout(LayoutKind.Sequential)] struct HookCompletionPort {
    public IntPtr Key, Port;
  }
  [StructLayout(LayoutKind.Sequential)] struct HookPipeSecurity {
    public int Length;
    public IntPtr Descriptor;
    public bool Inherit;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr OpenJobObject(uint access, bool inherit, string name);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int type, ref ExtendedLimits info, uint length);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job, int type, out Accounting info, uint length, IntPtr returned);
  [DllImport("kernel32.dll", EntryPoint="QueryInformationJobObject", SetLastError=true)] static extern bool QueryJobList(IntPtr job, int type, IntPtr info, uint length, IntPtr returned);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateJobObject(IntPtr job, uint code);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder image, ref uint size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, uint flags, ref IntPtr size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);
  [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcess(string app, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes, bool inherit, uint flags, IntPtr env, string cwd, ref StartupEx startup, out ProcessInfo process);
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int id);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", EntryPoint="SetInformationJobObject", SetLastError=true)] static extern bool SetHookCompletionPort(IntPtr job, int type, ref HookCompletionPort info, uint length);
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateIoCompletionPort(IntPtr file, IntPtr port, UIntPtr key, uint threads);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetQueuedCompletionStatus(IntPtr port, out uint message, out UIntPtr key, out IntPtr value, uint timeout);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool CreatePipe(out IntPtr read, out IntPtr write, ref HookPipeSecurity security, uint size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool WriteFile(IntPtr handle, byte[] bytes, uint length, out uint written, IntPtr overlapped);
  static void Require(bool success) { if (!success) throw new Win32Exception(Marshal.GetLastWin32Error()); }
  static string Quote(string value) {
    var text = new StringBuilder("\""); int slashes = 0;
    foreach (char character in value) {
      if (character == '\\') { slashes++; continue; }
      if (character == '"') { text.Append('\\', slashes * 2 + 1); text.Append('"'); slashes = 0; continue; }
      text.Append('\\', slashes); slashes = 0; text.Append(character);
    }
    return text.Append('\\', slashes * 2).Append('"').ToString();
  }
  static uint ActiveProcesses(IntPtr job) {
    Accounting info;
    Require(QueryInformationJobObject(job, 1, out info, (uint)Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero));
    return info.ActiveProcesses;
  }
  static bool Empty(IntPtr job) { return ActiveProcesses(job) == 0; }
  static int[] Pids(IntPtr job) {
    const int capacity = 16;
    int bytes = 8 + IntPtr.Size * capacity;
    IntPtr list = Marshal.AllocHGlobal(bytes);
    try {
      if (!QueryJobList(job, 3, list, (uint)bytes, IntPtr.Zero)) return null;
      int count = Marshal.ReadInt32(list, 4);
      if (count < 1 || count > capacity || count != Marshal.ReadInt32(list)) return null;
      int[] pids = new int[count];
      for (int i = 0; i < count; i++) pids[i] = Marshal.ReadIntPtr(list, 8 + IntPtr.Size * i).ToInt32();
      Array.Sort(pids);
      return pids;
    } finally { Marshal.FreeHGlobal(list); }
  }
  static bool LiveMember(IntPtr job, IntPtr process) {
    bool belongs;
    return WaitForSingleObject(process, 0) == 258 && IsProcessInJob(process, job, out belongs) && belongs;
  }
  public static bool NoPayload(string name, int rootPid) {
    IntPtr job = OpenJobObject(4, false, name);
    if (job == IntPtr.Zero) return false;
    var handles = new System.Collections.Generic.List<IntPtr>();
    try {
      int[] before = Pids(job);
      if (before == null || Array.IndexOf(before, rootPid) < 0) return false;
      string console = System.IO.Path.Combine(Environment.SystemDirectory, "conhost.exe");
      foreach (int pid in before) {
        IntPtr process = OpenProcess(0x101000, false, pid);
        if (process == IntPtr.Zero) return false;
        handles.Add(process);
        if (!LiveMember(job, process)) return false;
        if (pid == rootPid) continue;
        // Windows adds its own console host even for some hidden child launches.
        var image = new StringBuilder(1024); uint size = (uint)image.Capacity;
        if (!QueryFullProcessImageName(process, 0, image, ref size)
          || !String.Equals(image.ToString(), console, StringComparison.OrdinalIgnoreCase)) return false;
      }
      int[] after = Pids(job);
      if (after == null || before.Length != after.Length || ActiveProcesses(job) != before.Length) return false;
      for (int i = 0; i < before.Length; i++)
        if (before[i] != after[i] || !LiveMember(job, handles[i])) return false;
      return true;
    } finally {
      foreach (IntPtr handle in handles) CloseHandle(handle);
      CloseHandle(job);
    }
  }
  public static bool Released(string name) {
    IntPtr job = OpenJobObject(4, false, name);
    if (job == IntPtr.Zero) {
      if (Marshal.GetLastWin32Error() == 2) return true;
      throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    try {
      for (int i = 0; i < 100; i++) { if (Empty(job)) return true; Thread.Sleep(50); }
      return false;
    } finally { CloseHandle(job); }
  }
  public static bool OwnsListeners(string name, int[] pids, long startedAt) {
    IntPtr job = OpenJobObject(4, false, name);
    if (job == IntPtr.Zero) return false;
    try {
      foreach (int pid in pids) {
        IntPtr handle = OpenProcess(0x1000, false, pid);
        if (handle == IntPtr.Zero) return false;
        try {
          bool belongs;
          if (!IsProcessInJob(handle, job, out belongs) || !belongs) return false;
          using (var process = System.Diagnostics.Process.GetProcessById(pid)) {
            if (process.StartTime.ToUniversalTime() < new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddMilliseconds(startedAt))
              return false;
          }
        } finally { CloseHandle(handle); }
      }
      return pids.Length > 0;
    } finally { CloseHandle(job); }
  }
  public static int Run(string name, string executable, string[] args, string cwd) {
    var command = new StringBuilder(Quote(executable));
    foreach (string arg in args) command.Append(" ").Append(Quote(arg));
    if (command.Length + 1 > 32767) throw new InvalidOperationException("Runtime command line exceeds Windows limit");
    IntPtr job = CreateJobObject(IntPtr.Zero, name);
    if (job == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
    ProcessInfo process = new ProcessInfo();
    IntPtr attributes = IntPtr.Zero, jobList = IntPtr.Zero;
    bool initialized = false;
    try {
      var limits = new ExtendedLimits(); limits.Basic.Flags = 0x2000;
      Require(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits))));
      var startup = new StartupEx(); startup.Info.Size = (uint)Marshal.SizeOf(typeof(StartupEx)); startup.Info.Flags = 0x100;
      startup.Info.Input = GetStdHandle(-10); startup.Info.Output = GetStdHandle(-11); startup.Info.Error = GetStdHandle(-12);
      foreach (IntPtr handle in new [] {startup.Info.Input, startup.Info.Output, startup.Info.Error}) Require(SetHandleInformation(handle, 1, 1));
      IntPtr size = IntPtr.Zero;
      InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
      attributes = Marshal.AllocHGlobal(size);
      Require(InitializeProcThreadAttributeList(attributes, 1, 0, ref size)); initialized = true;
      jobList = Marshal.AllocHGlobal(IntPtr.Size); Marshal.WriteIntPtr(jobList, job);
      Require(UpdateProcThreadAttribute(attributes, 0, new IntPtr(0x2000D), jobList, new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero));
      startup.Attributes = attributes;
      // Atomic job assignment also covers cancellation during process creation.
      Require(CreateProcess(executable, command, IntPtr.Zero, IntPtr.Zero, true, 0x08080004, IntPtr.Zero, cwd, ref startup, out process));
      Console.Out.WriteLine("{\"type\":\"dfsc_runtime_job\",\"job\":\"" + name.Replace("\\", "\\\\") + "\",\"pid\":" + process.Pid + "}");
      Console.Out.Flush();
      if (ResumeThread(process.Thread) == uint.MaxValue) throw new Win32Exception(Marshal.GetLastWin32Error());
      WaitForSingleObject(process.Process, uint.MaxValue);
      uint code; Require(GetExitCodeProcess(process.Process, out code));
      Require(TerminateJobObject(job, 0));
      for (int i = 0; i < 100 && !Empty(job); i++) Thread.Sleep(50);
      if (!Empty(job)) throw new InvalidOperationException("Runtime job release unconfirmed");
      return unchecked((int)code);
    } finally {
      if (process.Process != IntPtr.Zero) { TerminateProcess(process.Process, 1); CloseHandle(process.Process); }
      if (process.Thread != IntPtr.Zero) CloseHandle(process.Thread);
      if (initialized) DeleteProcThreadAttributeList(attributes);
      if (attributes != IntPtr.Zero) Marshal.FreeHGlobal(attributes);
      if (jobList != IntPtr.Zero) Marshal.FreeHGlobal(jobList);
      CloseHandle(job);
    }
  }

  const int HookMemberLimit = 2048;
  static Accounting HookAccounting(IntPtr job) {
    Accounting info;
    Require(QueryInformationJobObject(job, 1, out info, (uint)Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero));
    return info;
  }
  static void RememberHookMember(IntPtr job, Dictionary<int, IntPtr> members, int pid) {
    if (pid <= 0 || members.ContainsKey(pid) || members.Count == HookMemberLimit) return;
    IntPtr process = OpenProcess(0x101000, false, pid); // SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION
    if (process == IntPtr.Zero) return;
    bool belongs;
    if (IsProcessInJob(process, job, out belongs) && belongs) members.Add(pid, process);
    else CloseHandle(process);
  }
  static bool ObserveHookMember(IntPtr job, IntPtr port, Dictionary<int, IntPtr> members, uint wait) {
    uint message; UIntPtr key; IntPtr value;
    if (!GetQueuedCompletionStatus(port, out message, out key, out value, wait)) {
      if (Marshal.GetLastWin32Error() == 258) return false;
      throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    if (message == 6) RememberHookMember(job, members, value.ToInt32()); // JOB_OBJECT_MSG_NEW_PROCESS
    return true;
  }
  static void SnapshotHookMembers(IntPtr job, Dictionary<int, IntPtr> members) {
    int bytes = 8 + IntPtr.Size * HookMemberLimit;
    IntPtr list = Marshal.AllocHGlobal(bytes);
    try {
      // An incomplete list is not proof either way; the lifetime count below must still match.
      if (!QueryJobList(job, 3, list, (uint)bytes, IntPtr.Zero)) return;
      int count = Marshal.ReadInt32(list, 4);
      if (count < 0 || count > HookMemberLimit) throw new InvalidDataException();
      for (int i = 0; i < count; i++) RememberHookMember(job, members, Marshal.ReadIntPtr(list, 8 + IntPtr.Size * i).ToInt32());
    } finally { Marshal.FreeHGlobal(list); }
  }
  static bool ReleaseHookJob(IntPtr job, IntPtr port, Dictionary<int, IntPtr> members) {
    uint assigned = uint.MaxValue;
    try {
      assigned = HookAccounting(job).TotalProcesses;
      for (int i = 0; i < HookMemberLimit && ObserveHookMember(job, port, members, 0); i++) {}
      SnapshotHookMembers(job, members);
    } finally {
      Require(TerminateJobObject(job, 0));
    }
    var waiting = Stopwatch.StartNew();
    foreach (IntPtr member in members.Values)
      if (WaitForSingleObject(member, (uint)Math.Max(0, 5000 - waiting.ElapsedMilliseconds)) != 0) return false;
    var after = HookAccounting(job);
    // Job accounting can say "empty" before process handles signal. It is only a coverage check.
    return assigned == members.Count && after.TotalProcesses == assigned && after.ActiveProcesses == 0;
  }
  public static int RunHook(string token, string executable, string[] args, string cwd, byte[] payload, BinaryReader control) {
    var command = new StringBuilder(Quote(executable));
    foreach (string arg in args) command.Append(" ").Append(Quote(arg));
    if (command.Length + 1 > 32767) return DfscHookJob.NotStarted;
    var cancelled = 0;
    var payloadDelivered = payload.Length == 0 ? 1 : 0;
    var watch = new Thread(() => {
      try { control.ReadByte(); } catch (IOException) {}
      Interlocked.Exchange(ref cancelled, 1);
    });
    watch.IsBackground = true;
    watch.Start();
    IntPtr job = IntPtr.Zero, port = IntPtr.Zero, attributes = IntPtr.Zero, list = IntPtr.Zero, inheritance = IntPtr.Zero;
    IntPtr read = IntPtr.Zero, write = IntPtr.Zero;
    var process = new ProcessInfo();
    var members = new Dictionary<int, IntPtr>();
    bool initialized = false, released = false;
    int result = DfscHookJob.NotStarted;
    try {
      job = CreateJobObject(IntPtr.Zero, null);
      Require(job != IntPtr.Zero);
      var limits = new ExtendedLimits(); limits.Basic.Flags = 0x2000;
      Require(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits))));
      port = CreateIoCompletionPort(new IntPtr(-1), IntPtr.Zero, UIntPtr.Zero, 1);
      Require(port != IntPtr.Zero);
      var completion = new HookCompletionPort { Key = job, Port = port };
      Require(SetHookCompletionPort(job, 7, ref completion, (uint)Marshal.SizeOf(typeof(HookCompletionPort))));
      var security = new HookPipeSecurity { Length = Marshal.SizeOf(typeof(HookPipeSecurity)), Inherit = true };
      Require(CreatePipe(out read, out write, ref security, 0));
      Require(SetHandleInformation(write, 1, 0));
      var startup = new StartupEx(); startup.Info.Size = (uint)Marshal.SizeOf(typeof(StartupEx)); startup.Info.Flags = 0x100;
      startup.Info.Input = read; startup.Info.Output = GetStdHandle(-11); startup.Info.Error = GetStdHandle(-12);
      var inherited = new [] {startup.Info.Input, startup.Info.Output, startup.Info.Error};
      inheritance = Marshal.AllocHGlobal(IntPtr.Size * inherited.Length);
      for (int i = 0; i < inherited.Length; i++) {
        Require(SetHandleInformation(inherited[i], 1, 1));
        Marshal.WriteIntPtr(inheritance, i * IntPtr.Size, inherited[i]);
      }
      IntPtr size = IntPtr.Zero;
      InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref size);
      attributes = Marshal.AllocHGlobal(size);
      Require(InitializeProcThreadAttributeList(attributes, 2, 0, ref size)); initialized = true;
      list = Marshal.AllocHGlobal(IntPtr.Size); Marshal.WriteIntPtr(list, job);
      Require(UpdateProcThreadAttribute(attributes, 0, new IntPtr(0x2000D), list, new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero));
      Require(UpdateProcThreadAttribute(attributes, 0, new IntPtr(0x20002), inheritance, new IntPtr(IntPtr.Size * inherited.Length), IntPtr.Zero, IntPtr.Zero));
      startup.Attributes = attributes;
      if (Thread.VolatileRead(ref cancelled) == 0) {
        Require(CreateProcess(executable, command, IntPtr.Zero, IntPtr.Zero, true, 0x08080004, IntPtr.Zero, cwd, ref startup, out process));
        members.Add(unchecked((int)process.Pid), process.Process);
        CloseHandle(read); read = IntPtr.Zero;
        if (payload.Length == 0) { CloseHandle(write); write = IntPtr.Zero; }
        else {
          IntPtr send = write;
          var writer = new Thread(() => {
            try {
              uint written;
              if (WriteFile(send, payload, (uint)payload.Length, out written, IntPtr.Zero) && written == payload.Length)
                Interlocked.Exchange(ref payloadDelivered, 1);
            }
            finally { CloseHandle(send); }
          });
          writer.IsBackground = true;
          writer.Start(); write = IntPtr.Zero;
        }
        Console.Out.WriteLine("{\"type\":\"dfsc_hook_job\",\"token\":\"" + token + "\",\"pid\":" + process.Pid + "}");
        Console.Out.Flush();
        if (Thread.VolatileRead(ref cancelled) == 0) {
          if (ResumeThread(process.Thread) == uint.MaxValue) throw new Win32Exception(Marshal.GetLastWin32Error());
          while (Thread.VolatileRead(ref cancelled) == 0) {
            uint state = WaitForSingleObject(process.Process, 0);
            if (state == 0) {
              uint code; Require(GetExitCodeProcess(process.Process, out code));
              result = code == 0 && Thread.VolatileRead(ref payloadDelivered) != 0 ? DfscHookJob.Complete : DfscHookJob.Failed;
              break;
            }
            if (state != 258) throw new InvalidOperationException();
            ObserveHookMember(job, port, members, 10);
          }
        }
        if (Thread.VolatileRead(ref cancelled) != 0) result = DfscHookJob.Cancelled;
      }
    } catch {
      if (process.Process != IntPtr.Zero) result = DfscHookJob.Failed;
    } finally {
      if (process.Process != IntPtr.Zero) {
        try { released = ReleaseHookJob(job, port, members); } catch {}
      }
      if (process.Thread != IntPtr.Zero) CloseHandle(process.Thread);
      foreach (IntPtr member in members.Values) CloseHandle(member);
      if (read != IntPtr.Zero) CloseHandle(read);
      if (write != IntPtr.Zero) CloseHandle(write);
      if (initialized) DeleteProcThreadAttributeList(attributes);
      if (attributes != IntPtr.Zero) Marshal.FreeHGlobal(attributes);
      if (list != IntPtr.Zero) Marshal.FreeHGlobal(list);
      if (inheritance != IntPtr.Zero) Marshal.FreeHGlobal(inheritance);
      if (port != IntPtr.Zero) CloseHandle(port);
      if (job != IntPtr.Zero) CloseHandle(job);
    }
    return process.Process == IntPtr.Zero || released ? result : 1;
  }
}
public static class DfscHookJob {
  // These statuses are emitted only by the trusted supervisor, never copied from payload exit status.
  public const int Complete = 41, Cancelled = 42, Failed = 43, NotStarted = 44;
  static readonly Encoding StrictUtf16 = new UnicodeEncoding(false, false, true);
  static byte[] ReadExact(BinaryReader reader, int size) {
    byte[] data = reader.ReadBytes(size);
    if (data.Length != size) throw new EndOfStreamException();
    return data;
  }
  static string ReadText(BinaryReader reader) {
    string value = StrictUtf16.GetString(ReadExact(reader, reader.ReadUInt16() * 2));
    if (value.IndexOf('\0') >= 0) throw new InvalidDataException();
    return value;
  }
  public static int Main() {
    var control = new BinaryReader(Console.OpenStandardInput(0), Encoding.UTF8, true);
    string token, executable, cwd;
    string[] args;
    byte[] payload;
    try {
      int size = control.ReadInt32();
      if (size < 3 || size > 140 * 1024) throw new InvalidDataException();
      using (var reader = new BinaryReader(new MemoryStream(ReadExact(control, size), false))) {
        if (reader.ReadByte() != 2) throw new InvalidDataException();
        int count = reader.ReadUInt16();
        if (count > 24) throw new InvalidDataException();
        token = ReadText(reader); executable = ReadText(reader); cwd = ReadText(reader);
        Guid guid;
        if (!Guid.TryParseExact(token, "D", out guid)) throw new InvalidDataException();
        args = new string[count];
        for (int i = 0; i < count; i++) args[i] = ReadText(reader);
        if (reader.BaseStream.Position != reader.BaseStream.Length) throw new InvalidDataException();
      }
      int payloadSize = control.ReadInt32();
      if (payloadSize < 0 || payloadSize > 4 + 144 * 1024) throw new InvalidDataException();
      payload = ReadExact(control, payloadSize);
    } catch {
      return NotStarted;
    }
    return DfscRuntimeJob.RunHook(token, executable, args, cwd, payload, control);
  }
}
'@
if ($BuildHookJob) {
  Add-Type -TypeDefinition $source -OutputType ConsoleApplication -OutputAssembly $BuildHookJob
  exit 0
}
Add-Type -TypeDefinition $source
try {
  if ($CheckNoPayload) {
    if ($CheckNoPayload -notmatch '^Local\\DFSC-[a-f0-9-]{36}$' -or $RootPid -lt 1) { exit 2 }
    if ([DfscRuntimeJob]::NoPayload($CheckNoPayload, $RootPid)) { exit 0 }
    exit 1
  }
  if ($PreviewJob) {
    if ($PreviewJob -notmatch '^Local\\DFSC-[a-f0-9-]{36}$' -or $PreviewPort -lt 1 -or $PreviewPort -gt 65535 -or $PreviewStartedAt -lt 1) { exit 2 }
    $listeners = @(Get-NetTCPConnection -LocalPort $PreviewPort -State Listen | Select-Object -ExpandProperty OwningProcess -Unique)
    if ([DfscRuntimeJob]::OwnsListeners($PreviewJob, [int[]]$listeners, $PreviewStartedAt)) { exit 0 }
    exit 1
  }
  if ($Verify) {
    if ($Verify -notmatch '^Local\\DFSC-[a-f0-9-]{36}$') { exit 2 }
    if ([DfscRuntimeJob]::Released($Verify)) { exit 0 }
    exit 1
  }
  $launch = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Spec)) | ConvertFrom-Json
  if ($launch.job -notmatch '^Local\\DFSC-[a-f0-9-]{36}$') { exit 2 }
  exit [DfscRuntimeJob]::Run($launch.job, $launch.node, [string[]]$launch.args, $launch.cwd)
} catch {
  [Console]::Error.WriteLine('Desktop runtime job failed.')
  exit 1
}
