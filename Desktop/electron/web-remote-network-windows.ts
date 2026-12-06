export const webRemoteWindowsSource = String.raw`
using System;
using System.Collections.Generic;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;

public static class DesktopWebRemoteNetwork {
    // Slot order follows the Windows SDK's dual interfaces. Only getters are called.
    [ComImport, Guid("DCB00000-570F-4A9B-8D69-199FDBA5723B"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
    private interface IListManager {
        void UnusedGetNetworks();
        void UnusedGetNetwork();
        IConnections GetNetworkConnections();
    }

    [ComImport, Guid("DCB00006-570F-4A9B-8D69-199FDBA5723B"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
    private interface IConnections {
        void UnusedNewEnum();
        [PreserveSig] int Next(uint count, out IConnection row, ref uint fetched);
    }

    [ComImport, Guid("DCB00005-570F-4A9B-8D69-199FDBA5723B"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
    private interface IConnection {
        INetwork GetNetwork();
        void UnusedIsConnectedToInternet();
        [return: MarshalAs(UnmanagedType.VariantBool)] bool IsConnected();
        void UnusedGetConnectivity();
        Guid GetConnectionId();
        Guid GetAdapterId();
    }

    [ComImport, Guid("DCB00002-570F-4A9B-8D69-199FDBA5723B"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
    private interface INetwork {
        [return: MarshalAs(UnmanagedType.BStr)] string GetName();
        void UnusedSetName();
        void UnusedGetDescription();
        void UnusedSetDescription();
        Guid GetNetworkId();
        void UnusedGetDomainType();
        void UnusedGetNetworkConnections();
        void GetTimeCreatedAndConnected(out uint createdLow, out uint createdHigh, out uint connectedLow, out uint connectedHigh);
        void UnusedIsConnectedToInternet();
        void UnusedIsConnected();
        void UnusedGetConnectivity();
        int GetCategory();
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct InterfaceRow {
        public ulong Luid;
        public uint Index;
        public Guid Guid;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 257)] public string Alias;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 257)] public string Description;
        public uint PhysicalAddressLength;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 32)] public byte[] PhysicalAddress;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 32)] public byte[] PermanentPhysicalAddress;
        public uint Mtu, Type, TunnelType, MediaType, PhysicalMediumType, AccessType, DirectionType;
        public byte Flags;
        public uint OperStatus, AdminStatus, MediaConnectState;
        public Guid NetworkGuid;
        public uint ConnectionType;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 20)] public ulong[] Counters;
    }

    [DllImport("iphlpapi.dll", ExactSpelling = true)]
    private static extern uint GetIfEntry2(ref InterfaceRow row);

    public sealed class Result {
        public int index { get; set; }
        public string name { get; set; }
        public string profileName { get; set; }
        public string address { get; set; }
        public int prefixLength { get; set; }
        public string category { get; set; }
        public string profile { get; set; }
    }

    public static Result[] Read() {
        var manager = (IListManager)Activator.CreateInstance(Type.GetTypeFromCLSID(
            new Guid("DCB00C01-570F-4A9B-8D69-199FDBA5723B")));
        var connections = manager.GetNetworkConnections();
        var adapters = new Dictionary<Guid, NetworkInterface>();
        foreach (var adapter in NetworkInterface.GetAllNetworkInterfaces()) {
            Guid id;
            if (adapter.OperationalStatus == OperationalStatus.Up && Guid.TryParse(adapter.Id, out id))
                adapters.Add(id, adapter);
        }
        var byAdapter = new Dictionary<Guid, List<Result>>();
        while (true) {
            IConnection connection;
            uint fetched = 0;
            int status = connections.Next(1, out connection, ref fetched);
            if (status == 1 && fetched == 0) break;
            if (status != 0 || fetched != 1 || connection == null)
                throw new InvalidOperationException("Incomplete Windows network enumeration");
            if (!connection.IsConnected()) continue;
            Guid id = connection.GetAdapterId();
            NetworkInterface adapter;
            if (!adapters.TryGetValue(id, out adapter)) continue;
            // Multiple connected profiles for one adapter are ambiguous.
            if (byAdapter.ContainsKey(id)) { byAdapter[id] = null; continue; }
            var rows = new List<Result>();
            byAdapter.Add(id, rows);
            var properties = adapter.GetIPProperties();
            var ipv4 = properties.GetIPv4Properties();
            if (ipv4 == null) continue;
            var row = new InterfaceRow { Index = (uint)ipv4.Index, PhysicalAddress = new byte[32],
                PermanentPhysicalAddress = new byte[32], Counters = new ulong[20] };
            // GetIfEntry2 identifies hardware and confirms the index still belongs to this adapter.
            if (GetIfEntry2(ref row) != 0 || row.Guid != id || row.OperStatus != 1 || (row.Flags & 3) != 1) continue;
            var network = connection.GetNetwork();
            int category = network.GetCategory();
            if (category != 0 && category != 1) continue;
            Guid networkId = network.GetNetworkId();
            Guid connectionId = connection.GetConnectionId();
            string name = network.GetName();
            uint a, b, connectedLow, connectedHigh;
            network.GetTimeCreatedAndConnected(out a, out b, out connectedLow, out connectedHigh);
            if (networkId == Guid.Empty || connectionId == Guid.Empty || (connectedLow | connectedHigh) == 0
                || String.IsNullOrWhiteSpace(name)) continue;
            foreach (var ip in properties.UnicastAddresses) {
                if (ip.Address.AddressFamily != AddressFamily.InterNetwork
                    || ip.DuplicateAddressDetectionState != DuplicateAddressDetectionState.Preferred) continue;
                int prefix = 0;
                bool zero = false, valid = true;
                foreach (byte octet in ip.IPv4Mask.GetAddressBytes()) {
                    for (int bit = 128; bit > 0; bit >>= 1) {
                        if ((octet & bit) == 0) zero = true;
                        else if (zero) valid = false;
                        else prefix++;
                    }
                }
                if (!valid) continue;
                rows.Add(new Result { index = ipv4.Index, name = adapter.Name, profileName = name,
                    address = ip.Address.ToString(), prefixLength = prefix, category = category == 0 ? "Public" : "Private",
                    profile = id.ToString("D") + ":" + networkId.ToString("D") + ":" + connectionId.ToString("D")
                        + ":" + connectedHigh.ToString("X8") + connectedLow.ToString("X8") });
            }
        }
        var results = new List<Result>();
        foreach (var rows in byAdapter.Values) if (rows != null) results.AddRange(rows);
        return results.ToArray();
    }
}
`;
