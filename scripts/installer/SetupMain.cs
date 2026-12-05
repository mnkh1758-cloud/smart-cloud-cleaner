// Smart Cleaner per-user installer (GOAL 05 FINAL)
// Compiles to SmartCleaner_Setup.exe — extracts sibling payload zip.
// Installs to %LOCALAPPDATA%\Programs\SmartCleaner
// Data lives in %LOCALAPPDATA%\SmartCleaner (never touches SmartCloudCleaner).
// Safe update: temp extract → verify → swap; failure keeps previous install.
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
        const string ProtectedDesktopShortcut = "Smart Cleaner.lnk";
        const string DistDesktopShortcut = "Smart Cleaner (配布版).lnk";

        [STAThread]
        static int Main(string[] args)
        {
            string backupDir = null;
            string tempExtract = null;
            try
            {
                bool silent = Array.Exists(args, a => a == "/S" || a == "/silent");
                bool noShortcut = Array.Exists(args, a => a == "/NoShortcut");
                bool withShortcut = Array.Exists(args, a => a == "/Shortcut");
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
                if (PathsEqual(dataDir, devDir) || IsUnder(dataDir, devDir))
                {
                    Fail(silent, "データ先が開発用 SmartCloudCleaner と重なるため拒否しました。");
                    return 2;
                }

                // Dedicated folder check: installDir must be Programs\\SmartCleaner (name match)
                string expectedLeaf = "SmartCleaner";
                string expectedParent = Path.Combine(localAppData, "Programs");
                if (!PathsEqual(Path.GetDirectoryName(installDir), expectedParent) ||
                    !string.Equals(Path.GetFileName(installDir), expectedLeaf, StringComparison.OrdinalIgnoreCase))
                {
                    Fail(silent, "インストール先が専用フォルダではありません: " + installDir);
                    return 2;
                }

                if (!silent)
                {
                    var r = MessageBox.Show(
                        "Smart Cleaner をこのユーザー用にインストールします。\n\n" +
                        "プログラム: " + installDir + "\n" +
                        "データ: " + dataDir + "\n\n" +
                        "開発用 SmartCloudCleaner は変更しません。\n" +
                        "既存のデスクトップ「Smart Cleaner.lnk」は上書きしません。\n続行しますか？",
                        "Smart Cleaner セットアップ",
                        MessageBoxButtons.OKCancel,
                        MessageBoxIcon.Information);
                    if (r != DialogResult.OK) return 0;
                }

                Directory.CreateDirectory(dataDir);
                Directory.CreateDirectory(Path.Combine(dataDir, "data"));
                Directory.CreateDirectory(Path.Combine(dataDir, "logs"));
                Directory.CreateDirectory(Path.Combine(dataDir, "reports"));

                // 1) Extract to temp
                tempExtract = Path.Combine(Path.GetTempPath(), "SmartCleaner-setup-" + Process.GetCurrentProcess().Id);
                if (Directory.Exists(tempExtract)) Directory.Delete(tempExtract, true);
                Directory.CreateDirectory(tempExtract);
                ZipFile.ExtractToDirectory(zipPath, tempExtract);

                // 2) Verify payload before touching existing install
                string verifyError;
                if (!VerifyPayload(tempExtract, out verifyError))
                {
                    Fail(silent, "展開結果の検証に失敗しました。既存インストールは変更していません。\n" + verifyError);
                    return 3;
                }

                // 3) Swap: move old aside, move new in; restore on failure
                Directory.CreateDirectory(Path.GetDirectoryName(installDir));
                bool hadPrevious = Directory.Exists(installDir) &&
                    Directory.GetFileSystemEntries(installDir).Length > 0;
                if (hadPrevious)
                {
                    backupDir = installDir + ".bak." + DateTime.UtcNow.ToString("yyyyMMddHHmmss");
                    Directory.Move(installDir, backupDir);
                }
                else if (Directory.Exists(installDir))
                {
                    // Empty leftover dir blocks Directory.Move destination
                    Directory.Delete(installDir, true);
                }

                try
                {
                    Directory.Move(tempExtract, installDir);
                    tempExtract = null; // now owned by installDir
                }
                catch (Exception moveEx)
                {
                    if (backupDir != null && Directory.Exists(backupDir))
                    {
                        try
                        {
                            if (Directory.Exists(installDir)) Directory.Delete(installDir, true);
                        }
                        catch { /* best effort */ }
                        Directory.Move(backupDir, installDir);
                        backupDir = null;
                    }
                    Fail(silent, "差し替えに失敗しました。旧版を維持しました。\n" + moveEx.Message);
                    return 4;
                }

                // Re-verify after swap
                if (!VerifyPayload(installDir, out verifyError))
                {
                    if (backupDir != null && Directory.Exists(backupDir))
                    {
                        try { Directory.Delete(installDir, true); } catch { }
                        Directory.Move(backupDir, installDir);
                        backupDir = null;
                        Fail(silent, "差し替え後検証失敗。旧版を復元しました。\n" + verifyError);
                        return 5;
                    }
                    Fail(silent, "インストール検証失敗: " + verifyError);
                    return 5;
                }

                // Success — drop backup (program files only; never dataDir / never SmartCloudCleaner)
                if (backupDir != null && Directory.Exists(backupDir))
                {
                    try { Directory.Delete(backupDir, true); } catch { /* leftover bak ok */ }
                    backupDir = null;
                }

                string shortcutName = DistDesktopShortcut;
                File.WriteAllText(Path.Combine(installDir, "install.marker"),
                    "GOAL-05-FINAL\n" +
                    "installDir=" + installDir + "\n" +
                    "dataDir=" + dataDir + "\n" +
                    "shortcut=" + shortcutName + "\n" +
                    "bundledNode=runtime\\node.exe\n",
                    Encoding.UTF8);

                string uninstallPs1 = Path.Combine(installDir, "Uninstall.ps1");
                File.WriteAllText(uninstallPs1, BuildUninstallScript(installDir, dataDir, shortcutName), Encoding.UTF8);
                File.WriteAllText(Path.Combine(installDir, "UNINSTALL.txt"),
                    "アンインストール手順\r\n" +
                    "1. Smart Cleaner を終了（ブラウザと node プロセス）\r\n" +
                    "2. PowerShell で: " + uninstallPs1 + "\r\n" +
                    "3. データ（" + dataDir + "）は確認後に削除できます（既定は残す）。\r\n" +
                    "4. 開発用 " + devDir + " と既存「" + ProtectedDesktopShortcut + "」は削除しません。\r\n" +
                    "署名: 本インストーラはコード署名されていません（SmartScreen 警告の可能性）。\r\n",
                    Encoding.UTF8);

                // Default: no desktop shortcut on quiet smoke; /Shortcut creates 配布版 name only.
                // Never create or overwrite ProtectedDesktopShortcut.
                if (!noShortcut && withShortcut)
                {
                    TryCreateDistShortcut(installDir, shortcutName);
                }

                if (!silent)
                {
                    MessageBox.Show(
                        "インストールが完了しました。\n\n" + installDir +
                        "\n\n起動: scripts\\SmartCleaner.vbs（同梱 Node）\n" +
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
            finally
            {
                if (tempExtract != null && Directory.Exists(tempExtract))
                {
                    try { Directory.Delete(tempExtract, true); } catch { }
                }
            }
        }

        static bool VerifyPayload(string root, out string error)
        {
            string[] required = new string[]
            {
                Path.Combine(root, "runtime", "node.exe"),
                Path.Combine(root, "src", "server.js"),
                Path.Combine(root, "package.json"),
                Path.Combine(root, "scripts", "SmartCleaner.vbs"),
                Path.Combine(root, "scripts", "launch.ps1"),
                Path.Combine(root, "node_modules", "express"),
            };
            foreach (var p in required)
            {
                if (!File.Exists(p) && !Directory.Exists(p))
                {
                    error = "missing: " + p;
                    return false;
                }
            }
            // Refuse accidental bundling of developer DB
            string badDb = Path.Combine(root, "data", "app.sqlite");
            if (File.Exists(badDb))
            {
                error = "payload contains developer DB: " + badDb;
                return false;
            }
            error = null;
            return true;
        }

        static string BuildUninstallScript(string installDir, string dataDir, string shortcutName)
        {
            var sb = new StringBuilder();
            sb.AppendLine("$ErrorActionPreference = 'Stop'");
            sb.AppendLine("$installDir = '" + installDir.Replace("'", "''") + "'");
            sb.AppendLine("$dataDir = '" + dataDir.Replace("'", "''") + "'");
            sb.AppendLine("$devDir = Join-Path $env:LOCALAPPDATA 'SmartCloudCleaner'");
            sb.AppendLine("$protectedLnk = 'Smart Cleaner.lnk'");
            sb.AppendLine("$distLnk = '" + shortcutName.Replace("'", "''") + "'");
            sb.AppendLine("if (-not (Test-Path (Join-Path $installDir 'install.marker'))) {");
            sb.AppendLine("  throw 'install.marker が無いため削除を拒否しました（配布版所有物のみ削除）。'");
            sb.AppendLine("}");
            sb.AppendLine("Write-Host 'Stopping Smart Cleaner under installDir (best effort)…'");
            sb.AppendLine("Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |");
            sb.AppendLine("  Where-Object { $_.CommandLine -and $_.CommandLine -like '*src\\server.js*' -and $_.CommandLine -like ('*' + $installDir + '*') } |");
            sb.AppendLine("  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }");
            sb.AppendLine("if (Test-Path $installDir) { Remove-Item -LiteralPath $installDir -Recurse -Force }");
            sb.AppendLine("$desk = [Environment]::GetFolderPath('Desktop')");
            sb.AppendLine("$distPath = Join-Path $desk $distLnk");
            sb.AppendLine("if (Test-Path $distPath) { Remove-Item -LiteralPath $distPath -Force -ErrorAction SilentlyContinue }");
            sb.AppendLine("# Never delete protected desktop shortcut:");
            sb.AppendLine("Write-Host 'Protected shortcut left alone:' (Join-Path $desk $protectedLnk)");
            sb.AppendLine("if (Test-Path $dataDir) {");
            sb.AppendLine("  $ans = Read-Host 'ユーザーデータも削除しますか？ 写真フォルダではありません (y/N)'");
            sb.AppendLine("  if ($ans -eq 'y' -or $ans -eq 'Y') { Remove-Item -LiteralPath $dataDir -Recurse -Force }");
            sb.AppendLine("}");
            sb.AppendLine("Write-Host '完了。開発用フォルダは触っていません:' $devDir");
            return sb.ToString();
        }

        static void TryCreateDistShortcut(string installDir, string shortcutName)
        {
            try
            {
                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                string protectedPath = Path.Combine(desktop, ProtectedDesktopShortcut);
                // Explicitly never touch the protected name
                if (string.Equals(shortcutName, ProtectedDesktopShortcut, StringComparison.OrdinalIgnoreCase))
                    return;

                string lnkPath = Path.Combine(desktop, shortcutName);
                if (File.Exists(lnkPath)) return;
                // If somehow paths collide with protected, abort
                if (PathsEqual(lnkPath, protectedPath)) return;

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
                    System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { "Smart Cleaner (配布版)" });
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
            if (string.IsNullOrEmpty(a) || string.IsNullOrEmpty(b)) return false;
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
