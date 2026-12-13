// Read only authenticator metadata. Never enumerate platform credentials.
// The provider list is available in Windows WebAuthn API version 9.
using System;
using System.Runtime.InteropServices;

internal static class PasskeyStatus {
    // Public COM class "1Password Passkey Authenticator" from Agilebits.1Password
    // x64 MSIX AppxManifest.xml (8.12.48.25). Keep the list fallback for other builds.
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("WebAuthnPlugin.dll", ExactSpelling = true)]
    static extern int WebAuthNPluginGetAuthenticatorState([In] ref Guid clsid, out int state);

    static string QueryPlugin() {
        var clsid = new Guid("A1B0203F-8F26-4D45-88D0-AD1DC75B1DE7");
        int state;
        int hr = WebAuthNPluginGetAuthenticatorState(ref clsid, out state);
        if (hr != 0) return hr.ToString("X8");
        if (state == 1) return "enabled";
        if (state == 0) return "disabled";
        return "unknown";
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Options {
        public uint Version;
    }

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
    static extern int WebAuthNGetAuthenticatorList([In] ref Options options, out IntPtr result);

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("webauthn.dll", ExactSpelling = true)]
    static extern void WebAuthNFreeAuthenticatorList(IntPtr result);

    static string QueryList() {
        if (WebAuthNGetApiVersionNumber() < 9) return "unsupported";
        IntPtr raw;
        var options = new Options { Version = 1 };
        int hr = WebAuthNGetAuthenticatorList(ref options, out raw);
        if (hr == unchecked((int)0x80090011)) return "missing"; // NTE_NOT_FOUND
        if (hr != 0) return hr.ToString("X8");
        if (raw == IntPtr.Zero) return "unknown";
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

    static string Probe(Func<string> query) {
        try { return query(); }
        catch (EntryPointNotFoundException) { return "unsupported"; }
        catch (DllNotFoundException) { return "unsupported"; }
        catch (Exception) { return "unknown"; }
    }

    static void Main() {
        // One fixed pair of status tokens only. No provider or credential data.
        Console.WriteLine(Probe(QueryPlugin) + " " + Probe(QueryList));
    }
}
