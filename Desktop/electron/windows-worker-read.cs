using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
using System.Collections.Generic;
using Microsoft.Win32.SafeHandles;

// One request per process. Relative opens use a pinned parent rather than
// re-resolving a checked pathname. No file handle is inherited by the caller.
static class WorkerRead {
    [StructLayout(LayoutKind.Sequential)]
    struct Name { public ushort Length, Maximum; public IntPtr Text; }
    [StructLayout(LayoutKind.Sequential)]
    struct Status { public IntPtr Code, Information; }
    [StructLayout(LayoutKind.Sequential)]
    struct Attributes {
        public int Size;
        public IntPtr Parent, Name;
        public uint Flags;
        public IntPtr Security, Quality;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Info {
        public uint Flags, CreatedLow, CreatedHigh, AccessLow, AccessHigh, WriteLow, WriteHigh,
            Volume, SizeHigh, SizeLow, Links, IdHigh, IdLow;
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
    static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security,
        uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll")]
    static extern bool GetFileInformationByHandle(SafeFileHandle file, out Info info);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
    static extern uint GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder name, uint size, uint flags);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
    static extern uint QueryDosDevice(string drive, StringBuilder target, int size);
    [DllImport("ntdll.dll")]
    static extern int NtCreateFile(out SafeFileHandle file, uint access, ref Attributes attributes,
        out Status status, IntPtr allocation, uint flags, uint share, uint disposition, uint options,
        IntPtr ea, uint eaSize);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle file, int kind, byte[] buffer, uint size);

    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
    static void Require(bool ok) { if (!ok) throw new IOException(); }
    static Info Check(SafeFileHandle handle, bool directory) {
        Info info;
        Require(GetFileInformationByHandle(handle, out info));
        Require((info.Flags & (0x400 | 0x10 | 0x40 | 0x1000)) == (directory ? 0x10 : 0));
        Require(directory || info.Links == 1);
        return info;
    }
    static void Component(string part) {
        Require(part.Length > 0 && part.Length <= 255 && !part.EndsWith(".") && !part.EndsWith(" ")
            && part.IndexOfAny(Path.GetInvalidFileNameChars()) < 0 && !part.Contains("~"));
        string stem = part.Split('.')[0].TrimEnd().ToUpperInvariant();
        Require(stem != "CON" && stem != "NUL" && stem != "AUX" && stem != "PRN"
            && !(stem.Length == 4 && (stem.StartsWith("COM") || stem.StartsWith("LPT"))));
    }
    static SafeFileHandle Child(SafeFileHandle parent, string part, bool directory, bool edit = false) {
        Component(part);
        Name name = new Name { Length = (ushort)(part.Length * 2), Maximum = (ushort)(part.Length * 2 + 2),
            Text = Marshal.StringToHGlobalUni(part) };
        Attributes attrs = new Attributes { Size = Marshal.SizeOf(typeof(Attributes)), Flags = 0x40,
            Parent = parent.DangerousGetHandle(), Name = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(Name))) };
        try {
            Marshal.StructureToPtr(name, attrs.Name, false);
            Status status;
            SafeFileHandle file;
            // FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT | directory/non-directory
            uint access = 0x100081;
            uint share = 1;
#if WORKER_EDIT
            if (edit) { Require(!directory); access |= 2; share = 0; }
#endif
            int result = NtCreateFile(out file, access, ref attrs, out status, IntPtr.Zero, 0,
                share, 1, 0x200020u | (directory ? 1u : 0x40u), IntPtr.Zero, 0);
            Require(result == 0);
            try { Check(file, directory); return file; }
            catch { file.Dispose(); throw; }
        } finally {
            GC.KeepAlive(parent);
            Marshal.FreeHGlobal(attrs.Name);
            Marshal.FreeHGlobal(name.Text);
        }
    }
    static string List(SafeFileHandle directory) {
        byte[] buffer = new byte[32768];
        var names = new List<string>();
        int length = 0;
        // FileIdBothDirectoryInfo: name length at 60, UTF-16 name at 104 on x64.
        while (GetFileInformationByHandleEx(directory, 10, buffer, (uint)buffer.Length)) {
            int offset = 0;
            do {
                int next = BitConverter.ToInt32(buffer, offset);
                int flags = BitConverter.ToInt32(buffer, offset + 56);
                int bytes = BitConverter.ToInt32(buffer, offset + 60);
                string name = Encoding.Unicode.GetString(buffer, offset + 104, bytes);
                if (name != "." && name != ".." && (flags & 0x1440) == 0) {
                    if ((length += name.Length) > 24000 || names.Count >= 512) return String.Join("\n", names) + "\n...";
                    names.Add(name + ((flags & 16) != 0 ? "/" : ""));
                }
                if (next == 0) break;
                Require(next > 0);
                offset += next;
            } while (true);
        }
        Require(Marshal.GetLastWin32Error() == 18);
        return String.Join("\n", names);
    }
    static string Read(SafeFileHandle handle) {
        Info before = Check(handle, false);
        Require(before.SizeHigh == 0 && before.SizeLow <= 65536);
        byte[] data = new byte[before.SizeLow];
        using (var stream = new FileStream(handle, FileAccess.Read)) {
            for (int i = 0; i < data.Length;) {
                int count = stream.Read(data, i, data.Length - i);
                Require(count > 0);
                i += count;
            }
            Require(Check(handle, false).SizeLow == data.Length && Array.IndexOf(data, (byte)0) < 0);
            return Utf8.GetString(data);
        }
    }
    static string Field() { return Utf8.GetString(Convert.FromBase64String(Console.ReadLine())); }
    static string Identity(Info i) {
        return String.Join(":", i.Volume, i.IdHigh, i.IdLow, i.CreatedHigh, i.CreatedLow, i.WriteHigh, i.WriteLow);
    }
