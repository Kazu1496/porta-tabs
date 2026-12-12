// Built with the Windows .NET Framework compiler. Run a copy beside the new
// application so that neither the old nor the new app directory is locked.
using System;
using System.IO;
using System.Diagnostics;
using System.Threading;

internal static class PortaUpdate {
    const string Folder = "Porta-win32-x64";
    static readonly string Stage = new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory).FullName.TrimEnd(Path.DirectorySeparatorChar);
    static readonly string Log = Path.Combine(Stage, "install.log");

    static void Start(string dir) {
        var start = new ProcessStartInfo(Path.Combine(dir, "Porta.exe"));
        start.WorkingDirectory = dir;
        start.UseShellExecute = false;
        using (var proc = Process.Start(start)) {
            if (proc == null || proc.WaitForExit(2500))
                throw new InvalidOperationException("Porta did not stay open.");
        }
    }

    static int Main(string[] args) {
        try {
            int pid;
            if (args.Length != 1 || !int.TryParse(args[0], out pid) ||
                !Path.GetFileName(Stage).StartsWith(".porta-update-", StringComparison.Ordinal)) return 2;
            string dest = Path.Combine(Directory.GetParent(Stage).FullName, Folder);
            string previous = Path.Combine(Stage, "previous");
            string next = Path.Combine(Stage, Folder);
            if (!File.Exists(Path.Combine(next, "Porta.exe")) || !Directory.Exists(dest) ||
                Directory.Exists(previous) || (File.GetAttributes(dest) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("Unexpected folder layout.");

            using (var parent = Process.GetProcessById(pid)) {
                File.WriteAllText(Path.Combine(Stage, "ready"), "ready");
                if (!parent.WaitForExit(60000)) return 3;
            }
            try {
                for (int retry = 0; ; retry++) {
                    try { Directory.Move(dest, previous); break; }
                    catch (IOException) { if (retry >= 49) throw; }
                    catch (UnauthorizedAccessException) { if (retry >= 49) throw; }
                    Thread.Sleep(300);
                }
                Directory.Move(next, dest);
                Start(dest);
                File.AppendAllText(Log, "Restarted successfully.\n");
                return 0;
            } catch (Exception error) {
                File.AppendAllText(Log, error.ToString() + "\n");
                if (Directory.Exists(previous)) {
                    if (Directory.Exists(dest)) Directory.Move(dest, Path.Combine(Stage, "failed"));
                    Directory.Move(previous, dest);
                }
                Start(dest);
                return 1;
            }
        } catch (Exception error) {
            File.AppendAllText(Log, error.ToString() + "\n");
            return 1;
        }
    }
}
