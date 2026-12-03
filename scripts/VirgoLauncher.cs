using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("Virgo DAW")]
[assembly: AssemblyDescription("Agent-Native Desktop DAW — Parthenos & Virgo Constellation Studio")]
[assembly: AssemblyProduct("Virgo DAW")]
[assembly: AssemblyCompany("Parthenos Studio")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

namespace VirgoDawLauncher
{
    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            try
            {
                string root = AppDomain.CurrentDomain.BaseDirectory;
                string electronExe = Path.Combine(root, "node_modules", "electron", "dist", "electron.exe");
                string distIndex = Path.Combine(root, "dist", "index.html");
                string mainJs = Path.Combine(root, "dist-electron", "main.js");

                if (!File.Exists(electronExe))
                {
                    MessageBox.Show(
                        "Electron runtime not found at:\n" + electronExe + "\n\nPlease run 'npm.cmd install' in the workspace folder.",
                        "Virgo DAW",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return 1;
                }

                if (!File.Exists(distIndex) || !File.Exists(mainJs))
                {
                    var build = new ProcessStartInfo
                    {
                        FileName = "cmd.exe",
                        Arguments = "/c npm.cmd run build",
                        WorkingDirectory = root,
                        UseShellExecute = false,
                        CreateNoWindow = true
                    };
                    using (var bp = Process.Start(build))
                    {
                        if (bp != null) bp.WaitForExit();
                    }
                }

                string extraArgs = args.Length > 0 ? " " + string.Join(" ", args) : "";
                var psi = new ProcessStartInfo
                {
                    FileName = electronExe,
                    Arguments = "." + extraArgs,
                    WorkingDirectory = root,
                    UseShellExecute = false,
                    CreateNoWindow = true
                };

                bool waitExit = Array.Exists(args, a => a == "--smoke-test");
                var proc = Process.Start(psi);
                if (proc != null && waitExit)
                {
                    proc.WaitForExit();
                    return proc.ExitCode;
                }
                return 0;
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "Failed to launch Virgo DAW:\n" + ex.Message,
                    "Virgo DAW",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return 1;
            }
        }
    }
}