#if WORKER_EDIT
    static string Replace(SafeFileHandle file) {
        string expected = Field(), before = Field(), after = Field();
        Info original = Check(file, false);
        byte[] replacement = Utf8.GetBytes(after);
        Require(Identity(original) == expected && original.SizeHigh == 0 && original.SizeLow <= 32768
            && replacement.Length > 0 && replacement.Length <= 32768 && after.IndexOf('\0') < 0 && before != after);
        using (var stream = new FileStream(file, FileAccess.ReadWrite)) {
            byte[] bytes = new byte[original.SizeLow];
            int offset = 0;
            while (offset < bytes.Length) {
                int count = stream.Read(bytes, offset, bytes.Length - offset);
                Require(count > 0);
                offset += count;
            }
            Require(Utf8.GetString(bytes) == before && Identity(Check(file, false)) == expected);
            Console.WriteLine("READY");
            Console.Out.Flush();
            Require(Console.ReadLine() == "APPLY" && Identity(Check(file, false)) == expected);
            stream.Position = 0;
            stream.Write(replacement, 0, replacement.Length);
            stream.SetLength(replacement.Length);
            stream.Flush(true);
            Require(Check(file, false).SizeLow == replacement.Length);
            stream.Position = 0;
            Require(Utf8.GetString(new BinaryReader(stream).ReadBytes(replacement.Length)) == after);
            return "applied";
        }
    }
#endif
    static int Main() {
        var handles = new List<SafeFileHandle>();
        try {
            string root = Field(), dev = Field(), ino = Field(), mode = Field(), path = Field();
#if WORKER_EDIT
            Require(mode == "edit" && path.Length <= 512);
#else
            Require(mode == "list" || mode == "read" || mode == "snapshot");
#endif
            Require(root.Length > 3 && root[1] == ':' && root[2] == '\\' && root == Path.GetFullPath(root));
            var drive = new DriveInfo(root.Substring(0, 3));
            var target = new StringBuilder(512);
            Require(drive.DriveType == DriveType.Fixed && drive.DriveFormat == "NTFS"
                && QueryDosDevice(root.Substring(0, 2), target, target.Capacity) > 0
                && target.ToString().StartsWith(@"\Device\HarddiskVolume", StringComparison.Ordinal));
            var current = CreateFile(root.Substring(0, 3), 0x100081, 3, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
            handles.Add(current);
            Check(current, true);
            foreach (var part in root.Substring(3).Split('\\')) {
                current = Child(current, part, true);
                handles.Add(current);
            }
            var info = Check(current, true);
            Require(info.Volume.ToString() == dev && (((ulong)info.IdHigh << 32) | info.IdLow).ToString() == ino);
            var final = new StringBuilder(4096);
            uint size = GetFinalPathNameByHandle(current, final, 4096, 0);
            Require(size > 0 && size < 4096 && String.Equals(final.ToString(), @"\\?\" + root, StringComparison.OrdinalIgnoreCase));
            if (mode != "list" || path != ".") {
                var parts = path.Split('/', '\\');
                Require(parts.Length <= 64);
                for (int i = 0; i < parts.Length; i++) {
                    if (mode == "edit" || mode == "snapshot")
                        Require(!parts[i].StartsWith(".") && !parts[i].Equals("node_modules", StringComparison.OrdinalIgnoreCase));
                    current = Child(current, parts[i], mode == "list" || i + 1 < parts.Length, mode == "edit" && i + 1 == parts.Length);
                    handles.Add(current);
                }
            }
#if WORKER_EDIT
            string result = Replace(current);
#else
            string result = mode == "list" ? List(current) : (mode == "snapshot" ? Identity(Check(current, false)) + "\n" : "") + Read(current);
#endif
            Console.WriteLine(Convert.ToBase64String(Utf8.GetBytes(result)));
            return 0;
        } catch { return 1; }
        finally { foreach (var h in handles) h.Dispose(); }
    }
}
