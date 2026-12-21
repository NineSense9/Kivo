using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Threading;
using Microsoft.Win32;

// Small, windowless .NET Framework helper. Runs from the private staging folder,
// outside the installation tree. No shell command lines supplied by a release.
internal static class UpdateHost {
    static string Read(string key) { return Environment.GetEnvironmentVariable("KIVO_UP_" + key); }
    static string target, stage;
    static string Flag(string name) { return Path.Combine(stage, name); }
    static void Verify(Stream stream) {
        using (var sha = SHA256.Create()) {
            stream.Position = 0;
            var hex = BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "");
            if (!String.Equals(hex, Read("HASH"), StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("Digest mismatch");
        }
    }
    static string Scope() {
        const string key = @"Software\d58e20db-5c79-5888-bba6-ed53fb6ba753";
        var dir = Path.GetDirectoryName(target);
        foreach (var hive in new[] { RegistryHive.CurrentUser, RegistryHive.LocalMachine })
        using (var root = RegistryKey.OpenBaseKey(hive, RegistryView.Registry64))
        using (var info = root.OpenSubKey(key)) {
            if (info != null && String.Equals(dir, info.GetValue("InstallLocation") as string, StringComparison.OrdinalIgnoreCase))
                return hive == RegistryHive.CurrentUser ? "/currentuser" : "/allusers";
        }
        throw new InvalidOperationException("Unknown installation");
    }
    static Process Start(string file, string args) {
        return Process.Start(new ProcessStartInfo(file, args) {
            WorkingDirectory = Path.GetDirectoryName(file),
            UseShellExecute = true
        });
    }
    static int Main() {
        var pending = "";
        var backup = "";
        bool committed = false, replaced = false;
        try {
            var source = Read("FILE");
            target = Read("TARGET");
            stage = Path.GetDirectoryName(source);
            bool setup = Read("KIND") == "setup";
            var scope = setup ? Scope() : null;
            using (var parent = Process.GetProcessById(Int32.Parse(Read("PARENT"))))
            using (var payload = File.Open(source, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                Verify(payload);
                if (!setup) {
                    pending = target + "." + Guid.NewGuid().ToString("N") + ".new";
                    backup = pending + ".bak";
                    File.Copy(source, pending, false);
                    using (var copy = File.OpenRead(pending)) Verify(copy);
                }
                File.WriteAllText(Flag("ready"), "1");
                var timer = Stopwatch.StartNew();
                while (!parent.WaitForExit(100)) {
                    if (timer.Elapsed.TotalSeconds > 55 || File.Exists(Flag("cancel")) || !File.Exists(Flag("ready"))) return 2;
                }
                if (!File.Exists(Flag("go")) || File.Exists(Flag("cancel")) || File.ReadAllText(Flag("go")) != Read("VERSION")) return 2;
                committed = true;
                if (setup) {
                    using (var installer = Start(source, "/S --updated " + scope)) {
                        installer.WaitForExit();
                        if (installer.ExitCode != 0) throw new InvalidOperationException("Setup failed");
                    }
                } else {
                    // A portable launcher may still be cleaning its extraction folder.
                    for (int i=0; i<100; i++) {
                        try { File.Replace(pending, target, backup); replaced = true; break; }
                        catch (IOException) { Thread.Sleep(300); }
                        catch (UnauthorizedAccessException) { Thread.Sleep(300); }
                    }
                    if (!replaced) throw new IOException("File busy");
                    using (var next = File.OpenRead(target)) Verify(next);
                }
            }
            File.WriteAllText(Flag("expected"), Read("VERSION"));
            Start(target, "--updated");
            return 0;
        } catch {
            if (committed) {
                try {
                    File.WriteAllText(Flag("failed"), "1");
                    if (replaced) File.Replace(backup, target, null);
                    if (File.Exists(target)) Start(target, "--updated");
                } catch { return 4; }
            }
            return 1;
        } finally {
            try { if (File.Exists(pending)) File.Delete(pending); } catch (IOException) {}
        }
    }
}
