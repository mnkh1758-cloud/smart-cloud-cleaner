// Smart Cleaner per-user installer (GOAL 05-D/E)
// Compiles to SmartCleaner_Setup.exe — extracts sibling payload zip.
// Installs to %LOCALAPPDATA%\Programs\SmartCleaner
// Data lives in %LOCALAPPDATA%\SmartCleaner (never touches SmartCloudCleaner dev folder).
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Windows.Forms;

namespace SmartCleanerSetup
{
    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            try
            {
                bool silent = Array.Exists(args, a => a == "/S" || a == "/silent");
                bool noShortcut = Array.Exists(args, a => a == "/NoShortcut");
                string exeDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\', '/');
                string zipPath = Path.Combine(exeDir, "SmartCleaner-payload.zip");
                if (!File.Exists(zipPath))
                {
                    Fail(silent, "SmartCleaner-payload.zip が見つかりません。\n" + zipPath);
                    return 1;
                }

                string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string installDir = Path.Combine(localAppData, "Programs", "SmartCleaner");
                string dataDir = Path.Combine(localAppData, "SmartCleaner");
                string devDir = Path.Combine(localAppData, "SmartCloudCleaner");

                // Hard refuse: never install into / overwrite the developer checkout.
                if (PathsEqual(installDir, devDir) || IsUnder(installDir, devDir) || IsUnder(devDir, installDir))
                {
                    Fail(silent, "開発用フォルダ SmartCloudCleaner への上書きは拒否しました。");
                    return 2;
                }

                if (!silent)
                {
                    var r = MessageBox.Show(
                        "Smart Cleaner をこのユーザー用にインストールします。\n\n" +
                        "プログラム: " + installDir + "\n" +
                        "データ: " + dataDir + "\n\n" +
                        "開発用 SmartCloudCleaner は変更しません。\n続行しますか？",
                        "Smart Cleaner セットアップ",
                        MessageBoxButtons.OKCancel,
                        MessageBoxIcon.Information);
                    if (r != DialogResult.OK) return 0;
                }

                Directory.CreateDirectory(installDir);
                Directory.CreateDirectory(dataDir);
                Directory.CreateDirectory(Path.Combine(dataDir, "data"));
                Directory.CreateDirectory(Path.Combine(dataDir, "logs"));
                Directory.CreateDirectory(Path.Combine(dataDir, "reports"));

                // Clear previous program files but never touch dataDir contents beyond ensure.
                foreach (var entry in Directory.GetFileSystemEntries(installDir))
                {
                    try
                    {
                        if (Directory.Exists(entry)) Directory.Delete(entry, true);
                        else File.Delete(entry);
                    }
                    catch { /* best effort */ }
                }

                ZipFile.ExtractToDirectory(zipPath, installDir);

                // Marker enables SCC_INSTALL_MODE in launcher
                File.WriteAllText(Path.Combine(installDir, "install.marker"),
                    "GOAL-05\ninstallDir=" + installDir + "\ndataDir=" + dataDir + "\n",
                    Encoding.UTF8);

                // Uninstall notes + script
                string uninstallPs1 = Path.Combine(installDir, "Uninstall.ps1");
                File.WriteAllText(uninstallPs1, BuildUninstallScript(installDir, dataDir), Encoding.UTF8);
                File.WriteAllText(Path.Combine(installDir, "UNINSTALL.txt"),
                    "アンインストール手順\r\n" +
                    "1. Smart Cleaner を終了（ブラウザと node プロセス）\r\n" +
                    "2. PowerShell で: " + uninstallPs1 + "\r\n" +
                    "3. データ（" + dataDir + "）は確認後に削除されます。\r\n" +
                    "4. 開発用 " + devDir + " は削除しません。\r\n" +
                    "署名: 本インストーラはコード署名されていません（SmartScreen 警告の可能性）。\r\n",
                    Encoding.UTF8);

                if (!noShortcut)
                {
                    TryCreateShortcut(installDir);
                }

                if (!silent)
                {
                    MessageBox.Show(
                        "インストールが完了しました。\n\n" + installDir +
                        "\n\n起動: scripts\\SmartCleaner.vbs\n" +
                        "アンインストール: UNINSTALL.txt を参照",
                        "Smart Cleaner セットアップ",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Information);
                }
                Console.WriteLine("OK installDir=" + installDir);
                Console.WriteLine("OK dataDir=" + dataDir);
                return 0;
            }
            catch (Exception ex)
            {
                Fail(false, ex.ToString());
                return 99;
            }
        }

        static string BuildUninstallScript(string installDir, string dataDir)
        {
            var sb = new StringBuilder();
            sb.AppendLine("$ErrorActionPreference = 'Stop'");
            sb.AppendLine("$installDir = '" + installDir.Replace("'", "''") + "'");
            sb.AppendLine("$dataDir = '" + dataDir.Replace("'", "''") + "'");
            sb.AppendLine("$devDir = Join-Path $env:LOCALAPPDATA 'SmartCloudCleaner'");
            sb.AppendLine("Write-Host 'Stopping Smart Cleaner listeners on 127.0.0.1:8787-8789 (best effort)…'");
            sb.AppendLine("Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |");
            sb.AppendLine("  Where-Object { $_.CommandLine -and $_.CommandLine -like '*src\\server.js*' -and $_.CommandLine -like ('*' + $installDir + '*') } |");
            sb.AppendLine("  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }");
            sb.AppendLine("if (Test-Path $installDir) { Remove-Item -LiteralPath $installDir -Recurse -Force }");
            sb.AppendLine("$desk = [Environment]::GetFolderPath('Desktop')");
            sb.AppendLine("$lnk = Join-Path $desk 'Smart Cleaner.lnk'");
            sb.AppendLine("if (Test-Path $lnk) { Remove-Item -LiteralPath $lnk -Force -ErrorAction SilentlyContinue }");
            sb.AppendLine("if (Test-Path $dataDir) {");
            sb.AppendLine("  $ans = Read-Host 'ユーザーデータも削除しますか？ (y/N)'");
            sb.AppendLine("  if ($ans -eq 'y' -or $ans -eq 'Y') { Remove-Item -LiteralPath $dataDir -Recurse -Force }");
            sb.AppendLine("}");
            sb.AppendLine("Write-Host '完了。開発用フォルダは触っていません:' $devDir");
            return sb.ToString();
        }

        static void TryCreateShortcut(string installDir)
        {
            try
            {
                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                string lnkPath = Path.Combine(desktop, "Smart Cleaner.lnk");
                if (File.Exists(lnkPath)) return; // never overwrite
                string vbs = Path.Combine(installDir, "scripts", "SmartCleaner.vbs");
                if (!File.Exists(vbs)) return;
                Type t = Type.GetTypeFromProgID("WScript.Shell");
                object shell = Activator.CreateInstance(t);
                object shortcut = t.InvokeMember("CreateShortcut",
                    System.Reflection.BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
                shortcut.GetType().InvokeMember("TargetPath",
                    System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { vbs });
                shortcut.GetType().InvokeMember("WorkingDirectory",
                    System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { installDir });
                shortcut.GetType().InvokeMember("Description",
                    System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { "Smart Cleaner" });
                string icon = Path.Combine(installDir, "public", "icon.ico");
                if (File.Exists(icon))
                {
                    shortcut.GetType().InvokeMember("IconLocation",
                        System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { icon });
                }
                shortcut.GetType().InvokeMember("Save",
                    System.Reflection.BindingFlags.InvokeMethod, null, shortcut, null);
            }
            catch
            {
                // optional
            }
        }

        static bool PathsEqual(string a, string b)
        {
            return string.Equals(
                Path.GetFullPath(a).TrimEnd('\\'),
                Path.GetFullPath(b).TrimEnd('\\'),
                StringComparison.OrdinalIgnoreCase);
        }

        static bool IsUnder(string child, string parent)
        {
            string c = Path.GetFullPath(child).TrimEnd('\\') + "\\";
            string p = Path.GetFullPath(parent).TrimEnd('\\') + "\\";
            return c.StartsWith(p, StringComparison.OrdinalIgnoreCase);
        }

        static void Fail(bool silent, string msg)
        {
            Console.Error.WriteLine(msg);
            if (!silent)
            {
                MessageBox.Show(msg, "Smart Cleaner セットアップ", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }
    }
}
