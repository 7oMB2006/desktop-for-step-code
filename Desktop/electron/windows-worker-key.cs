using System;
using System.Security.Cryptography;
using System.Text;

// Credential bytes travel only over private stdin/stdout pipes.
static class WorkerKey {
    static int Main(string[] args) {
        try {
            if (args.Length != 1 || (args[0] != "seal" && args[0] != "open")) return 1;
            byte[] bytes = Convert.FromBase64String(Console.ReadLine());
            if (bytes.Length == 0 || bytes.Length > 32768) return 1;
            byte[] purpose = Encoding.UTF8.GetBytes("dfsc-workers-v1:client");
            byte[] result = args[0] == "seal"
                ? ProtectedData.Protect(bytes, purpose, DataProtectionScope.CurrentUser)
                : ProtectedData.Unprotect(bytes, purpose, DataProtectionScope.CurrentUser);
            Console.WriteLine(Convert.ToBase64String(result));
            return 0;
        } catch { return 1; }
    }
}
