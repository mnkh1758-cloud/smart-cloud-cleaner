// Smart Cleaner per-user installer (GOAL 05 FINAL / GOAL 06-A)
// Compiles to SmartCleaner_Setup.exe — extracts sibling payload zip.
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
                // Payload integrity: refuse empty/tiny zip (size alone insufficient without SHA sibling)
                long zipLen = new FileInfo(zipPath).Length;
                if (zipLen < 1000000)
                {
                    Fail(silent, "payload zip が小さすぎます（破損の可能性）。size=" + zipLen);
                    return 1;
                }
                string shaSibling = zipPath + ".sha256";
                if (File.Exists(shaSibling))
                {
                    string expected = File.ReadAllText(shaSibling).Trim().Split()[0].ToLowerInvariant();
                    string actual = Sha256File(zipPath);
                    if (!string.Equals(expected, actual, StringComparison.OrdinalIgnoreCase))
                    {
                        Fail(silent, "payload SHA-256 不一致。展開しません。");
                        return 1;
                    }
                }

                string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string installDir = Path.Combine(localAppData, "Programs", "SmartCleaner");
                string dataDir = Path.Combine(localAppData, "SmartCleaner");
                string devDir = Path.Combine(localAppData, "SmartCloudCleaner");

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

                string expectedLeaf = "SmartCleaner";
                string expectedParent = Path.Combine(localAppData, "Programs");
                if (!PathsEqual(Path.GetDirectoryName(installDir), expectedParent) ||
                    !string.Equals(Path.GetFileName(installDir), expectedLeaf, StringComparison.OrdinalIgnoreCase))
                {
                    Fail(silent, "インストール先が専用フォルダではありません: " + installDir);
                    return 2;
                }

                // Refuse junction / reparse install targets
                if (Directory.Exists(installDir) && IsReparsePoint(installDir))
                {
                    Fail(silent, "インストール先がジャンクション/リパースポイントのため拒否しました。\n" + installDir);
                    return 2;
                }
                if (Directory.Exists(dataDir) && IsReparsePoint(dataDir))
                {
                    Fail(silent, "データ先がジャンクション/リパースポイントのため拒否しました。\n" + dataDir);
                    return 2;
                }

                // Ownership: non-empty install without our marker → refuse wipe
                if (Directory.Exists(installDir))
                {
                    string[] entries = Directory.GetFileSystemEntries(installDir);
                    if (entries.Length > 0)
                    {
                        string marker = Path.Combine(installDir, "install.marker");
                        if (!File.Exists(marker))
                        {
                            Fail(silent, "install.marker が無い既存フォルダは所有物とみなせず拒否しました。\n" + installDir);
                            return 2;
                        }
                        string markerText = File.ReadAllText(marker, Encoding.UTF8);
                        if (markerText.IndexOf("SmartCleaner", StringComparison.OrdinalIgnoreCase) < 0 &&
                            markerText.IndexOf("GOAL-05", StringComparison.OrdinalIgnoreCase) < 0 &&
                            markerText.IndexOf("GOAL-06", StringComparison.OrdinalIgnoreCase) < 0)
                        {
                            Fail(silent, "install.marker が本製品のものではありません。拒否しました。");
                            return 2;
                        }
                    }
                }

                bool createShortcut = false;
                if (!silent)
                {
                    using (var dlg = new Form())
                    {
                        dlg.Text = "Smart Cleaner セットアップ";
                        dlg.Width = 520;
                        dlg.Height = 280;
                        dlg.FormBorderStyle = FormBorderStyle.FixedDialog;
                        dlg.MaximizeBox = false;
                        dlg.MinimizeBox = false;
                        dlg.StartPosition = FormStartPosition.CenterScreen;

                        var lbl = new Label();
                        lbl.Left = 16; lbl.Top = 16; lbl.Width = 470; lbl.Height = 110;
                        lbl.Text =
                            "Smart Cleaner をこのユーザー用にインストールします。\n\n" +
                            "プログラム: " + installDir + "\n" +
                            "データ: " + dataDir + "\n\n" +
                            "開発用 SmartCloudCleaner は変更しません。\n" +
                            "既存のデスクトップ「Smart Cleaner.lnk」は上書きしません。";

                        var chk = new CheckBox();
                        chk.Left = 16; chk.Top = 140; chk.Width = 470; chk.Height = 40;
                        chk.Text = "デスクトップに「Smart Cleaner (配布版)」ショートカットを作る";
                        chk.Checked = false;

                        var ok = new Button();
                        ok.Text = "インストール";
                        ok.DialogResult = DialogResult.OK;
                        ok.Left = 280; ok.Top = 190; ok.Width = 100;

                        var cancel = new Button();
                        cancel.Text = "キャンセル";
                        cancel.DialogResult = DialogResult.Cancel;
                        cancel.Left = 390; cancel.Top = 190; cancel.Width = 100;

                        dlg.Controls.Add(lbl);
                        dlg.Controls.Add(chk);
                        dlg.Controls.Add(ok);
                        dlg.Controls.Add(cancel);
                        dlg.AcceptButton = ok;
                        dlg.CancelButton = cancel;

                        if (dlg.ShowDialog() != DialogResult.OK) return 0;
                        createShortcut = chk.Checked;
                    }
                }
                else
                {
                    // Silent: /Shortcut creates 配布版; /NoShortcut (or default) skips
                    createShortcut = withShortcut && !noShortcut;
                }

                Directory.CreateDirectory(dataDir);
                Directory.CreateDirectory(Path.Combine(dataDir, "data"));
                Directory.CreateDirectory(Path.Combine(dataDir, "logs"));
                Directory.CreateDirectory(Path.Combine(dataDir, "reports"));

                tempExtract = Path.Combine(Path.GetTempPath(), "SmartCleaner-setup-" + Process.GetCurrentProcess().Id);
                if (Directory.Exists(tempExtract)) Directory.Delete(tempExtract, true);
                Directory.CreateDirectory(tempExtract);
                ZipFile.ExtractToDirectory(zipPath, tempExtract);

                string verifyError;
                if (!VerifyPayload(tempExtract, out verifyError))
                {
                    Fail(silent, "展開結果の検証に失敗しました。既存インストールは変更していません。\n" + verifyError);
                    return 3;
                }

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
                    Directory.Delete(installDir, true);
                }

                try
                {
                    Directory.Move(tempExtract, installDir);
                    tempExtract = null;
                }
                catch (Exception moveEx)
                {
                    if (backupDir != null && Directory.Exists(backupDir))
                    {
                        try { if (Directory.Exists(installDir)) Directory.Delete(installDir, true); } catch { }
                        Directory.Move(backupDir, installDir);
                        backupDir = null;
                    }
                    Fail(silent, "差し替えに失敗しました。旧版を維持しました。\n" + moveEx.Message);
                    return 4;
                }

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

                if (backupDir != null && Directory.Exists(backupDir))
                {
                    try { Directory.Delete(backupDir, true); } catch { }
                    backupDir = null;
                }

                string shortcutName = DistDesktopShortcut;
                File.WriteAllText(Path.Combine(installDir, "install.marker"),
                    "GOAL-06-DESKTOP\n" +
                    "installDir=" + installDir + "\n" +
                    "dataDir=" + dataDir + "\n" +
                    "shortcut=" + shortcutName + "\n" +
                    "bundledNode=runtime\\node.exe\n" +
                    "window=edge-app\n" +
                    "owner=SmartCleaner\n",
                    Encoding.UTF8);

                string uninstallPs1 = Path.Combine(installDir, "Uninstall.ps1");
                File.WriteAllText(uninstallPs1, BuildUninstallScript(installDir, dataDir, shortcutName), Encoding.UTF8);
                File.WriteAllText(Path.Combine(installDir, "UNINSTALL.txt"),
                    "アンインストール手順\r\n" +
                    "1. Smart Cleaner の画面を閉じます。\r\n" +
                    "2. PowerShell で: " + uninstallPs1 + "\r\n" +
                    "3. データ（" + dataDir + "）は確認後に削除できます（既定は残す）。写真や文書は消しません。\r\n" +
                    "4. 開発用 " + devDir + " と既存「" + ProtectedDesktopShortcut + "」は削除しません。\r\n" +
                    "署名: 本インストーラはコード署名されていません（SmartScreen 警告の可能性）。\r\n",
                    Encoding.UTF8);

                if (createShortcut)
                {
                    TryCreateDistShortcut(installDir, shortcutName);
                }

                if (!silent)
                {
                    MessageBox.Show(
                        "インストールが完了しました。\n\n" + installDir +
                        "\n\n起動: デスクトップの「Smart Cleaner (配布版)」\n" +
                        "または scripts\\SmartCleaner.vbs\n" +
                        "アドレスの入力は不要です。\n" +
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

        static bool IsReparsePoint(string path)
        {
            try
            {
                var attrs = File.GetAttributes(path);
                return (attrs & FileAttributes.ReparsePoint) != 0;
            }
            catch { return false; }
        }

        static string Sha256File(string path)
        {
            using (var fs = File.OpenRead(path))
            using (var sha = System.Security.Cryptography.SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(fs);
                var sb = new StringBuilder(hash.Length * 2);
                foreach (byte b in hash) sb.Append(b.ToString("x2"));
                return sb.ToString();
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
            sb.AppendLine("Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |");
            sb.AppendLine("  Where-Object { $_.Name -eq 'powershell.exe' -and $_.CommandLine -and $_.CommandLine -like ('*' + $installDir + '*launch.ps1*') } |");
            sb.AppendLine("  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }");
            sb.AppendLine("Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |");
            sb.AppendLine("  Where-Object { $_.Name -eq 'msedge.exe' -and $_.CommandLine -and $_.CommandLine -like ('*' + $dataDir + '*scc-edge-*') } |");
            sb.AppendLine("  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }");
            sb.AppendLine("if (Test-Path $installDir) { Remove-Item -LiteralPath $installDir -Recurse -Force }");
            sb.AppendLine("$desk = [Environment]::GetFolderPath('Desktop')");
            sb.AppendLine("$distPath = Join-Path $desk $distLnk");
            sb.AppendLine("if (Test-Path $distPath) { Remove-Item -LiteralPath $distPath -Force -ErrorAction SilentlyContinue }");
            sb.AppendLine("Write-Host 'Protected shortcut left alone:' (Join-Path $desk $protectedLnk)");
            sb.AppendLine("$keepData = $env:SCC_UNINSTALL_KEEP_DATA");
            sb.AppendLine("if ($keepData -eq '1' -or $keepData -eq 'true') {");
            sb.AppendLine("  Write-Host 'Keeping data dir (SCC_UNINSTALL_KEEP_DATA):' $dataDir");
            sb.AppendLine("} elseif (Test-Path $dataDir) {");
            sb.AppendLine("  if ($env:SCC_UNINSTALL_DATA -eq 'y' -or $env:SCC_UNINSTALL_DATA -eq 'Y') {");
            sb.AppendLine("    Remove-Item -LiteralPath $dataDir -Recurse -Force");
            sb.AppendLine("  } elseif ($env:SCC_UNINSTALL_DATA -eq 'n' -or $env:SCC_UNINSTALL_DATA -eq 'N') {");
            sb.AppendLine("    Write-Host 'Keeping data dir'");
            sb.AppendLine("  } else {");
            sb.AppendLine("    $ans = Read-Host 'ユーザーデータも削除しますか？ 写真フォルダではありません (y/N)'");
            sb.AppendLine("    if ($ans -eq 'y' -or $ans -eq 'Y') { Remove-Item -LiteralPath $dataDir -Recurse -Force }");
            sb.AppendLine("  }");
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
                if (string.Equals(shortcutName, ProtectedDesktopShortcut, StringComparison.OrdinalIgnoreCase))
                    return;

                string lnkPath = Path.Combine(desktop, shortcutName);
                if (File.Exists(lnkPath)) return;
                if (PathsEqual(lnkPath, protectedPath)) return;

                string vbs = Path.Combine(installDir, "scripts", "SmartCleaner.vbs");
                if (!File.Exists(vbs)) return;
                string wscript = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "wscript.exe");
                Type t = Type.GetTypeFromProgID("WScript.Shell");
                object shell = Activator.CreateInstance(t);
                object shortcut = t.InvokeMember("CreateShortcut",
                    System.Reflection.BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
                shortcut.GetType().InvokeMember("TargetPath",
                    System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { wscript });
                shortcut.GetType().InvokeMember("Arguments",
                    System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { "\"" + vbs + "\"" });
                shortcut.GetType().InvokeMember("WorkingDirectory",
                    System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { installDir });
                shortcut.GetType().InvokeMember("Description",
                    System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { "Smart Cleaner (配布版)" });
                shortcut.GetType().InvokeMember("WindowStyle",
                    System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { 7 });
                string icon = Path.Combine(installDir, "public", "icons", "app.ico");
                if (!File.Exists(icon)) icon = Path.Combine(installDir, "public", "icon.ico");
                if (File.Exists(icon))
                {
                    shortcut.GetType().InvokeMember("IconLocation",
                        System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { icon + ",0" });
                }
                shortcut.GetType().InvokeMember("Save",
                    System.Reflection.BindingFlags.InvokeMethod, null, shortcut, null);
            }
            catch { }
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
