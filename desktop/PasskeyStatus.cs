// Read only authenticator metadata. Never enumerate platform credentials.
// The provider list is available in Windows WebAuthn API version 9.
using System;
using System.Runtime.InteropServices;

internal static class PasskeyStatus {
    [StructLayout(LayoutKind.Sequential)]
    private struct ListHeader {
        public uint Count;
        public IntPtr Entries;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Authenticator {
        public uint Version, IdLength;
        public IntPtr Id, Name;
        public uint LogoLength;
        public IntPtr Logo;
        public int Locked;
    }

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("webauthn.dll", ExactSpelling = true)]
    static extern uint WebAuthNGetApiVersionNumber();

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("webauthn.dll", ExactSpelling = true)]
    static extern int WebAuthNGetAuthenticatorList(IntPtr options, out IntPtr result);

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("webauthn.dll", ExactSpelling = true)]
    static extern void WebAuthNFreeAuthenticatorList(IntPtr result);

    static string Check() {
        if (WebAuthNGetApiVersionNumber() < 9) return "unsupported";
        IntPtr raw;
        int hr = WebAuthNGetAuthenticatorList(IntPtr.Zero, out raw);
        if (hr == unchecked((int)0x80090011)) return "missing"; // NTE_NOT_FOUND
        if (hr != 0 || raw == IntPtr.Zero) return "unknown";
        try {
            var list = (ListHeader)Marshal.PtrToStructure(raw, typeof(ListHeader));
            bool locked = false;
            for (int i = 0; i < list.Count; ++i) {
                var ptr = Marshal.ReadIntPtr(list.Entries, i * IntPtr.Size);
                if (ptr == IntPtr.Zero) continue;
                var auth = (Authenticator)Marshal.PtrToStructure(ptr, typeof(Authenticator));
                if (auth.Version < 1 || auth.Name == IntPtr.Zero) continue;
                string name = Marshal.PtrToStringUni(auth.Name);
                if (!String.Equals(name, "1Password", StringComparison.OrdinalIgnoreCase)
                    && !name.StartsWith("1Password ", StringComparison.OrdinalIgnoreCase)) continue;
                if (auth.Locked == 0) return "detected";
                locked = true;
            }
            return locked ? "locked" : "missing";
        } finally {
            WebAuthNFreeAuthenticatorList(raw);
        }
    }

    static void Main() {
        try { Console.WriteLine(Check()); }
        catch (EntryPointNotFoundException) { Console.WriteLine("unsupported"); }
        catch (DllNotFoundException) { Console.WriteLine("unsupported"); }
        catch (Exception) { Console.WriteLine("unknown"); }
    }
}
